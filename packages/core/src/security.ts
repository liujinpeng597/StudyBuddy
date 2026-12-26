import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual
} from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const SECRET_FORMAT_VERSION = 1;

type EncryptedEnvelope = {
  v: number;
  k: string;
  i: string;
  t: string;
  d: string;
};

function decodeKeyring(activeKeyId: string, encodedKeys: string): Map<string, Buffer> {
  const raw = JSON.parse(encodedKeys) as Record<string, string>;
  const keyring = new Map<string, Buffer>();
  for (const [id, encoded] of Object.entries(raw)) {
    const key = Buffer.from(encoded, "base64");
    if (key.length !== 32) {
      throw new Error(`Secret-box key ${id} must decode to exactly 32 bytes`);
    }
    keyring.set(id, key);
  }
  if (!keyring.has(activeKeyId)) {
    throw new Error(`Secret-box active key ${activeKeyId} is missing`);
  }
  return keyring;
}

export class SecretBox {
  private readonly keyring: Map<string, Buffer>;

  constructor(
    private readonly activeKeyId: string,
    encodedKeys: string
  ) {
    this.keyring = decodeKeyring(activeKeyId, encodedKeys);
  }

  encrypt(plaintext: string, context: string): Buffer {
    const key = this.keyring.get(this.activeKeyId);
    if (!key) {
      throw new Error("Active secret-box key is unavailable");
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(context));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const envelope: EncryptedEnvelope = {
      v: SECRET_FORMAT_VERSION,
      k: this.activeKeyId,
      i: iv.toString("base64"),
      t: cipher.getAuthTag().toString("base64"),
      d: ciphertext.toString("base64")
    };
    return Buffer.from(JSON.stringify(envelope), "utf8");
  }

  decrypt(payload: Buffer, context: string): string {
    const envelope = JSON.parse(payload.toString("utf8")) as EncryptedEnvelope;
    if (envelope.v !== SECRET_FORMAT_VERSION) {
      throw new Error("Unsupported secret-box envelope version");
    }
    const key = this.keyring.get(envelope.k);
    if (!key) {
      throw new Error(`Secret-box key ${envelope.k} is unavailable`);
    }
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.i, "base64"));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(Buffer.from(envelope.t, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.d, "base64")),
      decipher.final()
    ]).toString("utf8");
  }
}

export function maskSecret(secret: string): string {
  const suffix = secret.slice(-4);
  return `••••${suffix}`;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function safeTokenEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number(part));
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return octets;
}

function isBlockedIpv4(octets: number[]): boolean {
  const [a, b, c] = octets as [number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function expandIpv6(address: string): number[] | null {
  let input = address.replace(/^\[|\]$/g, "").toLowerCase();
  if (input.includes(".")) {
    // Embedded IPv4 tail such as ::ffff:127.0.0.1, convert it to two hex groups.
    const lastColon = input.lastIndexOf(":");
    const ipv4 = parseIpv4(input.slice(lastColon + 1));
    if (!ipv4) return null;
    const high = ((ipv4[0]! << 8) | ipv4[1]!).toString(16);
    const low = ((ipv4[2]! << 8) | ipv4[3]!).toString(16);
    input = `${input.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = input.split("::");
  if (halves.length > 2) return null;
  const parse = (value: string | undefined) =>
    value ? value.split(":").map((group) => parseInt(group, 16)) : [];
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  if ([...head, ...tail].some((group) => !Number.isInteger(group) || group < 0 || group > 0xffff))
    return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - tail.length;
  if (missing < 0) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function isBlockedIpv6(groups: number[]): boolean {
  const [first, second] = groups as [number, number];
  if (groups.every((group) => group === 0)) return true; // ::
  if (groups.slice(0, 7).every((group) => group === 0) && groups[7] === 1) return true; // ::1
  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96) addresses.
  if (groups.slice(0, 5).every((group) => group === 0) && (groups[5] === 0xffff || groups[5] === 0))
    return true;
  if ((first & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // link local fe80::/10
  if ((first & 0xffc0) === 0xfec0) return true; // site local (deprecated)
  if ((first & 0xff00) === 0xff00) return true; // multicast ff00::/8
  if (first === 0x2001 && second === 0x0db8) return true; // documentation 2001:db8::/32
  if (first === 0x0064 && second === 0xff9b && groups.slice(2, 6).every((group) => group === 0))
    return true; // NAT64 64:ff9b::/96
  return false;
}

function isBlockedAddress(address: string): boolean {
  const raw = address.replace(/^\[|\]$/g, "");
  const version = isIP(raw);
  if (version === 4) {
    const octets = parseIpv4(raw);
    return octets ? isBlockedIpv4(octets) : true;
  }
  if (version === 6) {
    const groups = expandIpv6(raw);
    return groups ? isBlockedIpv6(groups) : true;
  }
  return true;
}

function normalizedHostname(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
}

const privateHostnames = ["localhost", "127.0.0.1", "::1"];

// Structural check without DNS. Used before every provider request to reject
// downgraded, credentialed or literal private addresses (redirects are refused
// separately by caller). assertSafeModelUrl adds DNS resolution on profile save.
export function assertSafeModelUrlShape(rawUrl: string, allowPrivate = false): URL {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("模型地址必须使用 HTTPS");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("模型地址不能包含凭据、查询参数或片段");
  }
  const host = normalizedHostname(url);
  if (allowPrivate && privateHostnames.includes(host)) {
    return url;
  }
  if (url.protocol !== "https:") {
    throw new Error("非本地模型地址必须使用 HTTPS");
  }
  if (privateHostnames.includes(host) || host.endsWith(".localhost")) {
    throw new Error("模型地址不能指向私有或保留网络");
  }
  if (isIP(host) && isBlockedAddress(host)) {
    throw new Error("模型地址不能指向私有或保留网络");
  }
  return url;
}

export async function assertSafeModelUrl(rawUrl: string, allowPrivate = false): Promise<URL> {
  const url = assertSafeModelUrlShape(rawUrl, allowPrivate);
  const host = normalizedHostname(url);
  if (allowPrivate && privateHostnames.includes(host)) return url;
  const addresses = isIP(host)
    ? [host]
    : (await lookup(host, { all: true })).map((entry) => entry.address);
  if (!addresses.length || addresses.some((address) => isBlockedAddress(address))) {
    throw new Error("模型地址不能指向私有或保留网络");
  }
  return url;
}
