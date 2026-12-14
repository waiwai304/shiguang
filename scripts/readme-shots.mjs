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
const SHOTS = ["today", "assistant", "ledger", "memory", "backup", "health", "review", "sticky-note", "daily-plan", "dark", "voice", "life-log", "habits", "report", "recall"].map((name) => `${name}.png`).concat("hero.jpg");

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
const assistant = (page) => page.getByRole("button", { name: "AI 助手" }).click();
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
/** 某个标题所在的整张卡片 */
const cardOf = (page, heading) => page.getByRole("heading", { name: heading, exact: true }).locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]");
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
  await page.getByText("今天还是一张白纸").waitFor({ timeout: 15_000 });
  return page;
};
/** 把一张卡片滚到最上面再截图 */
const shootCard = async (page, card, name) => {
  await card.evaluate((element) => element.scrollIntoView({ block: "start" }));
  await shot(page, name);
};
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

  // 今天：第一屏，带着“今天的建议”
  await tab(page, "今天");
  await page.getByText("今日安排").waitFor();
  await page.getByTestId("daily-plan").waitFor({ timeout: 20_000 });
  await quiet(page);
  await shot(page, "today");

  await tab(page, "记账");
  await page.getByRole("heading", { name: "记账", exact: true }).waitFor();
  await shot(page, "ledger");

  // 对话：记一笔账并确认、查账、排一件事、记住一句偏好
  await assistant(page);
  await page.getByText("或者问我任何事。").waitFor();
  await say(page, "记一笔午饭 32，地铁 4 块");
  await page.getByText("待确认的账目", { exact: true }).waitFor({ timeout: 20_000 });
  await page.getByRole("button", { name: "确认，保存 2 项" }).click();
  await page.getByText(/已保存：2 笔账已写入账本/).waitFor();
  await say(page, "这个月花了多少");
  await page.getByText(/12 月 1 日到现在/).waitFor({ timeout: 20_000 });
  await assistantDone(page);
  await say(page, "提醒我明天下午 3 点去取快递");
  await page.getByText("计划草案", { exact: true }).waitFor({ timeout: 20_000 });
  await assistantDone(page);
  await quiet(page);
  await shot(page, "assistant");

  // 一句话记生活：拍那张等确认的卡片。这里不确认，后面的截图就不受它影响
  await say(page, "昨晚睡了七个半小时，今天跑步三十分钟，走了八千步，打卡睡前阅读");
  const lifeTitle = page.getByText("待确认的生活记录", { exact: true });
  await lifeTitle.waitFor({ timeout: 20_000 });
  await assistantDone(page);
  await quiet(page);
  // 对话不会自己滚到这张卡片，得先把它滚上来
  await shootCard(page, lifeTitle.locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]"), "life-log");

  await say(page, "记住我不吃香菜");
  await shown(page).getByText(/我记下了：不吃香菜/).waitFor({ timeout: 20_000 });
  await assistantDone(page);

  // 一件没说时间的待办（示例数据里没有，后面拍便利贴要用）
  await say(page, "记一个待办：给妈妈买生日礼物");
  const todoCard = page.getByText("计划草案", { exact: true }).last().locator("xpath=ancestor::div[contains(@class,'rounded-[20px]')][1]");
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

  // 数据：身体趋势和每日回顾
  await tab(page, "数据");
  await page.getByRole("tab", { name: "身体数据" }).waitFor();
  await shot(page, "health");
  await page.getByRole("tab", { name: "每日回顾" }).click();
  await page.getByRole("button", { name: "写今日总结" }).click();
  await page.getByText("给你的建议").waitFor({ timeout: 20_000 });
  await shot(page, "review");

  // 数据：习惯打卡。建两个习惯，昨天和今天各打一次卡，拍得出连续天数
  await page.getByRole("tab", { name: "习惯打卡" }).click();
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

  // 数据：周报（这一周有示例记录和刚打的卡），和回忆里的搜索结果
  await page.getByRole("tab", { name: "周报", exact: true }).click();
  await page.getByTestId("report-card").waitFor({ timeout: 20_000 });
  await quiet(page);
  await shot(page, "report");
  await page.getByRole("tab", { name: "回忆", exact: true }).click();
  await page.getByLabel("搜索记录").fill("英语");
  await page.getByRole("group", { name: "按类别筛选" }).getByRole("button", { name: /^日程 \d+$/ }).waitFor({ timeout: 20_000 });
  await quiet(page);
  await shot(page, "recall");

  // 今天：便利贴，和“今天的建议”过目的那一页
  await tab(page, "今天");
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

  // 深色主题
  await pickTheme(page, /^深色/, "dark");
  await tab(page, "今天");
  await page.getByText("今日安排").waitFor();
  await shot(page, "dark");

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
  await app.getByText("现在由本机的规则理解你的话").waitFor({ timeout: 20_000 });
  await say(app, "今天有什么安排");
  await shown(app).getByText(/参考了：/).first().waitFor({ timeout: 20_000 });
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
  const [today, chat, ledger, icon] = await Promise.all([
    picture(path.join(OUT, "today.png")),
    picture(path.join(OUT, "assistant.png")),
    picture(path.join(OUT, "ledger.png")),
    picture(path.join(ROOT, "web", "public", "icon-512.png")),
  ]);
  /** 一台“手机”：深色的边框里放一张截图 */
  const phone = (source, left, top, tilt, front = false) =>
    `<div style="position:absolute;left:${left}px;top:${top}px;width:336px;height:727px;padding:9px;border-radius:46px;background:#17171a;box-shadow:0 30px 70px rgba(40,20,10,.28);transform:rotate(${tilt}deg) scale(${front ? 1 : 0.94});${front ? "z-index:2" : ""}"><img src="${source}" width="318" height="689" style="display:block;border-radius:38px"></div>`;
  const poster = await browser.newPage({ viewport: { width: 1800, height: 1080 }, deviceScaleFactor: 1 });
  await poster.setContent(
    `<!doctype html><html lang="zh-CN"><body style="margin:0;width:1800px;height:1080px;overflow:hidden;position:relative;background:linear-gradient(135deg,#fcfbf9 0%,#f4efe9 55%,#ede4da 100%);color:#1b1b1d;font-family:'PingFang SC','HarmonyOS Sans SC','MiSans','Microsoft YaHei','Noto Sans SC',system-ui,sans-serif">
<div style="position:absolute;left:-260px;top:-300px;width:820px;height:820px;border-radius:50%;background:radial-gradient(circle,#f5d9cf 0%,rgba(245,217,207,0) 70%)"></div>
<div style="position:absolute;right:-200px;bottom:-360px;width:900px;height:900px;border-radius:50%;background:radial-gradient(circle,#e9dccf 0%,rgba(233,220,207,0) 70%)"></div>
<div style="position:absolute;left:120px;top:226px;width:620px">
<img src="${icon}" width="132" height="132" style="border-radius:34px;box-shadow:0 18px 40px rgba(60,30,20,.16)">
<div style="margin-top:40px;font-family:'Noto Serif SC','Source Han Serif SC','Songti SC','STSong','SimSun',Georgia,serif;font-size:118px;line-height:1;letter-spacing:10px">拾光</div>
<div style="margin-top:26px;font-size:34px;letter-spacing:4px;color:#5c5650">个人生活助手</div>
<div style="margin-top:44px;font-size:26px;line-height:2;color:#3d3936">说几句话，把一天排好，到点提醒<br>记账、识图、每日总结，都在一个对话框里<br><span style="color:#c8553d">没有服务器，数据只留在你的手机里</span></div>
</div>
<div style="position:absolute;left:780px;top:0;width:960px;height:1080px">${phone(ledger, 0, 236, -5)}${phone(today, 624, 236, 5)}${phone(chat, 312, 168, 0, true)}</div>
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
