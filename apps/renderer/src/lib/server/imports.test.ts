import { describe, expect, test } from "vitest";
import { readUploadForm, uploadMimeType } from "./imports";

function uploadRequest(text: string, name = "note.md", type = "text/markdown") {
  const form = new FormData();
  form.append("file", new File([text], name, { type }));
  return new Request("http://localhost/upload", { method: "POST", body: form });
}

describe("upload input handling", () => {
  test("rejects multipart bodies above the byte limit", async () => {
    const request = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=test" },
      body: "x".repeat(2000),
    });
    await expect(readUploadForm(request, 100)).rejects.toThrow("上传内容过大");
  });

  test("rejects oversized streams without a content-length header", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(80));
        controller.enqueue(new Uint8Array(80));
        controller.close();
      },
    });
    const request = new Request("http://localhost/upload", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=test" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    await expect(readUploadForm(request, 100)).rejects.toThrow("上传内容过大");
  });

  test("parses a normal multipart upload", async () => {
    const form = await readUploadForm(uploadRequest("hello"), 1024 * 1024);
    const file = form.get("file");
    expect(file).toBeInstanceOf(File);
    expect((file as File).name).toBe("note.md");
    expect((file as File).type).toBe("text/markdown");
  });

  test("derives safe MIME types from file bytes", () => {
    expect(uploadMimeType("markdown", Buffer.from("<script>alert(1)</script>"))).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(
      uploadMimeType("image", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
    ).toBe("image/png");
    expect(uploadMimeType("image", Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(
      uploadMimeType("image", Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")])),
    ).toBe("image/webp");
    expect(() => uploadMimeType("image", Buffer.from("<html>"))).toThrow(
      "图片内容与格式不匹配",
    );
  });
});
