// 自己选的背景图：只存在本机，不进备份（可能是一张私人的照片，导出的备份文件里带着它不合适）。
// 图在页面上已经缩小、压过（见 web/src/wallpaper.ts），这里只管存、读、校验。
import { z } from "zod";
import { AppError } from "./errors";
import type { Store } from "./store";
import type { Wallpaper } from "../shared/schemas";

export const WALLPAPER_KEY = "wallpaper";
/** data 地址最长多少字符（base64 之后约 1.8 MB 的图） */
export const WALLPAPER_MAX_CHARS = 2_400_000;

const storedSchema = z.object({
  dataUrl: z.string().regex(/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/).max(WALLPAPER_MAX_CHARS),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  setAt: z.string(),
});

/** 存着的图；没存过、或者存坏了读不出来，都是 null */
export async function loadWallpaper(store: Store): Promise<Wallpaper | null> {
  const raw = await store.kv.get(WALLPAPER_KEY);
  if (!raw || typeof raw !== "object") return null;
  const parsed = storedSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** 换一张（传 null 是删掉）。图太大或者格式不对时抛出给用户看的一句话 */
export async function saveWallpaper(store: Store, image: Wallpaper | null): Promise<Wallpaper | null> {
  if (image === null) {
    await store.kv.delete(WALLPAPER_KEY);
    return null;
  }
  const result = storedSchema.safeParse(image);
  if (!result.success) {
    const tooBig = typeof image?.dataUrl === "string" && image.dataUrl.length > WALLPAPER_MAX_CHARS;
    throw new AppError(tooBig ? "这张图太大了，换一张小一点的" : "背景图的格式不对");
  }
  await store.kv.set(WALLPAPER_KEY, result.data);
  return result.data;
}
