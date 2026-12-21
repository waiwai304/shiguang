// 自己选的背景图：在手机上缩小、压过，再交给数据层存进本机的数据库。图不经过任何服务器。
import { WALLPAPER_MAX_CHARS } from "../../core/wallpaper";
import type { Wallpaper } from "../../shared/schemas";

type Size = readonly [maxSide: number, quality: number];

/** 先按第一组压；还太大就再小一点、再狠一点 */
const ATTEMPTS: readonly Size[] = [
  [1920, 0.82],
  [1600, 0.74],
  [1280, 0.64],
];

function encode(bitmap: ImageBitmap, maxSide: number, quality: number): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new Error("这台设备处理不了图片"));
  // 透明的地方垫白：JPEG 没有透明通道
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("这张图压不出来，换一张试试"));
        return;
      }
      // 不支持 WebP 的浏览器会悄悄退回 PNG，那就改用 JPEG
      if (blob.type !== "image/webp") {
        canvas.toBlob((fallback) => (fallback ? resolve({ blob: fallback, width, height }) : reject(new Error("这张图压不出来，换一张试试"))), "image/jpeg", Math.min(0.92, quality + 0.06));
        return;
      }
      resolve({ blob, width, height });
    }, "image/webp", quality);
  });
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("这张图读不出来，换一张试试"));
    reader.readAsDataURL(blob);
  });
}

/** 长边缩到 1920 以内、转成 WebP（外壳最宽 460，三倍屏上也够清楚）。缩了三轮还太大就放弃 */
export async function shrinkWallpaper(file: Blob): Promise<Wallpaper> {
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) throw new Error("这张图打不开，换一张试试（JPG、PNG、WebP 都可以）");
  try {
    for (const [maxSide, quality] of ATTEMPTS) {
      const { blob, width, height } = await encode(bitmap, maxSide, quality);
      const dataUrl = await blobToDataUrl(blob);
      if (dataUrl.length <= WALLPAPER_MAX_CHARS) return { dataUrl, width, height, setAt: new Date().toISOString() };
    }
    throw new Error("这张图太大了，换一张小一点的");
  } finally {
    bitmap.close();
  }
}

/** 存着的 data 地址变回二进制，页面好用一个本地的地址去加载它（比把一长串 base64 写进样式省得多） */
export function dataUrlToBlob(dataUrl: string): Blob {
  const [head, body = ""] = dataUrl.split(",");
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: /^data:([^;]+);/.exec(head)?.[1] || "image/webp" });
}
