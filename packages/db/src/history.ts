import type { PoolClient } from "pg";
import { openChannel } from "./core-channel.cjs";
import { digest } from "./local-vault";

const maxBytes = 5 * 1024 * 1024;
type Patch = { encoding: number; prefix: number; suffix: number; delta: Buffer };

async function native(mode: "M" | "D", a: Buffer, b: Buffer) {
  if (!process.env.KVALI_CORE_ID || Math.max(a.length, b.length) > maxBytes) return;
  let channel, timer;
  try {
    channel = openChannel("history");
    timer = setTimeout(channel.stop, 2000);
    channel.stdin.write(mode + " " + a.length + " " + b.length + "\n");
    channel.stdin.write(a);
    channel.stdin.write(b);
    const chunks: Buffer[] = [];
    let size = 0, expected = 0;
    for await (const chunk of channel.stdout) {
      chunks.push(chunk);
      size += chunk.length;
      if (mode === "D") {
        if (size > 30001) return;
        if (chunk.at(-1) === 10) return Buffer.concat(chunks).subarray(0, -1);
      } else {
        if (!expected && size >= 12) expected = 12 + Buffer.concat(chunks, 12).readUInt32LE(8);
        if (expected > a.length + 12 || (expected && size > expected)) return;
        if (size === expected) return Buffer.concat(chunks);
      }
    }
  } catch { return; }
  finally { clearTimeout(timer); channel?.stop(); }
}

// Independent decoder so stored versions remain readable even without the native core.
export function restorePatch(data: Buffer, {encoding, prefix, suffix, delta}: Patch): Buffer | null {
  if (prefix < 0 || suffix < 0 || prefix + suffix > data.length) return null;
  const parts = [data.subarray(0, prefix)];
  let pos = 0;
  if (encoding === 1) {
    if (delta.length < 4) return null;
    const count = delta.readUInt32LE();
    if (!count || count > 513) return null;
    pos = 4;
    let last = 0, total = prefix + suffix;
    for (let i = 0; i < count; ++i) {
      if (pos + 12 > delta.length) return null;
      const literal = delta.readUInt32LE(pos);
      const start = delta.readUInt32LE(pos + 4);
      const length = delta.readUInt32LE(pos + 8);
      pos += 12;
      total += literal + length;
      if (pos + literal > delta.length || start < last || !length ||
          prefix + start + length > data.length - suffix || total > maxBytes) return null;
      parts.push(delta.subarray(pos, pos + literal), data.subarray(prefix + start, prefix + start + length));
      pos += literal;
      last = start + length;
    }
    if (total + delta.length - pos > maxBytes) return null;
  } else if (encoding !== 0) return null;
  parts.push(delta.subarray(pos), data.subarray(data.length - suffix));
  return Buffer.concat(parts);
}

export async function reversePatch(a: Buffer, b: Buffer): Promise<Patch> {
  const raw = await native("M", a, b);
  if (raw) {
    const prefix = raw.readUInt32LE(), suffix = raw.readUInt32LE(4);
    const middle = a.length - prefix - suffix;
    if (middle >= 0 && prefix + suffix <= b.length &&
        a.subarray(0, prefix).equals(b.subarray(0, prefix)) &&
        a.subarray(a.length - suffix).equals(b.subarray(b.length - suffix))) {
      const delta = raw.subarray(12);
      if (delta.length && delta.length < middle) {
        const patch = { encoding: 1, prefix, suffix, delta };
        if (restorePatch(b, patch)?.equals(a)) return patch;
      }
      return { encoding: 0, prefix, suffix, delta: a.subarray(prefix, a.length - suffix) };
    }
  }
  return { encoding: 0, prefix: 0, suffix: 0, delta: a };
}

// Reverse patches are applied newest first. Pruning a tail never breaks newer versions.
export async function archiveNote(client: PoolClient, user: string, id: string,
  old: string, content: string, external = false) {
  if (old === content) return;
  const a = Buffer.from(old), b = Buffer.from(content);
  const {encoding, prefix, suffix, delta} = await reversePatch(a, b);
  await client.query(
    "INSERT INTO vault_note_history(user_id,note_id,external,digest,prefix,suffix,delta,encoding) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
    [user,id,external,digest(a),prefix,suffix,delta,encoding]);
  await client.query(
    'DELETE FROM vault_note_history WHERE seq IN (SELECT seq FROM (' +
    'SELECT seq,row_number() OVER w AS pos,sum(octet_length(delta)) OVER w AS bytes ' +
    'FROM vault_note_history WHERE user_id=$1 AND note_id=$2 WINDOW w AS (ORDER BY seq DESC)' +
    ') h WHERE pos>100 OR bytes>16777216)', [user,id]);
}

export async function noteHistory(client: PoolClient, user: string, id: string, version: string | null) {
  if (!version) {
    const { rows } = await client.query(
      "SELECT seq::text AS version,saved_at,external FROM vault_note_history WHERE user_id=$1 AND note_id=$2 ORDER BY seq DESC",
      [user,id]);
    return { versions: rows };
  }
  if (!/^[1-9]\d{0,17}$/.test(version)) return null;
  const { rows: [note] } = await client.query(
    "SELECT content,checksum FROM vault_notes WHERE user_id=$1 AND id=$2 FOR SHARE", [user,id]);
  if (!note) return null;
  const { rows } = await client.query(
    // The nearest full image at or after the target is independent of newer patches.
    `SELECT seq,encoding,prefix,suffix,delta,digest FROM vault_note_history
      WHERE user_id=$1 AND note_id=$2 AND seq >= $3
        AND seq <= COALESCE((
          SELECT min(seq) FROM vault_note_history
          WHERE user_id=$1 AND note_id=$2 AND seq >= $3
            AND encoding=0 AND prefix=0 AND suffix=0
        ), 9223372036854775807)
      ORDER BY seq DESC`,
    [user,id,version]);
  if (String(rows.at(-1)?.seq) !== version) return null;
  const current = Buffer.from(note.content);
  let data: Buffer = current;
  for (const row of rows) {
    const previous = restorePatch(data, row as Patch);
    if (!previous || digest(previous) !== row.digest) return null;
    data = previous;
  }
  return { content: data.toString(), checksum: note.checksum, ops: (await native("D", current, data))?.toString() ?? "" };
}
