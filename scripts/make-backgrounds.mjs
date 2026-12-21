// 画应用里自带的背景图（主题 → 背景）：柔和的渐变、光斑和一点纸纹，共 8 张（7 张浅色的、1 张夜空）。
// 没有绘图模型，这些是用 SVG 描述、由本机 Chrome 渲染出来的；每一张都能照着脚本重新画出来，每次一样。
// 改了这里或者 shared/themes.ts 里的背景名单，跑一次：npm run backgrounds。产物：web/src/assets/backgrounds/<名字>.webp
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(root, "web", "src", "assets", "backgrounds");
/** 两倍屏上一屏的大小（外壳 390×844）。再大的屏按比例放大，图本来就是柔的，不显糊 */
const W = 780;
const H = 1688;

/** 固定种子的随机数：每张图里的小东西（花瓣、星星）撒在哪，每次都一样 */
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** 一团柔柔的光：模糊过的圆 */
const glows = (blur, list) => `<g filter="url(#b${blur})">${list.map(([cx, cy, r, fill, opacity]) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" opacity="${opacity}"/>`).join("")}</g>`;

/** 一层斜过来的光带（fromSide：从哪边照过来） */
const rays = (opacity, fromRight = true) => {
  const x = fromRight ? 520 : 260;
  return `<g filter="url(#b40)" opacity="${opacity}" transform="translate(${x} 0) rotate(${fromRight ? 32 : -32})">
${[0, 150, 320, 520].map((offset, index) => `<rect x="${offset}" y="-500" width="${[90, 60, 120, 50][index]}" height="2800" fill="url(#ray)"/>`).join("\n")}
</g>`;
};

const defs = `
<defs>
${[2, 10, 26, 40, 60, 90].map((blur) => `<filter id="b${blur}" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="${blur}"/></filter>`).join("\n")}
<linearGradient id="ray" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffffff" stop-opacity="0"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.9"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></linearGradient>
<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="11" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
</defs>`;

/** 一张图：底色 + 柔光 + 小装饰 + 纸纹 */
const sheet = (base, art, { grain = 0.07, blend = "multiply" } = {}) => `<!doctype html><html><head><meta charset="utf-8"><style>
* { margin: 0; box-sizing: border-box; }
html, body { width: ${W}px; height: ${H}px; overflow: hidden; }
.bg { position: relative; width: ${W}px; height: ${H}px; overflow: hidden; background: ${base}; }
svg { position: absolute; inset: 0; display: block; }
</style></head><body><div class="bg"><svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${defs}${art}</svg><svg width="${W}" height="${H}"><rect width="${W}" height="${H}" filter="url(#grain)" opacity="${grain}" style="mix-blend-mode:${blend}"/></svg></div></body></html>`;

/** 撒一把小东西（花瓣、叶子、星星）：返回 SVG 片段 */
const scatter = (seed, count, make, where) => {
  const random = rng(seed);
  return Array.from({ length: count }, () => {
    const [x, y] = where(random);
    return make(x, y, random);
  }).join("");
};

const petal = (x, y, random) => `<ellipse cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" rx="${(18 + random() * 12).toFixed(0)}" ry="${(11 + random() * 7).toFixed(0)}" fill="${random() > 0.5 ? "#f5a8c0" : "#f9bfd0"}" opacity="${(0.45 + random() * 0.35).toFixed(2)}" transform="rotate(${(random() * 180).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)})"/>`;
const star = (x, y, random) => `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(0.9 + random() * 1.7).toFixed(1)}" fill="#ffffff" opacity="${(0.3 + random() * 0.6).toFixed(2)}"/>`;
const bubble = (x, y, random) => `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(8 + random() * 22).toFixed(0)}" fill="#ffffff" opacity="${(0.35 + random() * 0.4).toFixed(2)}"/>`;
const leaf = (x, y, random) => `<ellipse cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" rx="${(54 + random() * 40).toFixed(0)}" ry="${(20 + random() * 12).toFixed(0)}" fill="${random() > 0.5 ? "#b4d79c" : "#a3cc89"}" opacity="${(0.4 + random() * 0.3).toFixed(2)}" transform="rotate(${(-60 + random() * 120).toFixed(0)} ${x.toFixed(0)} ${y.toFixed(0)})"/>`;

/** 随手撒在哪都行（中间留白多一点，那一段要放字） */
const anywhere = (random) => [random() * W, random() * H];
/** 只撒在两边和上下：中间那一竖条留给内容 */
const around = (random) => {
  const side = random();
  const x = side < 0.5 ? 20 + random() * 170 : W - 20 - random() * 170;
  const y = 80 + random() * (H - 160);
  return [x, y];
};

const BACKGROUNDS = {
  warm: {
    base: "linear-gradient(180deg,#fdf4e9 0%,#fbe7d6 46%,#f6dac5 100%)",
    art: `
${glows(90, [[650, 260, 270, "#f8c59d", 0.8], [90, 720, 230, "#fbd6b3", 0.6], [600, 1180, 320, "#f2b387", 0.55], [210, 1480, 270, "#fbdfc0", 0.8], [390, 900, 400, "#fff6ea", 0.6]])}
${rays(0.3, true)}`,
  },
  mint: {
    base: "linear-gradient(180deg,#eaf8f1 0%,#d9f1e6 58%,#cfeee0 100%)",
    art: `
${glows(90, [[640, 300, 250, "#b2e5cd", 0.85], [120, 830, 260, "#a6dec7", 0.6], [560, 1340, 330, "#bbe9d6", 0.75], [380, 960, 400, "#f3fbf7", 0.65]])}
<g filter="url(#b2)">${scatter(21, 16, bubble, around)}</g>`,
  },
  sky: {
    base: "linear-gradient(180deg,#cde4fb 0%,#e0eefc 40%,#f1f8ff 74%,#fbfdff 100%)",
    art: `
${glows(40, [[640, 250, 230, "#ffffff", 0.9]])}
<g filter="url(#b26)" fill="#ffffff">
<g opacity="0.9"><ellipse cx="200" cy="990" rx="200" ry="70"/><ellipse cx="300" cy="950" rx="150" ry="62"/><ellipse cx="110" cy="1010" rx="120" ry="52"/></g>
<g opacity="0.8"><ellipse cx="600" cy="1430" rx="230" ry="82"/><ellipse cx="710" cy="1390" rx="150" ry="60"/><ellipse cx="490" cy="1450" rx="140" ry="56"/></g>
<g opacity="0.5"><ellipse cx="120" cy="380" rx="150" ry="46"/><ellipse cx="210" cy="360" rx="100" ry="36"/></g>
</g>`,
  },
  sakura: {
    base: "linear-gradient(180deg,#fdeff3 0%,#fbe4eb 55%,#f8dbe5 100%)",
    art: `
${glows(90, [[620, 320, 240, "#f8c6d5", 0.75], [140, 900, 250, "#f6b9cc", 0.6], [600, 1300, 300, "#f9cfdc", 0.8], [380, 960, 380, "#fff5f8", 0.6]])}
<g filter="url(#b2)">${scatter(33, 26, petal, around)}</g>`,
  },
  lavender: {
    base: "linear-gradient(180deg,#f0ecfc 0%,#e6e0f9 55%,#ded5f5 100%)",
    art: `
${glows(90, [[640, 280, 260, "#cbb9f8", 0.8], [130, 790, 260, "#c5b1f5", 0.6], [580, 1320, 310, "#d2c2f9", 0.8], [390, 950, 390, "#f7f3fe", 0.6]])}
<g filter="url(#b2)">${scatter(45, 18, star, around)}</g>`,
  },
  ocean: {
    base: "linear-gradient(180deg,#ddf2f6 0%,#cfebf0 44%,#e8f5f1 80%,#f5eddd 100%)",
    art: `
${glows(90, [[600, 900, 290, "#a6dee8", 0.6], [150, 600, 240, "#b8e5ed", 0.55], [390, 420, 380, "#f4fbfc", 0.6]])}
<g filter="url(#b10)" fill="none" stroke="#ffffff" stroke-linecap="round" opacity="0.75">
<path d="M-40 1130 Q 130 1090 280 1130 T 600 1130 T 840 1120" stroke-width="16"/>
<path d="M-40 1290 Q 150 1250 310 1290 T 620 1285 T 840 1275" stroke-width="20"/>
<path d="M-40 1450 Q 140 1416 300 1450 T 610 1446 T 840 1436" stroke-width="24"/>
</g>`,
  },
  leaf: {
    base: "linear-gradient(180deg,#f1f6e9 0%,#e7f0db 55%,#dfeccf 100%)",
    art: `
${rays(0.38, true)}
${glows(90, [[640, 300, 240, "#c8e1b2", 0.7], [120, 820, 250, "#bcdca4", 0.55], [600, 1330, 300, "#cbe4b6", 0.7], [390, 950, 390, "#f8fbf3", 0.65]])}
<g filter="url(#b10)">${scatter(57, 14, leaf, around)}</g>`,
  },
  night: {
    base: "linear-gradient(180deg,#101128 0%,#181a36 46%,#241f45 100%)",
    grain: 0.1,
    blend: "soft-light",
    art: `
${glows(90, [[600, 350, 290, "#3b3f7d", 0.6], [160, 900, 310, "#4a3a7c", 0.5], [520, 1350, 330, "#35386f", 0.55]])}
${glows(60, [[630, 300, 150, "#fff0c8", 0.4]])}
<circle cx="630" cy="300" r="58" fill="#fff3d2" filter="url(#b2)"/>
<g>${scatter(69, 90, star, anywhere)}${scatter(70, 6, star, around)}</g>`,
  },
};

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const converter = await browser.newPage();
let total = 0;
for (const [name, spec] of Object.entries(BACKGROUNDS)) {
  await page.setContent(sheet(spec.base, spec.art, { grain: spec.grain ?? 0.07, blend: spec.blend ?? "multiply" }), { waitUntil: "load" });
  await page.waitForTimeout(250);
  const png = await page.screenshot({ type: "png" });
  const webp = await converter.evaluate(async (source) => {
    const image = new Image();
    image.src = source;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    canvas.getContext("2d").drawImage(image, 0, 0);
    return canvas.toDataURL("image/webp", 0.82).split(",")[1];
  }, `data:image/png;base64,${png.toString("base64")}`);
  const bytes = Buffer.from(webp, "base64");
  await writeFile(path.join(OUT, `${name}.webp`), bytes);
  total += bytes.length;
  console.log(`${name}.webp  ${(bytes.length / 1024).toFixed(0)} KB`);
}
await browser.close();
console.log(`一共 ${Object.keys(BACKGROUNDS).length} 张，${(total / 1024).toFixed(0)} KB，在 web/src/assets/backgrounds/`);
