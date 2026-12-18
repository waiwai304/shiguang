// 生成应用图标：把 assets/icon.png 画成安卓各分辨率的桌面图标和网页图标。
// 换图标时替换 assets/icon.png，再跑一次：npm run icons（需要本机装有 Chrome）
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const res = path.join(root, "android", "app", "src", "main", "res");
const source = path.join(root, "assets", "icon.png");
const dataUrl = `data:image/png;base64,${(await readFile(source)).toString("base64")}`;

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

/** 图形的最长边占图标可见区域的比例 */
const MARK = 0.74;
// 与 Android 自适应图标的 ic_launcher_background 保持一致。
const PAPER = "#fffbf5";

/** 先把插画在源图里的实际范围量出来：四周是透明留白，缩放时要按可见部分算，不能按整张画布 */
async function measure(page) {
  await page.setViewportSize({ width: 512, height: 512 });
  await page.setContent(`<img id="art" src="${dataUrl}">`, { waitUntil: "load" });
  return page.evaluate(async () => {
    const img = document.getElementById("art");
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    let minX = canvas.width;
    let minY = canvas.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        if (data[(y * canvas.width + x) * 4 + 3] > 24) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return { naturalW: canvas.width, naturalH: canvas.height, x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  });
}

/** 一张图标的 HTML：插画按最长边占画布 fraction 的比例摆在正中，可选圆/圆角底 */
function page(bbox, size, fraction, { round = false, background = null } = {}) {
  const canvas = size;
  const k = (canvas * fraction) / Math.max(bbox.w, bbox.h);
  const width = bbox.naturalW * k;
  const left = canvas / 2 - (bbox.x + bbox.w / 2) * k;
  const top = canvas / 2 - (bbox.y + bbox.h / 2) * k;
  return `<!doctype html>
<style>
  html, body { margin: 0; width: ${canvas}px; height: ${canvas}px; background: transparent; }
  .frame { position: relative; width: 100%; height: 100%; overflow: hidden; ${round ? "border-radius: 50%;" : ""} ${background ? `background: ${background};` : ""} }
  img { position: absolute; display: block; width: ${width}px; height: auto; left: ${left}px; top: ${top}px; }
</style>
<div class="frame"><img src="${dataUrl}" alt=""></div>`;
}

const jobs = [];
for (const [density, scale] of Object.entries(DENSITIES)) {
  const dir = path.join(res, `mipmap-${density}`);
  // 自适应图标的前景：透明底，底色由 @color/ic_launcher_background（暖白色）提供。
  // 启动器只露出画布中间 72/108 的一块（各种形状的遮罩），所以按可见区域算比例，折算到画布是 MARK × 72/108。
  // 系统只保证中间直径 66/108 的安全区不被裁掉，别调大，否则圆形遮罩会切到图形
  jobs.push({ file: path.join(dir, "ic_launcher_foreground.png"), size: Math.round(108 * scale), fraction: (MARK * 72) / 108 });
  // 旧式图标（安卓 7 以下和个别启动器才用得到）：整张都露出来，所以要自己垫暖白底
  jobs.push({ file: path.join(dir, "ic_launcher.png"), size: Math.round(48 * scale), fraction: MARK, background: PAPER });
  jobs.push({ file: path.join(dir, "ic_launcher_round.png"), size: Math.round(48 * scale), fraction: MARK, round: true, background: PAPER });
}

// 网页和“添加到主屏幕”用的图标
const publicDir = path.join(root, "web", "public");
jobs.push({ file: path.join(publicDir, "icon-192.png"), size: 192, fraction: MARK, background: PAPER, round: false });
jobs.push({ file: path.join(publicDir, "icon-512.png"), size: 512, fraction: MARK, background: PAPER, round: false });
jobs.push({ file: path.join(publicDir, "apple-touch-icon.png"), size: 180, fraction: MARK, background: PAPER });

// 宣传页与分享海报共用同一张图，避免应用换图后还在展示旧标志。
jobs.push({ file: path.join(root, "promo", "images", "icon.png"), size: 512, fraction: MARK, background: PAPER });

// iOS：桌面图标必须是方的、不透明的一整张；启动图是居中的图形 + 暖白底
const iosAssets = path.join(root, "ios", "App", "App", "Assets.xcassets");
jobs.push({ file: path.join(iosAssets, "AppIcon.appiconset", "AppIcon-512@2x.png"), size: 1024, fraction: MARK, background: PAPER });
for (const name of ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"]) {
  jobs.push({ file: path.join(iosAssets, "Splash.imageset", name), size: 2732, fraction: 0.24, background: PAPER });
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page1 = await browser.newPage({ deviceScaleFactor: 1 });
  const bbox = await measure(page1);
  console.log(`插画范围 ${bbox.w}×${bbox.h}（源图 ${bbox.naturalW}×${bbox.naturalH}）`);
  for (const job of jobs) {
    await page1.setViewportSize({ width: job.size, height: job.size });
    await page1.setContent(page(bbox, job.size, job.fraction, job), { waitUntil: "load" });
    await mkdir(path.dirname(job.file), { recursive: true });
    await page1.screenshot({ path: job.file, type: "png", omitBackground: true });
    console.log(`${path.relative(root, job.file)}  ${job.size}×${job.size}`);
  }
} finally {
  await browser.close();
}

// 旧版标志图已经不用了，免得以后有人以为它还是图标源文件
await rm(path.join(root, "assets", "logo.svg"), { force: true });
console.log("图标已更新（源文件是 assets/icon.png）");
