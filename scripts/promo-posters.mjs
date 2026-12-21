// 给拾光做推广图：用本机的 Chrome 把设计好的版面渲染成高清图片，放到 promo/images/ 下。
// 视觉和推广页（promo/）是同一套：宋体标题、朱红的日头、纸和墨的配色；里面放的都是应用的真实界面
// （promo-shots.mjs 转好的 WebP，这里读成 data 地址嵌进版面，不依赖文件路径）。
// 前置：先 npm run build、npm run shots、npm run promo:shots。运行：npm run promo:posters
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP = path.join(ROOT, "promo", "images", "app");
const IMAGES = path.join(ROOT, "promo", "images");
const OUT = path.join(IMAGES, "posters");

// ───────────── 共用的样式 ─────────────

// 标题的字和推广页同源：promo/tools/build-font.mjs 从思源宋体里裁出来的那一份，这里读成 data 地址嵌进版面。
// 不用系统里装的字体：一来换台机器就不一样，二来有的“思源宋体”其实是裁过的版本，连句号都没有
const SERIF = `"Shiguang Serif SC", "Noto Serif SC", "Songti SC", "SimSun", serif`;
const FACE = `@font-face { font-family: "Shiguang Serif SC"; src: url("data:font/woff2;base64,${(await readFile(path.join(ROOT, "promo", "assets", "fonts", "shiguang-serif-posters.woff2"))).toString("base64")}") format("woff2"); font-weight: 900; font-style: normal; font-display: block; }`;
const SANS = `"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`;
/** 星星的位置和大小（横、纵的百分比，半径的像素） */
const STAR = [[12, 18, 2], [28, 42, 1.6], [44, 12, 1.4], [61, 31, 2.2], [73, 9, 1.5], [86, 26, 1.8], [93, 52, 1.4], [8, 63, 2], [37, 74, 1.5], [55, 58, 1.8], [69, 81, 1.4], [82, 68, 2], [19, 88, 1.4], [48, 92, 1.6], [96, 84, 1.4], [33, 24, 1.2], [78, 44, 1.3]];
const CSS = `
:root { --serif: ${SERIF}; --sans: ${SANS}; --ink: #1b1b1d; --ink-2: #5b5751; --ink-3: #8f8982; --accent: #c8553d; --accent-deep: #a8432e; --good: #4f7a49; }
* { box-sizing: border-box; }
body { position: relative; overflow: hidden; font-family: var(--sans); color: var(--ink); }
body.night { --ink: #f3eee8; --ink-2: #cfc8bf; --ink-3: #948e86; --accent-deep: #f39b82; }
h1, p, ul { margin: 0; }
.serif { font-family: var(--serif); font-weight: 900; }
.sky { position: absolute; inset: 0; }
.sun { position: absolute; width: var(--s, 620px); aspect-ratio: 1; border-radius: 50%; background: radial-gradient(circle, #ffe4c2 0%, #ffb47a 26%, #ff9c60 40%, rgb(255 170 115 / 0.5) 52%, rgb(255 170 115 / 0) 68%); }
.moon { background: radial-gradient(circle, #fff6e6 0%, #f3e7cf 37%, rgb(243 231 207 / 0.4) 48%, rgb(243 231 207 / 0) 62%); }
.stars { position: absolute; inset: 0; background-image: ${STAR.map(([x, y, r]) => `radial-gradient(${r}px ${r}px at ${x}% ${y}%, #fff7ea 60%, transparent 62%)`).join(", ")}; }
.phone { position: absolute; width: var(--pw, 300px); aspect-ratio: 390 / 844; padding: calc(var(--pw, 300px) * 0.027); border-radius: calc(var(--pw, 300px) * 0.168); background: linear-gradient(155deg, #34353b, #111114 55%, #2a2b30); box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16), inset 0 0 0 2.5px rgb(0 0 0 / 0.7), 0 70px 90px -44px rgb(80 30 20 / 0.6); }
.night .phone { box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.16), inset 0 0 0 2.5px rgb(0 0 0 / 0.7), 0 0 100px rgb(200 85 61 / 0.42), 0 70px 90px -44px rgb(0 0 0 / 0.8); }
.phone__screen { position: relative; width: 100%; height: 100%; border-radius: calc(var(--pw, 300px) * 0.142); overflow: hidden; background: #f6f6f7; }
.phone__screen img { display: block; width: 100%; height: 100%; object-fit: cover; }
.phone__screen::after { content: ""; position: absolute; inset: 0; border-radius: inherit; background: linear-gradient(118deg, rgb(255 255 255 / 0.24), rgb(255 255 255 / 0) 34%, rgb(255 255 255 / 0) 72%, rgb(255 255 255 / 0.1)); }
.crop { position: absolute; width: var(--w); container-type: inline-size; }
.crop__frame { position: relative; overflow: hidden; border-radius: 3.3cqw; aspect-ratio: calc((var(--r) - var(--l)) * 780) / calc((var(--b) - var(--t)) * 1688); box-shadow: 0 0 0 1px rgb(27 27 29 / 0.06), 0 50px 70px -30px rgb(80 30 20 / 0.5); background: #fff; }
.crop__frame > img { position: absolute; left: 0; top: 0; width: calc(100% * 100 / (var(--r) - var(--l))); max-width: none; translate: calc(-1% * var(--l)) calc(-1% * var(--t)); }
/* 小标签（提醒、打卡）的大小跟着整张版面的比例走，--k 在 body 上 */
.chip { position: absolute; display: flex; align-items: center; gap: calc(18px * var(--k, 1)); padding: calc(20px * var(--k, 1)) calc(30px * var(--k, 1)) calc(20px * var(--k, 1)) calc(20px * var(--k, 1)); border-radius: calc(32px * var(--k, 1)); background: rgb(255 255 255 / 0.94); box-shadow: 0 0 0 1px rgb(255 255 255 / 0.9), 0 36px 60px -28px rgb(80 40 30 / 0.5); color: #1b1b1d; }
.chip b { display: block; font-size: calc(30px * var(--k, 1)); line-height: 1.35; white-space: nowrap; }
.chip small { display: block; font-size: calc(24px * var(--k, 1)); line-height: 1.35; color: var(--ink-3); white-space: nowrap; }
.chip i { display: grid; place-items: center; flex: none; width: calc(68px * var(--k, 1)); height: calc(68px * var(--k, 1)); border-radius: calc(22px * var(--k, 1)); background: #f8e7e1; color: #a8432e; }
.chip i.good { background: #e4efe2; color: var(--good); }
.chip svg { width: calc(38px * var(--k, 1)); height: calc(38px * var(--k, 1)); }
.pill { display: inline-flex; align-items: center; padding: 10px 22px; border-radius: 999px; background: rgb(255 252 248 / 0.8); box-shadow: inset 0 0 0 1px rgb(200 85 61 / 0.24); color: var(--accent-deep); font: 600 24px/1.2 var(--sans); }
.night .pill { background: rgb(200 85 61 / 0.26); box-shadow: none; }
/* 成段的字：最后一行别只剩一两个字 */
.copy { text-wrap: pretty; }
/* 手机上叠的标注：圈出一组设置的框，和从框里引到标签上去的短线 */
.phone i { position: absolute; border: 3px solid var(--accent); border-radius: 12px; box-shadow: 0 0 0 5px rgb(200 85 61 / 0.2); }
.phone b { position: absolute; height: 3px; border-radius: 3px; background: var(--accent); }
.tag { position: absolute; padding: 7px 16px; border-radius: 999px; background: var(--accent); color: #fff; font-size: 22px; font-weight: 600; line-height: 1.3; white-space: nowrap; }
.head { position: absolute; left: 64px; top: 60px; display: flex; align-items: center; gap: 16px; }
.head .serif { font-size: 46px; letter-spacing: 0.16em; line-height: 1; }
.head .pill { margin-left: 18px; }
.foot { position: absolute; left: 64px; right: 64px; bottom: 44px; display: flex; justify-content: space-between; align-items: baseline; font-size: 24px; color: var(--ink-2); }
/* 底部一层薄雾，页脚的字不压在手机上 */
.scrim { position: absolute; left: 0; right: 0; bottom: 0; height: 230px; background: linear-gradient(rgb(var(--paper-rgb) / 0), var(--paper) 62%); pointer-events: none; }
`;

const hex = (value) => [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16)).join(" ");
/** 一张版面。night 时整张用浅色的字；scale 是相对 1080×1350 竖版的比例，小标签按它缩放；paper 是底部薄雾的颜色 */
const sheet = (width, height, body, { night = false, scale = 1, paper = "#fbf7f2" } = {}) =>
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>${FACE}\n${CSS}\nhtml, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; }\nbody { --k: ${scale}; --paper: ${paper}; --paper-rgb: ${hex(paper)}; }</style></head><body${night ? ' class="night"' : ""}>${body}</body></html>`;

const icon = (await readFile(path.join(IMAGES, "icon.png"))).toString("base64");
const mark = (size) =>
  `<img width="${size}" height="${size}" style="display:block;clip-path:inset(5% round 21%)" src="data:image/png;base64,${icon}" alt="">`;
const bell = `<svg viewBox="0 0 24 24"><path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const check = `<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const head = (tag) => `<header class="head">${mark(48)}<span class="serif">拾光</span><span class="pill">${tag}</span></header>`;
const foot = (left, right = "拾光 · 个人生活助手") => `<footer class="foot"><span>${left}</span><span>${right}</span></footer>`;
const scrim = `<div class="scrim"></div>`;

/** 两层纸剪出来的山 */
const hills = (far, mid, width, height) =>
  `<svg style="position:absolute;left:0;bottom:0;display:block" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" width="${width}" height="${height}"><path d="M0 ${height * 0.57}C${width * 0.13} ${height * 0.48} ${width * 0.28} ${height * 0.4} ${width * 0.44} ${height * 0.47}C${width * 0.59} ${height * 0.53} ${width * 0.7} ${height * 0.4} ${width * 0.85} ${height * 0.42}C${width * 0.94} ${height * 0.43} ${width * 0.98} ${height * 0.49} ${width} ${height * 0.48}L${width} ${height}L0 ${height}Z" fill="${far}"/><path d="M0 ${height * 0.71}C${width * 0.17} ${height * 0.62} ${width * 0.31} ${height * 0.56} ${width * 0.48} ${height * 0.61}C${width * 0.66} ${height * 0.66} ${width * 0.8} ${height * 0.56} ${width} ${height * 0.59}L${width} ${height}L0 ${height}Z" fill="${mid}"/></svg>`;

/** 一台手机。tilt 是 3D 的角度；shift 把截图往上挪几像素（正数：截图顶上压着半行字时用，挪完那行就藏到边框下面了；
 *  负数：往下挪一点，页头的标题不至于顶进左上角的圆角里，空出来的那一条是和页头同色的底）；
 *  inside 是叠在手机上的标注，放在手机里面，跟着一起倾斜。
 *  截图最底下、导航栏下面还露着一小条内容（导航是浮在页面上的，离屏幕底边 12 像素）：图按高度撑满再往下多出 1.5%，多出来的那截落在屏幕外 */
const phone = (source, { pw, left, top, tilt = "none", shift = 0, inside = "" }) =>
  `<div class="phone" style="--pw:${pw}px;left:${left}px;top:${top}px;transform:${tilt}"><div class="phone__screen"><img src="${source}" alt="" style="position:absolute;left:0;top:-${shift}px;height:calc(101.5% + ${shift}px)"></div>${inside}</div>`;

/** 截图里的一张卡片，范围是它在 780×1688 的截图里占的百分比。界面改动之后按新截图重新量过
 *  （readme-shots / promo-shots 运行时会打印「取景（…）」一行，换截图照着改这里）：建议卡是计划页滚到那张便签时拍的（advice，连胶带），
 *  计划卡是对话里的便签，上半到第一栏的底边为止；目标卡是对话里待确认的那张圆角卡 */
const CARDS = {
  advice: "--l:5.13;--t:32.18;--r:94.87;--b:58.53",
  plan: "--l:17.18;--t:9.12;--r:94.87;--b:72.99",
  /** 计划便签的上半截：到第一栏的底边为止 */
  planTop: "--l:17.18;--t:9.12;--r:94.87;--b:38.31",
  /** 写日记那一页里的正文：标题和前两段 */
  entry: "--l:5.51;--t:50.24;--r:94.36;--b:76",
};
const crop = (source, card, { w, left, top, tilt = "none" }) =>
  `<div class="crop" style="--w:${w}px;${CARDS[card]};left:${left}px;top:${top}px;transform:${tilt}"><div class="crop__frame"><img src="${source}" alt=""></div></div>`;

const chip = (icon, title, sub, { left, top, good = false }) =>
  `<div class="chip" style="left:${left}px;top:${top}px"><i${good ? ' class="good"' : ""}>${icon}</i><span><b>${title}</b><small>${sub}</small></span></div>`;

const TILT = {
  front: "perspective(2200px) rotateY(-14deg) rotateX(3deg)",
  back: "perspective(2200px) rotateY(18deg) rotateX(3deg)",
  lift: "perspective(1800px) rotateY(14deg) rotate(-3deg)",
};

// ───────────── 竖版功能海报（1080×1350）：上面是标题和一两句话，下面是手机和从屏幕里抬出来的卡片 ─────────────

const SKIES = {
  dawn: ["linear-gradient(180deg,#fbd3b4 0%,#fce4cf 30%,#f9eee4 62%,#fbf7f2 100%)", "#fbf7f2"],
  day: ["linear-gradient(180deg,#fbf7f2 0%,#fdfaf6 60%,#f8f0e2 100%)", "#f8f0e2"],
  dusk: ["linear-gradient(180deg,#f6c99c 0%,#f8d8b6 38%,#f4c9a7 66%,#f7dcc1 100%)", "#f7dcc1"],
  night: ["linear-gradient(180deg,#0e0f15 0%,#15161c 55%,#23242e 100%)", "#17171e"],
};
const feature = ({ sky = "dawn", night = false, tag, title, text, visual }) =>
  sheet(
    1080,
    1350,
    `<div class="sky" style="background:${SKIES[sky][0]}"></div>
<div class="sun ${night ? "moon" : ""}" style="left:540px;top:250px;--s:800px"></div>
${night ? '<div class="stars"></div>' : ""}
${hills(night ? "#2a2734" : sky === "dusk" ? "#e9a373" : "#e6a887", night ? "#1b1a23" : sky === "dusk" ? "#d9835a" : "#d6855f", 1080, 420)}
${head(tag)}
<h1 class="serif" style="position:absolute;left:64px;top:190px;width:960px;font-size:104px;line-height:1.16;letter-spacing:.01em">${title}</h1>
<p class="copy" style="position:absolute;left:64px;top:462px;width:500px;font-size:31px;line-height:1.75;color:var(--ink-2)">${text}</p>
${visual}
${scrim}
${foot("没有账号，数据默认只留在你的手机里")}`,
    { night, paper: SKIES[sky][1] },
  );

// ───────────── 横版主视觉：左边是标题，右边是三台手机。s 是相对 1920×1080 的比例 ─────────────

const landscape = (shot, width, height, s) => {
  const px = (value) => Math.round(value * s);
  // 靠右放的东西，按离右边缘多远算
  const rx = (value) => Math.round(width - value * s);
  const tilt = (ry) => `perspective(2200px) rotateY(${ry}deg) rotateX(5deg)`;
  return sheet(
    width,
    height,
    `<div class="sky" style="background:linear-gradient(100deg,#fbd3b4 0%,#fce4cf 34%,#f9eee4 68%,#fbf7f2 100%)"></div>
<div class="sun" style="left:${rx(960)}px;top:${px(-140)}px;--s:${px(1000)}px"></div>
${hills("#e6a887", "#d6855f", width, px(300))}
<div style="position:absolute;left:${px(96)}px;top:${px(72)}px;display:flex;align-items:center;gap:${px(14)}px">${mark(px(40))}<span class="serif" style="font-size:${px(38)}px;letter-spacing:.16em;line-height:1">拾光</span><span class="pill" style="margin-left:${px(16)}px;font-size:${px(20)}px;padding:${px(8)}px ${px(18)}px">个人生活助手 · 安卓 8.0 起</span></div>
<div style="position:absolute;left:${px(96)}px;top:${px(196)}px;width:${px(720)}px">
  <h1 class="serif" style="font-size:${px(104)}px;line-height:1.16;letter-spacing:.01em">说一句话，<br><span style="color:var(--accent)">把一天排好。</span></h1>
  <p style="margin-top:${px(32)}px;font-size:${px(32)}px;line-height:1.75;color:var(--ink-2)">日程、待办、记账、身体数据<br>日记和总结，都在同一个对话框里。</p>
  <p style="margin-top:${px(20)}px;font-size:${px(26)}px;line-height:1.7;color:var(--accent-deep);font-weight:600">没有账号，数据默认只留在你的手机里。<br>不填 API Key 也能用。</p>
</div>
${phone(shot.assistant, { pw: px(230), left: rx(870), top: px(300), tilt: tilt(26) })}
${phone(shot.ledger, { pw: px(230), left: rx(330), top: px(300), tilt: tilt(-26) })}
${phone(shot.plan, { pw: px(290), left: rx(650), top: px(230), tilt: "perspective(2200px) rotateY(-5deg)" })}
${crop(shot.advice, "advice", { w: px(340), left: rx(770), top: px(600), tilt: "perspective(1800px) rotateY(-14deg) rotate(3deg)" })}
{/* 提醒的小卡片浮在中间那台手机的左上方，不压着手机：计划页的页头左上角是“今天”两个字（1.7.0 之前那里是空的），
    卡片和它的投影压上去，字就被盖住了。左右两台手机的顶边在 300 和 230，卡片的下沿留在 230 之上 */}
${chip(bell, "15:00 去取快递", "提前 10 分钟提醒", { left: rx(1075), top: px(104) })}
${chip(check, "睡前阅读", "今天已打卡", { left: rx(360), top: px(640), good: true })}`,
    { scale: s },
  );
};

// ───────────── 渲染 ─────────────

await mkdir(OUT, { recursive: true });
for (const name of await readdir(OUT)) if (name.endsWith(".jpg")) await rm(path.join(OUT, name), { force: true });

// advice 是计划页滚到“今天的建议”便签的那一张：第一屏里便签只露出一个头，抬出来的卡片从它里面裁
const names = ["plan", "advice", "assistant", "ledger", "life-log", "habits", "diary", "diary-write", "recall", "report", "goal", "dark", "settings"];
const shot = {};
for (const name of names) {
  const file = path.join(APP, `${name}-780.webp`);
  const data = await readFile(file).catch(() => null);
  if (!data) throw new Error(`没有找到 ${file}。先运行 npm run shots 和 npm run promo:shots。`);
  shot[name] = `data:image/webp;base64,${data.toString("base64")}`;
}

const JOBS = [
  { file: "keyvisual-1920x1080.jpg", width: 1920, height: 1080, html: () => landscape(shot, 1920, 1080, 1) },
  { file: "og-1200x630.jpg", width: 1200, height: 630, html: () => landscape(shot, 1200, 630, 0.625), out: IMAGES },
  {
    file: "plan-1080x1350.jpg", width: 1080, height: 1350,
    html: () => feature({ tag: "一句话排程", title: "说一句话，<br><span style=\"color:var(--accent)\">把一天排好</span>", text: "“明天上午写周报，下午跑步 5 公里，晚上学英语”。得到一份带时间块的草案，确认之后才写进日程。", visual: [
      phone(shot.plan, { pw: 440, left: 585, top: 620, tilt: TILT.front }),
      crop(shot.advice, "advice", { w: 440, left: 100, top: 810, tilt: TILT.lift }),
      chip(bell, "到点提醒", "关屏也会响", { left: 110, top: 690 }),
    ].join("") }),
  },
  {
    file: "chat-1080x1350.jpg", width: 1080, height: 1350,
    html: () => feature({ sky: "day", tag: "对话助手", title: "直接说，<br>就行", text: "“记一笔午饭 32”“这个月吃饭花了多少”“明天有什么安排”。本机规则就认得，要写入的内容先给你确认。", visual: [
      // 这张截图顶上压着半行小字，往里错一行；拎出来的只取草案的上半截，整张卡在右边的手机里
      phone(shot.assistant, { pw: 440, left: 600, top: 570, tilt: TILT.front, shift: -6 }),
      crop(shot.assistant, "planTop", { w: 420, left: 100, top: 770, tilt: TILT.lift }),
    ].join("") }),
  },
  {
    file: "life-1080x1350.jpg", width: 1080, height: 1350,
    html: () => feature({ sky: "day", tag: "一句话记生活 · 习惯打卡", title: "过完的一天，<br>说给它听", text: "“昨晚睡了七个半小时，今天跑步三十分钟，走了八千步，打卡睡前阅读。”它按日期整理成待确认的记录。", visual: [
      phone(shot["life-log"], { pw: 420, left: 620, top: 610, tilt: TILT.front }),
      phone(shot.habits, { pw: 330, left: 300, top: 790, tilt: TILT.back }),
      chip(check, "睡前阅读", "今天已打卡", { left: 96, top: 690, good: true }),
    ].join("") }),
  },
  {
    file: "diary-1080x1350.jpg", width: 1080, height: 1350,
    // 说明里的换行是手动定的：一行放十几个字，别把一个词拆到两行、也别让最后一行只剩两个字
    html: () => feature({ sky: "night", night: true, tag: "纯文本日记", title: "写几句，<br>留给以后的自己", text: "可以分组、补写和修改，<br>也能单独备份。助手默认不读日记；<br>想让它参考时，选出几篇给它，<br>只对下一条提问有效。", visual: [
      phone(shot.diary, { pw: 440, left: 590, top: 600, tilt: TILT.front }),
      // 拎出来的是其中一篇的正文，和旁边手机里的列表不是同一块
      crop(shot["diary-write"], "entry", { w: 440, left: 90, top: 860, tilt: TILT.lift }),
    ].join("") }),
  },
  {
    file: "recall-1080x1350.jpg", width: 1080, height: 1350,
    html: () => feature({ sky: "dusk", tag: "回忆 · 周报和月报", title: "过去的事，<br>都找得回来", text: "一个词搜过去的日程、待办、账目和总结，或者按日期翻某一天。周报和月报里，是这一段时间完成了多少。", visual: [
      phone(shot.recall, { pw: 420, left: 620, top: 610, tilt: TILT.front }),
      phone(shot.report, { pw: 330, left: 290, top: 790, tilt: TILT.back }),
    ].join("") }),
  },
  {
    file: "goal-1080x1350.jpg", width: 1080, height: 1350,
    // 右边是拆出来的几步，后面一台是周报里看到做到了哪一步。手机抬得高一些，让五步都在底部的薄雾上面
    html: () => feature({ sky: "dusk", tag: "目标拆成几步", title: "一个大目标，<br>拆成几小步", text: "“三个月内跑完十公里，帮我<br>拆成几步。”每一步都是待确认的<br>待办，做完打勾，周报里看得到<br>做到了哪一步。", visual: [
      phone(shot.goal, { pw: 440, left: 600, top: 470, tilt: TILT.front }),
      phone(shot.report, { pw: 330, left: 280, top: 800, tilt: TILT.back }),
    ].join("") }),
  },
  {
    file: "privacy-1080x1350.jpg", width: 1080, height: 1350,
    html: () => sheet(1080, 1350, `<div class="sky" style="background:${SKIES.night[0]}"></div><div class="stars"></div>
<div class="sun moon" style="left:460px;top:400px;--s:800px"></div>
${hills("#2a2734", "#17171e", 1080, 420)}
${head("数据与隐私")}
<h1 class="serif" style="position:absolute;left:64px;top:186px;font-size:104px;line-height:1.22">没有账号。<br>数据默认<br>留在你的<br>手机里。</h1>
<ul class="copy" style="position:absolute;left:64px;top:830px;width:600px;font-size:30px;line-height:1.8;color:var(--ink-2);list-style:none;padding:0">
  <li>· 不读取其它应用的通知，不截屏</li><li>· 没有账号，没有统计和埋点</li><li>· 备份由你导出、自己保管</li><li>· 只在你主动选择时才联网</li>
</ul>
${phone(shot.dark, { pw: 400, left: 620, top: 430, tilt: "perspective(2200px) rotateY(-12deg) rotateX(3deg)" })}
${scrim}
${foot("这不是一句口号，是它的工作方式。")}`, { night: true, paper: SKIES.night[1] }),
  },
  {
    file: "how-1080x1350.jpg", width: 1080, height: 1350,
    html: () => sheet(1080, 1350, `<div class="sky" style="background:${SKIES.day[0]}"></div>
${hills("#e6a887", "#d6855f", 1080, 300)}
${head("怎么工作")}
<h1 class="serif" style="position:absolute;left:64px;top:184px;font-size:112px;line-height:1.18">先确认，<br>再写入。</h1>
<p class="copy" style="position:absolute;left:64px;top:480px;width:540px;font-size:31px;line-height:1.75;color:var(--ink-2)">它给出的都是草案：排程、记账、识图的结果，先给你过目。你点确认，或者在对话里说“确认”，才真正写进去。</p>
${phone(shot.assistant, { pw: 420, left: 600, top: 570, tilt: "perspective(2200px) rotateY(-12deg)", shift: -6 })}
${crop(shot.assistant, "planTop", { w: 470, left: 96, top: 730, tilt: "perspective(1800px) rotateY(12deg) rotate(-2deg)" })}
${scrim}
${foot("01 说一句　→　02 逐项过目　→　03 确认后才写入")}`, { paper: SKIES.day[1] }),
  },
  {
    file: "updates-1080x1350.jpg", width: 1080, height: 1350,
    // 圈和引线跟着手机一起倾斜，所以放在手机里面；范围按截图里三个类别各占的位置算
    // （780×1688 的截图：竖向 224–552、647–1191、1286–1506 像素，横向 40–740 像素。
    //   “AI 与对话”是 5 项，量法见 promo-shots 运行后的 DOM：改了设置首页的项数要重量）
    html: () => {
      const pw = 280;
      const left = 612;
      const top = 450;
      const pad = pw * 0.027;
      const screenW = pw - pad * 2;
      const screenH = pw * (844 / 390) - pad * 2;
      const GROUPS = [["我的偏好", 224, 552], ["AI 与对话", 647, 1191], ["数据管理", 1286, 1506]];
      const marks = GROUPS.map(([, from, to]) => {
        const y = pad + (from / 1688) * screenH;
        const height = ((to - from) / 1688) * screenH;
        const edge = pad + screenW * 0.955;
        return `<i style="left:${(pad + screenW * 0.045).toFixed(1)}px;top:${y.toFixed(1)}px;width:${(screenW * 0.91).toFixed(1)}px;height:${height.toFixed(1)}px"></i><b style="left:${edge.toFixed(1)}px;top:${(y + height / 2 - 1.5).toFixed(1)}px;width:${(pw + 26 - edge).toFixed(1)}px"></b>`;
      }).join("");
      const labels = GROUPS.map(([text, from, to]) => `<div class="tag" style="left:${left + pw + 26}px;top:${Math.round(top + pad + (((from + to) / 2) / 1688) * screenH - 22)}px">${text}</div>`).join("");
      // 清单和推广页「最近更新」那一段是同一份（promo/index.html）：图上地方有限，细写最新一版添的几样（每行 18 个字以内才放得下），
      // 更早的压成一段小字
      return sheet(1080, 1350, `<div class="sky" style="background:linear-gradient(180deg,#15161c 0%,#2b2230 28%,#b9765c 42%,#f6d3b4 52%,#fbf7f2 68%)"></div><div class="stars" style="height:36%"></div>
${hills("#d6855f", "#b9644a", 1080, 320)}
<header class="head">${mark(48)}<span class="serif" style="color:#f3eee8">拾光</span><span class="pill" style="background:rgb(255 255 255 / .14);color:#fff">最近更新 · 1.10.0</span></header>
<h1 class="serif" style="position:absolute;left:64px;top:170px;font-size:104px;line-height:1.18;color:#fbf7f2">1.10.0 里<br>新添的东西</h1>
<ul class="copy" style="position:absolute;left:64px;top:540px;width:540px;font-size:27px;line-height:1.55;list-style:none;padding:0;color:#1b1b1d">
  ${["确认之后可以撤销：改过的不动", "留意：今天该留意的事列在计划页", "早晚简报：照着本机的记录写", "每月预算和周期账单：到了日子<br>打开应用时自动记账", "倒数日和纪念日：快到了提一句", "习惯：近 12 周的热力图和成就"].map((line) => `<li style="margin-top:${line.includes("<br>") ? 8 : 11}px;padding-left:34px;position:relative"><span style="position:absolute;left:0;top:${line.includes("<br>") ? 9 : 16}px;width:16px;height:8px;border-radius:8px 8px 0 0;background:var(--accent)"></span>${line}</li>`).join("")}
</ul>
<p class="copy" style="position:absolute;left:64px;top:1010px;width:540px;font-size:23px;line-height:1.7;color:#8f8982">此前的也都在：拾光AI 的对话、主题与背景、日记、回忆、周报和月报、分享到拾光、目标拆成几步、拾光套餐、云端备份。</p>
${phone(shot.settings, { pw, left, top, tilt: "perspective(2200px) rotateY(-10deg)", inside: marks })}
${labels}
${scrim}
${foot("这一版新添的，之前的也都在")}`, { paper: "#fbf7f2" });
    },
  },
];

const browser = await chromium.launch({ channel: "chrome", headless: true });
const made = [];
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const job of JOBS) {
    await page.setViewportSize({ width: job.width, height: job.height });
    await page.setContent(job.html(), { waitUntil: "load" });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(250);
    const file = path.join(job.out ?? OUT, job.file);
    await page.screenshot({ path: file, type: "jpeg", quality: 88 });
    made.push({ file: job.file, elsewhere: Boolean(job.out), width: job.width, height: job.height, bytes: (await readFile(file)).length });
    console.log(`  ${job.file}  ${(made.at(-1).bytes / 1024).toFixed(0)} KB`);
  }

  // 一页索引：打开就能把每张图看一遍，点一下存下来
  const cards = made
    .map((item) => `<figure><a href="${item.elsewhere ? "../" : ""}${item.file}" download><img src="${item.elsewhere ? "../" : ""}${item.file}" alt="${item.file}" loading="lazy"></a><figcaption><b>${item.file}</b><span>${item.width} × ${item.height} · ${(item.bytes / 1024).toFixed(0)} KB</span></figcaption></figure>`)
    .join("");
  await writeFile(
    path.join(OUT, "index.html"),
    `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>拾光的推广图</title><style>
${FACE}
body { margin: 0; padding: 40px 5vw; background: #faf7f2; color: #1b1b1d; font-family: ${SANS}; }
h1 { margin: 0; font-family: ${SERIF}; font-weight: 900; font-size: 40px; }
p { max-width: 48em; color: #5b5751; }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 28px; margin-top: 32px; }
figure { margin: 0; }
img { display: block; width: 100%; border-radius: 16px; box-shadow: 0 1px 2px rgb(40 24 16 / .05), 0 18px 40px -22px rgb(40 24 16 / .35); transition: transform .4s cubic-bezier(.2, .7, .2, 1); }
a:hover img { transform: translateY(-6px); }
figcaption { display: flex; justify-content: space-between; gap: 8px; margin-top: 10px; font-size: 13px; }
figcaption span { color: #8f8982; }
</style></head><body><h1>拾光的推广图</h1><p>由 <code>npm run promo:posters</code> 生成，点图可以存下来。里面都是应用的真实界面，数据是示例数据。分享封面在上一级目录：<code>promo/images/og-1200x630.jpg</code>。</p><div class="grid">${cards}</div></body></html>\n`,
  );
  console.log("  index.html");
  console.log(`一共 ${made.length} 张，${(made.reduce((sum, item) => sum + item.bytes, 0) / 1024).toFixed(0)} KB`);
} finally {
  await browser.close();
}
