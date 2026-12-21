// 给推广页（promo/）准备应用里的界面。README 里没有的几页在这里补拍（日记、设置分类、某一天的回忆、月报、分享到拾光、拆目标），
// 再把推广页用到的界面都转成 WebP（780 和 390 两种宽度），放到 promo/images/app/。README 的图（docs/images/）不动。
// 时间同样定在 2026-12-12 09:41，用的都是示例数据。分享和拆目标那几张用的是假的原生桥（和 walkthrough:native 同一个），
// 其中拆目标的步骤是脚本里写好的几句，由应用自己的界面排成待确认的待办。
// 前置：先 npm run build 和 npm run shots（README 的界面是从那里转来的）。
// 预览服务（127.0.0.1:5180）没开的话，脚本会自己起一个，截完关掉。运行：npm run promo:shots
// 只重出其中几张（别的截图是带着入场动画截的，每重拍一次像素都会变一点，推广图也就跟着变）：
//   npm run promo:shots -- only settings advice      流程照旧走一遍，只把点名的这几张写成文件
import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { installFakeBridge } from "./fake-native-bridge.mjs";

const BASE = process.env.APP_URL ?? "http://127.0.0.1:5180";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const README_SHOTS = path.join(ROOT, "docs", "images");
const OUT = path.join(ROOT, "promo", "images", "app");
const PHONE = { width: 390, height: 844 };
const NOW = new Date("2026-12-12T09:41:00+08:00");
/** `-- only a b`：只写出点名的这几张，其余的文件不动 */
const onlyAt = process.argv.indexOf("only");
const ONLY = onlyAt > 0 ? process.argv.slice(onlyAt + 1).filter((name) => /^[a-z-]+$/.test(name)) : null;
/** README 里拍好的界面（npm run shots 生成），直接拿来转 */
const FROM_README = ["plan", "assistant", "ledger", "life-log", "habits", "report", "recall", "review", "daily-plan", "voice", "memory", "sticky-note", "dark", "health", "backup", "budget", "countdown", "notices", "habit-heatmap"];
/** 网页里用的宽度：780 是 2 倍图，390 给窄屏和小图用 */
const WIDTHS = [780, 390];

const fail = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};

await mkdir(OUT, { recursive: true });
// 清掉上一次的产物和出错时留下的现场（只重出几张的时候，别把其它的也清了）
for (const name of await readdir(OUT)) {
  if (!name.endsWith(".webp") && name !== "_fail.png") continue;
  if (ONLY && !ONLY.includes(name.replace(/-\d+\.webp$/, ""))) continue;
  await rm(path.join(OUT, name), { force: true });
}

// ───────────── 预览服务 ─────────────

const alive = async () => {
  try {
    return (await fetch(BASE)).ok;
  } catch {
    return false;
  }
};
let server = null;
if (!(await alive())) {
  console.log("预览服务没开，起一个……");
  server = spawn("npm", ["run", "preview"], { cwd: ROOT, shell: true, stdio: "ignore" });
  for (let i = 0; i < 60 && !(await alive()); i += 1) await new Promise((resolve) => setTimeout(resolve, 500));
  if (!(await alive())) fail(`预览服务没有起来（${BASE}）。先运行 npm run build。`);
}

// ───────────── 小工具（和 readme-shots.mjs 里的一样） ─────────────

/** 截图前先等一会儿：让入场动画走完 */
const settle = (page) => page.waitForTimeout(800);
const tab = (page, label) => page.locator('nav[aria-label="主导航"]').getByRole("button", { name: label, exact: true }).click();
const settings = async (page, name) => {
  await tab(page, "设置");
  await page.getByTestId("settings-index").getByRole("button", { name, exact: true }).click();
};
/** “计划”页本身：停在里面点开的某一块上时先退回来（右上角的“更多”只在计划页本身上有） */
const planHome = async (page) => {
  await tab(page, "计划");
  const back = page.getByRole("button", { name: "返回计划" });
  if (await back.count()) await back.click();
  await page.getByRole("button", { name: "更多", exact: true }).waitFor();
};
/** “计划”页里点进去的一块。身体数据、每日回顾、周报、回忆收在右上角的菜单里；习惯打卡、日记是计划页上的两张卡 */
const planSection = async (page, name) => {
  await planHome(page);
  if (name === "习惯打卡") await page.getByTestId("today-habits").getByRole("button", { name: /^习惯打卡/ }).click();
  else if (name === "日记") await page.getByTestId("plan-diary").getByRole("button", { name: /^日记/ }).click();
  else {
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByTestId("plan-menu").getByRole("button", { name, exact: true }).click();
  }
  await page.getByRole("button", { name: "返回计划" }).waitFor();
};
// 限定在底部导航里：助手页页头上也有“模型设置”之类的按钮，不限定时别的名字可能撞上
const assistant = (page) => page.locator('nav[aria-label="主导航"]').getByRole("button", { name: "拾光AI", exact: true }).click();
const input = (page) => page.getByPlaceholder("想做什么、想问什么");
/** 助手页一直挂在文档里（切走时只是藏起来），所以找当前页面上的元素时要限定在看得见的那一块 */
const shown = (page) => page.locator("main:visible");
const say = async (page, text) => {
  await input(page).fill(text);
  await input(page).press("Enter");
};
/** 等助手这一轮说完：输入框里随便放一个字，发送按钮能点了就是说完了 */
const assistantDone = async (page) => {
  await input(page).fill("·");
  await page.waitForFunction(
    () => {
      const button = document.querySelector('button[aria-label="发送"]');
      return button instanceof HTMLButtonElement && !button.disabled;
    },
    null,
    { timeout: 20_000 },
  );
  await input(page).fill("");
};
/** 提示条三秒多自己消失；等它走了再截图 */
const quiet = (page) => page.locator(".z-\\[90\\]").waitFor({ state: "detached", timeout: 15_000 });
/** 截图最上沿别压着半行字：把页面上下挪几像素，让上沿落在两行字中间。挪完卡片还是差不多居中。返回挪了多少像素 */
const cleanTop = (anchor) =>
  anchor.evaluate((element) => {
    // 谁真的在滚：从里往外挨个试，能滚动的那一个才是（光看样式不为准）
    const candidates = [];
    for (let node = element.parentElement; node; node = node.parentElement) if (/auto|scroll/.test(getComputedStyle(node).overflowY)) candidates.push(node);
    candidates.push(document.scrollingElement);
    let box = null;
    for (const candidate of candidates) {
      const was = candidate.scrollTop;
      // 已经滚到底的时候往下滚不动，就往回滚一点试
      candidate.scrollTop = was + 1;
      if (candidate.scrollTop === was) candidate.scrollTop = was - 1;
      if (candidate.scrollTop !== was) {
        candidate.scrollTop = was;
        box = candidate;
        break;
      }
    }
    if (!box) return 0;
    // 整个页面在滚的时候，上沿就是视口顶上；否则是那个滚动容器自己的顶边。
    // 页头是吸顶的、不透明：看得见的上沿其实是页头的底边，按它算，不然字会被页头拦腰盖住
    const head = box.querySelector?.(".page-head");
    const edge = head ? head.getBoundingClientRect().bottom : box === document.scrollingElement ? 0 : box.getBoundingClientRect().top;
    // 上沿附近的每一行字各占多高（按文字节点一行一行地量，不是按整段）。页头里的字不跟着滚，不算
    const lines = [];
    for (const main of document.querySelectorAll("main")) {
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent.trim() || node.parentElement.getBoundingClientRect().width === 0 || node.parentElement.closest(".page-head")) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const rect of range.getClientRects()) if (rect.height > 0 && rect.height < 40 && rect.bottom > edge - 240 && rect.top < edge + 100) lines.push(rect);
      }
    }
    const before = box.scrollTop;
    // 还能往下滚多少、往回滚多少。往回滚有个上限：输入区是浮在页面上的，往回滚多了，卡片会滑到它底下
    const down = box.scrollHeight - box.clientHeight - before;
    const card = element.closest(".note-card, .rounded-\\[20px\\]");
    const composer = element.closest("main")?.querySelector(".sticky");
    const room = card && composer ? Math.floor(composer.getBoundingClientRect().top - card.getBoundingClientRect().bottom - 8) : Infinity;
    const up = Math.min(before, room);
    // 上沿先求留出 8 像素空白，不行再退到 5、3 像素；半像素半像素地试，挑挪得最少的。段落里行与行之间只有三四像素，
    // 真正的空白在段落和段落之间，所以最多愿意挪 240 像素
    for (const band of [8, 5, 3]) {
      for (let step = 0; step <= 240; step += 0.5) {
        for (const delta of step ? [step, -step] : [0]) {
          if (delta > down + 0.01 || delta < -up - 0.01) continue;
          // 往下滚 delta 像素，字都往上走 delta
          if (lines.some((rect) => rect.top - delta < edge + band && rect.bottom - delta > edge)) continue;
          if (delta) box.scrollTo({ top: before + delta, behavior: "instant" });
          return delta;
        }
      }
    }
    return 0;
  });
const loadSamples = async (page) => {
  await settings(page, "数据与备份");
  await page.getByRole("button", { name: "载入示例数据" }).click();
  await page.getByText("示例数据已载入").waitFor();
  await quiet(page);
};
/** 新开一页，时间定好，等第一屏出来 */
const newPage = async (context) => {
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  await page.goto(BASE, { waitUntil: "networkidle" });
  await input(page).waitFor({ timeout: 15_000 });
  return page;
};
/** 往前数几天的日期（按北京时间算） */
const daysAgo = (days) => new Date(NOW.getTime() - days * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10);

const browser = await chromium.launch({ channel: "chrome", headless: true });
const contextOptions = { viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-CN", timezoneId: "Asia/Shanghai" };
/** 这里补拍的界面：名字 → PNG */
const taken = new Map();
const snap = async (page, name, note = "") => {
  await settle(page);
  taken.set(name, await page.screenshot({ type: "png" }));
  console.log(`  ${name}${note ? `（${note}）` : ""}`);
};
/** 一块内容在截图里占的百分比（推广页和推广图按这组数从截图里把它裁出来）。padTop：便签顶上的胶带伸在卡片外面，往上多留一点 */
const frameOf = (locator, padTop = 0) =>
  locator.evaluate((element, pad) => {
    const rect = element.getBoundingClientRect();
    const f = (value) => Math.round(value * 100) / 100;
    return `--l:${f((rect.left / innerWidth) * 100)};--t:${f(((rect.top - pad) / innerHeight) * 100)};--r:${f((rect.right / innerWidth) * 100)};--b:${f((rect.bottom / innerHeight) * 100)}`;
  }, padTop);

try {
  // ───────────── 网页里的界面 ─────────────
  console.log("补拍网页里的界面");
  const page = await newPage(await browser.newContext(contextOptions));
  await loadSamples(page);

  // 设置首页：按类别列出入口
  await tab(page, "设置");
  await page.getByTestId("settings-index").waitFor();
  await quiet(page);
  // 页脚那一行（版本号）正好压在滚动区的下沿上，被切成半行、露在导航栏上面，截图里藏掉。
  // 先等入场动画走完再量：列表是错开时间往上滑进来的，页脚排在最后一个，动画没走完时它还在下面几像素的地方，量着像没被切
  await settle(page);
  await page.evaluate(() => {
    for (const footer of document.querySelectorAll('[data-testid="settings-index"] p')) {
      const main = footer.closest("main");
      if (!main) continue;
      const edge = main.getBoundingClientRect().bottom;
      const rect = footer.getBoundingClientRect();
      if (rect.height > 0 && rect.top < edge - 1 && rect.bottom > edge + 1) footer.style.visibility = "hidden";
    }
  });
  await snap(page, "settings");

  // 计划页的“今天的建议”便签：第一屏里它是安排卡下面的第二张，只露出一个头。推广页和推广图里从手机里抬出来的那张卡片
  // 从这一张里裁（单独滚到它）。把取景打出来，对得上 promo/index.html 和 promo-posters.mjs 里写的那组数
  await tab(page, "计划");
  const advice = page.getByTestId("daily-plan");
  await advice.waitFor({ timeout: 20_000 });
  await quiet(page);
  // 便签是带着缩放弹进来的：等它走完再滚、再量，不然每次量到的位置都不一样
  await advice.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  await advice.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await snap(page, "advice", "计划页滚到建议便签");
  console.log(`  取景（建议卡）：${await frameOf(advice, 14)}`);

  // 日记：先写几篇（两个组，一篇是以前补写的），拍一张列表，再拍一张写了一半的编辑器
  await planSection(page, "日记");
  const diary = shown(page).getByTestId("diary");
  const write = async (title, group, text, before = 0, snapName) => {
    await diary.getByRole("button", { name: "写日记" }).click();
    const editor = page.getByRole("dialog", { name: "写日记" });
    if (before) await editor.getByLabel("日期", { exact: true }).fill(daysAgo(before));
    await editor.getByRole("textbox", { name: "分组", exact: true }).fill(group);
    await editor.getByRole("textbox", { name: "日记标题" }).fill(title);
    await editor.getByRole("textbox", { name: "日记正文" }).fill(text);
    if (snapName) await snap(page, snapName);
    await editor.getByRole("button", { name: "保存日记" }).click();
    await diary.getByText(title, { exact: true }).waitFor();
  };
  await write("河边的风", "散步", "傍晚沿河走了四十分钟，风比昨天凉。\n\n桥下有人在拉手风琴，站着听完了两首，回家晚了十分钟。");
  // 这一篇会单独出现在推广图上：两句话都正好排成一行，末行不留孤字
  await write("楼下的桂花", "散步", "早上出门闻到楼下桂花开了，今年头一回。\n\n周五带上相机，出门时拍一张。", 0, "diary-write");
  await write("读到一半", "读书", "读到第三部分，比想象中好读。明天接着读，争取周末收尾。", 2);
  await write("第一次做司康", "厨房", "烤糊了两块，剩下的抹上果酱还行。\n\n下次把炉温调低二十度，面团别压太扁。", 5);
  await quiet(page);
  await snap(page, "diary");

  // 回忆：搜索框空着时是某一天的时间线
  await planSection(page, "回忆");
  await page.getByLabel("搜索记录").waitFor();
  await quiet(page);
  await snap(page, "recall-day");

  // 月报
  await planSection(page, "周报");
  await page.getByRole("tab", { name: "按月", exact: true }).click();
  await page.getByTestId("report-card").waitFor({ timeout: 20_000 });
  await quiet(page);
  await snap(page, "report-month");

  // ───────────── 应用里才有的：分享到拾光、本机模型拆目标 ─────────────
  console.log("补拍应用里才有的界面");
  // 假的原生桥要在页面加载之前装上
  const appContext = await browser.newContext(contextOptions);
  await appContext.addInitScript(installFakeBridge);
  const app = await newPage(appContext);
  await loadSamples(app);

  await tab(app, "计划");
  await app.getByText("今日安排").waitFor();
  await app.evaluate(() => window.__native.shareText("【提醒】明天上午 10 点到社区医院复诊，记得带卡。"));
  const sheet = app.getByRole("dialog", { name: "分享到拾光" });
  await sheet.waitFor({ timeout: 10_000 });
  await snap(app, "share");
  await sheet.getByRole("button", { name: "挑出事项和时间" }).click();
  await sheet.getByText("到社区医院复诊", { exact: true }).waitFor({ timeout: 20_000 });
  await snap(app, "share-pick");
  await sheet.getByRole("button", { name: "关闭", exact: true }).click();

  // 选上本机模型（假的桥里当作模型已经装好），让“本机模型”按写好的几步回答
  await settings(app, "AI 接入");
  const model = app.getByTestId("device-model");
  await model.scrollIntoViewIfNeeded();
  await model.getByRole("button", { name: "从文件导入", exact: true }).click();
  await model.getByRole("button", { name: "使用本机模型", exact: true }).click();
  await model.getByText(/正在使用/).waitFor({ timeout: 8000 });
  await quiet(app);
  await app.evaluate(() =>
    Object.assign(window.__native.flags, {
      localScript: [
        JSON.stringify({
          steps: [
            // 标题要短：界面里一栏只放得下六七个字，长了会被截断
            { title: "慢跑 2 公里", days: 0 },
            { title: "连续跑 4 公里", days: 10 },
            { title: "公园跑 6 公里", days: 24 },
            { title: "提速跑 8 公里", days: 46 },
            { title: "跑完 10 公里", days: 84 },
          ],
        }),
      ],
    }),
  );
  await assistant(app);
  await say(app, "三个月内跑完十公里，帮我拆成几步");
  // 本机模型模式下这张是一张圆角卡片（“待确认的日程”），规则模式下是一张便签（“计划草案”），所以从确认按钮往上找最近的那个
  const confirm = shown(app).getByRole("button", { name: /^确认，(?:加入|保存) \d+ 项$/ }).last();
  await confirm.waitFor({ timeout: 20_000 });
  await assistantDone(app);
  await quiet(app);
  // 卡片顶到最上面：上面那段话比留白长，居中时上沿会把它拦腰截断；顶到头，上沿就落在卡片的圆角上
  await confirm.locator("xpath=ancestor::*[contains(@class,'rounded-[20px]') or contains(@class,'note-card')][1]").evaluate((element) => {
    // 谁真的在滚：从里往外挨个试，能滚动的那一个才是（光看样式不为准）
    const candidates = [];
    for (let node = element.parentElement; node; node = node.parentElement) if (/auto|scroll/.test(getComputedStyle(node).overflowY)) candidates.push(node);
    candidates.push(document.scrollingElement);
    for (const box of candidates) {
      const was = box.scrollTop;
      box.scrollTop = was + 1;
      if (box.scrollTop === was) box.scrollTop = was - 1;
      const ok = box.scrollTop !== was;
      box.scrollTop = was;
      if (!ok) continue;
      // 整个页面在滚的时候，上沿就是视口顶上；否则是那个滚动容器自己的顶边
      const edge = box === document.scrollingElement ? 0 : box.getBoundingClientRect().top;
      box.scrollTo({ top: was + element.getBoundingClientRect().top - edge, behavior: "instant" });
      return;
    }
  });
  const nudged = await cleanTop(confirm);
  // 对话滚到底了，卡片顶不到最上面，上沿压着上面那段话的最后一行：把被上沿切到的行藏掉，那里留成空白
  await confirm.locator("xpath=ancestor::*[contains(@class,'rounded-[20px]') or contains(@class,'note-card')][1]").evaluate((element) => {
    const row = element.closest(".chat-row");
    for (let sibling = row?.parentElement?.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      const rect = sibling.getBoundingClientRect();
      if (rect.bottom > 0 && rect.top < 12) sibling.style.visibility = "hidden";
    }
  });
  await snap(app, "goal", nudged ? `上沿挪了 ${nudged} 像素` : "上沿落在空白里");
  // 推广页从这张里裁出待确认的那张卡：把取景打出来，对得上 promo/index.html 里写的那组数
  const frame = await confirm
    .locator("xpath=ancestor::*[contains(@class,'rounded-[20px]') or contains(@class,'note-card')][1]")
    .evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const f = (value) => Math.round(value * 100) / 100;
      return `--l:${f((rect.left / innerWidth) * 100)};--t:${f((rect.top / innerHeight) * 100)};--r:${f((rect.right / innerWidth) * 100)};--b:${f((rect.bottom / innerHeight) * 100)}`;
    });
  console.log(`  取景（目标卡）：${frame}`);

  // ───────────── 转成 WebP ─────────────
  console.log("转成 WebP");
  const sources = new Map();
  for (const [name, png] of taken) if (!ONLY || ONLY.includes(name)) sources.set(name, png);
  for (const name of FROM_README) {
    if (ONLY && !ONLY.includes(name)) continue;
    const file = path.join(README_SHOTS, `${name}.png`);
    if (!(await readFile(file).catch(() => null))) fail(`没有找到 ${file}。先运行 npm run shots。`);
    sources.set(name, await readFile(file));
  }
  if (ONLY) for (const name of ONLY) if (!sources.has(name)) fail(`没有叫 ${name} 的界面。`);
  const converter = await browser.newPage();
  let total = 0;
  for (const [name, png] of sources) {
    for (const width of WIDTHS) {
      const webp = await converter.evaluate(
        async ({ source, width }) => {
          const image = new Image();
          image.src = source;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = Math.round((image.naturalHeight * width) / image.naturalWidth);
          const context = canvas.getContext("2d");
          context.imageSmoothingQuality = "high";
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL("image/webp", width >= 700 ? 0.84 : 0.86).split(",")[1];
        },
        { source: `data:image/png;base64,${png.toString("base64")}`, width },
      );
      const file = path.join(OUT, `${name}-${width}.webp`);
      await writeFile(file, Buffer.from(webp, "base64"));
      total += Buffer.byteLength(webp, "base64");
    }
  }
  console.log(`  ${sources.size} 个界面 × ${WIDTHS.length} 种宽度，一共 ${(total / 1024).toFixed(0)} KB`);
} catch (err) {
  // 出错时留下现场：最后操作的那一页截一张图、打印页面上的文字，方便对照
  const last = browser.contexts().at(-1)?.pages().at(-1);
  if (last) {
    const file = path.join(OUT, "_fail.png");
    await last.screenshot({ path: file }).catch(() => {});
    const text = await last.locator("body").innerText().catch(() => "");
    console.error("  页面文字：", text.replace(/\s+/g, " ").slice(0, 700));
    console.error("  截图：", file);
  }
  throw err;
} finally {
  await browser.close();
  if (server) {
    // 连同它带起来的 node 一起关掉
    if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    else server.kill();
  }
}
