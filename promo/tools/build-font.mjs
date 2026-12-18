// 推广页的标题字体：把思源宋体（Source Han Serif）Heavy 裁成只含用到的字，存成 woff2，跟着网页一起分发，访客不用联网取字体。
// 一共两份，都在 promo/assets/fonts/ 下：
//   shiguang-serif.woff2            推广页的标题用。哪些字要宋体不靠看标签猜：用 Chrome 打开推广页，逐个文字节点看它算出来的字体。
//                                   页面实际加载的是 face.css，里面把这份字体以 data 地址内嵌（直接双击 index.html 时，
//                                   浏览器出于同源限制不放行单独的字体文件）。
//   shiguang-serif-posters.woff2    推广图（scripts/promo-posters.mjs）里的宋体标题用。图里的字都写在那份脚本的源码里，
//                                   所以把源码里所有非 ASCII 的字加上数字和字母都收进来，宁多勿少。
// 许可是 SIL OFL 1.1，两个前提这里都照做：
//   1. 许可为这份字体保留了“Source”这个名字，改动过的版本不能再用它，所以先改名；
//   2. 版权和许可那几条登记原样保留，许可全文放在同目录的 OFL.txt 里，分发时带上。
// 裁完会回头核对要用的字是不是都在，少了就报错退出。有的“思源宋体”其实是被人裁过的版本，连全角逗号、句号都没有，
// 缺的字会悄悄换成别的字体，在装了完整字体的机器上看不出来。
// 源文件要自己拿：https://github.com/adobe-fonts/source-han-serif 的 release 分支，SubsetOTF/CN/SourceHanSerifCN-Heavy.otf
// 前置：subset-font 不在项目的依赖里（只有改标题时才用得到）。先在项目根目录运行
//   npm install --no-save subset-font
// 再运行：node promo/tools/build-font.mjs <SourceHanSerifCN-Heavy.otf>
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright-core";

// subset-font 是 CommonJS 的包，直接把函数挂在 module.exports 上
const loaded = createRequire(import.meta.url)("subset-font");
const subsetFont = typeof loaded === "function" ? loaded : loaded.subsetFont;

const source = process.argv[2];
if (!source) {
  console.error("用法：node promo/tools/build-font.mjs <SourceHanSerifCN-Heavy.otf>");
  process.exit(1);
}
const promo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const folder = path.join(promo, "assets", "fonts");
const FAMILY = "Shiguang Serif SC";

// ───────────── 收集要用宋体的字 ─────────────

/** 页面里算出来用宋体的文字节点，逐字收进来 */
const pageText = async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(pathToFileURL(path.join(promo, "index.html")).href, { waitUntil: "load" });
    // 这里的 await 不能省：不等它算完就走到 finally 把浏览器关了
    return await page.evaluate((family) => {
      const found = new Set();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        // 节点自己的字体是宋体才算；宋体标题里夹着的标签、按钮用的是别的字体，不算
        if (!node.parentElement || !getComputedStyle(node.parentElement).fontFamily.includes(family)) continue;
        for (const char of node.data) if (char.trim()) found.add(char);
      }
      // “过一天”里那块时钟，数字是脚本从每一步的 data-time 里换进去的，页面刚打开时只看得到第一块
      for (const node of document.querySelectorAll("[data-time]")) for (const char of node.dataset.time) if (char.trim()) found.add(char);
      return [...found].join("");
    }, FAMILY);
  } finally {
    await browser.close();
  }
};

// 数字和字母一律留着：图上有“1.4.1”这样的标题
const posterSource = readFileSync(path.join(promo, "..", "scripts", "promo-posters.mjs"), "utf8");
const posterText = [...new Set(`${posterSource}0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz`)].filter((char) => char.trim() && (char.codePointAt(0) > 0x7f || /[0-9a-z]/i.test(char))).join("");

// ───────────── 改名 ─────────────

const RENAMED = {
  1: FAMILY,
  3: `${FAMILY.replaceAll(" ", "")}-Heavy: subset of Source Han Serif CN Heavy, for the Shiguang promo page`,
  4: `${FAMILY} Heavy`,
  6: `${FAMILY.replaceAll(" ", "")}-Heavy`,
  16: FAMILY,
};
/** 版权（0）、厂商（8）、许可（13、14）和字体自己的名称（16、17）留着；其余只保留裁剪器默认留下的那几条 */
const KEEP = [0, 8, 13, 14, 16, 17];

/** 新的 name 表接在文件末尾，再改表目录里这一项的位置、长度和校验和。head 里的整体校验值不用管，裁剪时会重新算 */
function rename(buffer) {
  let entry = -1;
  const tables = buffer.readUInt16BE(4);
  for (let i = 0; i < tables; i += 1) {
    const at = 12 + i * 16;
    if (buffer.toString("latin1", at, at + 4) === "name") entry = at;
  }
  if (entry < 0) throw new Error("这个字体里没有 name 表");
  const offset = buffer.readUInt32BE(entry + 8);
  if (buffer.readUInt16BE(offset) !== 0) throw new Error("name 表的格式不是 0，这个工具没处理");
  const count = buffer.readUInt16BE(offset + 2);
  const strings = buffer.readUInt16BE(offset + 4);
  const heads = [];
  const values = [];
  let pool = 0;
  for (let i = 0; i < count; i += 1) {
    const record = offset + 6 + i * 12;
    const platform = buffer.readUInt16BE(record);
    const nameId = buffer.readUInt16BE(record + 6);
    const start = strings + buffer.readUInt16BE(record + 10);
    const original = buffer.subarray(start, start + buffer.readUInt16BE(record + 8));
    const value = RENAMED[nameId] ? (platform === 0 || platform === 3 ? Buffer.from(RENAMED[nameId], "utf16le").swap16() : Buffer.from(RENAMED[nameId], "latin1")) : original;
    heads.push(buffer.subarray(record, record + 8));
    values.push({ value, at: pool });
    pool += value.length;
  }
  const table = Buffer.alloc(6 + count * 12 + pool);
  table.writeUInt16BE(0, 0);
  table.writeUInt16BE(count, 2);
  table.writeUInt16BE(6 + count * 12, 4);
  heads.forEach((head, i) => {
    head.copy(table, 6 + i * 12);
    table.writeUInt16BE(values[i].value.length, 6 + i * 12 + 8);
    table.writeUInt16BE(values[i].at, 6 + i * 12 + 10);
  });
  values.forEach(({ value, at }) => value.copy(table, 6 + count * 12 + at));
  const padded = Buffer.alloc(Math.ceil(table.length / 4) * 4);
  table.copy(padded);
  const at = Math.ceil(buffer.length / 4) * 4;
  const out = Buffer.alloc(at + padded.length);
  buffer.copy(out);
  padded.copy(out, at);
  out.writeUInt32BE(at, entry + 8);
  out.writeUInt32BE(table.length, entry + 12);
  let checksum = 0;
  for (let i = 0; i < padded.length; i += 4) checksum = (checksum + padded.readUInt32BE(i)) >>> 0;
  out.writeUInt32BE(checksum, entry + 4);
  return out;
}

// ───────────── 核对：某个码位在字体里有没有字形 ─────────────

const tableOf = (sfnt, tag) => {
  for (let i = 0; i < sfnt.readUInt16BE(4); i += 1) {
    const at = 12 + i * 16;
    if (sfnt.toString("latin1", at, at + 4) === tag) return sfnt.readUInt32BE(at + 8);
  }
  return -1;
};

/** 字形号，0 就是没有。字符表的 format 4 按 delta 和 rangeOffset 算，format 12 按分组查 */
function glyph(sfnt, code) {
  const cmap = tableOf(sfnt, "cmap");
  for (let i = 0; i < sfnt.readUInt16BE(cmap + 2); i += 1) {
    const at = cmap + sfnt.readUInt32BE(cmap + 8 + i * 8);
    const format = sfnt.readUInt16BE(at);
    if (format === 4) {
      const segments = sfnt.readUInt16BE(at + 6) / 2;
      const ends = at + 14;
      const starts = ends + segments * 2 + 2;
      const deltas = starts + segments * 2;
      const ranges = deltas + segments * 2;
      for (let s = 0; s < segments; s += 1) {
        const first = sfnt.readUInt16BE(starts + s * 2);
        const last = sfnt.readUInt16BE(ends + s * 2);
        if (code < first || code > last) continue;
        const offset = sfnt.readUInt16BE(ranges + s * 2);
        if (offset === 0) return (code + sfnt.readInt16BE(deltas + s * 2)) & 0xffff;
        const id = sfnt.readUInt16BE(ranges + s * 2 + offset + (code - first) * 2);
        return id ? (id + sfnt.readInt16BE(deltas + s * 2)) & 0xffff : 0;
      }
    } else if (format === 12) {
      for (let g = 0, groups = sfnt.readUInt32BE(at + 12); g < groups; g += 1) {
        const from = sfnt.readUInt32BE(at + 16 + g * 12);
        const last = sfnt.readUInt32BE(at + 20 + g * 12);
        if (code >= from && code <= last) return sfnt.readUInt32BE(at + 24 + g * 12) + (code - from);
      }
    }
  }
  return 0;
}

// ───────────── 裁剪 ─────────────

const original = readFileSync(source);
let failed = false;

const build = async (label, text, file) => {
  const absent = [...new Set(text)].filter((char) => glyph(original, char.codePointAt(0)) === 0);
  if (absent.length) {
    console.error(`${label}：给的字体里就没有这些字：${absent.join("")}。换一份完整的思源宋体再来`);
    failed = true;
    return null;
  }
  const renamed = rename(original);
  const woff2 = await subsetFont(renamed, text, { targetFormat: "woff2", preserveNameIds: KEEP });
  // 同样的设置再裁一份不压缩的，回头数字形（不用再去解 woff2）
  const plain = Buffer.from(await subsetFont(renamed, text, { targetFormat: "sfnt", preserveNameIds: KEEP }));
  const missing = [...new Set(text)].filter((char) => glyph(plain, char.codePointAt(0)) === 0);
  if (missing.length) {
    console.error(`${label}：裁完发现缺字：${missing.join("")}`);
    failed = true;
    return null;
  }
  writeFileSync(path.join(folder, file), woff2);
  console.log(`${label}：${new Set(text).size} 个字，都核对过了 → ${file}（${(woff2.length / 1024).toFixed(0)} KB）`);
  return woff2;
};

const forPage = await build("推广页的标题", await pageText(), "shiguang-serif.woff2");
await build("推广图的标题", posterText, "shiguang-serif-posters.woff2");
if (forPage) {
  writeFileSync(
    path.join(folder, "face.css"),
    `/* 由 tools/build-font.mjs 生成，别手改。版权和许可见同目录的 OFL.txt。 */\n@font-face {\n  font-family: "${FAMILY}";\n  src: url("data:font/woff2;base64,${forPage.toString("base64")}") format("woff2");\n  font-weight: 900;\n  font-style: normal;\n  font-display: swap;\n}\n`,
  );
  console.log("已生成 face.css");
}
if (failed) process.exit(1);
