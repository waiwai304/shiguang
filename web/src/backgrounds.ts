// 应用里自带的背景图（scripts/make-backgrounds.mjs 画出来的）。名字要和 shared/themes.ts 里的 BACKGROUND_OPTIONS 对得上，
// 样式里（index.css 的 data-bg 那几条）也是这 8 张。
import warm from "./assets/backgrounds/warm.webp";
import mint from "./assets/backgrounds/mint.webp";
import sky from "./assets/backgrounds/sky.webp";
import sakura from "./assets/backgrounds/sakura.webp";
import lavender from "./assets/backgrounds/lavender.webp";
import ocean from "./assets/backgrounds/ocean.webp";
import leaf from "./assets/backgrounds/leaf.webp";
import night from "./assets/backgrounds/night.webp";
import type { BuiltinBackground } from "../../shared/themes";

export const BACKGROUND_URLS: Record<BuiltinBackground, string> = { warm, mint, sky, sakura, lavender, ocean, leaf, night };
