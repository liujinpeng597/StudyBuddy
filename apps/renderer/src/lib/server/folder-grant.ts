import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { jsonError } from "./http";
const grant = z.object({
  root: z.string().min(1),
  expires: z.number().int(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
});
export function verifyFolder(body: unknown, userId: string, key: string) {
  const selection = grant.safeParse(body);
  if (!selection.success) return jsonError("请选择知识文件夹", 400);
  const { root, expires, signature } = selection.data;
  const expected = createHmac("sha256", Buffer.from(key, "hex"))
    .update(JSON.stringify([userId, root, expires]))
    .digest();
  if (expires < Date.now() || !timingSafeEqual(expected, Buffer.from(signature, "hex")))
    return jsonError("请重新选择知识文件夹", 403);
  return root;
}
