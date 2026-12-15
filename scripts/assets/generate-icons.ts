import { promises as fs } from "node:fs";
import path from "node:path";
import sharp from "sharp";

async function createTransparentSource(source: Buffer) {
  const cropped = await sharp(source)
    .extract({ left: 219, top: 228, width: 800, height: 800 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = cropped.info;
  const pixels = width * height;
  const background = new Uint8Array(pixels);
  const queue = new Int32Array(pixels);
  let head = 0;
  let tail = 0;

  const isBackground = (index: number) => {
    const offset = index * 3;
    return Math.max(
      cropped.data[offset]!,
      cropped.data[offset + 1]!,
      cropped.data[offset + 2]!
    ) < 52;
  };

  const enqueue = (index: number) => {
    if (background[index] || !isBackground(index)) return;
    background[index] = 1;
    queue[tail++] = index;
  };

  for (let x = 0; x < width; x += 1) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    enqueue(y * width);
    enqueue(y * width + width - 1);
  }

  while (head < tail) {
    const index = queue[head++]!;
    const x = index % width;
    const y = Math.floor(index / width);
    if (x > 0) enqueue(index - 1);
    if (x < width - 1) enqueue(index + 1);
    if (y > 0) enqueue(index - width);
    if (y < height - 1) enqueue(index + width);
  }

  let transparentMask = background;
  for (let pass = 0; pass < 12; pass += 1) {
    const next = Uint8Array.from(transparentMask);
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const index = y * width + x;
        if (transparentMask[index]) continue;
        if (
          transparentMask[index - width - 1] ||
          transparentMask[index - width] ||
          transparentMask[index - width + 1] ||
          transparentMask[index - 1] ||
          transparentMask[index + 1] ||
          transparentMask[index + width - 1] ||
          transparentMask[index + width] ||
          transparentMask[index + width + 1]
        ) {
          next[index] = 1;
        }
      }
    }
    transparentMask = next;
  }

  const alpha = Buffer.alloc(pixels);
  for (let index = 0; index < pixels; index += 1) {
    alpha[index] = transparentMask[index] ? 0 : 255;
  }
  let mask = Float32Array.from(alpha);
  for (let pass = 0; pass < 2; pass += 1) {
    const horizontal = new Float32Array(pixels);
    const vertical = new Float32Array(pixels);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        const left = mask[y * width + Math.max(0, x - 1)]!;
        const center = mask[index]!;
        const right = mask[y * width + Math.min(width - 1, x + 1)]!;
        horizontal[index] = left * 0.25 + center * 0.5 + right * 0.25;
      }
    }
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = y * width + x;
        const above = horizontal[Math.max(0, y - 1) * width + x]!;
        const center = horizontal[index]!;
        const below = horizontal[Math.min(height - 1, y + 1) * width + x]!;
        vertical[index] = above * 0.25 + center * 0.5 + below * 0.25;
      }
    }
    mask = vertical;
  }
  const rgba = Buffer.alloc(pixels * 4);
  for (let index = 0; index < pixels; index += 1) {
    const sourceOffset = index * 3;
    const targetOffset = index * 4;
    rgba[targetOffset] = cropped.data[sourceOffset]!;
    rgba[targetOffset + 1] = cropped.data[sourceOffset + 1]!;
    rgba[targetOffset + 2] = cropped.data[sourceOffset + 2]!;
    rgba[targetOffset + 3] = transparentMask[index]
      ? 0
      : Math.max(0, Math.min(255, Math.round(mask[index]!)));
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function main() {
  const root = path.join(import.meta.dirname, "..", "..", "apps", "renderer", "public", "icons");
  const source = await fs.readFile(path.join(root, "kvali-source.jpg"));
  const transparent = await createTransparentSource(source);
  await Promise.all(
    [32, 64, 192, 512].map((size) =>
      sharp(transparent)
        .resize(size, size, { fit: "cover" })
        .png({ compressionLevel: 9 })
        .toFile(path.join(root, `kvali-${size}.png`))
    )
  );
  console.log("icons generated");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
