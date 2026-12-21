// 应用内模式的走查：这台电脑没有安卓设备，就在 Chrome 里把 Capacitor 的原生桥换成假的，让页面以为自己在应用里，
// 把“只在安装成应用后才生效”的那部分代码真正跑一遍：系统通知的登记、返回键、分享导出、经原生网络通道调用模型。
// 假桥在 fake-native-bridge.mjs 里：按真桥的约定工作，并把每一次页面 → 原生的调用都记下来。
// 它只能说明页面这一侧调得对，代替不了真机。
// 前置：先 npm run build，再在另一个终端运行 npm run preview（端口 5180）。
// 运行：npm run walkthrough:native      截图输出到 demo-shots/native/
import { chromium } from "playwright-core";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { installFakeBridge } from "./fake-native-bridge.mjs";
import { buildTargetsFakeBackup, startFakeBackupServer } from "./fake-backup-server.mjs";

const BASE = process.env.APP_URL ?? "http://127.0.0.1:5180";
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../demo-shots/native");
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
    const file = path.join(OUT, `fail-${String(stepNo).padStart(2, "0")}.png`);
    await page.screenshot({ path: file }).catch(() => {});
    const text = await page.locator("body").innerText().catch(() => "");
    console.error("  页面文字末尾：", text.slice(-260).replace(/\s+/g, " "));
    const recent = await page.evaluate(() => window.__native.calls.slice(-8).map((c) => `${c.pluginId}.${c.methodName}`)).catch(() => []);
    console.error("  最近的页面 → 原生调用：", recent.join(" "));
    console.error("  截图：", file);
  }
  console.log(failed === before ? `✓ ${name}` : `✗ ${name}`);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
await context.addInitScript(installFakeBridge);
// 后面“今天的建议”那一步会换到一个把时间定在上午的新页面上，所以用 let
let page = await context.newPage();

const consoleErrors = [];
const pageErrors = [];
const network = [];
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("pageerror", (err) => pageErrors.push(String(err)));
page.on("request", (request) => network.push(request.url()));

const shot = async (name) => {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};
const tab = (label) => page.locator('nav[aria-label="主导航"]').getByRole("button", { name: label, exact: true }).click();
const settings = async (name) => {
  await tab("设置");
  await page.getByTestId("settings-index").getByRole("button", { name, exact: true }).click();
};
/** “计划”页本身：停在里面点开的某一块上时先退回来，翻到别的日子时回到今天（右上角的“更多”只在计划页本身上有） */
const planHome = async () => {
  await tab("计划");
  const back = page.getByRole("button", { name: "返回计划" });
  if (await back.count()) await back.click();
  const more = page.getByRole("button", { name: "更多", exact: true });
  await more.waitFor();
  const today = page.getByRole("button", { name: "回到今天", exact: true });
  if (await today.count()) {
    await today.click();
    await today.waitFor({ state: "detached" });
  }
};
/** “计划”页里点进去的一块。身体数据、每日回顾、周报、回忆收在右上角的菜单里；习惯打卡、日记是计划页上的两张卡 */
const planSection = async (name) => {
  await planHome();
  if (name === "习惯打卡") await page.getByTestId("today-habits").getByRole("button", { name: /^习惯打卡/ }).click();
  else if (name === "日记") await page.getByTestId("plan-diary").getByRole("button", { name: /^日记/ }).click();
  else {
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await page.getByTestId("plan-menu").getByRole("button", { name, exact: true }).click();
  }
  await page.getByRole("button", { name: "返回计划" }).waitFor();
};
// 限定在底部导航里：页头上有“模型设置”按钮，不限定时别的名字可能撞上
const assistant = () => page.locator('nav[aria-label="主导航"]').getByRole("button", { name: "拾光AI", exact: true }).click();
const input = () => page.getByPlaceholder("想做什么、想问什么");
const shown = () => page.locator("main:visible");
/** 助手页页头：左边是状态和模型，右边是卡密到期时间或“模型设置” */
const head = () => shown().locator(".page-head");
const modelSheet = () => page.getByRole("dialog", { name: "模型设置" });
const say = async (text) => {
  await input().fill(text);
  await input().press("Enter");
};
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
const voicePanel = () => page.getByRole("dialog", { name: "语音对话" });
const voiceButton = (name) => voicePanel().getByRole("button", { name, exact: true });
const endVoice = async () => {
  await voiceButton("结束对话").click();
  await voicePanel().waitFor({ state: "detached" });
};
/** 测试提醒的编号：后面重排提醒时，它不该被取消 */
let testReminderId = 0;

/** 页面 → 原生的调用记录 */
const calls = () => page.evaluate(() => window.__native.calls);
const last = (list, pluginId, methodName) => list.filter((c) => c.pluginId === pluginId && c.methodName === methodName).at(-1);
const count = (list, pluginId, methodName) => list.filter((c) => c.pluginId === pluginId && c.methodName === methodName).length;
const emit = (pluginId, eventName, data = {}) => page.evaluate(([p, e, d]) => window.__native.emit(p, e, d), [pluginId, eventName, data]);
const setFlags = (patch) => page.evaluate((next) => Object.assign(window.__native.flags, next), patch);
/** 从系统设置页回来的那一刻页面会重新可见 */
const backFromSystemSettings = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
/** 等到某个原生调用的次数超过 more（之前的次数）为止 */
const waitForCall = (pluginId, methodName, more = 0) =>
  page.waitForFunction(
    ([p, m, extra]) => {
      const hit = window.__native.calls.filter((c) => c.pluginId === p && c.methodName === m);
      return hit.length > extra && hit.at(-1);
    },
    [pluginId, methodName, more],
    { timeout: 20_000 },
  );

await page.goto(BASE, { waitUntil: "networkidle" });

await step("在应用里启动", async () => {
  // 一打开就是拾光AI（首页）
  await input().waitFor({ timeout: 15_000 });
  await shown().getByText("想做什么，直接说。").waitFor();
  check(true, "在应用里一打开就是拾光AI");
  const labels = (await page.locator('nav[aria-label="主导航"]').getByRole("button").evaluateAll((list) => list.map((b) => b.getAttribute("aria-label") || b.innerText.trim()))).join(" ");
  check(labels === "拾光AI 计划 记账 设置", "底部导航从左到右是：拾光AI、计划、记账、设置", labels);
  await page.waitForTimeout(800);
  check((await page.evaluate(() => window.Capacitor.getPlatform())) === "android", "页面认得出自己在安卓应用里");
  // 应用是 edge-to-edge 的：问过原生之后，页面顶上要给状态栏留出空（真机上有的 WebView 里 env() 是 0）
  // 吸顶页头自己留状态栏的空（页面变成长滚动区之后，让位在 .page-head 上）
  const headTop = await page.evaluate(() => {
    const head = [...document.querySelectorAll(".page-head")].find((el) => el.getBoundingClientRect().width > 0);
    return head ? parseFloat(getComputedStyle(head).paddingTop) : 0;
  });
  check(headTop >= 24, `页头顶上留出了状态栏的空（${headTop}px）`, headTop);
  const list = await calls();
  const names = list.map((c) => `${c.pluginId}.${c.methodName}`);
  for (const name of ["LocalNotifications.createChannel", "LocalNotifications.checkPermissions", "LocalNotifications.requestPermissions"]) {
    check(names.includes(name), `启动时调用了 ${name}`, names);
  }
  const channel = last(list, "LocalNotifications", "createChannel")?.options;
  check(channel?.id === "reminders" && channel.importance === 5, "建了高优先级的提醒通道", channel);
  check((last(list, "LocalNotifications", "schedule")?.options.notifications ?? []).length === 2, "空应用也会登记早间简报和晚间总结两条每日提醒");
  const listeners = list.filter((c) => c.methodName === "addListener").map((c) => `${c.pluginId}:${c.options?.eventName}`);
  for (const name of ["App:resume", "App:backButton"]) check(listeners.includes(name), "挂上了 " + name + " 的监听", listeners);
  // 浅色主题下，状态栏和导航栏的图标应该是深色的
  const bars = last(list, "SystemBars", "setStyle")?.options;
  check(bars?.style === "LIGHT", "启动时按主题设置了系统栏图标的颜色", bars);
  await shot("01-native-start");
});

await step("排一件事 → 登记成系统提醒", async () => {
  await assistant();
  await say("提醒我后天上午 10 点去开会");
  const plan = shown().getByTestId("plan-card").last();
  await plan.waitFor({ timeout: 20_000 });
  await plan.getByRole("button", { name: /确认，加入 1 项/ }).click();
  await page.getByText(/1 项已加入/).waitFor();
  // 数据变化后有半秒的防抖，再留出写入的时间
  await page.waitForTimeout(1500);
  const list = await calls();
  const notifications = last(list, "LocalNotifications", "schedule")?.options.notifications ?? [];
  const briefs = notifications.filter((n) => n.schedule?.on);
  const oneShots = notifications.filter((n) => n.schedule?.at);
  check(briefs.length === 2 && briefs.every((b) => Number.isInteger(b.schedule.on.hour) && Number.isInteger(b.schedule.on.minute)), "早晚两条简报按每天重复登记", briefs);
  check(oneShots.length === 1, "这件事登记成一条定时提醒", oneShots.map((n) => n.title));
  check(notifications.every((n) => Number.isInteger(n.id) && n.id > 0 && n.id <= 2147483647), "通知编号都是安卓要的 32 位整数", notifications.map((n) => n.id));
  check(new Set(notifications.map((n) => n.id)).size === notifications.length, "编号不重复");
  check(notifications.every((n) => n.schedule.allowWhileIdle === true), "都允许在省电时照响");
  const meeting = oneShots[0] ?? {};
  const expected = await page.evaluate(() => {
    const day = new Date();
    day.setDate(day.getDate() + 2);
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 50).getTime();
  });
  check(/开会/.test(meeting.title ?? ""), "标题是这件事", meeting.title);
  check(Math.abs(new Date(meeting.schedule?.at).getTime() - expected) < 60_000, "提醒在开始前 10 分钟（后天 09:50）", { at: meeting.schedule?.at, expected: new Date(expected).toISOString() });
  check(String(meeting.body ?? "").includes("开始"), "正文里写了开始时间", meeting.body);
  check(new Date(meeting.schedule?.at).getTime() > Date.now(), "提醒时间是将来");
});

await step("早晚简报：正文照本机的记录写，确认后的卡片能撤", async () => {
  // 先给今天记一条待办：简报里“今天有几项安排”说的就是它（明天那次也带着它：没做完的待办会顺延）
  await assistant();
  await say("记一个待办：下班取快递");
  const plan = shown().getByTestId("plan-card").last();
  await plan.waitFor({ timeout: 20_000 });
  await plan.getByRole("button", { name: /确认，加入 \d+ 项/ }).click();
  await page.getByText(/项已加入 .*的待办/).last().waitFor();
  // 数据变化后有半秒的防抖，再留出写入的时间
  await page.waitForTimeout(1500);
  const notifications = last(await calls(), "LocalNotifications", "schedule")?.options.notifications ?? [];
  const morning = notifications.find((n) => n.title === "早上好") ?? {};
  const evening = notifications.find((n) => n.title === "该写今天的总结了") ?? {};
  // 这一步几点跑都有：简报说的是今天还是明天，看的是早上那个点过没过；两种情况下都只有这一条待办
  check(/^今天有 1 项安排，打开看看先做哪一件$/.test(morning.body ?? ""), "早间简报写着今天有几项安排，最后一句说打开看看", morning.body);
  check(/^今天的安排做完了 0 项，还有 1 项。花一分钟写写今天的总结$/.test(evening.body ?? ""), "晚间提醒先说今天做完了多少，再说写总结", evening.body);
  check(morning.schedule?.on && evening.schedule?.on, "两条还是每天重复登记", notifications.filter((n) => n.schedule?.on).length);

  // 确认之后卡片上有“撤销”：点一下，这条待办就收回来了
  const done = shown().getByTestId("plan-done").last();
  check((await done.getByRole("button", { name: "撤销" }).count()) === 1, "日程加进去之后，便签上有“撤销”");
  await shot("02b-native-undo");
  await done.getByRole("button", { name: "撤销" }).click();
  await page.getByText("已撤回 1 项").last().waitFor();
  await tab("计划");
  // 撤回来之后今天又是空的：安排卡的两种样子（有安排 / 一张白纸）用的是同一个 testid
  await page.getByTestId("day-schedule").waitFor();
  check((await page.getByTestId("day-schedule").getByText("下班取快递", { exact: true }).count()) === 0, "撤回来之后，今天的安排里没有这条待办");
});

await step("提醒面板：系统通知已开启，测试提醒交给系统", async () => {
  await tab("计划");
  await page.getByRole("button", { name: "提醒设置" }).click();
  const dialog = page.getByRole("dialog", { name: "提醒" });
  await dialog.getByText("系统通知已开启").waitFor();
  // “提醒由手机系统通知栏发出”这句收在「到点提醒我」旁的问号里
  check((await hintTexts(dialog)).includes("提醒由手机系统通知栏发出"), "说明文字是应用内的说法（在问号里）");
  await shot("02-native-reminder-sheet");
  const before = (await calls()).length;
  await dialog.getByRole("button", { name: "1 分钟后发一条测试提醒" }).click();
  await page.getByText(/已安排，\d\d:\d\d 看通知栏/).waitFor();
  const list = (await calls()).slice(before);
  const names = list.map((c) => `${c.pluginId}.${c.methodName}`);
  check(names.join(" ") === "LocalNotifications.cancel LocalNotifications.schedule", "先取消旧的，再登记新的", names);
  const notification = last(list, "LocalNotifications", "schedule")?.options.notifications?.[0] ?? {};
  const seconds = (new Date(notification.schedule?.at).getTime() - Date.now()) / 1000;
  check(notification.title === "这是一条测试提醒" && seconds > 50 && seconds < 62, "一分钟后响", { title: notification.title, seconds: Math.round(seconds) });
  testReminderId = notification.id;
});

await step("设置里的系统权限入口", async () => {
  await settings("提醒");
  await page.getByText("省电可能推迟提醒").waitFor();
  await page.getByRole("button", { name: "去设置" }).first().click();
  await waitForCall("SystemInfo", "openBatterySettings");
  await backFromSystemSettings();
  await page.getByText("电池优化已关闭", { exact: true }).waitFor();
  check(true, "电池优化：跳去系统设置，回来后状态跟着变");
  await shot("03-native-settings");
});

await step("手动粘贴通知仍可识别为待确认事项", async () => {
  const text = await bodyText();
  check(!/手机通知监听|自动识别通知里的日程|屏幕助手|悬浮球/.test(text), "设置里没有通知监听和悬浮窗入口");
  await assistant();
  await page.getByRole("button", { name: "粘贴一条通知" }).first().click();
  const dialog = page.getByRole("dialog", { name: "粘贴一条通知" });
  await dialog.waitFor();
  check((await dialog.getByPlaceholder(/把通知正文贴到这里/).count()) === 1, "输入框的提示写了把通知正文贴在这里");
  await dialog.getByPlaceholder("把通知正文贴到这里，例如：明天下午 3 点在 3 楼会议室开项目周会").fill("【会议通知】周五下午 3 点在 3 楼会议室开项目周会，请准时参加。");
  await dialog.getByRole("button", { name: "识别里面要做的事" }).click();
  await tab("计划");
  await page.getByText("1 条通知待确认").waitFor({ timeout: 20_000 });
  check(true, "粘贴的通知进了待确认");
});

await step("关掉提醒：只取消自己登记的那几条", async () => {
  await page.getByRole("button", { name: "提醒设置" }).click();
  const dialog = page.getByRole("dialog", { name: "提醒" });
  await dialog.waitFor();
  const before = (await calls()).length;
  await dialog.getByRole("switch", { name: "到点提醒" }).click();
  await page.waitForTimeout(1800);
  const since = (await calls()).slice(before);
  const cancelled = last(since, "LocalNotifications", "cancel")?.options.notifications ?? [];
  const label = (c) => `${c.pluginId}.${c.methodName}${c.methodName === "schedule" ? `(${(c.options?.notifications ?? []).map((n) => n.title).join("、")})` : ""}`;
  check(!since.some((c) => c.methodName === "cancelAll"), "没有一刀切地取消全部提醒", since.map(label));
  // 此时应登记着的：后天开会的一件事，加早晚两条简报
  check(cancelled.length === 3, "只取消了行程和早晚简报这 3 条", since.map(label));
  check(!cancelled.some((n) => n.id === testReminderId), "一分钟后的测试提醒没被误取消", { testReminderId, cancelled });
  check(!since.some((c) => c.methodName === "schedule"), "关掉之后不再登记新的提醒", since.map(label));
  const schedules = count(await calls(), "LocalNotifications", "schedule");
  await dialog.getByRole("switch", { name: "到点提醒" }).click();
  await waitForCall("LocalNotifications", "schedule", schedules);
  const again = last(await calls(), "LocalNotifications", "schedule")?.options.notifications ?? [];
  check(again.length === 3, "重新打开后，3 条提醒又登记回来", again.map((n) => n.title));
  await page.keyboard.press("Escape");
});

await step("返回键", async () => {
  await planSection("身体数据");
  await emit("App", "backButton");
  await page.getByRole("button", { name: "更多", exact: true }).waitFor();
  check(true, "计划页的二级页面按返回：先退回计划页");
  // 菜单开着时按返回：只收起菜单
  await page.getByRole("button", { name: "更多", exact: true }).click();
  await page.getByRole("dialog", { name: "更多" }).waitFor();
  await emit("App", "backButton");
  await page.getByRole("dialog", { name: "更多" }).waitFor({ state: "detached" });
  check(true, "菜单开着时按返回：只收起菜单，还停在计划页");
  await settings("个人画像");
  await emit("App", "backButton");
  await page.getByTestId("settings-index").waitFor();
  check(true, "设置详情按返回先回到设置分类");
  await tab("记账");
  await page.getByRole("heading", { name: "记账", exact: true }).waitFor();
  const before = count(await calls(), "App", "minimizeApp");
  await emit("App", "backButton");
  await input().waitFor();
  check(count(await calls(), "App", "minimizeApp") === before, "在记账页按返回：回到助手（首页），不退出");
  await planHome();
  await page.getByText("条通知待确认").waitFor();
  await page.getByRole("button", { name: "提醒设置" }).click();
  await page.getByRole("dialog", { name: "提醒" }).waitFor();
  await emit("App", "backButton");
  await page.getByRole("dialog", { name: "提醒" }).waitFor({ state: "detached" });
  check(count(await calls(), "App", "minimizeApp") === before, "有弹层时按返回：只关弹层");
  await emit("App", "backButton");
  await input().waitFor();
  check(count(await calls(), "App", "minimizeApp") === before, "在计划页按返回：回到拾光AI（首页），不退出");
  // 模型设置的悬浮窗开着时按返回：只收起它，不离开这一页
  await head().getByRole("button", { name: "模型设置", exact: true }).click();
  await modelSheet().waitFor();
  await emit("App", "backButton");
  await modelSheet().waitFor({ state: "detached" });
  check(await input().isVisible() && count(await calls(), "App", "minimizeApp") === before, "模型设置的悬浮窗开着时按返回：只收起悬浮窗，还停在拾光AI 上");
  await emit("App", "backButton");
  await waitForCall("App", "minimizeApp", before);
  check(true, "在拾光AI（首页）按返回：退到后台");
});

await step("导出备份走系统分享", async () => {
  await settings("数据与备份");
  const before = (await calls()).length;
  await page.getByRole("button", { name: "导出备份" }).click();
  await page.getByRole("dialog", { name: "导出备份" }).getByRole("button", { name: "导出", exact: true }).click();
  await page.getByText("备份已生成，选择放到哪里").waitFor();
  const list = (await calls()).slice(before);
  const write = last(list, "Filesystem", "writeFile");
  const share = last(list, "Share", "share");
  check(write?.options.recursive === true && /^exports\/拾光备份-\d{4}-\d{2}-\d{2}-\d{4}\.json$/.test(write?.options.path ?? ""), "先写进应用的缓存目录", write?.options.path);
  const bundle = (() => {
    try {
      return JSON.parse(write?.options.data ?? "");
    } catch {
      return null;
    }
  })();
  check(bundle?.format === "shiguang-backup", "文件里是备份", bundle?.format);
  check((bundle?.events ?? []).length >= 1 && (bundle?.inbox ?? []).length === 1, "行程和待确认的通知都在", { events: bundle?.events?.length, inbox: bundle?.inbox?.length });
  check(/项目周会/.test(bundle?.inbox?.[0]?.extraction?.title ?? ""), "粘贴进去的那条也在备份里");
  check(bundle?.settings?.ai?.apiKey === "", "默认不带 AI Key", bundle?.settings?.ai);
  check(share?.options.files?.length === 1 && /^file:\/\/\/.*\.json$/.test(share.options.files[0]) && share.options.dialogTitle === "把备份存到哪里", "再把文件交给系统分享面板", share?.options);

  await setFlags({ shareCancel: true });
  await page.getByRole("button", { name: "导出备份" }).click();
  await page.getByRole("dialog", { name: "导出备份" }).getByRole("button", { name: "导出", exact: true }).click();
  await page.getByText("已取消，没有导出备份").waitFor();
  check((await page.getByRole("dialog", { name: "导出备份" }).count()) === 0, "取消分享不算出错");
});

await step("模型请求走原生网络通道", async () => {
  await settings("AI 接入");
  await page.getByPlaceholder("例如智谱开放平台的 API Key").fill("test-key");
  const before = (await calls()).length;
  const networkBefore = network.length;
  await page.getByRole("button", { name: "保存并测试连接" }).click();
  await page.getByText("连接正常").waitFor({ timeout: 20_000 });
  await page.getByText(/回复：正常/).waitFor();
  const list = (await calls()).slice(before);
  const request = last(list, "CapacitorHttp", "request")?.options ?? {};
  // 保存设置会顺带重排系统提醒，所以只数模型接口的调用
  check(list.filter((c) => c.pluginId === "CapacitorHttp").length === 1, "测试连接发了一个请求，走的是原生网络通道", list.map((c) => `${c.pluginId}.${c.methodName}`));
  check(request.url === "https://open.bigmodel.cn/api/paas/v4/chat/completions" && request.method === "POST", "地址和方法", { url: request.url, method: request.method });
  check(request.headers?.Authorization === "Bearer test-key" && request.headers?.["Content-Type"] === "application/json", "带上了 Key", request.headers);
  check(typeof request.data === "string", "请求体是文字", typeof request.data);
  const body = (() => {
    try {
      return JSON.parse(request.data);
    } catch {
      return null;
    }
  })();
  check(body?.model === "glm-5.3-flash" && body.stream === false && body.messages?.[0]?.content?.[1]?.type === "image_url", "识图模型的请求：带测试图、不走流式", body?.model);
  check(request.readTimeout === 40_000 && request.connectTimeout === 30_000 && request.responseType === "text", "超时设置", { read: request.readTimeout, connect: request.connectTimeout });
  check(network.slice(networkBefore).every((url) => !url.includes("bigmodel.cn")), "浏览器没有直接去请求模型接口，不会被跨域拦下", network.slice(networkBefore));
  await shot("07-native-ai-settings");
});

await step("助手：模型自己调工具（经原生通道）", async () => {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const today = `${month}-${String(now.getDate()).padStart(2, "0")}`;
  // 模型接口这三轮的回复：先要查账，再要记账，最后给出回答
  await page.evaluate(
    ([start, end]) => {
      const tc = window.__native.toolCall;
      window.__native.flags.chatScript = [
        { content: null, reasoning_content: "先查一下账本", tool_calls: [tc("call_1", "query_ledger", { startDate: start, endDate: end })] },
        { content: null, tool_calls: [tc("call_2", "add_transaction", { type: "expense", amount: 12.5, category: "交通", note: "地铁" })] },
        { content: "这个月餐饮花得最多。地铁那 12.5 元我记下了，确认后保存。" },
      ];
    },
    [`${month}-01`, today],
  );
  const before = (await calls()).length;
  await assistant();
  await say("这个月哪类花得最多？另外记一笔地铁 12.5");
  const card = shown().getByTestId("actions-card").last();
  await card.waitFor({ timeout: 30_000 });
  await page.getByText(/这个月餐饮花得最多/).waitFor({ timeout: 30_000 });
  const cardText = await card.innerText();
  check(cardText.includes("待确认的账目") && cardText.includes("地铁") && cardText.includes("12.50") && cardText.includes("交通"), "模型要记的账先进待确认", cardText);
  const requests = (await calls()).slice(before).filter((c) => c.pluginId === "CapacitorHttp");
  check(requests.length === 3, "三轮对话", requests.length);
  const bodies = requests.map((c) => JSON.parse(c.options.data));
  const expectedTools = ["query_ledger", "add_transaction", "query_events", "search_records", "add_event",
    "plan_day", "plan_goal", "get_health", "get_review", "get_report", "remember"];
  const toolNames = bodies.map((body) => body.tools?.map((tool) => tool.function?.name));
  check(bodies.length > 0 && bodies.every((body, i) => body.stream === false &&
    JSON.stringify(toolNames[i]) === JSON.stringify(expectedTools)), "每轮只提供已定义的 11 个工具，不含跨应用读取入口", toolNames);
  check((bodies[0]?.tools ?? []).at(-1)?.function?.name === "remember", "模型可以自己调 remember 记下用户说过的事", (bodies[0]?.tools ?? []).map((t) => t.function?.name));
  // 第二轮请求：先带上模型上一轮的调用请求，再带上工具返回的结果。接口要求的形状是嵌套的 function: { name, arguments }
  const second = bodies[1]?.messages ?? [];
  const sentCall = second.at(-2);
  check(sentCall?.role === "assistant" && sentCall?.tool_calls?.[0]?.type === "function" && sentCall?.tool_calls?.[0]?.function?.name === "query_ledger" && !("name" in (sentCall?.tool_calls?.[0] ?? {})), "模型的调用请求按接口要求的格式带回下一轮", sentCall);
  check(second.at(-1)?.role === "tool" && second.at(-1)?.tool_call_id === "call_1", "工具结果紧跟着那一次调用", second.at(-1));
  const toolMessages = bodies[2]?.messages?.filter((m) => m.role === "tool") ?? [];
  check(toolMessages.length === 2 && /expenseYuan/.test(String(toolMessages[0]?.content ?? "")) && /12\.50/.test(String(toolMessages[1]?.content ?? "")), "两轮工具查到的数据都交还给了模型", toolMessages.map((m) => String(m.content).slice(0, 60)));
  check(requests.every((c) => c.options.headers?.Authorization === "Bearer test-key"), "每轮都带 Key");
  // 每次对话之前，页面先把本机的数据读出来写进提示词，并带上之前聊过的内容
  const first = bodies[0]?.messages ?? [];
  const prompt = String(first[0]?.content ?? "");
  // 这一段走查没有历史数据，所以提示词里不该有“过往的规律”那一节：没有的数据不列
  check(prompt.includes("【今天的安排】") && prompt.includes("【身体】") && !prompt.includes("【过去 28 天里的规律】"), "发给模型的提示词里有本机的数据；没有数据的那部分不编", prompt.slice(0, 200));
  // 前面“早晚简报”那一步也聊过一轮（记了一条待办），所以历史不止一对；每一轮都是“用户、助手”成对带上
  const historyRoles = first.slice(1, -1).map((m) => m.role);
  check(historyRoles.length >= 2 && historyRoles.every((role, i) => role === (i % 2 === 0 ? "user" : "assistant")), "带上了这一轮之前聊过的内容", historyRoles);
  await shot("08-native-agent-tools");
  await page.getByRole("button", { name: "确认，保存 1 项" }).click();
  await page.getByText(/已保存：1 笔账已写入账本/).waitFor();
  check(true, "确认后写入账本");
});

await step("模型接口拒绝时退回本机规则", async () => {
  await setFlags({ httpStatus: 401, chatScript: [{ content: "正常" }] });
  await say("今天有什么安排");
  await shown().getByText("模型没连上，这条是本机规则答的").last().waitFor({ timeout: 30_000 });
  check(true, "答案气泡下如实说明是本机规则答的");
  await settings("AI 接入");
  await page.getByRole("button", { name: "测试连接" }).click();
  await page.getByText("没有连上").waitFor({ timeout: 20_000 });
  check((await bodyText()).includes("401"), "测试连接如实报告 401");
  await shot("09-native-degraded");
});

await step("账单截图：读成一笔笔账，逐笔记进账本", async () => {
  await setFlags({ httpStatus: 200 });
  await assistant();
  await page.evaluate(() => {
    window.__native.flags.chatScript = [
      {
        content: JSON.stringify({
          kind: "bill",
          app: "支付宝",
          summary: "一屏支付账单的交易记录",
          bills: [
            { date: "今天", time: "20:47", merchant: "缔美丝发艺", amount: -30, type: "expense", category: "其他", account: "支付宝" },
            { date: "今天", time: "17:32", merchant: "新余市黄菊三津汤包", amount: -3, type: "expense", category: "餐饮", account: "支付宝" },
            { merchant: "交易关闭的那笔", amount: 0 },
          ],
        }),
      },
    ];
  });
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  await page.locator('input[type="file"]').setInputFiles({ name: "bill.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
  const card = shown().getByTestId("vision-card").last();
  await card.getByText("账单截图里读到的账目").waitFor({ timeout: 30_000 });
  const text = await card.innerText();
  check(text.includes("缔美丝发艺") && text.includes("−30.00") && text.includes("新余市黄菊三津汤包") && text.includes("餐饮"), "商户、金额、分类都列出来了", text);
  check(text.includes("记进账本（2 笔）"), "确认之前不写账本", text);
  await shot("07b-native-bill");
  await card.getByRole("button", { name: "记进账本（2 笔）" }).click();
  await card.getByText("已记 2 笔账").waitFor({ timeout: 15_000 });
  check(true, "卡片换成“已记几笔”");
  await tab("记账");
  await page.getByRole("button", { name: "编辑：缔美丝发艺" }).waitFor({ timeout: 15_000 });
  const booked = (await page.locator("main:visible").innerText()).includes("新余市黄菊三津汤包");
  check(booked, "两笔都进了账本");
  await shot("07c-native-bill-booked");
});

await step("今天的建议：真实模型经原生通道排，确认后登记成系统提醒", async () => {
  // 每日推荐跟几点有关。新开一页，把时间定在今天上午 10 点，这一步不跟着真实时间跑
  const realPage = page;
  const morning = new Date();
  morning.setHours(10, 0, 0, 0);
  const today = `${morning.getFullYear()}-${String(morning.getMonth() + 1).padStart(2, "0")}-${String(morning.getDate()).padStart(2, "0")}`;
  const timed = await context.newPage();
  timed.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  timed.on("pageerror", (err) => pageErrors.push(String(err)));
  timed.on("request", (request) => network.push(request.url()));
  await timed.clock.setFixedTime(morning);
  page = timed;
  await page.goto(BASE, { waitUntil: "networkidle" });
  // 等原生桥接上（setNativeHttp 是在 setup 里设的）：没接上时模型请求会直接走浏览器，被跨域拦下，看起来就像“模型没连上”
  await waitForCall("LocalNotifications", "schedule");

  await settings("数据与备份");
  await page.getByRole("button", { name: "载入示例数据" }).click();
  await page.getByText("示例数据已载入").waitFor();
  await tab("计划");
  const card = page.getByTestId("daily-plan");
  await card.waitFor({ timeout: 30_000 });
  // 第一版显示之后，才把第二版的回复装进假桥。20:30 这会儿今天还没有别的安排，不会被挪。
  await page.evaluate((date) => {
    window.__native.flags.chatScript = [{ content: JSON.stringify({ date, analysis: "晚上抽半小时把书桌收拾了。", dayFocus: "整理书桌", blocks: [{ start: "20:30", end: "21:00", category: "other", title: "整理书桌", remindBeforeMin: 10 }], todos: [], tips: [], adjustments: "" }) }];
  }, today);

  const before = (await calls()).length;
  await card.getByRole("button", { name: "换一版" }).click();
  await card.getByText("整理书桌", { exact: true }).waitFor({ timeout: 30_000 });
  const text = await card.innerText();
  check(text.includes("今天的建议") && text.includes("glm-5.3-flash 按你最近的记录排的") && text.includes("20:30") && /第 2 版/.test(text), "用的是模型排的那一版，并写明是哪个模型排的", text);
  const requests = (await calls()).slice(before).filter((c) => c.pluginId === "CapacitorHttp");
  check(requests.length === 1, "只请求了一次模型，走的是原生网络通道", requests.map((c) => `${c.pluginId}.${c.methodName}`));
  const body = (() => {
    try {
      return JSON.parse(requests[0]?.options.data);
    } catch {
      return null;
    }
  })();
  check(body?.stream === false && body?.tools === undefined, "排建议不带工具、不走流式", { stream: body?.stream, tools: body?.tools });
  check(body?.messages?.at(-1)?.content === `请给出 ${today} 的安排建议。`, "请模型给今天的安排", body?.messages?.at(-1)?.content);
  const prompt = String(body?.messages?.[0]?.content ?? "");
  check(prompt.includes("只从下面“可以参考的事”里挑") && /1\. \[/.test(prompt) && /对应行程 ev_/.test(prompt), "发给模型的是本机按记录挑出来的事", prompt.slice(-600));
  check(requests[0]?.options.headers?.Authorization === "Bearer test-key", "带着 Key");
  await shot("10-native-daily-plan");

  // 逐项过目后确认：这一条登记成系统提醒
  await card.getByRole("button", { name: "看看安排" }).click();
  const sheet = page.getByRole("dialog", { name: "今天的建议" });
  await sheet.waitFor();
  const sheetText = await sheet.innerText();
  check(sheetText.includes("今天的建议") && !sheetText.includes("这只是草案"), "过目的那一页也是便签，标题自己说明，没有问号");
  const scheduled = count(await calls(), "LocalNotifications", "schedule");
  await sheet.getByRole("button", { name: "确认，加入 1 项" }).click();
  await page.getByText(/已加入日程/).waitFor({ timeout: 20_000 });
  await waitForCall("LocalNotifications", "schedule", scheduled);
  const oneShots = (last(await calls(), "LocalNotifications", "schedule")?.options.notifications ?? []).filter((n) => n.schedule?.at);
  const desk = oneShots.find((n) => /整理书桌/.test(n.title ?? ""));
  const expected = await page.evaluate(() => {
    const day = new Date();
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 20, 20).getTime();
  });
  check(desk !== undefined, "确认之后，这条建议登记成了一条定时提醒", oneShots.map((n) => n.title));
  check(desk !== undefined && Math.abs(new Date(desk.schedule.at).getTime() - expected) < 60_000, "提醒在开始前 10 分钟（20:20）", { at: desk?.schedule?.at });
  await sheet.waitFor({ state: "detached" });
  await card.waitFor({ state: "detached" });
  await page.locator("main:visible").getByText("整理书桌").first().waitFor({ timeout: 20_000 });
  check(true, "写进了今天的安排，卡片收起");

  await page.close();
  page = realPage;
});

await step("语音对话：点话筒说一句，听成文字、交给助手、把回答读出来", async () => {
  await setFlags({
    httpStatus: 200,
    mic: "granted",
    recording: false,
    tts: "ready",
    spoken: [],
    transcript: { status: 200, text: JSON.stringify({ text: "记一笔午饭 20" }) },
    // 这一圈里模型先要记一笔账，再说等你确认；读完回答回到空闲
    chatScript: [
      { content: null, tool_calls: [{ id: "voice_1", type: "function", function: { name: "add_transaction", arguments: JSON.stringify({ type: "expense", amount: 20, category: "餐饮", note: "午饭" }) } }] },
      { content: "好，记一笔午饭 20 元，等你确认。" },
    ],
  });
  await settings("语音对话");
  const card = page.getByTestId("voice-settings");
  await card.scrollIntoViewIfNeeded();
  // 怎么用、录音怎么处理这些说明都收在问号里：逐个点开一起看
  const text = `${await card.innerText()}\n${await hintTexts(card)}`;
  check(/不经过输入法/.test(text) && /麦克风/.test(text) && /不存盘/.test(text) && /说完了/.test(text) && /结束对话/.test(text), "设置里说明了语音对话怎么用、数据去哪（说明在问号里）", text.slice(0, 400));
  check(/能读出中文回答/.test(text), "读出语音引擎的状态", text.slice(0, 400));

  // 试一下：录一小段 → 听成文字 → 读出来
  const before = count(await calls(), "Voice", "transcribe");
  await card.getByRole("button", { name: /试一下：说一句话/ }).click();
  await waitForCall("Voice", "startRecording");
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1800));
  await card.getByText(/听到的是：记一笔午饭 20/).waitFor({ timeout: 20_000 });
  await waitForCall("Voice", "transcribe", before);
  const request = (await calls()).filter((c) => c.pluginId === "Voice" && c.methodName === "transcribe").at(-1)?.options ?? {};
  check(request.url === "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions" && request.model === "glm-asr-2512", "交给原生层的是听写接口和模型", request);
  check(request.apiKey === "test-key" && request.fields?.stream === "false", "带着 Key 和 stream=false", request);
  const spoken = await page.evaluate(() => window.__native.flags.spoken);
  check(spoken.at(-1)?.includes("我听到你说的是：记一笔午饭 20"), "听到的文字用手机自带的语音引擎读了一遍", spoken);
  await shot("11-native-voice-settings");

  // 回到助手页：点话筒说一句，走完整的一圈
  await assistant();
  const mic = page.getByTestId("voice-mic");
  await mic.waitFor();
  const chats = count(await calls(), "CapacitorHttp", "request");
  await mic.click();
  await waitForCall("Voice", "startRecording");
  await voiceButton("说完了").waitFor({ timeout: 10_000 });
  const bounds = await voicePanel().boundingBox();
  check(bounds.width === PHONE.width && bounds.height === PHONE.height && await voicePanel().getByText(/停顿一下自动发送/).isVisible(), "点话筒进入全屏语音对话，并说明停顿发送");
  const orb = voicePanel().getByTestId("voice-orb");
  check(await orb.evaluate((el) => el.getAnimations({ subtree: true }).some((a) => a.animationName === "voice-breathe")), "气泡有呼吸动画");
  await page.evaluate(() => window.__native.voiceLevel(0.8));
  await page.waitForFunction(() => document.querySelector(".voice-orb")?.style.transform.startsWith("scale(1."));
  check(await orb.evaluate((el) => el.style.transform.startsWith("scale(1.")), "气泡随录音音量放大");
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1600));
  await voicePanel().getByText("好，记一笔午饭 20 元，等你确认。").waitFor({ timeout: 30_000 });
  await voiceButton("打断并说话").waitFor();
  check(true, "听到的话交给了助手，回答出现在对话里");
  await waitForCall("CapacitorHttp", "request", chats);
  const spokenAfter = await page.evaluate(() => window.__native.flags.spoken);
  check(spokenAfter.at(-1)?.includes("记一笔午饭 20 元"), "回答也读了出来", spokenAfter.at(-1));
  await page.evaluate(() => window.__native.speechDone("done"));
  await voiceButton("继续说话").waitFor({ timeout: 10_000 });
  check(true, "读完自动回到空闲，话筒又变回可以再点");
  check(await voicePanel().locator('[data-speaker="你"]').count() === 1, "云端听写完成后保留一条用户字幕");
  await shot("12-native-voice-chat");
  await endVoice();

  // 说完的话落到了账本的待确认卡片上
  const actions = shown().getByTestId("actions-card").last();
  await actions.waitFor({ timeout: 20_000 });
  const actionsText = await actions.innerText();
  check(actionsText.includes("待确认的账目") && actionsText.includes("午饭"), "语音说的账成了待确认的一笔", actionsText);

  // 连续对话：先点话筒打开全屏对话，打开“连续对话”，之后读完自动接着听
  await setFlags({
    transcript: { status: 200, text: JSON.stringify({ text: "今天有什么安排" }) },
    chatScript: [{ content: "今天有两件事，都在下午。" }, { content: "正常" }],
  });
  const listening = count(await calls(), "Voice", "startRecording");
  await page.getByTestId("voice-mic").click();
  await waitForCall("Voice", "startRecording", listening);
  await page.getByTestId("voice-bar").getByRole("button", { name: "连续对话" }).click();
  await page.getByTestId("voice-bar").getByRole("button", { name: "连续对话" }).getAttribute("aria-pressed").then((pressed) => check(pressed === "true", "打开了连续对话"));
  await page.getByText(/正在听…/).waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1200));
  await voicePanel().getByText("今天有两件事，都在下午。").waitFor({ timeout: 30_000 });
  await voiceButton("打断并说话").waitFor();
  await page.evaluate(() => window.__native.speechDone("done"));
  // 读完接着听下一句（先等它真的开始听了，再模拟“没听到人说话”）
  await waitForCall("Voice", "startRecording", listening + 1);
  await page.getByText(/正在听…/).waitFor({ timeout: 10_000 });
  check(true, "连续对话：回答读完后自动接着听");
  await voiceButton("连续对话").click();
  check(await voiceButton("连续对话").getAttribute("aria-pressed") === "false", "这句听完后不再自动开麦");
  await page.evaluate(() => window.__native.finishSpeech("nospeech", 0));
  await page.getByText(/没听到你说话/).waitFor({ timeout: 10_000 });
  check(true, "一直没听到人说话就说一声停下，不再空转");
  await shot("13-native-voice-continuous");

  // 结束语音对话
  await page.getByTestId("voice-bar").getByRole("button", { name: "结束" }).click();
  await page.getByTestId("voice-bar").waitFor({ state: "detached", timeout: 10_000 });
  check(true, "结束对话后回到聊天页");

  // 麦克风没给：点话筒时说清楚去哪儿开
  await setFlags({ mic: "prompt" });
  await page.getByTestId("voice-mic").click();
  await page.getByText(/要用麦克风|允许“麦克风”/).waitFor({ timeout: 10_000 });
  check(true, "没有麦克风权限时说明去哪儿允许");
  await endVoice();
});

await step("语音对话：没填 Key 也能说，用安装包里带的离线识别", async () => {
  // 这台假手机像国行机：没有系统自带的识别；模型也不用了（只用本机的规则）
  await setFlags({ mic: "granted", recognizer: false, offline: true, offlineReady: false, offlineFail: null, recordingOffline: false, offlineFallbacks: 0, spoken: [], heard: ["记 一笔", "午饭 二十 块"] });
  await settings("AI 接入");
  await page.locator("select").filter({ has: page.locator("option[value='demo']") }).first().selectOption("demo");
  const saveMode = shown().getByRole("button", { name: "保存", exact: true }).first();
  await saveMode.click();
  await saveMode.waitFor({ state: "detached", timeout: 20_000 });

  await settings("语音对话");
  // 设置里：说得出三条路、这台手机有没有系统识别、离线引擎能不能加载
  const card = page.getByTestId("voice-settings");
  await card.scrollIntoViewIfNeeded();
  const text = `${await card.innerText()}\n${await hintTexts(card)}`;
  check(/离线识别：/.test(text) && /不用 Key、不联网/.test(text), "设置里说明了内置的离线识别，不用 Key、不联网（在问号里）", text.slice(0, 500));
  check(/没有系统自带的语音识别/.test(text), "这台手机没有系统识别时照实说", text.slice(0, 500));
  check((await card.locator("select").inputValue()) === "auto", "听写方式默认是自动");
  // 前面的语音步骤已经把离线引擎加载好了，这里多半看不到“加载一下”；看得到就点一下
  const warmButton = card.getByRole("button", { name: "加载一下" });
  if (await warmButton.count()) {
    const warms = count(await calls(), "Voice", "warmOffline");
    await warmButton.click();
    await waitForCall("Voice", "warmOffline", warms);
  }
  await card.getByText(/已加载好/).waitFor({ timeout: 10_000 });
  check((await warmButton.count()) === 0, "可以提前把离线引擎加载好；加载好了就不再显示“加载一下”");
  await shot("14-native-voice-offline-settings");

  // 助手页：没接模型也有话筒；点一下，原生层用离线引擎边录边认
  await assistant();
  await head().waitFor({ timeout: 20_000 });
  const mic = page.getByTestId("voice-mic");
  await mic.waitFor({ timeout: 10_000 });
  check(true, "没填 Key 时输入框旁边也有话筒");
  const started = count(await calls(), "Voice", "startRecording");
  const transcribes = count(await calls(), "Voice", "transcribe");
  const speaks = count(await calls(), "Voice", "speak");
  await mic.click();
  await waitForCall("Voice", "startRecording", started);
  const options = (await calls()).filter((c) => c.pluginId === "Voice" && c.methodName === "startRecording").at(-1)?.options ?? {};
  check(options.offline === true, "这次录音交给离线引擎认，不发给任何接口", options);
  await voiceButton("说完了").waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.__native.recordingPartial(["记 一笔"]));
  await page.getByTestId("voice-bar").getByText("记一笔").waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.__native.recordingPartial(["记 一笔", "午饭 二十 块"]));
  await page.getByTestId("voice-bar").getByText("记一笔，午饭二十块").waitFor({ timeout: 10_000 });
  check(true, "边说边把认出来的字露出来：去掉词间的空格、段间补逗号");
  check(await voicePanel().getByTestId("voice-partial").count() === 1, "临时字幕就地更新，不追加重复行");
  await shot("15-native-voice-offline-listening");
  const stops = count(await calls(), "Voice", "stopRecording");
  await voiceButton("说完了").click();
  await waitForCall("Voice", "stopRecording", stops);
  await voicePanel().getByText("正在转文字…").waitFor();
  check(await voiceButton("请稍候").isDisabled() && await voicePanel().getByTestId("voice-partial").isVisible(), "结束输入后保留字幕，等待结果时不能重复发送");
  await page.evaluate(() => window.__native.finishSpeech("manual", 2000));
  // 前一步还留着一张待确认的卡片，这里认最新的那一张
  const pendingCard = shown().getByTestId("actions-card").last();
  await pendingCard.waitFor({ timeout: 20_000 });
  check(count(await calls(), "Voice", "transcribe") === transcribes, "离线识别的文字直接交给助手，没有去调听写接口");
  const pending = await pendingCard.innerText();
  check(/午饭/.test(pending) && /20/.test(pending), "说出来的“记一笔，午饭二十块”成了待确认的一笔", pending);
  await waitForCall("Voice", "speak", speaks);
  await page.evaluate(() => window.__native.speechDone("done"));
  await voiceButton("继续说话").waitFor({ timeout: 10_000 });
  check(true, "本机规则的回答也读了出来，读完回到空闲");
  check(await voicePanel().locator('[data-speaker="你"]').count() === 1 && await voicePanel().getByTestId("voice-partial").count() === 0, "最终字幕替换临时字幕");
  await voiceButton("继续说话").click();
  await voiceButton("说完了").waitFor();
  await page.evaluate(() => {
    const bridge = window.__native;
    bridge.recordingPartial(["明天", "早上 八点 提醒 我 跑步"]);
    bridge.emit("Voice", "recordingPartial", { seq: bridge.flags.recordingSeq - 1, segments: ["迟到的旧字幕"] });
  });
  const log = voicePanel().getByRole("log");
  await log.getByText(/提醒我跑步/).waitFor();
  const textNow = await log.innerText();
  check(textNow.includes("午饭二十块") && !textNow.includes("迟到的旧字幕") && await log.locator('[data-speaker="你"]').count() === 2, "多轮字幕依次保留，忽略上轮迟到结果");
  await shot("15a-native-voice-captions");
  await page.setViewportSize({ width: 320, height: 568 });
  const theme = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.__native.recordingPartial(["明天早上八点提醒我跑步".repeat(12)]));
  await log.getByText(/跑步明天/).waitFor();
  await page.waitForTimeout(400);
  check(await log.evaluate((el) => el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight < 3), "小屏长字幕自动滚动到末尾");
  check(await voicePanel().evaluate((el) => Array.from(el.querySelectorAll("footer button")).every((b) => b.getBoundingClientRect().bottom <= innerHeight && b.scrollWidth <= b.clientWidth)), "小屏两个按钮保持可见");
  check(await voicePanel().getByTestId("voice-orb").evaluate((el) => el.getAnimations({ subtree: true }).length === 0), "减少动态效果时气泡静止");
  await shot("15b-native-voice-small-dark");
  await page.evaluate((saved) => { document.documentElement.dataset.theme = saved; }, theme);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize(PHONE);
  const drops = count(await calls(), "Voice", "cancelRecording");
  await endVoice();
  await waitForCall("Voice", "cancelRecording", drops);
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1700));
  check(count(await calls(), "Voice", "stopRecording") === stops + 1 && !await page.getByText(/跑步明天/).count(), "结束对话丢弃未发的一句，没有第二次发送");
  await setFlags({ micDelay: 450 });
  const delayed = count(await calls(), "Voice", "startRecording");
  await mic.click();
  await waitForCall("Voice", "startRecording", delayed);
  await page.evaluate(() => document.dispatchEvent(new Event("shiguang:back")));
  await voicePanel().waitFor({ state: "detached" });
  await waitForCall("Voice", "cancelRecording", drops + 2);
  check(!await page.evaluate(() => window.__native.flags.recording), "返回键退出后，迟到的麦克风授权不会继续录音");
  await setFlags({ micDelay: 0 });

  // 离线引擎在这台手机上加载不了：把原因说出来，不卡住
  await setFlags({ offlineFail: "内置的识别引擎加载不了：走查里故意让它失败" });
  const again = count(await calls(), "Voice", "startRecording");
  await mic.click();
  await waitForCall("Voice", "startRecording", again);
  await page.getByText(/正在听/).waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1500));
  await page.getByText(/内置的识别引擎加载不了/).waitFor({ timeout: 10_000 });
  check(true, "引擎加载不了时把原因告诉用户");
  await voiceButton("继续说话").waitFor({ timeout: 10_000 });

  await endVoice();

  // 这台手机有系统自带的识别时，自动用它（不用 Key）；说完文字从 systemResult 来
  await setFlags({ offlineFail: null, recognizer: true });
  await settings("语音对话");
  await card.getByText(/有系统自带的语音识别/).waitFor({ timeout: 10_000 });
  await assistant();
  const listens = count(await calls(), "Voice", "startSystemListening");
  const systemSpeaks = count(await calls(), "Voice", "speak");
  await mic.click();
  await waitForCall("Voice", "startSystemListening", listens);
  await page.getByText(/正在听/).waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.__native.systemPartial("这个月"));
  await voicePanel().getByText(/这个月/).waitFor();
  const systemStops = count(await calls(), "Voice", "stopSystemListening");
  await voiceButton("说完了").click();
  await waitForCall("Voice", "stopSystemListening", systemStops);
  check(await voicePanel().isVisible(), "手机自带识别点说完了只结束本句");
  await page.evaluate(() => window.__native.systemResult("这个月花了多少"));
  await waitForCall("Voice", "speak", systemSpeaks);
  check(true, "有系统识别时自动用它，不用 Key");
  await voiceButton("打断并说话").click();
  await waitForCall("Voice", "startSystemListening", listens + 1);
  await voiceButton("说完了").waitFor();
  check(!await page.evaluate(() => window.__native.flags.speakingOut), "打断朗读后再听下一句");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete document.hidden;
  });
  await voicePanel().waitFor({ state: "detached" });
  check(!await page.evaluate(() => window.__native.flags.systemListening), "应用进入后台时结束系统听写并关闭语音页");

  // 又接上模型，可它不做听写（404）：手里那段录音改交给离线引擎，用户不用再说一遍
  await setFlags({ recognizer: false, transcript: { status: 404, text: "" } });
  await settings("AI 接入");
  await page.locator("select").filter({ has: page.locator("option[value='demo']") }).first().selectOption("auto");
  await page.getByRole("button", { name: "保存并测试连接" }).click();
  await page.getByText("连接正常").waitFor({ timeout: 20_000 });
  await assistant();
  await page.getByRole("button", { name: "模型设置", exact: true }).waitFor({ timeout: 20_000 });
  check(true, "接上模型后，助手页入口变成“模型设置”");
  const turns = count(await calls(), "Voice", "startRecording");
  const fallbacks = count(await calls(), "Voice", "transcribeOffline");
  const http = count(await calls(), "CapacitorHttp", "request");
  await mic.click();
  await waitForCall("Voice", "startRecording", turns);
  await page.getByText(/正在听/).waitFor({ timeout: 10_000 });
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1600));
  await waitForCall("Voice", "transcribeOffline", fallbacks);
  await waitForCall("CapacitorHttp", "request", http);
  await voiceButton("打断并说话").waitFor();
  await page.evaluate(() => window.__native.speechDone("done"));
  await voiceButton("继续说话").waitFor({ timeout: 20_000 });
  await endVoice();
  check(count(await calls(), "Voice", "startRecording") === turns + 1, "模型接口不支持听写时，同一段录音改用离线引擎认，没有让用户再说一遍");
  await shot("16-native-voice-fallback");
});

await step("本机模型：取消、校验、安装、离线聊天和删除", async () => {
  await settings("AI 接入");
  const card = page.getByTestId("device-model");
  const press = (name) => card.getByRole("button", { name, exact: true }).click({ timeout: 8000 });
  await card.waitFor({ timeout: 8000 });
  const prior = await calls();
  check(count(prior, "LocalModel", "install") === 0 && count(prior, "LocalModel", "generate") === 0, "进入设置没有自行下载或推理");
  await setFlags({ waitForCancel: true });
  await press("下载模型");
  await card.getByText("50%").waitFor({ timeout: 5000 });
  await press("取消");
  await card.getByText("已取消下载").waitFor({ timeout: 5000 });
  check(count(await calls(), "LocalModel", "cancel") === 1, "下载显示进度，可以取消");
  await setFlags({ waitForCancel: false, modelFail: true });
  await press("从文件导入");
  await card.getByText(/文件不完整/).waitFor({ timeout: 5000 });
  check(!await card.getByText("使用本机模型").count(), "校验失败不能启用");
  await setFlags({ modelFail: false });
  await press("从文件导入");
  await press("测试本机模型");
  await card.getByText(/本机问候成功/).waitFor({ timeout: 5000 });
  check(!last(await calls(), "LocalModel", "generate").options.system, "测试不含个人上下文");
  await press("使用本机模型");
  await card.getByText(/正在使用/).waitFor({ timeout: 8000 });
  await page.locator(".z-\\[90\\]").waitFor({ state: "detached", timeout: 6000 });
  await card.scrollIntoViewIfNeeded();
  await shot("17-native-device-model");
  await planSection("身体数据");
  await shown().getByRole("button", { name: "手动录入", exact: true }).waitFor();
  check(!await shown().getByRole("button", { name: "上传截图识别" }).count(), "计划页里的身体数据：本机模式保留手动录入，去掉了识图入口");
  await settings("AI 接入");
  await card.getByText(/正在使用/).waitFor({ timeout: 8000 });
  check(!await shown().getByPlaceholder("例如智谱开放平台的 API Key").count(), "选用本机模型后隐藏云端凭据与探针");
  await assistant();
  // 标题旁的状态写着“本机模型”
  await shown().getByText("本机模型", { exact: true }).first().waitFor({ timeout: 8000 });
  check(!await page.getByRole("button", { name: "上传截图" }).count(), "文字模型不提供识图");
  await setFlags({ recognizer: true, offline: true, heard: ["如何", "放松"] });
  const mic = page.getByRole("button", { name: "语音说一句话" });
  const start = count(await calls(), "Voice", "startRecording");
  const spoken = count(await calls(), "Voice", "speak");
  await mic.click();
  await waitForCall("Voice", "startRecording", start);
  check(await page.evaluate(() => window.__native.flags.recordingOffline), "即使系统识别可用，本机模型仍走离线听写");
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1600));
  await voicePanel().getByText("可以在窗边坐一会儿。").waitFor({ timeout: 8000 });
  check(!await voiceButton("连续对话").count(), "本机模型不提供自动连续录音");
  await endVoice();
  await mic.waitFor({ timeout: 8000 });
  check(count(await calls(), "Voice", "speak") === spoken, "本机模式不把回答交给系统朗读");
  // 在本机模型模式通过语音记录生活，不调用外部接口。
  const generated = count(await calls(), "LocalModel", "generate");
  await setFlags({ heard: ["昨晚 睡了 七 个 半 小时", "跑步 三十 分钟", "打卡 阅读"] });
  await mic.click();
  await voiceButton("说完了").waitFor();
  await page.evaluate(() => window.__native.recordingPartial());
  await voicePanel().getByText(/七个半小时/).waitFor();
  await voiceButton("说完了").click();
  await page.evaluate(() => window.__native.finishSpeech("manual", 2300));
  await voicePanel().getByText(/整理了 3 项生活记录/).waitFor();
  await voiceButton("继续说话").click();
  await voiceButton("说完了").waitFor();
  await setFlags({ heard: ["确认"] });
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1200));
  await voicePanel().getByText(/都写进去了/).waitFor();
  await shot("17-native-life-voice");
  await endVoice();
  await page.getByText(/3 项生活记录已保存/).first().waitFor();
  check(count(await calls(), "LocalModel", "generate") === generated, "本地语音记录与确认不需要调用模型");
  await planSection("习惯打卡");
  await page.getByRole("button", { name: "阅读 · 今天" }).waitFor();
  check(true, "语音确认后可在打卡页看到结果");
  await assistant();
  await say("陪我聊聊窗外的风景");
  await page.getByText("可以在窗边坐一会儿。").nth(1).waitFor({ timeout: 8000 });
  const request = last(await calls(), "LocalModel", "generate").options;
  check(request.prompt === "陪我聊聊窗外的风景" && request.system.includes("拾光") && !JSON.stringify(request).includes("test-key"), "对话带上下文，原生模型不接收云端 Key");
  await planSection("日记");
  await shown().getByRole("button", { name: "写日记", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "写日记" });
  await editor.getByRole("textbox", { name: "日记正文" }).fill("路过海棠树，捡到一片落叶。");
  await editor.getByRole("button", { name: "保存日记" }).click();
  await shown().getByText("无标题日记").waitFor();
  await assistant();
  await shown().getByRole("button", { name: "参考日记", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "参考日记" });
  await picker.getByRole("button", { name: "未分组" }).click();
  await picker.getByRole("button", { name: /仅本次参考 1 篇/ }).click();
  await setFlags({ heard: ["今天 日记 写 了 什么"] });
  await mic.click();
  await voiceButton("说完了").waitFor();
  await voicePanel().getByText(/下一句参考 1 篇日记/).waitFor();
  await page.evaluate(() => window.__native.finishSpeech("autospeech", 1800));
  await voicePanel().getByText("可以在窗边坐一会儿。").waitFor();
  check(last(await calls(), "LocalModel", "generate").options.prompt.includes("海棠树"), "语音确认的日记进入本机模型");
  await endVoice();
  await say("普通问题，不带日记");
  await shown().getByText("可以在窗边坐一会儿。").nth(3).waitFor();
  check(!JSON.stringify(last(await calls(), "LocalModel", "generate").options).includes("海棠树"), "授权只影响下一条，日记不进入后续语音或文字请求");
  await setFlags({ modelFail: true });
  await say("再聊一会儿吧");
  await page.getByText(/本机可用内存不足/).waitFor({ timeout: 8000 });
  check(count(await calls(), "CapacitorHttp", "request") === count(prior, "CapacitorHttp", "request"), "已存 Key 时本机测试、聊天和加载失败都不触发云端请求");
  await setFlags({ modelFail: false });
  await settings("AI 接入");
  await press("删除模型");
  await page.getByRole("dialog", { name: "删除本机模型？" }).getByRole("button", { name: "删除", exact: true }).click();
  await card.getByText(/未安装/).waitFor({ timeout: 8000 });
  check(await shown().locator("select").filter({ has: page.locator("option[value='demo']") }).first().inputValue() === "demo", "删除当前模型后只用本机规则");
  await press("下载模型");
  await card.getByText(/校验通过/).waitFor({ timeout: 8000 });
  check(count(await calls(), "LocalModel", "install") === 2, "取消后仍能重新下载");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "手机宽度下没有横向溢出");
});

/** 计划页上还剩几条通知待确认（没这块提示就是 0）。从别的日子或二级页面回到计划页本身 */
const pendingInbox = async () => {
  await planHome();
  await page.locator("main:visible h1").waitFor();
  await page.waitForTimeout(400);
  const found = (await bodyText()).match(/(\d+) 条通知待确认/);
  return found ? Number(found[1]) : 0;
};

await step("分享到拾光：应用开着的时候，别的应用又分享来一段文字", async () => {
  const sheet = page.getByRole("dialog", { name: "分享到拾光" });
  const pendingBefore = await pendingInbox();
  const takes = count(await calls(), "ShareIn", "take");
  const listens = count(await calls(), "ShareIn", "addListener");

  // 带时间的：挑出事项，过目后加入日程
  await page.evaluate(() => window.__native.shareText("【提醒】明天上午 10 点到社区医院复诊，记得带卡。"));
  await sheet.waitFor({ timeout: 10_000 });
  let text = await sheet.innerText();
  check(text.includes("明天上午 10 点到社区医院复诊"), "分享来的文字先给用户看一眼", text);
  check(text.includes("只在这台手机上处理") && !text.includes("已加入"), "还没做任何事，也没有写进哪里", text);
  check(count(await calls(), "ShareIn", "take") === takes && count(await calls(), "ShareIn", "addListener") === listens, "应用开着时靠监听收到，不去动启动时那一段");
  await shot("18-native-share");
  await sheet.getByRole("button", { name: "挑出事项和时间" }).click();
  await sheet.getByText("到社区医院复诊", { exact: true }).waitFor({ timeout: 20_000 });
  text = await sheet.innerText();
  check(text.includes("别的应用分享 · 今天"), "来路只写“别的应用分享”，不记是哪个应用", text.slice(0, 300));
  check(text.includes("认出的事项留在「计划」页的待确认里"), "说清楚认出的事项去了哪里", text);
  await sheet.getByRole("button", { name: "加入日程", exact: true }).click();
  await sheet.getByText(/已加入 .* 的日程/).first().waitFor({ timeout: 10_000 });
  await sheet.getByRole("button", { name: "关闭", exact: true }).click();
  await sheet.waitFor({ state: "detached" });
  check((await pendingInbox()) === pendingBefore, "在这里加进了日程，待确认的条数不变");
  await tab("计划");
  await page.getByRole("button", { name: "后一天" }).click();
  await page.locator("main:visible").getByText("到社区医院复诊").first().waitFor();
  check(true, "明天多了一件事");

  // 不带时间的：认不出事项就不留底，可以存成日记
  await planSection("日记");
  await shown().getByTestId("diary").waitFor();
  const diariesBefore = await shown().getByTestId("diary").getByText("无标题日记").count();
  await page.evaluate(() => window.__native.shareText("今晚的落日很好看，风也温柔。"));
  await sheet.waitFor({ timeout: 10_000 });
  await sheet.getByRole("button", { name: "挑出事项和时间" }).click();
  await sheet.getByText("这段文字里没认出带时间的事项").waitFor({ timeout: 20_000 });
  text = await sheet.innerText();
  check(text.includes("只在这台手机上处理"), "没认出事项的，什么都没留下", text);
  await sheet.getByRole("button", { name: "存成日记" }).click();
  const editor = page.getByRole("dialog", { name: "写日记" });
  await editor.getByRole("textbox", { name: "日记正文" }).waitFor();
  check((await editor.getByRole("textbox", { name: "日记正文" }).inputValue()) === "今晚的落日很好看，风也温柔。", "分享的文字原样带进日记");
  const saveShared = editor.getByRole("button", { name: "保存日记" });
  check(await saveShared.isEnabled(), "主动分享的文字无需二次编辑即可保存");
  await saveShared.click();
  await editor.waitFor({ state: "detached" });
  await sheet.waitFor({ state: "detached" });
  await shown().getByTestId("diary").getByText("无标题日记").nth(diariesBefore).waitFor();
  check((await shown().getByTestId("diary").getByText("无标题日记").count()) === diariesBefore + 1, "存好日记后，分享这张卡也跟着关了");
  check((await pendingInbox()) === pendingBefore, "存成日记不会多出待确认的通知");

  // 什么都不做就关掉：按返回键关掉这张卡，什么都没留下
  await page.evaluate(() => window.__native.shareText("只是想在拾光里看一眼的一段话。"));
  await sheet.waitFor({ timeout: 10_000 });
  const minimize = count(await calls(), "App", "minimizeApp");
  await emit("App", "backButton");
  await sheet.waitFor({ state: "detached" });
  check(count(await calls(), "App", "minimizeApp") === minimize, "按返回键只关掉这张卡，没有退到后台");
  check((await pendingInbox()) === pendingBefore, "关掉就丢掉，收件箱里没有多出东西");
  await planSection("日记");
  check((await shown().getByTestId("diary").getByText("无标题日记").count()) === diariesBefore + 1, "日记也没有多出来");
  check((await page.evaluate(() => window.__native.flags.sharedText)) === null, "假桥里启动时那一段仍是空的");
});

await step("分享到拾光：应用是被“分享”这个动作打开的", async () => {
  // 另开一个干净的浏览器环境：假桥装好之后，再往启动意图里塞一段文字，和真机上冷启动一样
  const cold = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "zh-CN", timezoneId: "Asia/Shanghai" });
  await cold.addInitScript(installFakeBridge);
  await cold.addInitScript(() => {
    const put = () => {
      window.__native.flags.sharedText = "【会议通知】周六下午 3 点在 3 楼会议室开项目周会，请准时参加。";
    };
    if (window.__native) put();
    else {
      const timer = setInterval(() => {
        if (!window.__native) return;
        put();
        clearInterval(timer);
      }, 0);
    }
  });
  const shared = await cold.newPage();
  const errors = [];
  shared.on("pageerror", (err) => errors.push(String(err)));
  try {
    await shared.goto(BASE, { waitUntil: "networkidle" });
    const sheet = shared.getByRole("dialog", { name: "分享到拾光" });
    await sheet.waitFor({ timeout: 20_000 });
    const text = await sheet.innerText();
    check(text.includes("周六下午 3 点在 3 楼会议室开项目周会"), "一打开就是这张卡，不用再点别的", text);
    const list = await shared.evaluate(() => window.__native.calls.map((c) => `${c.pluginId}.${c.methodName}${c.options?.eventName ? `:${c.options.eventName}` : ""}`));
    const listen = list.indexOf("ShareIn.addListener:sharedText");
    check(listen >= 0 && list.indexOf("ShareIn.take") > listen, "先挂上监听，再去取启动时带着的那一段", list);
    const again = await shared.evaluate(() => window.Capacitor.nativePromise("ShareIn", "take"));
    check(again.text === "", "启动时那一段只交得出一次，之后再打开应用不会再弹", again);
    await sheet.getByRole("button", { name: "挑出事项和时间" }).click();
    await sheet.getByRole("button", { name: "加入日程", exact: true }).waitFor({ timeout: 20_000 });
    await sheet.getByText("别的应用分享 · 今天", { exact: true }).waitFor();
    check(true, "认出了带时间的事项");
    await shared.screenshot({ path: path.join(OUT, "18b-native-share-cold.png") });
    await sheet.getByRole("button", { name: "关闭", exact: true }).click();
    await sheet.waitFor({ state: "detached" });
    // 应用一打开先到助手；待确认的提示在计划页上
    await shared.locator('nav[aria-label="主导航"]').getByRole("button", { name: "计划", exact: true }).click();
    await shared.getByText("1 条通知待确认").waitFor({ timeout: 10_000 });
    check(true, "没在这里处理的，留在「计划」页的待确认里");
    check(errors.length === 0, "冷启动没有页面异常", errors.slice(0, 3));
  } finally {
    await cold.close();
  }
});

// 云端备份那一步只在构建指向本机的假服务时才跑（.env.local 里写 VITE_CLOUD_API_BASE=http://127.0.0.1:8199/api/backup 再 build），同网页走查
const cloudLocal = await buildTargetsFakeBackup(path.join(OUT, "../../dist/assets"), readdir, readFile);

await step("拾光套餐：卡密激活，之后每个请求都带设备号和签名", async () => {
  // 假桥里的套餐服务自己应答、自己验签（不联网）：看的是应用有没有真的带上设备号和签名
  await page.evaluate(() => {
    Object.assign(window.__native.flags, { planFake: true, planLimit: 200, planUsed: 0, plan429: false });
    window.__native.flags.planCalls = [];
  });
  // 没有卡密时，拾光AI 页头的右边是“模型设置”
  await assistant();
  await head().getByRole("button", { name: "模型设置", exact: true }).waitFor({ timeout: 10_000 });
  check(!(await head().getByRole("button", { name: /到期/ }).count()), "没有卡密时，页头右边是“模型设置”，不显示到期时间", (await head().innerText()).replace(/\s+/g, " "));
  await settings("AI 接入");
  await page.getByRole("textbox", { name: "卡密" }).fill("SG-WALKTHROUGH-0001");
  await page.getByRole("button", { name: "激活", exact: true }).click();
  await page.getByText("已开通，现在用的是套餐的接口").waitFor({ timeout: 15_000 });
  check(true, "卡密激活成功");
  // 前面的步骤把使用方式停在了“只用本机的规则”或“本机模型”；套餐不改用户明确选的方式，这里切回自动并保存
  const mode = page.locator("select").filter({ has: page.locator("option[value='auto']") }).first();
  await mode.selectOption("auto");
  const save = page.getByRole("button", { name: "保存", exact: true }).first();
  await save.waitFor({ timeout: 8000 });
  await save.click();
  await page.locator(".z-\\[90\\]").waitFor({ state: "detached", timeout: 10_000 }).catch(() => undefined);
  check((await mode.inputValue()) === "auto", "使用方式切回自动并保存了", await mode.inputValue());

  const activated = await page.evaluate(() => window.__native.flags.planActivate);
  check(activated?.code === "SG-WALKTHROUGH-0001" && /^android-[0-9a-f]{16}$/.test(String(activated?.deviceId ?? "")), "激活时带上卡密和设备编号（来自系统，重装不变）", activated?.deviceId);
  check(String(activated?.publicKey ?? "").length > 40, "激活时把设备公钥交给服务器", String(activated?.publicKey ?? "").slice(0, 24));
  const usedCalls = await page.evaluate(() => window.__native.flags.planCalls.length);
  check(usedCalls === 0, "激活本身不调模型");
  await page.getByText(/今天已用 \d+ 次 \/ 200 次/).waitFor({ timeout: 10_000 });
  check(true, "设置里显示今天用了多少、每天上限");
  await shot("20-native-plan");

  // 开通之后，拾光AI 页头的右边换成卡密的到期时间，左边是云端模型；点开是同一个悬浮窗
  await assistant();
  await head().getByRole("button", { name: /\d{1,2}月\d{1,2}日\s*\d{2}:\d{2}到期/ }).waitFor({ timeout: 10_000 });
  const planHead = (await head().innerText()).replace(/\s+/g, " ");
  check(planHead.includes("云端模型"), "开通卡密后，页头左边写着云端模型", planHead);
  check(/日\s*\d{2}:\d{2}到期/.test(planHead), "开通卡密后，页头右边显示到期时间", planHead);
  await head().getByRole("button", { name: /到期/ }).click();
  await modelSheet().waitFor();
  check((await modelSheet().innerText()).includes("已开通"), "点到期时间打开的悬浮窗里是套餐和模型的设置", planHead);
  await shot("20b-native-plan-sheet");
  await modelSheet().getByRole("button", { name: "关闭", exact: true }).click();
  await modelSheet().waitFor({ state: "detached" });

  // 说一句话：请求要带上设备号和签名，服务器（假桥）验过才对
  const httpBefore = count(await calls(), "CapacitorHttp", "request");
  await assistant();
  await page.getByPlaceholder("想做什么、想问什么").fill("今天有什么安排");
  await page.getByPlaceholder("想做什么、想问什么").press("Enter");
  await waitForCall("CapacitorHttp", "request", httpBefore);
  await page.waitForTimeout(1500);
  const planCalls = await page.evaluate(() => window.__native.flags.planCalls);
  check(planCalls.length >= 1, "对话请求走到了套餐的接口", {
    calls: planCalls.length,
    urls: await page.evaluate(() => window.__native.calls.filter((c) => c.pluginId === "CapacitorHttp").slice(-3).map((c) => c.options?.url)),
  });
  const call = planCalls.at(-1);
  check(/^Bearer tk_/.test(String(call?.auth ?? "")), "带的是套餐给的访问凭证", String(call?.auth ?? "").slice(0, 16));
  check(/^android-[0-9a-f]{16}$/.test(String(call?.device ?? "")), "带上了设备编号（来自系统，重装不变）", call?.device);
  check(call?.ok === true, "签名对得上发出去的内容（假桥用同一个公钥验过）", call?.signature?.slice(0, 16));
  check(String(call?.nonce ?? "").length === 32, "每个请求一个随机数，防重放", call?.nonce);

  // 今天的次数用完了：回到本机规则，并如实说出来
  await page.evaluate(() => {
    Object.assign(window.__native.flags, { plan429: true, planUsed: 200 });
  });
  const httpBefore429 = count(await calls(), "CapacitorHttp", "request");
  await page.getByPlaceholder("想做什么、想问什么").fill("今天还有什么");
  await page.getByPlaceholder("想做什么、想问什么").press("Enter");
  await waitForCall("CapacitorHttp", "request", httpBefore429);
  await page.waitForTimeout(1500);
  // 接口的原话（“今天的 200 次已经用完了，北京时间 0 点恢复”）照实写在便签上
  await shown().getByText(/已经用完了/).first().waitFor({ timeout: 20_000 });
  check(true, "次数用完了，界面上如实说明");
  await settings("AI 接入");
  await page.getByText(/今天的次数用完了/).waitFor({ timeout: 10_000 });
  check(true, "设置里也标出来了");
  await page.evaluate(() => {
    Object.assign(window.__native.flags, { planFake: false, plan429: false, planUsed: 0 });
  });
});

await step("云端备份：应用里 JSON 请求走原生通道，密文由页面自己上传", async () => {
  if (!cloudLocal) {
    console.log("  （跳过：这次构建没有指向本机的备份服务，见 scripts/fake-backup-server.mjs 开头的说明）");
    check(true, "跳过");
    return;
  }
  const cloud = await startFakeBackupServer();
  const storedAll = () => [...cloud.vaults.values()].flatMap((vault) => vault.objects);
  try {
    // 云端备份是套餐专享：前面那一步已经把套餐打开了（planFake 还要开着，绑定时要带套餐凭证）
    await page.evaluate(() => Object.assign(window.__native.flags, { planFake: true, plan429: false, planUsed: 0 }));
    const before = count(await calls(), "CapacitorHttp", "request");
    await settings("云端备份");
    await page.getByTestId("cloud-create").click();
    await page.getByTestId("cloud-key").waitFor();
    await page.getByTestId("cloud-confirm").click();
    await page.getByText("已开启云端备份").waitFor({ timeout: 15_000 });
    await waitForCall("CapacitorHttp", "request", before);
    const bindCall = last(await calls(), "CapacitorHttp", "request");
    check(/\/api\/backup\/bind\.php$/.test(bindCall.options.url), "绑定走原生通道，地址是 .php 入口", bindCall.options.url);
    check(bindCall.options.headers["X-Backup-Id"]?.length === 43 && /^Bearer /.test(bindCall.options.headers.Authorization ?? ""), "编号和凭证放在请求头里", Object.keys(bindCall.options.headers));
    check(/^tk_/.test(String(bindCall.options.headers["X-Plan-Token"] ?? "")), "绑定带着套餐凭证（X-Plan-Token）", String(bindCall.options.headers["X-Plan-Token"] ?? "").slice(0, 8));
    check(String(bindCall.options.headers["X-Plan-Signature"] ?? "").length > 20, "绑定也带着这台手机的签名", Object.keys(bindCall.options.headers));

    await page.getByTestId("cloud-backup").click();
    await page.getByText(/已备份到云端 · [\d.]+ KB/).waitFor({ timeout: 60_000 });
    const uploads = cloud.calls.filter((call) => call.path.endsWith("upload.php"));
    check(uploads.length >= 1, "密文的分段上传到了假服务", uploads.length);
    const commitCall = (await calls()).filter((c) => c.pluginId === "CapacitorHttp" && c.methodName === "request" && /commit\.php$/.test(c.options.url)).at(-1);
    check(commitCall && JSON.parse(commitCall.options.data).device === "安卓", "提交走原生通道，带上了设备名", commitCall?.options?.data);
    check(storedAll().length === 1 && storedAll()[0].device === "安卓", "服务端记下是从安卓设备传的", storedAll().map((item) => item.device));
    await shot("19-native-cloud-backup");

    await page.getByTestId("cloud-restore").click();
    const sheet = page.getByRole("dialog", { name: "从云端恢复" });
    await sheet.getByRole("radio").first().waitFor({ timeout: 15_000 });
    check(/来自安卓/.test(await sheet.getByRole("radio").first().innerText()), "列表里是从这台安卓设备备份的");
    await sheet.getByRole("button", { name: "关闭" }).click();
    check(cloud.calls.some((call) => call.path.endsWith("list.php")), "列表请求经原生通道转到了 list.php");
  } finally {
    await cloud.close();
  }
});

await step("全程没有控制台报错", async () => {
  check(consoleErrors.length === 0, "console.error 为零", consoleErrors.slice(0, 5));
  check(pageErrors.length === 0, "未捕获的页面异常为零", pageErrors.slice(0, 5));
  const names = (await calls()).map((c) => `${c.pluginId}.${c.methodName}`);
  check(!names.includes("LocalNotifications.cancelAll"), "全程没有用过 cancelAll（它会连临时提醒一起取消）");
  check(!names.some((name) => /^(NotificationWatch|FloatingBall)\./.test(name)), "页面没有调用已移除的通知监听和悬浮窗插件");
  check(network.every((url) => !url.includes("bigmodel.cn")), "全程没有从浏览器直接请求模型接口", network.filter((url) => url.includes("bigmodel.cn")));
});

await browser.close();
console.log(`\n通过 ${passed} 项，失败 ${failed} 项。截图在 ${OUT}`);
process.exit(failed ? 1 : 0);
