// 浏览器走查：用本机的 Chrome（无头）把应用的主要流程点一遍，记录控制台报错并截图。
// 前置：先 npm run build，再在另一个终端运行 npm run preview（端口 5180）。
// 运行：npm run walkthrough      截图输出到 demo-shots/
import { chromium } from "playwright-core";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeBridge } from "./fake-native-bridge.mjs";

const BASE = process.env.APP_URL ?? "http://127.0.0.1:5180";
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../demo-shots");
const PHONE = { width: 390, height: 844 };

let failed = 0;
let passed = 0;
const check = (condition, label, detail) => {
  if (condition) {
    passed += 1;
    return;
  }
  failed += 1;
  console.error(`  ✗ ${label}`, detail === undefined ? "" : typeof detail === "string" ? detail : JSON.stringify(detail));
};
let stepNo = 0;
async function step(name, run) {
  const before = failed;
  stepNo += 1;
  try {
    await run();
  } catch (err) {
    failed += 1;
    // 带上 Playwright 调用记录的前几行：点不动的时候，里面写着是没显示、还在动，还是被别的元素挡住了
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`  ✗ 抛出了异常：${reason.split("\n").slice(0, 12).map((line) => line.slice(0, 220)).join("\n    ")}`);
    // 失败时留下现场：一张截图和页面上的文字，方便对照
    const file = path.join(OUT, `fail-${String(stepNo).padStart(2, "0")}.png`);
    await page.screenshot({ path: file }).catch(() => {});
    const text = await page.locator("body").innerText().catch(() => "");
    console.error("  页面文字末尾：", text.slice(-260).replace(/\s+/g, " "));
    console.error("  截图：", file);
  }
  console.log(failed === before ? `✓ ${name}` : `✗ ${name}`);
}

// 只清掉自己上次的截图。native/ 是应用内走查的截图，别动：否则先跑应用内走查再跑这一套，那边的截图就没了
for (const name of await readdir(OUT).catch(() => [])) {
  if (name !== "native") await rm(path.join(OUT, name), { recursive: true, force: true });
}
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-CN", timezoneId: "Asia/Shanghai", acceptDownloads: true });
// 后面“今天的建议”那一步会换到一个把时间定在上午的新页面上，所以用 let
let page = await context.newPage();

const consoleErrors = [];
const pageErrors = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (err) => pageErrors.push(String(err)));

/** 截图前先等一会儿：让入场动画走完，截下来的才是停稳后的样子 */
const settle = () => page.waitForTimeout(700);
/** 只截当前一屏 */
const shot = async (name) => {
  await settle();
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};
/** 截整页：先把视口拉到和内容一样高，吸底的元素才会画在该在的位置。
 *  页面在 main.page-scroll 里自己滚（不是文档在滚），所以要量那一块的内容高度 */
async function shotFull(name) {
  await settle();
  const height = await page.evaluate(() => {
    const scroller = [...document.querySelectorAll("main")].find((m) => m.getBoundingClientRect().width > 0);
    return Math.max(document.documentElement.scrollHeight, scroller ? scroller.scrollHeight + 120 : 0);
  });
  await page.setViewportSize({ width: PHONE.width, height: Math.min(4600, Math.max(PHONE.height, height)) });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  await page.setViewportSize(PHONE);
  await page.waitForTimeout(150);
}
const tab = (label) => page.locator('nav[aria-label="主导航"]').getByRole("button", { name: label, exact: true }).click();
const settings = async (name) => {
  await tab("设置");
  await page.getByTestId("settings-index").getByRole("button", { name, exact: true }).click();
};
// 限定在底部导航里：助手页标题旁的问号写着「说明：AI 助手现在怎么回答」，不限定会撞名
const assistant = () => page.locator('nav[aria-label="主导航"]').getByRole("button", { name: "AI 助手" }).click();
const input = () => page.getByPlaceholder("想做什么、想问什么");
/** 助手页一直挂在文档里（切走时只是藏起来），所以找当前页面上的元素时要限定在看得见的那一块 */
const shown = () => page.locator("main:visible");
const say = async (text) => {
  await input().fill(text);
  await input().press("Enter");
};
/** 看得见的那一页有没有横向溢出。页面在 main.page-scroll 里滚，文档本身不再变宽，两个都量 */
const noOverflow = () =>
  page.evaluate(() => {
    const scroller = [...document.querySelectorAll("main")].find((m) => m.getBoundingClientRect().width > 0);
    const doc = document.documentElement.scrollWidth <= window.innerWidth + 1;
    const inner = !scroller || scroller.scrollWidth <= scroller.clientWidth + 1;
    return doc && inner;
  });
const bodyText = () => page.locator("body").innerText();
/** 把一块里看得见的问号逐个点开，收齐里面的说明（点开后按 Esc 关掉）。说明不点开时不在页面文字里 */
async function hintTexts(scope) {
  const dots = scope.getByTestId("hint");
  const out = [];
  for (let i = 0; i < (await dots.count()); i++) {
    const dot = dots.nth(i);
    if (!(await dot.isVisible())) continue;
    await dot.click();
    const bubble = page.getByTestId("hint-bubble");
    await bubble.waitFor();
    out.push(await bubble.innerText());
    await page.keyboard.press("Escape");
    await bubble.waitFor({ state: "detached" });
  }
  return out.join("\n");
}
/** 从今天起 n 天后的日期（YYYY-MM-DD） */
const wantDate = (n) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

await page.goto(BASE, { waitUntil: "networkidle" });

await step("空应用的第一眼", async () => {
  await page.getByText("今天还是一张白纸").waitFor({ timeout: 15_000 });
  const nav = await page.locator('nav[aria-label="主导航"]').innerText();
  for (const label of ["今天", "记账", "数据", "设置"]) check(nav.includes(label), `底部导航有「${label}」`, nav.replace(/\s+/g, " "));
  check(!nav.includes("回顾"), "回顾不再单独占一个标签（并进了「数据」）", nav.replace(/\s+/g, " "));
  // 浅色主题的底色：中性的一张白纸，不带一点黄
  const paper = await page.evaluate(() => getComputedStyle(document.querySelector(".app-shell")).backgroundColor.match(/\d+/g).map(Number));
  check(paper[0] >= 240 && Math.abs(paper[0] - paper[2]) <= 2, "浅色主题是白底，不偏黄", paper);
  check((await page.evaluate(() => document.documentElement.dataset.theme)) === "light", "默认是浅色主题");
  check(await noOverflow(), "没有横向溢出");
  check((await bodyText()).includes("现在由本机的规则理解你的话") === false, "今天页不显示助手的状态");
  await shot("01-today-empty");
});

await step("加到主屏幕（PWA）：清单、图标和离线缓存都在", async () => {
  const manifest = await page.evaluate(() => fetch("./manifest.webmanifest").then((r) => r.json()).catch(() => null));
  check(manifest?.name === "拾光 · 生活助手" && manifest.display === "standalone" && Array.isArray(manifest.icons) && manifest.icons.length >= 2, "界面清单齐全", manifest);
  const link = await page.evaluate(() => document.querySelector('link[rel="manifest"]')?.getAttribute("href"));
  check(link === "./manifest.webmanifest", "页面声明了清单", link);
  const apple = await page.evaluate(() => document.querySelector('meta[name="apple-mobile-web-app-capable"]')?.getAttribute("content"));
  check(apple === "yes", "iPhone 上可以全屏运行", apple);
  await page
    .waitForFunction(() => navigator.serviceWorker.getRegistrations().then((list) => list.length > 0), null, { timeout: 10_000 })
    .catch(() => undefined);
  const scopes = await page.evaluate(() => navigator.serviceWorker.getRegistrations().then((list) => list.map((r) => r.scope)));
  check(scopes.length > 0, "注册了离线缓存", scopes);
});

await step("载入示例数据", async () => {
  await settings("数据与备份");
  await page.getByRole("button", { name: "载入示例数据" }).click();
  await page.getByText("示例数据已载入").waitFor();
  await tab("今天");
  await page.getByText("今日安排").waitFor();
  const text = await bodyText();
  check(text.includes("支出 ¥"), "今天页出现当日收支", text.slice(0, 400));
  check(text.includes("晨间快走"), "有示例行程");
  await shot("02-today-sample");
  await shotFull("02b-today-sample-full");
});

await step("记账页", async () => {
  await page.locator('[aria-label="当日收支"]').click();
  await page.getByRole("heading", { name: "记账", exact: true }).waitFor();
  const text = await bodyText();
  check(text.includes("支出都花在哪"), "有分类排行", text.slice(0, 600));
  check(text.includes("流水"), "有流水");
  check(/午饭|地铁通勤/.test(text), "示例账目在列表里");
  check(await noOverflow(), "没有横向溢出");
  await shot("03-ledger");
  await shotFull("03b-ledger-full");
});

await step("手动记一笔、改、删", async () => {
  // 悬浮按钮可以先拖到顺手的位置：按住挪一段，位置要记在本机
  const fab = page.getByRole("button", { name: "记一笔", exact: true });
  const before = await fab.boundingBox();
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 - 120, before.y + before.height / 2 - 140, { steps: 8 });
  await page.mouse.up();
  const after = await fab.boundingBox();
  check(after.x < before.x - 60 && after.y < before.y - 80, "记一笔的按钮拖到了新位置", { before, after });
  await page.getByRole("button", { name: "记一笔", exact: true }).click();
  await page.getByRole("dialog", { name: "记一笔" }).waitFor();
  check(true, "拖过之后再点，打开的还是记一笔的弹层");
  await page.getByLabel("金额").fill("23.5");
  await page.getByRole("dialog").getByRole("button", { name: "交通" }).click();
  await page.getByPlaceholder("例如：午饭、打车、日用品").fill("打车回家");
  await shot("04-ledger-sheet");
  await page.getByRole("button", { name: "记下来" }).click();
  await page.getByText("记好了").waitFor();
  await page.getByRole("button", { name: "编辑：打车回家" }).waitFor();
  check(true, "新账目出现在流水里");

  await page.getByRole("button", { name: "编辑：打车回家" }).click();
  await page.getByLabel("金额").fill("25");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已保存").waitFor();
  const row = page.getByRole("button", { name: "编辑：打车回家" });
  // “已保存”的提示比列表重绘早半秒：等这一行真的变了再读
  await row.filter({ hasText: "25.00" }).waitFor({ timeout: 10_000 });
  check((await row.innerText()).includes("25.00"), "改金额生效", await row.innerText());
  check((await row.innerText()).includes("交通"), "分类保存了");

  await row.click();
  await page.getByRole("button", { name: "删除这一笔" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
  await page.getByText("已删除").waitFor();
  // “已删除”的提示比列表重绘早一拍：等到这一行真的从页面里没了再下结论
  await page.getByRole("button", { name: "编辑：打车回家" }).waitFor({ state: "detached" });
  check(true, "删除后不在列表里");

  // 拖出来的位置要记住：刷新之后还在同一个地方
  const savedX = after.x;
  const savedY = after.y;
  await page.reload({ waitUntil: "networkidle" });
  await tab("记账");
  const restored = await page.getByRole("button", { name: "记一笔", exact: true }).boundingBox();
  check(Math.abs(restored.x - savedX) < 2 && Math.abs(restored.y - savedY) < 2, "刷新后按钮还在拖到的地方", { savedX, savedY, restored });
  await page.evaluate(() => localStorage.removeItem("shiguang-ledger-fab"));
  await page.reload({ waitUntil: "networkidle" });
  await tab("记账");
  const back = await page.getByRole("button", { name: "记一笔", exact: true }).boundingBox();
  check(back.x > restored.x + 60, "位置清掉之后回到右下角", back);
});

let ledgerCount = 0;
await step("助手：记一笔账", async () => {
  ledgerCount = await page.locator('button[aria-label^="编辑："]').count();
  await assistant();
  await shown().getByText("想做什么，直接说。").waitFor();
  check((await shown().locator(".bubble-other").count()) === 1, "空状态下先由助手说一句（气泡）");
  await shot("05-assistant-empty");
  await shown().getByRole("button", { name: /记一笔午饭 32，地铁 4 块/ }).click();
  const card = page.getByTestId("actions-card").last();
  await card.waitFor({ timeout: 20_000 });
  const cardText = await card.innerText();
  check(cardText.includes("待确认的账目") && cardText.includes("午饭") && cardText.includes("地铁"), "认出了两笔", cardText);
  check(cardText.includes("餐饮") && cardText.includes("交通"), "分类对了", cardText);
  check(cardText.includes("32.00") && cardText.includes("4.00"), "金额对了", cardText);
  check(!cardText.includes("确认后才会保存"), "标题“待确认的账目”自己说明还没写入，不再加问号");
  await shot("06-assistant-actions");
  await card.getByRole("button", { name: "确认，保存 2 项" }).click();
  await page.getByText(/已保存：2 笔账已写入账本/).waitFor();
  await tab("记账");
  // 等新记的那一笔出现，再数行数（ 示例数据里也有叫“午饭”的账，所以要连金额一起找 ）
  const lunch = page.locator('button[aria-label="编辑：午饭"]').filter({ hasText: "32.00" });
  await lunch.waitFor();
  const rows = await page.locator('button[aria-label^="编辑："]').count();
  check(rows === ledgerCount + 2, "账本多了两笔", { before: ledgerCount, after: rows });
  check((await lunch.count()) === 1, "午饭 32 元", await page.locator('button[aria-label="编辑：午饭"]').allInnerTexts());
});

await step("助手：对话里说“确认”，账真的写进账本", async () => {
  // 走查里用的是本机规则：先让它给出一笔“待确认的账”，再在对话里说“确认”
  const before = await page.locator('button[aria-label^="编辑："]').count();
  await assistant();
  await say("记一笔咖啡 8");
  const card = page.getByTestId("actions-card").last();
  await card.waitFor({ timeout: 20_000 });
  await say("确认");
  await shown().getByText(/好，都写进账本了/).waitFor({ timeout: 20_000 });
  const answer = await shown().getByText(/好，都写进账本了/).innerText();
  check(/咖啡/.test(answer) && /本月支出到 [\d,.]+ 元/.test(answer), "回答里是真正写进去的内容和本月合计", answer);
  await page.getByText(/已保存：1 笔账已写入账本/).waitFor({ timeout: 10_000 });
  check(true, "待确认的卡片换成了“已保存”");
  await shot("06b-assistant-confirm-text");
  await tab("记账");
  const coffee = page.locator('button[aria-label="编辑：咖啡"]').filter({ hasText: "8.00" });
  await coffee.waitFor();
  const rows = await page.locator('button[aria-label^="编辑："]').count();
  check(rows === before + 1, "账本里多了这一笔", { before, after: rows });
});

await step("助手：查账与问答", async () => {
  await assistant();
  await say("这个月花了多少");
  await page.getByText(/12 月 1 日到现在/).waitFor({ timeout: 20_000 });
  const answer = await page.getByText(/12 月 1 日到现在/).innerText();
  check(/支出 [\d,.]+ 元/.test(answer), "给出了支出合计", answer);
  await shot("07-assistant-answer");

  await say("这个月吃饭花了多少");
  await page.getByText(/「餐饮」/).waitFor({ timeout: 20_000 });
  check(true, "按分类查账");

  await say("昨晚睡了多久");
  await page.getByText(/睡了 \d+ 小时/).waitFor({ timeout: 20_000 });
  check(true, "回答睡眠");

  await say("明天有什么安排");
  await page.getByText(/明天（\d+月\d+日 周./).waitFor({ timeout: 20_000 });
  check(true, "回答日程");
  await shotFull("08-assistant-full");
});

/** 当前页面上所有计划卡片（便签），按出现的先后排。确认过的换成另一张，不在这里 */
const planCards = () => shown().getByTestId("plan-card");
/** 卡片标题下面那一行，写着排的是哪一天 */
const planDay = async (index) => planCards().nth(index).getByTestId("plan-day").innerText();

/** 等最新的一张计划卡片写好（还在想的时候是一串跳动的点，还不是卡片），把它返回出来 */
const lastPlan = async () => {
  const card = planCards().last();
  await card.waitFor({ timeout: 20_000 });
  return card;
};

await step("助手：加一条待办", async () => {
  await say("提醒我明天下午 3 点去取快递");
  const plan = await lastPlan();
  const planText = await plan.innerText();
  check(planText.includes("去取快递") && planText.includes("15:00"), "排出 15:00 取快递", planText);
  check(!planText.includes("待办事项"), "没有多出一项“待办事项”", planText);
  check(await plan.evaluate((el) => el.classList.contains("note-card")), "推荐写在便签卡片上");
  check(!planText.includes("这只是草案"), "标题“计划草案”自己说明是草案，不再加问号");
  await shot("09-assistant-plan");
  await plan.getByRole("button", { name: "确认，加入 1 项" }).click();
  await page.getByText(/1 项已加入/).waitFor();
  await tab("今天");
  await page.getByRole("button", { name: "后一天" }).click();
  await shown().getByText("去取快递").first().waitFor();
  check(true, "明天的日程里有取快递");
  await shot("10-tomorrow");
});

await step("助手：没说时间的记成待办，不替用户定时间", async () => {
  await assistant();
  await say("记一个待办：给妈妈买生日礼物");
  const card = await lastPlan();
  const text = await card.innerText();
  check(text.includes("给妈妈买生日礼物"), "记下了这件事", text);
  const todos = card.getByTestId("plan-todos");
  const todoText = (await todos.count()) === 1 ? await todos.innerText() : "";
  check(todoText.includes("给妈妈买生日礼物") && todoText.includes("待办 · 不提醒") && !/\d{2}:\d{2}/.test(todoText), "没说时间，就记成待办，没有替用户定时间", todoText);
  await shot("10b-assistant-todo");
  await card.getByRole("button", { name: /确认，加入 \d+ 项/ }).click();
  await page.getByText(/项已加入 .*的待办/).last().waitFor();
  await tab("今天");
  await page.locator("main:visible").getByText("给妈妈买生日礼物").first().waitFor();
  const todayText = await page.locator("main:visible").innerText();
  check(todayText.includes("待办") && todayText.includes("给妈妈买生日礼物"), "今天页多了一块待办", todayText.slice(0, 500));
  check(await noOverflow(), "没有横向溢出");
  await shot("10c-today-todo");
});

await step("助手：三天后的事记在三天后；没做完的待办跟着走", async () => {
  await assistant();
  await say("三天后记得续借图书馆的书");
  const card = await lastPlan();
  const text = await card.innerText();
  check(text.includes("续借图书馆的书"), "三天后的事也记下了", text);
  const [, month, day] = wantDate(3).split("-");
  const wantLabel = `${Number(month)}月${Number(day)}日`;
  const planDayText = await card.getByTestId("plan-day").innerText();
  check(planDayText.includes(wantLabel), "排在了三天后", { planDayText, wantLabel });
  await card.getByRole("button", { name: /确认，加入 \d+ 项/ }).click();
  await page.getByText(/项已加入 .*的待办/).last().waitFor();
  await tab("今天");
  for (let i = 0; i < 3; i += 1) await page.getByRole("button", { name: "后一天" }).click();
  await page.locator("main:visible").getByText("续借图书馆的书").first().waitFor();
  const later = await page.locator("main:visible").innerText();
  check(later.includes("给妈妈买生日礼物") && later.includes("没做完顺延过来"), "今天没做完的待办，到了三天后还在", later.slice(later.indexOf("待办"), later.indexOf("待办") + 300));
  await shot("10d-todo-three-days");
});

await step("助手：粘贴通知", async () => {
  await assistant();
  await page.getByRole("button", { name: "粘贴一条通知" }).first().click();
  const dialog = page.getByRole("dialog", { name: "粘贴一条通知" });
  await dialog.getByPlaceholder(/把通知正文贴到这里/).fill("【会议通知】周五下午 3 点在 3 楼会议室开项目周会，请准时参加。");
  await dialog.getByRole("button", { name: "识别里面要做的事" }).click();
  await page.getByText("从通知里认出了这件事").waitFor({ timeout: 20_000 });
  check(true, "认出了通知里的事");
});

await step("助手：回答写明参考了什么，并接得住追问", async () => {
  await say("今天有什么安排");
  // 回答下面留“参考了本机记录”几个字；读了哪些数据不展开，标签自己说明
  await shown().getByText("参考了本机记录").first().waitFor({ timeout: 20_000 });
  check(true, "回答下面标着“参考了本机记录”");
  await shot("09b-assistant-context");

  const before = await planCards().count();
  await say("提醒我后天下午 3 点去取快递");
  // 同一张卡片里，分析、重点、时间块都会提到这件事，认第一处就行
  await planCards().nth(before).getByText("去取快递").first().waitFor({ timeout: 20_000 });
  const firstDay = await planDay(before);
  await say("大后天呢");
  await planCards().nth(before + 1).waitFor({ timeout: 20_000 });
  const movedDay = await planDay(before + 1);
  const moved = await planCards().nth(before + 1).innerText();
  check(movedDay !== firstDay && moved.includes("15:00") && moved.includes("去取快递"), "“大后天呢”把同一件事挪到了大后天", { firstDay, movedDay, moved });
  await say("再加一个晚上拉伸");
  await planCards().nth(before + 2).waitFor({ timeout: 20_000 });
  const added = await planCards().nth(before + 2).innerText();
  check(added.includes("拉伸") && added.includes("去取快递") && (await planDay(before + 2)) === movedDay, "“再加一个晚上拉伸”加进了同一份计划", added);
  await shot("09c-assistant-followup");

  await say("给我点建议");
  await shown().getByText(/给你 \d+ 条建议/).waitFor({ timeout: 20_000 });
  check(true, "按记录给建议");
});

await step("身体数据", async () => {
  await tab("数据");
  await page.getByRole("heading", { name: "数据", exact: true }).waitFor();
  await page.getByRole("tab", { name: "身体数据" }).waitFor();
  await page.getByText("步数", { exact: true }).first().waitFor();
  const text = await bodyText();
  check(text.includes("趋势") && text.includes("记录"), "趋势和记录都在", text.slice(0, 300));
  check(await noOverflow(), "没有横向溢出");
  await shot("11-health");
  await shotFull("11b-health-full");
});

await step("回顾：写每日总结（在「数据」页里）", async () => {
  await page.getByRole("tab", { name: "每日回顾" }).click();
  await page.getByRole("button", { name: "写今日总结" }).click();
  await page.getByText("给你的建议").waitFor({ timeout: 20_000 });
  const text = await bodyText();
  for (const area of ["学习", "运动", "身体", "工作", "消费"]) check(text.includes(area), `总结里有「${area}」`);
  check(/消费[\s\S]{0,80}元/.test(text), "消费部分有金额", text.slice(text.indexOf("消费") - 20, text.indexOf("消费") + 80));
  check((await page.getByRole("heading", { name: "数据", exact: true }).count()) === 1, "总结在「数据」页里面，不是单独的一页");
  await shotFull("12-review-full");
  // 切回身体数据，总结收起来；翻到前一天还能给那天补写
  await page.getByRole("tab", { name: "身体数据" }).click();
  await page.getByText("趋势", { exact: true }).waitFor();
  check((await bodyText()).includes("给你的建议") === false, "切回身体数据后总结收起来");
  await page.getByRole("tab", { name: "每日回顾" }).click();
  await page.getByRole("button", { name: "前一天" }).click();
  // 示例数据里昨天已经有一篇总结；再往前一天是没有的，可以补写
  await page.getByRole("button", { name: "前一天" }).click();
  await page.getByRole("button", { name: "为这一天写总结" }).waitFor();
  check(true, "可以给前一天写总结");
  await page.getByRole("button", { name: "回到今天" }).click();
  await page.getByRole("button", { name: "重新写" }).waitFor();
});

/** 今天页里某件待办的那一行（点下去贴出便利贴的按钮） */
const todoRow = (title) => page.locator("main:visible").getByRole("button", { name: new RegExp(title) }).first();

await step("便利贴：点一下待办，在上面写备注", async () => {
  await tab("今天");
  await todoRow("给妈妈买生日礼物").click();
  const dialog = page.getByRole("dialog", { name: "便利贴" });
  await dialog.waitFor();
  const note = await dialog.innerText();
  check(note.includes("给妈妈买生日礼物") && note.includes("不限时间，不提醒"), "贴出来的是这件待办", note);
  await dialog.getByRole("textbox", { name: "备注", exact: true }).fill("礼盒要包一下，别忘了带贺卡");
  await shot("12b-sticky-note");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已写在便利贴上").waitFor();
  await page.locator("main:visible").getByText("礼盒要包一下，别忘了带贺卡").first().waitFor();
  check(true, "备注跟在这件待办后面");
  // 再点开：写过的还在
  await todoRow("给妈妈买生日礼物").click();
  await dialog.waitFor();
  check((await dialog.getByRole("textbox", { name: "备注", exact: true }).inputValue()) === "礼盒要包一下，别忘了带贺卡", "再点开，写过的还在");
  // 便利贴上的“更多设置”进到完整的编辑
  await dialog.getByRole("button", { name: "更多设置" }).click();
  await page.getByRole("dialog", { name: "编辑待办" }).waitFor();
  check((await page.getByRole("dialog", { name: "便利贴" }).count()) === 0, "进了编辑之后便利贴收起，一次只开一个弹层");
  check((await page.getByRole("switch", { name: "不限时间" }).getAttribute("aria-checked")) === "true", "编辑里也是不限时间");
  check((await page.getByRole("dialog", { name: "编辑待办" }).locator("textarea").inputValue()) === "礼盒要包一下，别忘了带贺卡", "备注在编辑里也能改");
  await page.getByRole("dialog", { name: "编辑待办" }).getByRole("button", { name: "取消" }).click();
  await shot("12c-today-note");
});

/** 设置页“助手记忆”那张卡片 */
const memoryCard = () => page.getByRole("heading", { name: "助手记忆", exact: true }).locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]");
/** 设置页“助手记忆”里已经记住的清单 */
const memoryList = () => memoryCard().locator('[data-testid="memory-list"]');
/** 等助手这一轮说完：输入框里随便放一个字，发送按钮能点了就是说完了 */
const assistantDone = async () => {
  await input().fill("·");
  await page.waitForFunction(
    () => {
      const button = document.querySelector('button[aria-label="发送"]');
      return button instanceof HTMLButtonElement && !button.disabled;
    },
    null,
    { timeout: 20_000 },
  );
  await input().fill("");
};

await step("助手记忆：说到的偏好记下了，设置里看得到、删得掉", async () => {
  await assistant();
  await say("记住我不吃香菜");
  await shown().getByText(/我记下了：不吃香菜/).waitFor({ timeout: 20_000 });
  check(true, "对话里说到偏好：助手记下了，并说了一声");
  await assistantDone();
  await say("你记得我什么");
  await shown().getByText(/你说过的，我都记着/).waitFor({ timeout: 20_000 });
  const recalled = await shown().getByText(/你说过的，我都记着/).innerText();
  check(recalled.includes("不吃香菜"), "问它记得什么：答得上来", recalled);
  await shot("12d-assistant-remembered");
  await assistantDone();

  await settings("助手记忆");
  await memoryCard().scrollIntoViewIfNeeded();
  await memoryList().waitFor();
  const list = await memoryList().innerText();
  check(list.includes("偏好") && list.includes("不吃香菜") && list.includes("对话里说的") && list.includes("当时说的是：「记住我不吃香菜」"), "设置里看得到这一条：类别、从哪来的、当时怎么说的", list);
  check((await memoryCard().getByRole("switch", { name: "记住对话里说的话" }).getAttribute("aria-checked")) === "true", "“记住对话里说的话”默认开着");

  // 自己添加一条
  await memoryCard().getByPlaceholder("比如：周三晚上要去健身房").fill("周三晚上要去健身房");
  await memoryCard().getByRole("combobox").selectOption("routine");
  await memoryCard().getByRole("button", { name: "记住这条" }).click();
  await page.getByText("记住了", { exact: true }).waitFor();
  const both = await memoryList().innerText();
  check(both.includes("周三晚上要去健身房") && both.includes("固定安排") && both.includes("自己添加的"), "自己添加的一条也在", both);

  // 从记录里看出来的习惯：不是记下来的话，是算出来的
  await memoryCard().locator("summary").click();
  check((await memoryCard().innerText()).includes("晨间快走"), "从记录里看出来的习惯也列在这里");
  await shot("12e-memory-settings");
  await shotFull("12f-memory-settings-full");

  // 删掉自己添加的那条
  const mine = memoryList().locator('[data-testid="memory-item"]').filter({ hasText: "周三晚上要去健身房" });
  await mine.getByRole("button", { name: "忘掉这条" }).click();
  await mine.waitFor({ state: "detached" });
  check((await memoryList().innerText()).includes("不吃香菜"), "删掉一条，别的不受影响");
  check(await noOverflow(), "没有横向溢出");
});

let backupPath = "";
await step("导出备份", async () => {
  await settings("数据与备份");
  await page.getByRole("button", { name: "导出备份" }).click();
  const dialog = page.getByRole("dialog", { name: "导出备份" });
  await dialog.waitFor();
  await shot("13-export-sheet");
  const [download] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "导出", exact: true }).click()]);
  check(/^拾光备份-\d{4}-\d{2}-\d{2}-\d{4}\.json$/.test(download.suggestedFilename()), "文件名对", download.suggestedFilename());
  backupPath = path.join(os.tmpdir(), download.suggestedFilename());
  await download.saveAs(backupPath);
  const bundle = JSON.parse(await readFile(backupPath, "utf8"));
  check(bundle.format === "shiguang-backup", "是拾光的备份格式");
  check(bundle.events.length > 0 && bundle.transactions.length > 0 && bundle.records.length > 0, "行程、账目、身体数据都在", { events: bundle.events.length, transactions: bundle.transactions.length, records: bundle.records.length });
  check(bundle.settings.ai.apiKey === "", "默认不带 API Key");
  check(bundle.transactions.some((t) => t.note === "午饭" && t.amountCents === 3200 && t.source === "ai"), "助手记的账也在备份里");
  check(Array.isArray(bundle.chat) && bundle.chat.length >= 7, "对话记录也在备份里", bundle.chat?.length);
  check(bundle.events.some((e) => e.untimed === true && e.title === "给妈妈买生日礼物" && e.note === "礼盒要包一下，别忘了带贺卡"), "不限时间的待办和便利贴上的备注也在备份里", bundle.events.filter((e) => e.untimed).map((e) => [e.title, e.note]));
  check(bundle.events.some((e) => e.untimed === true && e.title === "续借图书馆的书" && e.date === wantDate(3)), "三天后的待办存在三天后那一天", bundle.events.filter((e) => e.untimed).map((e) => [e.title, e.date]));
  check(bundle.memories.some((m) => m.text === "不吃香菜" && m.source === "chat" && m.evidence === "记住我不吃香菜"), "助手记忆也在备份里", bundle.memories);
  check(typeof bundle.chatSummary === "string", "对话摘要也在备份里", bundle.chatSummary);
  await writeFile(path.join(OUT, "backup-sample.json"), JSON.stringify({ counts: { events: bundle.events.length, records: bundle.records.length, transactions: bundle.transactions.length, inbox: bundle.inbox.length, reviews: bundle.reviews.length, chat: bundle.chat.length, memories: bundle.memories.length } }, null, 2));
});

await step("清空后重新导入", async () => {
  await page.getByRole("button", { name: "清空这台设备上的全部数据" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "全部清空" }).click();
  await page.getByText("已清空").waitFor();
  await tab("今天");
  await page.getByText("今天还是一张白纸").waitFor();
  check(true, "清空后回到空白");

  await settings("数据与备份");
  await page.locator('input[type="file"][accept*="json"]').setInputFiles(backupPath);
  const dialog = page.getByRole("dialog", { name: "导入备份" });
  await dialog.waitFor();
  await shot("14-import-preview");
  const preview = await dialog.innerText();
  check(/行程/.test(preview) && /账目/.test(preview), "导入前能看到内容概要", preview);
  check(/对话/.test(preview), "概要里有对话记录", preview);
  check(/助手记忆/.test(preview), "概要里有助手记忆", preview);
  await dialog.getByRole("button", { name: "合并导入" }).click();
  await page.getByText(/已导入 \d+ 类数据/).waitFor();
  await settings("助手记忆");
  await memoryCard().scrollIntoViewIfNeeded();
  await memoryList().waitFor();
  check((await memoryList().innerText()).includes("不吃香菜"), "助手记忆跟着备份回来了");
  await tab("今天");
  // 还没到时间的行程会同时出现在“下一件事”卡片和时间轴里，所以只认第一处。
  // 藏着的助手页里也可能有这几个字（对话记录里引用过行程），所以限定在看得见的那一块
  await shown().getByText("晨间快走").first().waitFor();
  check(true, "行程回来了");
  await shown().getByText("礼盒要包一下，别忘了带贺卡").first().waitFor();
  check(true, "不限时间的待办和便利贴上的备注也回来了");
  await tab("记账");
  await page.getByRole("button", { name: "编辑：午饭", exact: true }).first().waitFor();
  check(true, "账目回来了");
  await tab("今天");
  await shotFull("15-today-restored-full");
});

await step("刷新后数据还在（存在本机）", async () => {
  await page.reload({ waitUntil: "networkidle" });
  await shown().getByText("晨间快走").first().waitFor({ timeout: 15_000 });
  check(true, "刷新后示例行程仍在");
});

await step("重新打开后接着上次的对话；可以清空", async () => {
  await assistant();
  await shown().getByText("给我点建议", { exact: true }).waitFor({ timeout: 15_000 });
  check(true, "重新打开后，上次的对话还在");
  const text = await shown().innerText();
  check(/这一轮还给出了计划草案/.test(text), "当时的计划卡片用一句话交代", text.slice(0, 300));
  await shot("15b-assistant-restored");

  await page.getByRole("button", { name: "清空对话" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "清空", exact: true }).click();
  await page.getByText("对话已清空").waitFor();
  await shown().getByText("想做什么，直接说。").waitFor();
  check((await shown().getByText("参考了本机记录").count()) === 0, "对话清掉后回到开头");
  check((await page.getByRole("button", { name: "清空对话" }).count()) === 0, "没有对话时不再显示清空按钮");
  await shot("15c-assistant-cleared");

  // 清对话不清记忆：设置里记下的那条还在
  await settings("助手记忆");
  await memoryList().waitFor();
  check((await memoryList().innerText()).includes("不吃香菜"), "清空对话不清掉助手记忆");
  await assistant();

  // 清掉之后助手不再记得上一轮，“大后天呢”就不是追问了
  await say("大后天呢");
  await shown().getByText(/没认出具体要做的事/).waitFor({ timeout: 20_000 });
  check(true, "清掉之后不再把“大后天呢”当成追问");
});

await step("助手记忆：可以关掉，也可以全部忘掉", async () => {
  // 关掉之后，对话里说到的不再记
  await settings("助手记忆");
  await memoryCard().scrollIntoViewIfNeeded();
  await memoryCard().getByRole("switch", { name: "记住对话里说的话" }).click();
  await page.getByText("不再从对话里记").waitFor();
  await assistant();
  await say("记住我不喝咖啡");
  await assistantDone();
  const reply = await shown().innerText();
  check(!reply.includes("我记下了"), "关掉后，对话里说到的不再记，也不再说记下了", reply.slice(-300));
  await settings("助手记忆");
  const kept = await memoryList().innerText();
  check(!kept.includes("不喝咖啡") && kept.includes("不吃香菜"), "设置里没有多出这一条；已经记下的还在", kept);
  await memoryCard().getByRole("switch", { name: "记住对话里说的话" }).click();
  await page.getByText("会记住你说到的事").waitFor();

  // 全部忘掉：先问一句
  await memoryCard().getByRole("button", { name: "全部忘掉" }).click();
  const confirm = page.getByRole("dialog");
  const asked = await confirm.innerText();
  check(asked.includes("助手记下的 1 条都会删掉") && asked.includes("对话记录不受影响"), "先说清楚会删什么", asked);
  await shot("15e-forget-confirm");
  await confirm.getByRole("button", { name: "全部忘掉" }).click();
  await page.getByText("已全部忘掉").waitFor();
  await memoryCard().getByTestId("memories-empty").waitFor();
  check((await memoryCard().getByRole("button", { name: "全部忘掉" }).count()) === 0, "全部忘掉后回到空白，不再显示“全部忘掉”");
  await shot("15f-memory-forgotten");
});

await step("窄屏（320 宽）不溢出", async () => {
  await page.setViewportSize({ width: 320, height: 640 });
  for (const label of ["今天", "记账", "数据", "设置"]) {
    await tab(label);
    await page.waitForTimeout(250);
    check(await noOverflow(), `「${label}」页没有横向溢出`);
  }
  await tab("数据");
  await page.getByRole("tab", { name: "每日回顾" }).click();
  await page.waitForTimeout(250);
  check(await noOverflow(), "「数据」页的每日回顾没有横向溢出");
  await page.setViewportSize({ width: 320, height: 900 });
  await tab("今天");
  await page.waitForTimeout(250);
  await todoRow("给妈妈买生日礼物").click();
  await page.getByRole("dialog", { name: "便利贴" }).waitFor();
  check(await noOverflow(), "窄屏下便利贴没有横向溢出");
  await shot("16b-narrow-note");
  await page.getByRole("button", { name: "收起便利贴" }).click();
  await page.setViewportSize({ width: 320, height: 640 });
  await tab("设置");
  await page.waitForTimeout(250);
  await shot("16-narrow-settings");
  await assistant();
  await page.waitForTimeout(250);
  check(await noOverflow(), "助手页没有横向溢出");
  await shot("17-narrow-assistant");
  await page.setViewportSize(PHONE);
});

/** 主题设置那张卡片 */
const appearanceCard = () => page.getByRole("radiogroup", { name: "主题" }).locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]");
const paperColor = () => page.evaluate(() => getComputedStyle(document.querySelector(".app-shell")).backgroundColor.match(/\d+/g).map(Number));
const pickTheme = async (name, expected) => {
  await settings("外观");
  const radio = page.getByRole("radio", { name });
  await radio.scrollIntoViewIfNeeded();
  await radio.click();
  await appearanceCard().getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已保存").waitFor();
  // 等设置读回来、换主题的那一下生效
  await page.waitForFunction((want) => document.documentElement.dataset.theme === want, expected, { timeout: 10_000 });
  // 底色有 0.25 秒的过渡；页面忙的时候这一下会晚一点才开始，所以等它真的换完，而不是数着时间等
  await page.waitForFunction(
    (want) => {
      const paper = getComputedStyle(document.querySelector(".app-shell")).backgroundColor.match(/\d+/g).map(Number);
      return want === "light" ? paper[0] >= 240 : paper.every((n) => n < 32);
    },
    expected,
    { timeout: 10_000 },
  );
};

await step("深色主题：黑底；刷新后还在", async () => {
  await pickTheme(/^深色/, "dark");
  let theme = await page.evaluate(() => document.documentElement.dataset.theme);
  check(theme === "dark", "页面换成了深色", theme);
  let paper = await paperColor();
  check(paper.every((n) => n < 32), "底色是黑的", paper);
  check((await page.evaluate(() => localStorage.getItem("shiguang-theme"))) === "dark", "主题在本机留了一份，下次一打开就是深色");
  await shot("17b-dark-settings");

  await tab("今天");
  await shot("17c-dark-today");
  await todoRow("给妈妈买生日礼物").click();
  await page.getByRole("dialog", { name: "便利贴" }).waitFor();
  await shot("17d-dark-note");
  await page.getByRole("button", { name: "收起便利贴" }).click();
  await tab("记账");
  await shot("17e-dark-ledger");
  await tab("数据");
  await shot("17f-dark-data");
  check(await noOverflow(), "深色下没有横向溢出");

  // 刷新：设置还没读出来之前，先按本机留的那份上色
  await page.reload({ waitUntil: "domcontentloaded" });
  theme = await page.evaluate(() => document.documentElement.dataset.theme);
  check(theme === "dark", "刷新后页面一出来就是深色，不会先白一下", theme);
  await page.getByText("今日安排").waitFor({ timeout: 15_000 });
  paper = await paperColor();
  check(paper.every((n) => n < 32), "刷新后底色还是黑的", paper);

  // 换回浅色
  await pickTheme(/^浅色/, "light");
  theme = await page.evaluate(() => document.documentElement.dataset.theme);
  check(theme === "light", "换回浅色", theme);
  paper = await paperColor();
  check(paper[0] >= 240 && Math.abs(paper[0] - paper[2]) <= 2, "底色回到白", paper);
  check((await page.evaluate(() => localStorage.getItem("shiguang-theme"))) === "light", "本机留的那份也换了");
});

await step("桌面宽度下的外观", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await tab("今天");
  await page.waitForTimeout(300);
  await shot("18-desktop");
  await page.setViewportSize(PHONE);
});

await step("今天的建议：先不用、换一版、过目后写进日程", async () => {
  // 每日推荐跟几点有关（晚上了就不该再排上午的事）。新开一页，把时间定在今天上午 10 点，这一步不跟着真实时间跑
  const realPage = page;
  const morning = new Date();
  morning.setHours(10, 0, 0, 0);
  const timed = await context.newPage();
  timed.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  timed.on("pageerror", (err) => pageErrors.push(String(err)));
  await timed.clock.setFixedTime(morning);
  page = timed;
  await page.goto(BASE, { waitUntil: "networkidle" });
  try {
    await dailyPlanChecks();
  } catch (err) {
    // 失败现场要赶在关掉这一页之前留下（step 里统一截的那张，截到的已经是换回去的那一页了）
    const file = path.join(OUT, "fail-daily-plan.png");
    await page.screenshot({ path: file }).catch(() => {});
    console.error("  这一步的截图：", file);
    throw err;
  } finally {
    // 不管成没成都换回原来的页面，后面的步骤才接着在原来那一份上跑
    await page.close().catch(() => {});
    page = realPage;
  }
});

/** 「今天的建议」那一步在定住时间的新页面上要查的事（页面是外面临时换上去的那一页） */
async function dailyPlanChecks() {
  const card = page.getByTestId("daily-plan");
  await card.waitFor({ timeout: 20_000 });
  const text = await card.innerText();
  check(text.includes("今天的建议") && text.includes("按你最近的记录排的"), "打开今天页就有一版建议", text);
  // 标题“今天的建议”自己说明，不再加问号；下面的小标签写着参考了什么
  check(text.includes("参考了本机记录") && !text.includes("确认了才写进日程"), "便签上只留标题和“参考了本机记录”，没有问号");
  check(/\d{2}:\d{2}/.test(text), "有具体的时间", text);
  check(await noOverflow(), "带着这张卡片，今天页没有横向溢出");
  await shot("19-daily-plan");

  // 先不用：卡片收起，今天不再出现
  await card.getByRole("button", { name: "今天不用" }).click();
  await card.waitFor({ state: "detached" });
  check(true, "“今天不用”之后今天不再出现");

  // 在设置里关掉再打开：今天就能再看到
  await settings("助手记忆");
  await memoryCard().scrollIntoViewIfNeeded();
  await memoryCard().getByRole("switch", { name: "每天推荐今天的安排" }).click();
  await page.getByText("已关掉", { exact: true }).waitFor();
  await tab("今天");
  await page.getByText("今日安排").waitFor();
  await page.waitForTimeout(600);
  check((await card.count()) === 0, "关掉这个功能后，今天页不再有这张卡片");
  await settings("助手记忆");
  await memoryCard().getByRole("switch", { name: "每天推荐今天的安排" }).click();
  await page.getByText("已打开，今天就有一版").waitFor();
  await tab("今天");
  await card.waitFor({ timeout: 20_000 });
  check(true, "重新打开：今天页又有了");

  // 换一版
  const first = await card.innerText();
  await card.getByRole("button", { name: "换一版" }).click();
  await card.getByText(/第 2 版/).waitFor({ timeout: 20_000 });
  check((await card.innerText()) !== first, "换一版之后内容变了", { first, second: await card.innerText() });

  // 逐项过目再确认
  await card.getByRole("button", { name: "看看安排" }).click();
  const sheet = page.getByRole("dialog", { name: "今天的建议" });
  await sheet.waitFor();
  const sheetText = await sheet.innerText();
  check(sheetText.includes("今天的建议") && !sheetText.includes("这只是草案"), "过目的那一页也是便签，标题自己说明，没有问号");
  await shot("19b-daily-plan-sheet");
  const countBefore = Number((await page.locator("main:visible").innerText()).match(/今日安排\s*(\d+)\s*项/)?.[1]);
  await sheet.getByRole("button", { name: /^确认，加入 \d+ 项$/ }).click();
  await page.getByText(/已加入日程/).waitFor({ timeout: 20_000 });
  await sheet.waitFor({ state: "detached" });
  await card.waitFor({ state: "detached" });
  const countAfter = Number((await page.locator("main:visible").innerText()).match(/今日安排\s*(\d+)\s*项/)?.[1]);
  check(countAfter > countBefore, "确认的几项写进了今天的安排，卡片收起", { countBefore, countAfter });
  await shot("19c-today-after-plan");
}

await step("语音对话：网页里没有话筒，设置里说明只有安卓应用才有", async () => {
  await settings("语音对话");
  const card = page.getByTestId("voice-settings");
  await card.scrollIntoViewIfNeeded();
  const text = await card.innerText();
  check(text.includes("语音对话") && text.includes("装成安卓应用之后才有"), "网页里写明语音对话要装成安卓应用", text.slice(0, 300));
  check(!text.includes("不经过输入法") && (await hintTexts(card)).includes("不经过输入法"), "怎么用收在标题旁的问号里");
  check((await card.getByRole("button", { name: /试一下/ }).count()) === 0, "网页里没有“试一下”");

  // 浏览器里没有原生层，助手页也不该冒出一个点不动的话筒
  await assistant();
  check((await page.getByTestId("voice-mic").count()) === 0, "网页里助手页没有话筒按钮");
});

await step("分项备份：只覆盖勾选的账目，保留现有日程", async () => {
  await settings("数据与备份");
  await page.getByRole("button", { name: "导出备份" }).click();
  const exporter = page.getByRole("dialog", { name: "导出备份" });
  await exporter.getByRole("button", { name: "取消全选" }).click();
  check(await exporter.getByRole("button", { name: "导出", exact: true }).isDisabled(), "至少选择一类才可导出");
  await exporter.getByRole("checkbox", { name: "账目", exact: true }).check();
  check(await exporter.getByRole("switch", { name: "把 AI Key 也放进去" }).count() === 0, "不导出设置时不显示 Key 选项");
  const [download] = await Promise.all([page.waitForEvent("download"), exporter.getByRole("button", { name: "导出", exact: true }).click()]);
  const selected = JSON.parse(await readFile(await download.path(), "utf8"));
  check(selected.format === "shiguang-selective-backup" && Object.keys(selected.sections).join(",") === "transactions", "文件只带选中的账目");

  // 文件夹带一个空的行程分类，确认取消勾选后它不能清空本机行程。
  const fixture = { ...selected, sections: { ...selected.sections, events: [] } };
  await page.locator('input[type="file"][accept*="json"]').setInputFiles({ name: "分项备份.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(fixture)) });
  const importer = page.getByRole("dialog", { name: "导入备份" });
  await importer.getByRole("checkbox", { name: "行程与待办", exact: true }).uncheck();
  await importer.getByRole("button", { name: /覆盖所选分类/ }).click();
  await shot("20-selective-backup");
  await importer.getByRole("button", { name: "覆盖导入", exact: true }).click();
  await page.getByText("已导入 1 类数据").waitFor();
  await tab("今天");
  await shown().getByText("晨间快走").first().waitFor();
  check(true, "IndexedDB 中未选中的行程仍可查看");
});

await step("角色卡可以切换、自定义并在重开后保留", async () => {
  await settings("AI 角色卡");
  await page.getByLabel("使用中的角色").selectOption("coach");
  await page.getByText("已切换角色", { exact: true }).waitFor();
  await page.getByRole("button", { name: "新建角色卡" }).click();
  const editor = page.getByRole("dialog", { name: "新建角色卡" });
  await editor.getByRole("textbox", { name: "角色名称", exact: true }).fill("我的每日简报");
  await editor.getByRole("textbox", { name: /表达方式/ }).fill("先说明今天最要紧的一件事。");
  await editor.getByRole("button", { name: "保存并启用" }).click();
  await page.getByText("已保存并启用角色卡", { exact: true }).waitFor();
  await page.reload({ waitUntil: "networkidle" });
  await settings("AI 角色卡");
  const activeRole = page.getByLabel("使用中的角色");
  check((await activeRole.locator("option:checked").textContent()) === "我的每日简报", "自定义角色在本机保存并继续启用");
  check((await page.getByText("先说明今天最要紧的一件事。", { exact: true }).count()) === 1, "显示保存的表达方式");
  await shot("21-persona-settings");
  await page.getByRole("button", { name: "删除角色卡" }).click();
  await page.getByRole("dialog", { name: "删除这张角色卡？" }).getByRole("button", { name: "删除", exact: true }).click();
  await page.getByText("已删除角色卡", { exact: true }).waitFor();
  check((await activeRole.inputValue()) === "shiguang", "删除选中的卡会回到默认角色");
});

await step("对话主题：四种消息样式可以切换", async () => {
  await settings("对话主题");
  await page.getByRole("radiogroup", { name: "对话主题" }).waitFor();
  for (const label of ["仿微信", "经典", "QQ", "纯文字"]) {
    check(await page.getByRole("radio", { name: label }).count() === 1, `有「${label}」这一项`);
  }

  // 纯文字：没有气泡、没有头像，说的人写在段前
  await page.getByRole("radio", { name: "纯文字" }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已保存", { exact: true }).waitFor();
  await assistant();
  await say("记一笔咖啡 8");
  await shown().getByTestId("actions-card").last().waitFor({ timeout: 20_000 });
  const readTheme = () =>
    shown().evaluate(
      (main) => main.querySelector(".chat-wechat,.chat-classic,.chat-qq,.chat-plain")?.className.match(/chat-(?:wechat|classic|qq|plain)/)?.[0] ?? null,
    );
  const theme = await readTheme();
  check(theme === "chat-plain", "助手页换成了纯文字的样式", theme);
  const answer = await shown().locator(".bubble-other").last();
  check(await answer.evaluate((el) => getComputedStyle(el).backgroundColor) === "rgba(0, 0, 0, 0)", "纯文字没有气泡的底色");
  check(await answer.evaluate((el) => getComputedStyle(el, "::before").content).then((c) => c.includes("拾光")), "段前写着说话的人");
  // 头像还在 DOM 里，但纯文字主题下不显示
  const avatar = shown().locator(".chat-avatar").first();
  check((await avatar.count()) === 0 || (await avatar.evaluate((el) => getComputedStyle(el).display)) === "none", "纯文字没有头像");
  await shot("21b-chat-theme-plain");

  // 换回 QQ：蓝色气泡、圆头像；再回到仿微信
  await settings("对话主题");
  await page.getByRole("radio", { name: "QQ" }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已保存", { exact: true }).waitFor();
  await assistant();
  const qqBubble = await shown().locator(".bubble-me").last();
  check(await qqBubble.evaluate((el) => getComputedStyle(el).backgroundColor) === "rgb(11, 147, 255)", "QQ 主题自己的话是蓝气泡");
  await settings("对话主题");
  await page.getByRole("radio", { name: "仿微信" }).click();
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByText("已保存", { exact: true }).waitFor();
  await assistant();
  const wechatTheme = await readTheme();
  check(wechatTheme === "chat-wechat", "换回仿微信");
  await shot("21c-chat-theme-back");
});

await step("生活记录：逐项确认、打卡、补签及独立备份", async () => {
  await assistant();
  await say("昨晚睡了七个半小时，今天跑步三十分钟，打卡睡前阅读");
  await page.getByText("待确认的生活记录", { exact: true }).waitFor();
  await page.getByText("已删除角色卡", { exact: true }).waitFor({ state: "hidden" });
  check((await shown().innerText()).includes("7 小时 30 分"), "对话展示睡眠分钟数");
  await shot("22-life-confirm");
  await page.getByRole("button", { name: "确认，保存 3 项", exact: true }).last().click();
  await page.getByText(/3 项生活记录已保存/).first().waitFor();
  await tab("数据");
  await page.getByRole("tab", { name: "身体数据" }).click();
  await shown().getByText("昨晚睡眠", { exact: true }).locator("..").filter({ hasText: "7.5" }).waitFor();
  check((await shown().innerText()).includes("跑步"), "确认后的睡眠和运动进入身体数据");
  const tracker = page.getByTestId("habit-tracker");
  await page.getByRole("tab", { name: "习惯打卡" }).click();
  const mark = (name) => tracker.getByRole("button", { name, exact: true });
  await mark("睡前阅读 · 今天").waitFor();
  check(await mark("睡前阅读 · 今天").getAttribute("aria-pressed") === "true", "对话打卡和习惯页共用同一份记录");
  await mark("睡前阅读 · 昨天").click();
  await tracker.getByText(/连续 2 天/).waitFor();
  await mark("添加习惯").click();
  const form = page.getByRole("dialog", { name: "添加习惯" });
  await form.getByRole("textbox", { name: "习惯名称" }).fill("拉伸");
  await form.getByRole("button", { name: "添加", exact: true }).click();
  await mark("拉伸 · 今天").click();
  await tracker.getByText("今天已打卡 2 / 2").waitFor();
  await mark("前七天").click();
  await tracker.getByText(/回今天/).click();
  check(await mark("睡前阅读 · 今天").isVisible(), "可切换到过去七天再回到今天");
  await page.getByText("记录了 3 项生活数据", { exact: true }).waitFor({ state: "hidden" });
  await shot("23-habits");
  await page.setViewportSize({ width: 320, height: 620 });
  await settle();
  check(await noOverflow(), "习惯打卡在 320 宽度正常排下");
  await page.setViewportSize(PHONE);
  await tab("今天");
  const strip = page.getByTestId("today-habits");
  await strip.getByRole("button", { name: "拉伸" }).click();
  await strip.getByText("1 / 2").waitFor();
  await strip.getByRole("button", { name: /习惯打卡/ }).click();
  check(await mark("拉伸 · 今天").getAttribute("aria-pressed") === "false", "从今天撤销一次打卡，数据页同步更新");
  await page.reload({ waitUntil: "networkidle" });
  await tab("数据");
  await page.getByRole("tab", { name: "习惯打卡" }).click();
  await tracker.getByText(/连续 2 天/).waitFor();
  check(true, "刷新后能读出保存在本机的打卡记录");
  await settings("数据与备份");
  await page.getByRole("button", { name: "导出备份" }).click();
  const exporter = page.getByRole("dialog", { name: "导出备份" });
  await exporter.getByRole("button", { name: "取消全选" }).click();
  await exporter.getByRole("checkbox", { name: "习惯与打卡记录" }).check();
  const [download] = await Promise.all([page.waitForEvent("download"), exporter.getByRole("button", { name: "导出", exact: true }).click()]);
  const file = await readFile(await download.path());
  const { sections } = JSON.parse(file.toString("utf8"));
  check(Object.keys(sections).join() === "habits" && sections.habits.length === 2, "打卡可以独立导出");
  await tab("数据");
  await page.getByRole("tab", { name: "习惯打卡" }).click();
  await mark("删除习惯睡前阅读").click();
  await page.getByRole("dialog", { name: "删除这个习惯？" }).getByRole("button", { name: "删除", exact: true }).click();
  await mark("睡前阅读 · 今天").waitFor({ state: "detached" });
  await settings("数据与备份");
  await page.locator('input[type="file"][accept*="json"]').setInputFiles({ name: "习惯.json", mimeType: "application/json", buffer: file });
  const importer = page.getByRole("dialog", { name: "导入备份" });
  await importer.getByRole("button", { name: /覆盖所选分类/ }).click();
  await importer.getByRole("button", { name: "覆盖导入", exact: true }).click();
  await page.getByText("已导入 1 类数据").waitFor();
  await tab("数据");
  await page.getByRole("tab", { name: "习惯打卡" }).click();
  await tracker.getByText(/连续 2 天/).waitFor();
  check(true, "独立导入恢复被删除的习惯和日期");
});

await step("分类设置：首页只显示分类，点模块进入独立页面", async () => {
  await tab("设置");
  const index = shown().getByTestId("settings-index");
  await index.waitFor();
  check(await index.getByRole("button").count() === 10, "设置有 10 个模块");
  check(!(await shown().locator("input,textarea,select").count()), "分类首页不渲染设置表单");
  await page.waitForTimeout(3350);
  await shot("24-settings");
  for (const name of ["个人画像", "提醒", "AI 接入", "数据与备份", "云端备份"]) {
    await index.getByRole("button", { name, exact: true }).click();
    await shown().getByRole("heading", { name, exact: true }).waitFor();
    check(await index.count() === 0, name + "独立显示");
    // 套餐只在安卓应用里提供（要用系统密钥库里的私钥签名）：网页版这里说明原因，不显示开通入口
    if (name === "AI 接入") {
      const text = await shown().innerText();
      check(text.includes("拾光套餐") && text.includes("仅安卓应用"), "AI 接入里有套餐说明：只在安卓应用里开通");
      check((await shown().getByRole("textbox", { name: "卡密" }).count()) === 0, "网页版没有卡密输入框");
    }
    // 云端备份是套餐专享：网页版没有套餐，这里说明原因、不给入口，也不会自己联网
    if (name === "云端备份") check((await shown().innerText()).includes("需要拾光套餐"), "云端备份说明要开通套餐");
    await shown().getByRole("button", { name: "返回设置" }).click();
  }
  await assistant();
  await shown().getByRole("button", { name: "接入真实 AI" }).click();
  await shown().getByRole("heading", { name: "AI 接入" }).waitFor();
  check(await noOverflow(), "助手可直达模型设置");
});

await step("纯文本日记、分组、关闭保护与一次性日记授权", async () => {
  const diaryTab = async () => {
    await tab("数据");
    await page.getByRole("tab", { name: "日记", exact: true }).click();
  };
  const list = shown().getByTestId("diary");
  const createEntry = async (title, group, text, offset = 0, screenshot = false) => {
    await list.getByRole("button", { name: "写日记" }).click();
    const editor = page.getByRole("dialog", { name: "写日记" });
    await editor.getByLabel("日期", { exact: true }).fill(wantDate(offset));
    await editor.getByRole("textbox", { name: "分组", exact: true }).fill(group);
    await editor.getByRole("textbox", { name: "日记标题" }).fill(title);
    await editor.getByRole("textbox", { name: "日记正文" }).fill(text);
    if (screenshot) await shot("25-diary-write");
    await editor.getByRole("button", { name: "保存日记" }).click();
    await list.getByText(title, { exact: true }).waitFor();
  };
  await diaryTab();
  await createEntry("散步回家的路", "生活", "傍晚绕着湖走了两圈。\n\n路过花店，带回一枝快开的洋桔梗。把它插进杯子里，放在书桌前。", 0, true);
  await createEntry("读到的一段话", "读书", "翻开书，夹着一张旧车票。", -1);
  await createEntry("第一次做面包", "生活", "面包烤好了。\n<b>只是文字</b>", -4);
  await createEntry("秋天的周末", "旅行", "只有旅行里能看到的山谷。", -32);
  await list.getByRole("button", { name: "生活", exact: true }).click();
  check(!(await list.getByText("读到的一段话").count()), "按组过滤");
  await list.getByRole("button", { name: "全部", exact: true }).click();
  await page.reload({ waitUntil: "networkidle" });
  await diaryTab();
  await list.getByText("第一次做面包").click();
  const edit = page.getByRole("dialog", { name: "编辑日记" });
  const body = edit.getByRole("textbox", { name: "日记正文" });
  check((await body.inputValue()) === "面包烤好了。\n<b>只是文字</b>" && !await edit.locator("b").count(), "刷新后仍为纯文本");
  await body.fill("改了一段还没保存");
  await page.keyboard.press("Escape");
  const discard = page.getByRole("dialog", { name: "放弃未保存的修改？" });
  await discard.waitFor();
  await page.keyboard.press("Escape");
  await discard.waitFor({ state: "detached" });
  check(await body.inputValue() === "改了一段还没保存", "只关闭确认层，草稿还在");
  await body.fill("面包烤好了。\n等了两个小时。");
  await edit.getByRole("button", { name: "保存日记" }).click();
  await edit.waitFor({ state: "detached" });
  await page.waitForTimeout(3350);
  await shot("26-diary");
  await assistant();
  const choose = shown().getByRole("button", { name: "参考日记", exact: true });
  const picker = page.getByRole("dialog", { name: "参考日记" });
  check(await choose.getAttribute("aria-pressed") === "false", "日记授权默认关闭");
  await choose.click();
  await picker.getByRole("button", { name: "生活", exact: true }).click();
  await picker.getByRole("button", { name: "读书", exact: true }).click();
  check(await picker.getByRole("checkbox").count() === 3, "近七天、多个分组交集");
  await picker.getByRole("checkbox", { name: /第一次做面包/ }).uncheck();
  await picker.getByRole("button", { name: "今天", exact: true }).click();
  await picker.getByRole("button", { name: "近 7 天" }).click();
  await picker.getByRole("button", { name: "读书", exact: true }).click();
  await picker.getByRole("button", { name: "读书", exact: true }).click();
  check(!await picker.getByRole("checkbox", { name: /第一次做面包/ }).isChecked(), "切换分组或日期后，逐篇排除的内容保持排除");
  await shot("27-diary-scope");
  await picker.getByRole("button", { name: /仅本次参考 2 篇/ }).click();
  await choose.click();
  check(!await picker.getByRole("checkbox", { name: /第一次做面包/ }).isChecked(), "重新打开选择器保留排除结果");
  await picker.getByRole("button", { name: "不读取日记" }).click();
  check(await choose.getAttribute("aria-pressed") === "false", "可明确选择不读日记");
  await choose.click();
  await picker.getByRole("button", { name: "读书", exact: true }).click();
  await picker.getByRole("button", { name: /仅本次参考 1 篇/ }).click();
  await shown().getByRole("button", { name: "取消参考日记" }).click();
  check(await choose.getAttribute("aria-pressed") === "false", "输入区可取消授权");
  await page.setViewportSize({ width: 320, height: 640 });
  await choose.click();
  await picker.getByRole("button", { name: "生活", exact: true }).click();
  await picker.getByLabel("开始日期").fill(wantDate(-1));
  check(await picker.getByRole("checkbox").count() === 1, "按自定义日期和分组筛选");
  check(await noOverflow(), "窄屏日期范围不溢出");
  await picker.getByRole("button", { name: /仅本次参考 1 篇/ }).click();
  await say("回顾这些日记");
  await shown().getByText(/洋桔梗/).waitFor();
  check(!/面包烤好了|旧车票|只有旅行里/.test(await shown().innerText()), "只显示授权日记的正文");
  check(await choose.getAttribute("aria-pressed") === "false", "发送后授权自动关闭");
  await diaryTab();
  check(await noOverflow(), "窄屏日记正文列表没有横向溢出");
  await list.getByText("散步回家的路").click();
  check(await noOverflow(), "窄屏编辑窗口正常");
  await edit.getByRole("button", { name: "删除日记" }).click();
  await page.getByRole("dialog", { name: "删除这篇日记？" }).getByRole("button", { name: "删除", exact: true }).click();
  await list.getByText("散步回家的路").waitFor({ state: "detached" });
  await assistant();
  check(!(await shown().innerText()).includes("洋桔梗"), "离开助手页后不再显示临时问答");
  await page.setViewportSize(PHONE);
});

/** 「数据」页里的某一个分页 */
const dataTab = async (name) => {
  await tab("数据");
  await page.getByRole("tab", { name, exact: true }).click();
};

await step("回忆：搜日程、账目和总结，日记要自己打开开关", async () => {
  // 先记下几样带“风筝”的东西：一笔账、一件待办、一篇日记
  await assistant();
  await say("记一笔买风筝 45");
  await page.getByText("待确认的账目", { exact: true }).last().waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "确认，保存 1 项" }).click();
  await page.getByText(/已保存：1 笔账已写入账本/).waitFor();
  await say("记一个待办：去公园放风筝");
  const card = await lastPlan();
  await card.getByRole("button", { name: /确认，加入 \d+ 项/ }).click();
  await page.getByText(/项已加入 .*的待办/).last().waitFor();
  await dataTab("日记");
  const diary = shown().getByTestId("diary");
  await diary.getByRole("button", { name: "写日记" }).click();
  const editor = page.getByRole("dialog", { name: "写日记" });
  await editor.getByRole("textbox", { name: "分组", exact: true }).fill("生活");
  await editor.getByRole("textbox", { name: "日记标题" }).fill("放风筝");
  await editor.getByRole("textbox", { name: "日记正文" }).fill("下午风正好，去河边放风筝。");
  await editor.getByRole("button", { name: "保存日记" }).click();
  await diary.getByText("放风筝", { exact: true }).waitFor();

  await dataTab("回忆");
  const area = shown().getByTestId("recall");
  const box = area.getByLabel("搜索记录");
  // 搜索结果里的一行（日记那几行是按钮，其余是普通的一行）
  const hitRows = () => area.locator("div.items-start, button.items-start");
  const chips = () => area.getByRole("group", { name: "按类别筛选" }).getByRole("button").allInnerTexts();
  const toggle = area.getByRole("switch", { name: "也搜日记" });
  await toggle.waitFor();
  check((await toggle.getAttribute("aria-checked")) === "false", "默认不搜日记");
  await box.fill("风筝");
  await hitRows().filter({ hasText: "去公园放风筝" }).waitFor({ timeout: 10_000 });
  await hitRows().filter({ hasText: "账目" }).waitFor();
  let text = await area.innerText();
  check(text.includes("去公园放风筝") && text.includes("风筝") && !text.includes("河边"), "日程和账目找得到，日记不搜", text.slice(0, 600));
  check(JSON.stringify(await chips()) === JSON.stringify(["全部 2", "日程 1", "账目 1"]), "按类别的筛选按钮", await chips());
  check((await area.locator("mark").allInnerTexts()).every((mark) => mark === "风筝"), "命中的词标出来", await area.locator("mark").allInnerTexts());

  await toggle.click();
  await hitRows().filter({ hasText: "日记" }).waitFor({ timeout: 10_000 });
  check(JSON.stringify(await chips()) === JSON.stringify(["全部 3", "日程 1", "账目 1", "日记 1"]), "打开开关后日记也找得到", await chips());
  // “只在本机找”这句话收在「也搜日记」旁的问号里：点开看
  check((await hintTexts(area)).includes("只在这台手机上找，不经过助手"), "写明日记只在本机找（在问号里）");
  await area.getByRole("button", { name: "账目 1", exact: true }).click();
  await hitRows().filter({ hasText: "去公园放风筝" }).waitFor({ state: "detached" });
  check((await hitRows().count()) === 1 && (await hitRows().innerText()).includes("账目"), "点“账目”只剩账目");
  await area.getByRole("button", { name: "全部 3", exact: true }).click();
  await hitRows().nth(2).waitFor();
  check((await hitRows().count()) === 3, "点“全部”三条都在", await hitRows().allInnerTexts());
  await shot("28-recall-search");
  // 日记这一行点得开，开了是编辑窗口：要自己动手才会读到正文
  await area.getByRole("button", { name: /放风筝/ }).first().click();
  const open = page.getByRole("dialog", { name: "编辑日记" });
  await open.getByRole("textbox", { name: "日记正文" }).waitFor();
  check((await open.getByRole("textbox", { name: "日记正文" }).inputValue()).includes("去河边放风筝"), "点开才读到日记正文");
  await page.keyboard.press("Escape");
  await open.waitFor({ state: "detached" });

  await box.fill("");
  await area.getByLabel("翻到哪一天").waitFor();
  const dayBox = area.getByLabel("翻到哪一天");
  check((await dayBox.inputValue()) === wantDate(0), "不搜的时候翻的是今天");
  text = await area.innerText();
  check(text.includes("风筝") && text.includes("去公园放风筝") && !text.includes("河边"), "时间线里有这一天的账目和待办，日记只列标题", text.slice(0, 800));
  check(/这一天综合 \d+ 分/.test(text), "写过总结的那一天写着分数", text.slice(-400));
  await area.getByRole("button", { name: "往前一天" }).click();
  await area.getByRole("button", { name: "回到今天" }).waitFor();
  check((await dayBox.inputValue()) === wantDate(-1), "往前翻一天");
  check(!(await area.getByRole("button", { name: "往后一天" }).isDisabled()), "翻到昨天后能往前翻回来");
  await shotFull("28b-recall-timeline");
  await area.getByRole("button", { name: "回到今天" }).click();
  await area.getByRole("button", { name: "回到今天" }).waitFor({ state: "detached" });
  check(await area.getByRole("button", { name: "往后一天" }).isDisabled(), "回到今天后不能再往后翻");
  // 离开再回来，“也搜日记”自己关上
  await dataTab("身体数据");
  await dataTab("回忆");
  check((await area.getByRole("switch", { name: "也搜日记" }).getAttribute("aria-checked")) === "false", "每次回到这一页都从“不搜日记”开始");

  await page.setViewportSize({ width: 320, height: 640 });
  await box.fill("风筝");
  await hitRows().filter({ hasText: "账目" }).waitFor({ timeout: 10_000 });
  check(await noOverflow(), "窄屏的搜索结果没有横向溢出");
  await box.fill("");
  check(await noOverflow(), "窄屏的时间线没有横向溢出");
  await page.setViewportSize(PHONE);

  // 助手也找得到，但它不找日记
  await assistant();
  await say("找一下和风筝有关的记录");
  await shown().getByText(/和「风筝」有关的记录一共 \d+ 条/).last().waitFor({ timeout: 20_000 });
  const found = await shown().getByText(/和「风筝」有关的记录一共/).last().innerText();
  check(found.includes("去公园放风筝") && /账目：.+「风筝」/.test(found) && !found.includes("河边"), "助手找得到日程和账目，不碰日记", found);
  await say("上次放风筝是什么时候");
  await shown().getByText(/最近一次是 .*「去公园放风筝」/).last().waitFor({ timeout: 20_000 });
  check(true, "问“上次是什么时候”，先说最近的一次");
  await say("找一下关于风筝的日记");
  await shown().getByText(/日记我不找/).last().waitFor({ timeout: 20_000 });
  check(true, "让它找日记时，说明到哪里自己搜");
  await shot("28c-assistant-search");
});

await step("周报和月报：按周、按月来回翻，要点由本机的记录算出来", async () => {
  await dataTab("周报");
  const report = shown().getByTestId("report");
  // 翻一期之后先出标题，卡片要等汇总完
  const settled = () => report.getByTestId("report-card").or(report.getByText("这段时间还没有记录")).first().waitFor({ timeout: 20_000 });
  await settled();
  const text = () => report.innerText();
  let body = await text();
  check(/本周（.+至今）/.test(body) && /排了 \d+ 项，完成了 \d+ 项/.test(body) && body.includes("完成率"), "本周的完成情况", body.slice(0, 300));
  check(body.includes("这一期的要点") && body.includes("由本机规则根据这段时间的记录写成"), "要点和它的来历", body.slice(-500));
  check(await report.getByRole("button", { name: "下一期" }).isDisabled(), "还没到的一周翻不过去");
  await shotFull("29-report-week");

  await report.getByRole("button", { name: "上一期" }).click();
  await report.getByRole("button", { name: "回到本周" }).first().waitFor();
  await settled();
  body = await text();
  // 没有记录的周不会渲染卡片或“上一期”页脚，直接核对上周的起止日期。
  const lastWeek = await page.evaluate(() => {
    const day = new Date();
    day.setDate(day.getDate() - (day.getDay() || 7));
    const format = () => `${day.getMonth() + 1}月${day.getDate()}日`;
    const sunday = format();
    day.setDate(day.getDate() - 6);
    return `${format()} – ${sunday}`;
  });
  check(body.includes(lastWeek) && /上一期：|这段时间还没有记录/.test(body), "翻到上一周", body.slice(0, 200));
  check(!(await report.getByRole("button", { name: "下一期" }).isDisabled()), "能翻回来");
  await report.getByRole("button", { name: "下一期" }).click();
  await report.getByRole("button", { name: "回到本周" }).first().waitFor({ state: "detached" });
  await settled();
  check(/本周（.+至今）/.test(await text()), "回到本周");

  await report.getByRole("tab", { name: "按月", exact: true }).click();
  await settled();
  body = await text();
  check(!/本周（/.test(body) && /排了 \d+ 项，完成了 \d+ 项/.test(body), "换成按月看", body.slice(0, 300));
  await report.getByRole("button", { name: "上一期" }).click();
  await report.getByRole("button", { name: "回到本月" }).first().waitFor();
  await settled();
  check(true, "上个月翻得到");
  await report.getByRole("button", { name: "回到本月" }).first().click();
  await report.getByRole("button", { name: "回到本月" }).first().waitFor({ state: "detached" });
  await settled();
  await shot("29b-report-month");

  await page.setViewportSize({ width: 320, height: 640 });
  check(await noOverflow(), "窄屏的周报没有横向溢出");
  await page.setViewportSize(PHONE);

  await assistant();
  await say("这周总结");
  await shown().getByText(/排了 \d+ 项，完成了 \d+ 项/).last().waitFor({ timeout: 20_000 });
  const reply = await shown().getByText(/排了 \d+ 项，完成了 \d+ 项/).last().innerText();
  check(/数据 → 周报/.test(reply), "助手照着要点念，并说完整的在哪里", reply);
  await shot("29c-assistant-report");
});

await step("目标：本机规则拆不了步骤时照实说；目标进展在周报里", async () => {
  await assistant();
  await say("帮我把跑完十公里拆成几步");
  await shown().getByText(/本机规则做不了/).last().waitFor({ timeout: 20_000 });
  const reply = await shown().getByText(/本机规则做不了/).last().innerText();
  check(reply.includes("记成了你的一个目标") && !/拆成了 \d+ 步/.test(reply), "说明自己拆不了，没有编几步", reply);
  check((await shown().getByRole("button", { name: /^确认，/ }).count()) === 0, "没有待确认的卡片");
  await say("我的目标进展怎么样");
  await shown().getByText(/跑完十公里：还没拆出步骤/).last().waitFor({ timeout: 20_000 });
  check(true, "问进展时照实说");

  await dataTab("周报");
  const report = shown().getByTestId("report");
  await report.getByText("目标进展", { exact: true }).waitFor({ timeout: 15_000 });
  const body = await report.innerText();
  check(body.includes("跑完十公里") && body.includes("还没拆步骤"), "周报里有这个目标", body.slice(body.indexOf("目标进展") - 20, body.indexOf("目标进展") + 120));
  await shotFull("30-report-goal");
});

// 云端备份现在是套餐专享，只在安卓应用里能用（完整流程见 walkthrough-native）。
// 网页版这里只确认“说明了要开通套餐、没有给入口”，不联网。
await step("云端备份：网页版说明要开通套餐", async () => {
  await settings("云端备份");
  const text = await (await shown()).innerText();
  check(text.includes("需要拾光套餐"), "网页版说明云端备份要套餐", text.slice(0, 120));
  check((await page.getByTestId("cloud-create").count()) === 0, "没有套餐时不给生成密钥的入口");
  check((await page.getByTestId("cloud-adopt").count()) === 0, "换手机恢复的入口也要先有套餐");
  await shot("31-cloud-locked");
});

await step("全程没有控制台报错", async () => {
  const real = consoleErrors.filter((text) => !/favicon/i.test(text));
  check(real.length === 0, "console.error 为零", real.slice(0, 5));
  check(pageErrors.length === 0, "未捕获的页面异常为零", pageErrors.slice(0, 5));
});

// 导出那一步存下来核对用的备份文件，走完就删
if (backupPath) await rm(backupPath, { force: true });

await browser.close();
console.log(`\n通过 ${passed} 项，失败 ${failed} 项。截图在 ${OUT}`);
process.exit(failed ? 1 : 0);
