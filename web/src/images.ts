// 送给模型的图片：先在本地压成 JPEG，再转成 base64。图片不经过任何服务器，只发给模型接口。
import type { SourceImage } from "../../core/vision";

/** 把截图缩到长边 1280、转成 JPEG：体积小很多，识别效果不受影响 */
export async function compressImage(file: Blob, maxSide = 1280, quality = 0.86): Promise<Blob> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return file;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob ?? file), "image/jpeg", quality));
}

export async function toSourceImage(blob: Blob): Promise<SourceImage> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  // fromCharCode 一次只吃得下几万个参数，分段拼
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { mime: blob.type || "image/jpeg", base64: btoa(binary) };
}
