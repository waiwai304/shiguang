// 给 README 截图：用本机的 Chrome（无头）把应用的几个主要界面各截一张，存到 docs/images/，再拼一张门面图。
// 时间定在 2026-12-12 上午 9:41：示例数据是照着“今天”生成的，定下来每次截出来才一样。
// 语音对话那张用的是假的原生桥（和 walkthrough:native 同一个），所以界面上和装成安卓应用后一样。
// 前置：先 npm run build。预览服务（127.0.0.1:5180）没开的话，脚本会自己起一个，截完关掉。
// 运行：npm run shots
import { spawn, spawnSync } from "node:child_process";
import { mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { installFakeBridge } from "./fake-native-bridge.mjs";

const BASE = process.env.APP_URL ?? "http://127.0.0.1:5180";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "docs", "images");
const PHONE = { width: 390, height: 844 };
const NOW = new Date("2026-12-12T09:41:00+08:00");
/** 这个脚本生成的文件。目录里别的文件（手画的图）不动 */
const SHOTS = ["plan", "plan-menu", "assistant", "ledger", "budget", "countdown", "notices", "undo", "memory", "backup", "health", "review", "sticky-note", "daily-plan", "dark", "appearance", "theme-mint", "voice", "life-log", "habits", "habit-heatmap", "report", "recall", "chat-theme", "chat-plain"].map((name) => `${name}.png`).concat("hero.jpg");

const fail = (message) => {
  console.error(`\n${message}`);
  process.exit(1);
};

await mkdir(OUT, { recursive: true });
for (const name of SHOTS) await rm(path.join(OUT, name), { force: true });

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

// ───────────── 小工具 ─────────────

/** 截图前先等一会儿：让入场动画走完，截下来的才是停稳后的样子 */
const settle = (page) => page.waitForTimeout(800);
const shot = async (page, name) => {
  await settle(page);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`  ${name}.png`);
};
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
/** “计划”页里点进去的一块。身体数据、每日回顾、周报、回忆、倒数日收在右上角的菜单里；习惯打卡、日记是计划页上的两张卡 */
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
/** 把当前看得见的那一页往下滚 delta 像素。谁真的在滚就滚谁：页面自己，或者里面那个滚动容器（光看样式不为准） */
const scrollPageBy = (page, delta) =>
  page.evaluate((by) => {
    const main = [...document.querySelectorAll("main")].find((m) => m.getBoundingClientRect().width > 0);
    const candidates = [];
    for (let node = main; node && node !== document.body; node = node.parentElement) if (/auto|scroll/.test(getComputedStyle(node).overflowY)) candidates.push(node);
    candidates.push(document.scrollingElement);
    for (const box of candidates) {
      const was = box.scrollTop;
      box.scrollTop = was + by;
      if (box.scrollTop !== was) return;
    }
  }, delta);
/** 对话那张：卡片上面的半行不截进来（见 hideCutRows）。对话短的时候滚不动，所以是藏，不是滚 */
const cleanChatTop = async (page, card) => hideCutRows(page, card);
/** 底部导航是浮在内容上的，透过它能看到下面的东西。放进推广图的手机框里以后，压在导航栏上的半行看着像坏了：
 *  把导航栏那一段里的“行”藏掉，导航栏后面留成空白。比一行高得多的（整张卡片）不算行，照常留着 */
const clearBehindNav = (page) =>
  page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="主导航"]');
    const main = [...document.querySelectorAll("main")].find((m) => m.getBoundingClientRect().width > 0);
    if (!nav || !main) return;
    const zone = nav.getBoundingClientRect();
    const hits = new Set();
    for (const element of main.querySelectorAll("*")) {
      const rect = element.getBoundingClientRect();
      if (rect.height > 0 && rect.height <= 140 && rect.top < zone.bottom + 4 && rect.bottom > zone.top - 4) hits.add(element);
    }
    // 里面的小块跟着外面的一起藏，只藏最外面那一层
    for (const element of hits) if (!hits.has(element.parentElement)) element.style.visibility = "hidden";
  });
/** 等一块里的入场动画都走完。便签是带着缩放弹进来的：没走完时量到的位置偏下、高矮也不对，按它去藏行会藏错（建议卡的标题被藏掉过） */
const animationsDone = (locator) => locator.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
/** 底部导航是浮在内容上的：把页面滚到“最后一行完整地落在导航栏上面”，推广图里导航栏下面就不压着半行 */
const alignAboveNav = async (page) => {
  const delta = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="主导航"]');
    const main = [...document.querySelectorAll("main")].find((m) => m.getBoundingClientRect().width > 0);
    if (!nav || !main) return 0;
    const edge = nav.getBoundingClientRect().top;
    let bottom = -Infinity;
    for (const row of main.querySelectorAll('button[aria-label^="编辑："]')) {
      const rect = row.getBoundingClientRect();
      if (rect.height > 0 && rect.bottom <= edge && rect.bottom > bottom) bottom = rect.bottom;
    }
    return Number.isFinite(bottom) ? Math.round(edge - bottom) : 0;
  });
  if (delta > 0) await scrollPageBy(page, delta);
};
/** 某个标题所在的整张卡片 */
const cardOf = (page, heading) => page.getByRole("heading", { name: heading, exact: true }).locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]");
const loadSamples = async (page) => {
  await settings(page, "数据与备份");
  await page.getByRole("button", { name: "载入示例数据" }).click();
  await page.getByText("示例数据已载入").waitFor();
  await quiet(page);
};
/** 新开一页，时间定好，等第一屏出来（一打开是 AI 助手） */
const newPage = async (context) => {
  const page = await context.newPage();
  await page.clock.setFixedTime(NOW);
  await page.goto(BASE, { waitUntil: "networkidle" });
  await input(page).waitFor({ timeout: 15_000 });
  return page;
};
/** 从定下的那一天往后数几天的日期（按北京时间算） */
const daysAfter = (days) => new Date(NOW.getTime() + days * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10);
/** 把一张卡片滚到最上面再截图 */
const shootCard = async (page, card, name) => {
  await card.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await hideCutRows(page, card);
  await shot(page, name);
};
/** 一块内容在截图里占的百分比（推广页和推广图按这组数从截图里把它裁出来）。padTop：便签顶上的胶带伸在卡片外面，往上多留一点 */
const frameOf = (locator, padTop = 0) =>
  locator.evaluate((element, pad) => {
    const rect = element.getBoundingClientRect();
    const f = (value) => Math.round(value * 100) / 100;
    return `--l:${f((rect.left / innerWidth) * 100)};--t:${f(((rect.top - pad) / innerHeight) * 100)};--r:${f((rect.right / innerWidth) * 100)};--b:${f((rect.bottom / innerHeight) * 100)}`;
  }, padTop);
/** 对话滚到底时卡片顶不到最上面，上沿会压着上面的半行字（半个气泡最难看）：把被上沿切到的那些行藏掉，那里留成空白。
 *  只藏“露出一半”的；整行都在上沿上面的本来就看不见，整行都在上沿下面的照常留着。
 *  页头是吸顶的、不透明：看得见的上沿是页头的底边（不是屏幕顶边），按它算 */
const hideCutRows = (page, card) =>
  card.evaluate((element) => {
    const row = element.closest('.chat-row');
    if (!row) return;
    const head = element.closest('main')?.querySelector('.page-head');
    const edge = head ? head.getBoundingClientRect().bottom : 0;
    for (let sibling = row.parentElement?.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      const rect = sibling.getBoundingClientRect();
      if (rect.bottom > edge + 2 && rect.top < edge + 2) sibling.style.visibility = 'hidden';
    }
  });
/** 切换外观主题，等页面换完 */
const pickTheme = async (page, name, expected) => {
  await settings(page, "外观");
  const radio = page.getByRole("radio", { name });
  await radio.scrollIntoViewIfNeeded();
  await radio.click();
  await page.getByRole("radiogroup", { name: "主题" }).locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]").getByRole("button", { name: "保存", exact: true }).click();
  // 等提示条出来（说明保存了）、页面换完主题、提示条走掉
  await page.locator(".z-\\[90\\]").getByText("已保存").waitFor();
  await page.waitForFunction((want) => document.documentElement.dataset.theme === want, expected, { timeout: 10_000 });
  await page.waitForTimeout(400);
  await quiet(page);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const contextOptions = { viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-CN", timezoneId: "Asia/Shanghai" };

try {
  // ───────────── 网页里的各个界面 ─────────────
  console.log("网页里的界面");
  const page = await newPage(await browser.newContext(contextOptions));
  await loadSamples(page);

  // 计划：第一屏，带着“今天的建议”
  await tab(page, "计划");
  await page.getByText("今日安排").waitFor();
  await page.getByTestId("daily-plan").waitFor({ timeout: 20_000 });
  await quiet(page);
  // 便签是带着缩放弹进来的，没走完时它的标题正好被量成压着导航栏，会被 clearBehindNav 一起藏掉：先等动画走完再量
  await animationsDone(page.getByTestId("daily-plan"));
  await clearBehindNav(page);
  await shot(page, "plan");
  // 这一行只是对一对位置：推广页和推广图裁“今天的建议”用的是 promo-shots 里滚到那张便签拍的 advice，以那边打印的取景为准
  console.log(`  取景（建议卡，第一屏里露出的这一截）：${await frameOf(page.getByTestId("daily-plan"), 14)}`);

  // 记账：先设好每月预算、加两条周期账单。合计下面那张预算卡才在；弹层也拍一张
  await tab(page, "记账");
  await page.getByRole("heading", { name: "记账", exact: true }).waitFor();
  const budgetCard = page.getByTestId("ledger-budget");
  await budgetCard.waitFor();
  await budgetCard.click();
  const budgetSheet = page.getByRole("dialog", { name: "预算与周期账单" });
  await budgetSheet.getByRole("spinbutton", { name: "每月预算" }).fill("6000");
  await budgetSheet.getByRole("button", { name: "保存", exact: true }).click();
  await budgetSheet.getByText("现在是每月 6,000.00").waitFor();
  for (const [title, amount, day, category] of [["房租", "2200", "1", "居家"], ["视频会员", "25", "5", "娱乐"]]) {
    await budgetSheet.getByRole("button", { name: "添加", exact: true }).click();
    const add = page.getByRole("dialog", { name: "添加周期账单" });
    await add.getByRole("textbox", { name: "名称" }).fill(title);
    await add.getByRole("spinbutton", { name: "每月多少钱" }).fill(amount);
    await add.getByRole("button", { name: `每月 ${day} 号` }).click();
    await add.getByLabel("记在哪个分类").selectOption(category);
    await add.getByRole("button", { name: "加进来" }).click();
    await budgetSheet.getByRole("button", { name: `周期账单：${title}` }).waitFor();
  }
  await quiet(page);
  await shot(page, "budget");
  await page.keyboard.press("Escape");
  await budgetSheet.waitFor({ state: "detached" });
  await alignAboveNav(page);
  await clearBehindNav(page);
  await shot(page, "ledger");

  // 对话：记一笔账并确认、查账、排一件事、记住一句偏好
  await assistant(page);
  await shown(page).getByText("想做什么，直接说。").waitFor();
  await say(page, "记一笔午饭 32，地铁 4 块");
  await shown(page).getByTestId("actions-card").last().waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "确认，保存 2 项" }).click();
  await page.getByText(/已保存：2 笔账已写入账本/).waitFor();
  // 确认之后卡片上留着“撤销”：拍一张
  await quiet(page);
  await shootCard(page, shown(page).getByTestId("actions-done").last(), "undo");
  await say(page, "这个月花了多少");
  await page.getByText(/12 月 1 日到现在/).waitFor({ timeout: 20_000 });
  await assistantDone(page);
  await say(page, "提醒我明天下午 3 点去取快递");
  await shown(page).getByTestId("plan-card").last().waitFor({ timeout: 20_000 });
  await assistantDone(page);
  await quiet(page);
  // 这张要放进推广图的手机框里：上沿别切着半行，导航栏后面也别压着半行
  await cleanChatTop(page, shown(page).getByTestId("plan-card").last());
  await clearBehindNav(page);
  await shot(page, "assistant");
  // 推广页从这张里裁出整张计划便签，推广图裁出它的上半截（到第一栏的底边为止）：把取景打出来
  const planNote = shown(page).getByTestId("plan-card").last();
  const wholeNote = await frameOf(planNote, 14);
  const firstBlock = await frameOf(planNote.locator(".rounded-\\[14px\\]").first());
  console.log(`  取景（计划卡）：${wholeNote}`);
  console.log(`  取景（计划卡上半）：${wholeNote.replace(/--b:[\d.]+$/, firstBlock.match(/--b:[\d.]+$/)[0])}`);

  // 一句话记生活：拍那张等确认的卡片。这里不确认，后面的截图就不受它影响
  await say(page, "昨晚睡了七个半小时，今天跑步三十分钟，走了八千步，打卡睡前阅读");
  const lifeCard = shown(page).getByTestId("actions-card").last();
  await lifeCard.getByText("待确认的生活记录").waitFor({ timeout: 20_000 });
  await assistantDone(page);
  await quiet(page);
  // 对话不会自己滚到这张卡片，得先把它滚上来
  await shootCard(page, lifeCard, "life-log");

  await say(page, "记住我不吃香菜");
  await shown(page).getByText(/我记下了：不吃香菜/).waitFor({ timeout: 20_000 });
  await assistantDone(page);

  // 一件没说时间的待办（示例数据里没有，后面拍便利贴要用）
  await say(page, "记一个待办：给妈妈买生日礼物");
  const todoCard = shown(page).getByTestId("plan-card").last();
  await todoCard.getByText("给妈妈买生日礼物").first().waitFor({ timeout: 20_000 });
  await todoCard.getByRole("button", { name: /^确认，加入 \d+ 项$/ }).click();
  await page.getByText(/项已加入 .*的待办/).last().waitFor({ timeout: 20_000 });
  await quiet(page);

  // 设置：助手记忆（连同从记录里看出来的习惯）
  await settings(page, "助手记忆");
  const memoryCard = cardOf(page, "助手记忆");
  await memoryCard.locator('[data-testid="memory-list"]').waitFor();
  await memoryCard.locator("summary").click();
  await shootCard(page, memoryCard, "memory");

  // 设置：导出备份
  await settings(page, "数据与备份");
  await page.getByRole("button", { name: "导出备份" }).click();
  const exporter = page.getByRole("dialog", { name: "导出备份" });
  await exporter.waitFor();
  await shot(page, "backup");
  await exporter.getByRole("button", { name: "关闭", exact: true }).click();

  // 计划页右上角的菜单：身体数据、每日回顾、周报、回忆收在这里。先拍菜单，再进到身体趋势和每日回顾
  await planHome(page);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("dialog", { name: "更多" }).waitFor();
  await quiet(page);
  await shot(page, "plan-menu");
  await page.getByTestId("plan-menu").getByRole("button", { name: "身体数据", exact: true }).click();
  await page.getByText("趋势", { exact: true }).waitFor();
  await shot(page, "health");
  await planSection(page, "每日回顾");
  await page.getByRole("button", { name: "写今日总结" }).click();
  await page.getByText("给你的建议").waitFor({ timeout: 20_000 });
  await shot(page, "review");

  // 计划页上的打卡卡进到习惯打卡。建两个习惯，昨天和今天各打一次卡，拍得出连续天数
  await planSection(page, "习惯打卡");
  const tracker = page.getByTestId("habit-tracker");
  for (const name of ["睡前阅读", "拉伸"]) {
    await tracker.getByRole("button", { name: "添加习惯" }).click();
    const form = page.getByRole("dialog", { name: "添加习惯" });
    await form.getByRole("textbox", { name: "习惯名称" }).fill(name);
    await form.getByRole("button", { name: "添加", exact: true }).click();
    await tracker.getByRole("button", { name: `${name} · 今天` }).waitFor();
  }
  for (const name of ["睡前阅读", "拉伸"]) {
    await tracker.getByRole("button", { name: `${name} · 昨天` }).click();
    await tracker.getByRole("button", { name: `${name} · 今天` }).click();
  }
  await tracker.getByText("今天已打卡 2 / 2").waitFor();
  await quiet(page);
  await shot(page, "habits");

  // 热力图和成就要有日子才看得出样子：并进来一份一个多月的打卡记录（睡前阅读几乎每天，拉伸一周三次，背单词从本月开始）
  {
    /** 往前数 from 到 to 天（0 是定下的那一天） */
    const offsets = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    const habits = [
      { title: "睡前阅读", dates: offsets(-26, 0).filter((n) => ![-18, -9].includes(n)).map(daysAfter) },
      { title: "拉伸", dates: offsets(-41, 0).filter((n) => [1, 3, 6].includes(new Date(`${daysAfter(n)}T00:00:00Z`).getUTCDay())).map(daysAfter) },
      { title: "背单词", dates: offsets(-11, 0).map(daysAfter) },
    ];
    const fixture = { format: "shiguang-selective-backup", version: 2, appName: "拾光", exportedAt: NOW.toISOString(), sections: { habits } };
    await settings(page, "数据与备份");
    await page.locator('input[type="file"][accept*="json"]').setInputFiles({ name: "打卡记录.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)) });
    const importer = page.getByRole("dialog", { name: "导入备份" });
    await importer.getByRole("button", { name: "合并导入", exact: true }).click();
    await importer.waitFor({ state: "detached" });
    await planSection(page, "习惯打卡");
    await page.getByText("今天已打卡 3 / 3").waitFor();
    await quiet(page);
    await page.getByTestId("habit-heatmap").evaluate((element) => element.scrollIntoView({ block: "center" }));
    await shot(page, "habit-heatmap");
  }

  // 计划页的菜单里：周报（这一周有示例记录和刚打的卡），和回忆里的搜索结果
  await planSection(page, "周报");
  await page.getByTestId("report-card").waitFor({ timeout: 20_000 });
  await quiet(page);
  await shot(page, "report");
  await planSection(page, "回忆");
  await page.getByLabel("搜索记录").fill("英语");
  await page.getByRole("group", { name: "按类别筛选" }).getByRole("button", { name: /^日程 \d+$/ }).waitFor({ timeout: 20_000 });
  await quiet(page);
  await shot(page, "recall");

  // 菜单里的倒数日：一个就在今天（每年都过）、一个明天（每年都过）、一个十几天后（不重复）
  await planSection(page, "倒数日");
  const countdowns = page.getByTestId("countdown-list");
  for (const [title, offset, yearly] of [["领证纪念日", 0, true], ["妈妈生日", 1, true], ["考研初试", 14, false]]) {
    await countdowns.getByRole("button", { name: "添加", exact: true }).click();
    const form = page.getByRole("dialog", { name: "添加倒数日" });
    await form.getByRole("textbox", { name: "名称" }).fill(title);
    await form.getByLabel("日期").fill(daysAfter(offset));
    if (yearly) await form.getByRole("switch", { name: "每年这一天都过" }).click();
    await form.getByRole("button", { name: "记下来", exact: true }).click();
    await countdowns.getByTestId("countdown-item").filter({ hasText: title }).waitFor();
  }
  await quiet(page);
  await shot(page, "countdown");

  // 计划页上的“留意”：今天和明天的两个日子在里面
  await planHome(page);
  const notices = page.getByTestId("plan-notices");
  await notices.waitFor({ timeout: 20_000 });
  await notices.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await quiet(page);
  await shot(page, "notices");

  // 计划：便利贴，和“今天的建议”过目的那一页
  await planHome(page);
  await page.locator("main:visible").getByRole("button", { name: /给妈妈买生日礼物/ }).first().click();
  const note = page.getByRole("dialog", { name: "便利贴" });
  await note.waitFor();
  await note.getByRole("textbox", { name: "备注", exact: true }).fill("礼盒要包一下，别忘了带贺卡");
  await shot(page, "sticky-note");
  await note.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已写在便利贴上").waitFor();
  await quiet(page);
  await page.getByTestId("daily-plan").getByRole("button", { name: "看看安排" }).click();
  const planSheet = page.getByRole("dialog", { name: "今天的建议" });
  await planSheet.waitFor();
  await shot(page, "daily-plan");
  await planSheet.getByRole("button", { name: "关闭", exact: true }).click();

  // 设置：对话主题。先拍四种样式的小预览；纯文字那张新开一页只问一句，画面干净、说话人前缀也看得清
  await settings(page, "对话主题");
  await page.getByRole("radiogroup", { name: "对话主题" }).waitFor();
  await shot(page, "chat-theme");
  {
    const plain = await newPage(await browser.newContext(contextOptions));
    await loadSamples(plain);
    await settings(plain, "对话主题");
    await plain.getByRole("radio", { name: "纯文字" }).click();
    await plain.getByRole("button", { name: "保存", exact: true }).click();
    await plain.getByText("已保存", { exact: true }).waitFor();
    await quiet(plain);
    await assistant(plain);
    await say(plain, "这个月花了多少");
    await plain.getByText(/12 月 1 日到现在/).first().waitFor({ timeout: 20_000 });
    await assistantDone(plain);
    // 气泡是从透明淡入的：等这一页的入场动画都放完再截
    await plain.waitForFunction(
      () =>
        [...document.querySelectorAll("main")]
          .filter((m) => m.getBoundingClientRect().width > 0)
          .every((main) => [...main.querySelectorAll(".bubble")].every((b) => Number(getComputedStyle(b).opacity) > 0.99)),
      null,
      { timeout: 10_000 },
    );
    await plain.locator("main:visible").evaluate((el) => el.scrollTo({ top: 0 }));
    await quiet(plain);
    await shot(plain, "chat-plain");
    await plain.close();
  }

  // 深色主题
  await pickTheme(page, /^深色/, "dark");
  await planHome(page);
  await page.getByText("今日安排").waitFor();
  await shot(page, "dark");

  // 外观：一屏主题和背景（新开一页，不带到后面去的设置）。再选一套带背景的看看计划页
  {
    const look = await newPage(await browser.newContext(contextOptions));
    await loadSamples(look);
    await settings(look, "外观");
    await look.getByRole("radiogroup", { name: "主题" }).waitFor();
    await shot(look, "appearance");
    await look.getByRole("radiogroup", { name: "主题" }).getByRole("radio", { name: "薄荷", exact: true }).click();
    await look.getByRole("radiogroup", { name: "主题" }).locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]").getByRole("button", { name: "保存", exact: true }).click();
    await look.locator(".z-\\[90\\]").getByText("已保存").waitFor();
    await look.waitForFunction(() => document.documentElement.dataset.theme === "mint" && document.documentElement.dataset.bg === "mint", null, { timeout: 10_000 });
    await look.waitForTimeout(400);
    await quiet(look);
    await tab(look, "计划");
    await look.getByText("今日安排").waitFor();
    await shot(look, "theme-mint");
    await look.close();
  }

  // ───────────── 应用里才有的：语音对话 ─────────────
  console.log("应用里才有的界面");
  // 假的原生桥要在页面加载之前装上
  const appContext = await browser.newContext(contextOptions);
  await appContext.addInitScript(installFakeBridge);
  const app = await newPage(appContext);
  await loadSamples(app);
  // 这台假手机像国行机：没有系统自带的识别，所以点话筒走内置的离线识别
  await app.evaluate(() => Object.assign(window.__native.flags, { mic: "granted", recognizer: false, offline: true, offlineReady: true }));
  await assistant(app);
  // 页头没有大标题了（1.9.1 起）：等页头出现
  await shown(app).locator(".page-head").waitFor({ timeout: 20_000 });
  await say(app, "今天有什么安排");
  await shown(app).getByText("参考了本机记录").first().waitFor({ timeout: 20_000 });
  await assistantDone(app);
  await app.getByTestId("voice-mic").click();
  await app.getByText(/正在听/).waitFor({ timeout: 10_000 });
  await app.evaluate(() => window.__native.recordingPartial(["记 一笔"]));
  await app.evaluate(() => window.__native.recordingPartial(["记 一笔", "午饭 二十 块"]));
  await app.getByTestId("voice-bar").getByText("记一笔，午饭二十块").waitFor({ timeout: 10_000 });
  await shot(app, "voice");

  // ───────────── 门面图 ─────────────
  console.log("门面图");
  const picture = async (file) => `data:image/png;base64,${(await readFile(file)).toString("base64")}`;
  const [plan, chat, ledger, icon] = await Promise.all([
    picture(path.join(OUT, "plan.png")),
    picture(path.join(OUT, "assistant.png")),
    picture(path.join(OUT, "ledger.png")),
    picture(path.join(ROOT, "web", "public", "icon-512.png")),
  ]);
  /** 一台“手机”：深色的边框里放一张截图。截图最底下导航栏下面还露着一小条内容（导航是浮在页面上的），
   *  框里把这一条裁掉：图按高度撑满再往下多出一截，多出来的那截落在框外 */
  const phone = (source, left, top, tilt, front = false) =>
    `<div style="position:absolute;left:${left}px;top:${top}px;width:336px;height:727px;padding:9px;border-radius:46px;background:#17171a;box-shadow:0 30px 70px rgba(40,20,10,.28);transform:rotate(${tilt}deg) scale(${front ? 1 : 0.94});${front ? "z-index:2" : ""}"><div style="height:689px;border-radius:38px;overflow:hidden"><img src="${source}" style="display:block;width:318px;height:701px;object-fit:cover;object-position:center top"></div></div>`;
  const poster = await browser.newPage({ viewport: { width: 1800, height: 1080 }, deviceScaleFactor: 1 });
  await poster.setContent(
    `<!doctype html><html lang="zh-CN"><body style="margin:0;width:1800px;height:1080px;overflow:hidden;position:relative;background:linear-gradient(135deg,#fcfbf9 0%,#f4efe9 55%,#ede4da 100%);color:#1b1b1d;font-family:'PingFang SC','HarmonyOS Sans SC','MiSans','Microsoft YaHei','Noto Sans SC',system-ui,sans-serif">
<div style="position:absolute;left:-260px;top:-300px;width:820px;height:820px;border-radius:50%;background:radial-gradient(circle,#f5d9cf 0%,rgba(245,217,207,0) 70%)"></div>
<div style="position:absolute;right:-200px;bottom:-360px;width:900px;height:900px;border-radius:50%;background:radial-gradient(circle,#e9dccf 0%,rgba(233,220,207,0) 70%)"></div>
<div style="position:absolute;left:120px;top:226px;width:620px">
<img src="${icon}" width="132" height="132" style="border-radius:34px;box-shadow:0 18px 40px rgba(60,30,20,.16)">
<div style="margin-top:40px;font-family:'Songti SC','STSong','Noto Serif SC','Source Han Serif SC','SimSun',Georgia,serif;font-size:118px;line-height:1;letter-spacing:10px">拾光</div>
<div style="margin-top:26px;font-size:34px;letter-spacing:4px;color:#5c5650">个人生活助手</div>
<div style="margin-top:44px;font-size:26px;line-height:2;color:#3d3936">说几句话，把一天排好，到点提醒<br>记账、识图、每日总结，都在一个对话框里<br><span style="color:#c8553d">没有账号，数据默认只留在你的手机里</span></div>
</div>
<div style="position:absolute;left:780px;top:0;width:960px;height:1080px">${phone(ledger, 0, 236, -5)}${phone(plan, 624, 236, 5)}${phone(chat, 312, 168, 0, true)}</div>
</body></html>`,
    { waitUntil: "load" },
  );
  await poster.evaluate(() => document.fonts.ready);
  await poster.screenshot({ path: path.join(OUT, "hero.jpg"), type: "jpeg", quality: 90 });
  console.log("  hero.jpg");
} catch (err) {
  // 出错时留下现场：最后操作的那一页截一张图、打印页面上的文字，方便对照（放在系统临时目录里）
  const last = browser.contexts().at(-1)?.pages().at(-1);
  if (last) {
    const file = path.join(os.tmpdir(), "readme-shots-fail.png");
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
