// 本地业务逻辑的回归测试：用内存存储把 core/ 的主要流程跑一遍，不需要浏览器和手机。
// 运行：npm test
import { runAgent } from "../core/agent";
import type { AgentContext } from "../core/agent/tools";
import { executeTool, TOOL_DEFS } from "../core/agent/tools";
import { detectRange, findMoney, isGoalPlanQuery, isGoalProgressQuery, parseTransactions, readNumber, searchKeyword } from "../core/agent/parse";
import { parseGoal } from "../core/goal";
import { createLocalApi } from "../core/api";
import { createEngine } from "../core/ai/engine";
import { searchLoose, searchRecords } from "../core/search";
import { diaryTarget, type DiaryScope } from "../shared/diary";
import { setDeviceTextGenerator, type DeviceRequest } from "../core/ai/device";
import { setNativeHttp } from "../core/ai/client";
import { PLAN_KEY, PLAN_SERVICE, planBuyLink } from "../shared/plan";
import { setPlanDeviceId, setPlanPlatform } from "../core/plan";
import { derToRaw, setPlanSigner, webSigner } from "../core/plan/signer";
import { CLOUD_SERVICE, backupKeyFromBytes, backupKeyToBytes, formatBackupKey, parseBackupKey } from "../shared/cloud";
import { cloudIdentity, openBytes, packArchive, sealBytes, sha256Hex, unpackArchive } from "../core/archive";
import { maybeAutoBackup, setCloudFetch } from "../core/cloud";
import { chatCompletionsUrl } from "../core/ai/client";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMemoryStore } from "../core/store";
import type { EventRow } from "../core/store";
import { buildInsight, describeContext, normTitle } from "../core/insight";
import { canonicalWhen, coerceVisionResult, durationMinutes, toMetricValue, toNumber } from "../core/ai/coerce";
import { normalizeClock } from "../core/ai/rules";
import { coercePlanDraft, eventSchema, extractJsonObject } from "../shared/schemas";
import { mentionedDay, normalizeDateInput, normalizeTimeInput } from "../shared/dates";
import { insertEvent } from "../core/events";
import { addDays, fmtDateCN, parseDateKey, todayLocal, toMinutes, weekdayLabel } from "../shared/dates";
import type { AgentEvent, ProposedAction } from "../shared/api";
import { chatSummarySchema, reviewSchema, settingsSchema } from "../shared/schemas";
import {
  ACCENT_SWATCHES,
  BACKGROUND_NAMES,
  BACKGROUND_OPTIONS,
  DEFAULT_ACCENT,
  DEFAULT_PAPER,
  PAPER_SWATCHES_DARK,
  PAPER_SWATCHES_LIGHT,
  PRESET_THEMES,
  THEME_NAMES,
  THEME_OPTIONS,
  appearanceLabel,
  contrast,
  defaultBackground,
  deriveTheme,
  ensureContrast,
  isDarkPaper,
  luminance,
  mix,
  normalizeHex,
  pairedBackground,
  presetThemesCss,
} from "../shared/themes";
import { WALLPAPER_KEY, WALLPAPER_MAX_CHARS, loadWallpaper, saveWallpaper } from "../core/wallpaper";
import type { EventItem, PlanDraft } from "../shared/schemas";
import { MEMORY_KEEP, extractMemories } from "../core/memory";
import { isDisliked, loadPlanFeedback, loadPlanTaste } from "../core/feedback";
import { saveReview } from "../core/review";
import { CHAT_KEEP, CONTEXT_TURNS } from "../core/chat";
import { FOLD_EVERY } from "../core/summary";
import {
  VoiceLoop,
  VoiceStop,
  isUnsupportedTranscriber,
  recognizerFailure,
  resolveVoiceInput,
  shapeOfflineTranscript,
  speechable,
  voiceUnavailableNote,
  type SpeechRequest,
  type VoiceState,
} from "../core/voice";

import { budgetView, dueDateOf } from "../shared/budget";
import { countdownDays, countdownLabel, nextOccurrence } from "../shared/countdown";
import { bestStreak, habitMilestones, habitStats } from "../shared/habits";
import { BILL_NOTE, applyRecurringBills, deleteBill, loadBills, saveBill } from "../core/budget";
import { saveCountdown } from "../core/countdown";
import { BUSY_DAY, buildNotices, briefLines } from "../core/notices";
import { insertTransaction, listTransactions } from "../core/ledger";
import { saveBudget } from "../core/budget";
let failed = 0;
let passed = 0;

function check(condition: unknown, label: string, detail?: unknown): void {
  if (condition) {
    passed += 1;
    return;
  }
  failed += 1;
  console.error(`  ✗ ${label}`, detail === undefined ? "" : JSON.stringify(detail));
}

function eq(actual: unknown, expected: unknown, label: string): void {
  check(JSON.stringify(actual) === JSON.stringify(expected), label, { got: actual, want: expected });
}

async function checkRejects(run: () => Promise<unknown>, message: RegExp, label: string): Promise<void> {
  let error = "";
  try {
    await run();
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  check(message.test(error), label, error);
}

async function step(name: string, run: () => Promise<void> | void): Promise<void> {
  const before = failed;
  try {
    await run();
  } catch (err) {
    failed += 1;
    console.error(`  ✗ 抛出了异常：${err instanceof Error ? err.stack ?? err.message : String(err)}`);
  }
  console.log(failed === before ? `✓ ${name}` : `✗ ${name}`);
}

type Api = ReturnType<typeof createLocalApi>;
const freshApi = (): Api => createLocalApi(Promise.resolve(createMemoryStore()));

/** 和助手说一句话，收集它的回答与待确认的操作 */
async function ask(api: Api, text: string): Promise<{ events: AgentEvent[]; answer: string; actions: ProposedAction[] }> {
  const events: AgentEvent[] = [];
  await api.agent(text, (e) => events.push(e));
  return {
    events,
    answer: events
      .filter((e): e is Extract<AgentEvent, { type: "answer" }> => e.type === "answer")
      .map((e) => e.text)
      .join("\n"),
    actions: events.flatMap((e) => (e.type === "actions" ? e.actions : [])),
  };
}

const today = todayLocal();
const yesterday = addDays(today, -1);
const all = { from: "2000-01-01", to: "2100-12-31" };

// ───────────── 口语解析 ─────────────

await step("中文数字", () => {
  eq(readNumber("三十五"), 35, "三十五");
  eq(readNumber("一百二"), 120, "一百二按口语是 120");
  eq(readNumber("一百零二"), 102, "一百零二");
  eq(readNumber("两千五"), 2500, "两千五");
  eq(readNumber("十五"), 15, "十五");
  eq(readNumber("一万二"), 12000, "一万二");
  eq(readNumber("三点五"), 3.5, "三点五");
  eq(readNumber("abc"), null, "认不出");
});

await step("金额", () => {
  const amounts = (text: string, bare = false) => findMoney(text, bare).map((m) => m.value);
  eq(amounts("午饭三十五块五"), [35.5], "三十五块五");
  eq(amounts("打车 32 元"), [32], "32 元");
  eq(amounts("工资1万2"), [12000], "1万2");
  eq(amounts("咖啡¥15.5"), [15.5], "¥15.5");
  eq(amounts("五毛"), [0.5], "五毛");
  eq(amounts("一块蛋糕 20 元"), [20], "“一块”不是钱");
  eq(amounts("跑步 5 公里"), [], "公里不是钱");
  eq(amounts("午饭 35", true), [35], "记账语境下不带单位的数");
  eq(amounts("跑步 5 公里，午饭 35", true), [35], "排除带单位的数");
});

await step("识别记账", () => {
  const two = parseTransactions("记一笔午饭 32，地铁 4 块", today);
  eq(two?.items.map((t) => [t.type, t.amount, t.category, t.note]), [["expense", 32, "餐饮", "午饭"], ["expense", 4, "交通", "地铁"]], "两笔支出");
  const taxi = parseTransactions("昨天打车三十五块五", today);
  eq(taxi?.items.map((t) => [t.type, t.amount, t.category, t.date]), [["expense", 35.5, "交通", yesterday]], "带日期的一笔");
  eq(parseTransactions("收到红包 200", today)?.items.map((t) => [t.type, t.category]), [["income", "红包"]], "收到红包是收入");
  eq(parseTransactions("发了个红包 200", today)?.items.map((t) => [t.type, t.category]), [["expense", "人情"]], "发红包是支出");
  eq(parseTransactions("工资 12800", today)?.items.map((t) => [t.type, t.category]), [["income", "工资"]], "工资");
  eq(parseTransactions("买菜一共花了 58 元", today)?.items.map((t) => t.amount), [58], "一共");
  eq(parseTransactions("咖啡 15", today)?.items.map((t) => [t.amount, t.category]), [[15, "餐饮"]], "没带动词的短句");
  eq(parseTransactions("跑步 5 公里，下午 3 点开会", today), null, "不是记账");
  eq(parseTransactions("下午花 2 小时学英语", today), null, "花时间不是花钱");
  eq(parseTransactions("预算 500 元的方案怎么写", today), null, "预算不是账");
});

await step("查账的时间范围", () => {
  check(detectRange("上个月花了多少", today).label.startsWith("上个月"), "上个月");
  check(detectRange("最近 7 天的支出", today).label.includes("7"), "最近 7 天");
  eq(detectRange("今天花了多少", today).from, today, "今天");
});

// ───────────── 数据流程 ─────────────

const api = freshApi();

await step("空应用", async () => {
  const boot = await api.bootstrap();
  eq(boot.aiMode, "demo", "没填 Key 是演示模式");
  eq(boot.hasSampleData, false, "没有示例数据");
  eq((await api.day(today)).events.length, 0, "今天没有行程");
});

await step("示例数据", async () => {
  await api.seedSample();
  check((await api.bootstrap()).hasSampleData, "有示例数据");
  check((await api.day(today)).events.length > 0, "今天有行程");
  check((await api.ledger(all.from, all.to)).transactions.length > 0, "有账目");
  check((await api.reviews(7)).some((r) => r.date === yesterday), "有昨天的总结");
});

await step("排程并确认", async () => {
  const date = addDays(today, 1);
  const { plan } = await api.plan({ text: "上午写周报，下午跑步 5 公里，晚上学英语", date }, () => {});
  check(plan.blocks.length >= 3, "排出三件事", plan.blocks.map((b) => b.title));
  const result = await api.confirmPlan(plan);
  eq(result.events.length, plan.blocks.length, "全部写入");
  eq((await api.day(date)).events.length, plan.blocks.length, "第二天能看到");
});

await step("助手（本地规则）：记账", async () => {
  const res = await ask(api, "记一笔午饭 32，地铁 4 块");
  eq(res.actions.map((a) => a.kind), ["transaction", "transaction"], "给出两笔待确认");
  eq((await api.ledger(today, today)).transactions.filter((t) => t.source === "ai").length, 0, "确认前没有写入");
  const committed = await api.commitActions(res.actions);
  eq(committed.transactions.length, 2, "确认后写入两笔");
  // 同一毫秒里记的两笔，先后顺序不固定，所以按内容排好再比
  const mine = (await api.ledger(today, today)).transactions.filter((t) => t.source === "ai").map((t) => `${t.note}:${t.amountCents}`).sort();
  eq(mine, ["午饭:3200", "地铁:400"].sort(), "账目内容");
});

await step("助手（本地规则）：问答", async () => {
  const ledger = await ask(api, "这个月花了多少");
  check(/支出/.test(ledger.answer) && /元/.test(ledger.answer), "查账", ledger.answer);
  check(ledger.actions.length === 0, "查账不产生操作");
  const byCategory = await ask(api, "这个月吃饭花了多少");
  check(/餐饮/.test(byCategory.answer), "按分类查", byCategory.answer);
  const schedule = await ask(api, "明天有什么安排");
  check(/周报/.test(schedule.answer), "问安排", schedule.answer);
  const health = await ask(api, "昨晚睡了多久");
  check(/睡/.test(health.answer), "问睡眠", health.answer);
  const trend = await ask(api, "最近 7 天身体数据怎么样");
  check(/最近 7 天/.test(trend.answer), "看趋势", trend.answer);
  const review = await ask(api, "昨天的总结给我看看");
  check(/分/.test(review.answer), "看总结", review.answer);
});

await step("助手（本地规则）：加待办", async () => {
  const res = await ask(api, "提醒我后天下午 3 点去取快递");
  const planEvent = res.events.find((e) => e.type === "plan");
  check(planEvent?.type === "plan" && planEvent.plan.blocks.length === 1, "排出一条", planEvent);
  if (planEvent?.type === "plan") {
    eq([planEvent.plan.date, planEvent.plan.blocks[0].start, planEvent.plan.blocks[0].title], [addDays(today, 2), "15:00", "去取快递"], "时间与标题");
    await api.confirmPlan(planEvent.plan);
  }
  eq((await api.day(addDays(today, 2))).events.map((e) => e.title), ["去取快递"], "写入日程");
});

await step("记账增删改查", async () => {
  const created = await api.createTransaction({ type: "expense", amount: 19.9, category: "娱乐", note: "电影票", account: "微信" });
  eq([created.amountCents, created.category], [1990, "娱乐"], "新增");
  const updated = await api.updateTransaction(created.id, { amount: 25, note: "电影票两张" });
  eq([updated.amountCents, updated.note], [2500, "电影票两张"], "修改");
  await api.createTransaction({ type: "income", amount: 300, category: "兼职", note: "接了个小活" });
  const page = await api.ledger(today, today, 6);
  check(page.summary.incomeCents >= 30000, "收入计入汇总", page.summary);
  // 按自然月往回数，六个月就是六个连续的月份
  const monthKey = (offset: number) => {
    const first = new Date(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1 + offset, 1);
    return `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}`;
  };
  eq(page.months.map((m) => m.month), [-5, -4, -3, -2, -1, 0].map(monthKey), "月度统计是六个连续的自然月");
  await api.deleteTransaction(created.id);
  eq((await api.ledger(today, today)).transactions.some((t) => t.id === created.id), false, "删除");
});

await step("每日总结带消费", async () => {
  const { review } = await api.createReview(yesterday);
  eq(review.sections.map((s) => s.area), ["学习", "运动", "身体", "工作", "消费"], "五个领域");
  check(/元/.test(review.sections.find((s) => s.area === "消费")?.summary ?? ""), "消费有金额", review.sections);
});

await step("粘贴文本识别成行程", async () => {
  const res = await api.ingestNotification({ title: "项目管理群", text: "【会议通知】周五下午 3 点在 3 楼会议室开项目周会，请准时参加。" });
  eq(res.item.origin, "paste", "粘贴的文字只记提交方式");
  check(res.item?.extraction?.isEvent === true, "识别成事项", res.item);
  if (res.item) {
    const event = await api.acceptInbox(res.item.id);
    check(/周会/.test(event.title), "转成行程", event.title);
  }
  const noise = await api.ingestNotification({ title: "某商城", text: "年终大促全场五折，点击领取优惠券" });
  eq(noise.item?.extraction?.isEvent ?? true, false, "广告不当作事项");
});

await step("旧备份：保留已经收进待确认的通知", async () => {
  const source = freshApi();
  const { item } = await source.ingestNotification({ title: "会议通知", text: "明天上午 10 点开部门例会" });
  check(item?.status === "pending", "识别后等待确认");
  if (!item) return;
  const { bundle } = await source.exportBundle(false);
  const legacy = JSON.stringify({
    ...bundle,
    inbox: [{ ...item, origin: undefined, sourceApp: "钉钉", channel: "phone" }],
    settings: { ...bundle.settings, notifications: { enabled: true, watchedApps: ["dingtalk"] } },
  });

  const restored = freshApi();
  const parsed = await restored.readBackup(legacy);
  eq(parsed.preview.invalid, 0, "旧收件箱记录可读");
  await restored.importBackup(parsed, "replace");
  const pending = await restored.inbox("pending");
  eq(pending[0]?.origin, "legacy", "旧通知只标为历史记录");
  check(!/sourceApp|channel|钉钉|watchedApps/.test(JSON.stringify((await restored.exportBundle(false)).bundle)), "重新备份不带旧来源和监听配置");
  eq(pending.length, 1, "旧通知仍在待确认");
  const event = await restored.acceptInbox(item.id);
  check(event.title.includes("例会"), "旧通知仍可转为行程", event.title);
  check(!("notifications" in (await restored.exportBundle(false)).bundle.settings), "旧监听设置不会重新启用");
});

await step("覆盖安装：本机旧待确认事项可用，不带出应用名", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  const { item } = await app.ingestNotification({ title: "会议通知", text: "明天下午 3 点开例会" });
  // 模拟升级前的 IndexedDB 数据，旧行没有 origin。
  const old = { ...item, sourceApp: "旧来源应用", channel: "phone" };
  Reflect.deleteProperty(old, "origin");
  await store.inbox.putMany([old, { ...old, id: "shared", sourceApp: "别的应用分享", channel: "text" },
    { ...old, id: "sample", sourceApp: "示例通知", channel: "text" }]);
  await store.kv.set("watchLog", ["旧来源应用"]);
  await store.kv.set("notifications", { enabled: true });
  const rows = await app.inbox("pending");
  eq(rows.map((row) => row.origin).sort(), ["legacy", "sample", "share"], "旧记录兼容分享和示例标签");
  const selected = await app.exportSelectedBundle(false, ["inbox"]);
  const full = await app.exportBundle(false);
  check(!/sourceApp|channel|旧来源应用/.test(JSON.stringify([rows, selected, full])), "界面、分项和完整备份不传递旧应用信息");
  await app.acceptInbox(item.id);
  await app.dismissInbox("shared");
  check(!/sourceApp|channel/.test(JSON.stringify(await Promise.all([store.inbox.get(item.id), store.inbox.get("shared")]))), "处理旧记录后原字段也从本机移除");
  await app.wipeAll();
  check(await store.kv.get("watchLog") === undefined && await store.kv.get("notifications") === undefined, "全部清空时一并删除旧日志和设置");
  eq((await store.inbox.all()).length, 0, "全部清空时同时清除收件箱");
});

await step("备份与迁移", async () => {
  await api.updateSettings({ profile: { name: "小林" } });
  const exported = await api.exportBundle(false);
  eq(exported.bundle.settings.ai.apiKey, "", "默认不导出 Key");
  check(/拾光备份-\d{4}-\d{2}-\d{2}-\d{4}\.json/.test(exported.fileName), "文件名", exported.fileName);
  const parsed = await api.readBackup(JSON.stringify(exported.bundle));
  eq(parsed.preview.profileName, "小林", "读出备份");

  const other = freshApi();
  await other.importBackup(parsed, "replace");
  eq((await other.day(today)).events.length, (await api.day(today)).events.length, "行程迁过去了");
  eq((await other.ledger(all.from, all.to)).transactions.length, (await api.ledger(all.from, all.to)).transactions.length, "账目迁过去了");
  eq((await other.reviews(14)).length, (await api.reviews(14)).length, "总结迁过去了");
  eq((await other.bootstrap()).settings.profile.name, "小林", "设置迁过去了");

  // 合并：两边都改过时，保留改得晚的那一份
  const changed = await other.updateEvent((await other.day(today)).events[0].id, { title: "另一台手机改的" });
  await new Promise((r) => setTimeout(r, 5));
  await api.updateEvent(changed.id, { title: "这台手机改的" });
  await api.importBackup(await api.readBackup(JSON.stringify(exported.bundle)), "merge");
  eq((await api.day(today)).events.find((e) => e.id === changed.id)?.title, "这台手机改的", "合并时保留较新的");

  let message = "";
  try {
    await api.readBackup('{"foo": 1}');
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  check(/备份/.test(message), "不是备份的文件会被拒绝", message);
});

await step("分项备份、覆盖范围和 Key 归属", async () => {
  const source = freshApi();
  await source.createTransaction({ type: "expense", amount: 23, category: "餐饮", note: "备份里的饭钱" });
  await source.updateSettings({ ai: { baseUrl: "https://other.example/v1" } });
  const { bundle } = await source.exportSelectedBundle(false, ["transactions"]);
  eq(Object.keys(bundle.sections), ["transactions", "budget", "bills"], "只导出选中的账目（预算和周期账单跟着账目走）");
  check(!JSON.stringify(bundle).includes("other.example"), "未选设置时连地址也不在文件中");

  const target = freshApi();
  const event = await target.createEvent({ date: today, start: "09:00", end: "10:00", title: "保留的行程" });
  await target.createTransaction({ type: "expense", amount: 8, category: "餐饮", note: "原有的饭钱" });
  await target.updateSettings({ ai: { baseUrl: "https://first.example/v1", apiKey: "test-backup-key" } });
  const parsed = await target.readBackup(JSON.stringify(bundle));
  eq(parsed.preview.groups, ["transactions"], "预览只给出文件里有的分组");
  await target.importBackup(parsed, "merge");
  await target.importBackup(parsed, "merge");
  eq((await target.ledger(all.from, all.to)).transactions.length, 2, "合并两次不会重复增加账目");
  await target.importBackup(parsed, "replace", ["transactions", "events"]);
  eq((await target.ledger(all.from, all.to)).transactions.map((t) => t.note), ["备份里的饭钱"], "覆盖只留下备份里的账目");
  eq((await target.day(today)).events[0]?.id, event.id, "文件没有行程组，不能覆盖本机行程");
  eq((await target.exportBundle(true)).bundle.settings.ai.apiKey, "test-backup-key", "未选设置时保留 Key");

  const broken = await target.readBackup(JSON.stringify({ ...bundle, sections: { transactions: [{ invalid: true }] } }));
  await checkRejects(() => target.importBackup(broken, "replace"), /损坏/, "损坏分类不能覆盖");
  eq((await target.ledger(all.from, all.to)).transactions.length, 1, "覆盖拒绝后仍保留账目");

  const empty = await source.exportSelectedBundle(false, ["settings"]);
  await target.importBackup(await target.readBackup(JSON.stringify(empty.bundle)), "replace");
  const imported = (await target.exportBundle(true)).bundle.settings.ai;
  eq(imported.baseUrl, "https://other.example/v1", "可以单独覆盖设置");
  eq(imported.apiKey, "", "旧 Key 不会随设置发往不同地址");
  await target.updateSettings({ ai: { provider: "demo" } });
  await source.updateSettings({ ai: { apiKey: "test-backup-key" } });
  const withKey = await source.exportSelectedBundle(true, ["settings"]);
  await target.importBackup(await target.readBackup(JSON.stringify(withKey.bundle)), "merge");
  eq((await target.bootstrap()).aiMode, "demo", "合并 Key 后仍尊重本机规则模式");
});

await step("备份写入失败时回滚整批操作", async () => {
  const store = createMemoryStore();
  await store.kv.set("profile", { name: "原有设置" });
  await checkRejects(() => store.atomicWrite(async (draft) => {
    await draft.kv.set("profile", { name: "未提交的修改" });
    throw Error("模拟写入失败");
  }), /模拟写入失败/, "失败会传回调用者");
  eq(await store.kv.get("profile"), { name: "原有设置" }, "失败不留下部分写入");
});

await step("清空全部数据", async () => {
  await api.wipeAll();
  eq((await api.day(today)).events.length, 0, "行程清空");
  eq((await api.ledger(all.from, all.to)).transactions.length, 0, "账目清空");
  eq((await api.bootstrap()).settings.profile.name, "", "设置清空");
  eq((await api.chat()).length, 0, "对话记录也清掉");
  eq((await api.inbox()).length, 0, "待确认的通知也清掉");
});

// ───────────── 每次对话都先读数据，计划和总结照着本人的记录来 ─────────────

await step("对话前先读本机数据", async () => {
  const app = freshApi();
  const read = { type: "status", text: "正在读取你的安排、身体数据和账目" };
  const empty = await ask(app, "今天有什么安排");
  eq(empty.events[0], read, "先读数据再回答");
  check(!("context" in (empty.events.find((e) => e.type === "answer") ?? {})), "什么数据都没有时，不假装参考了什么", empty.events);

  await app.seedSample();
  const res = await ask(app, "今天有什么安排");
  const answer = res.events.find((e) => e.type === "answer");
  eq(res.events[0], read, "每一轮都重新读一遍");
  check(answer?.type === "answer" && typeof answer.context === "string" && answer.context.length > 0, "回答注明参考了哪些数据", answer);
  check(answer?.type === "answer" && answer.query === "schedule", "记下这一句问的是日程");
  eq((await app.chat()).length, 2, "每一轮都存进了对话记录");
});

/** 过去两周的记录：上午的事都做完了，晚上的学习大多没做 */
const eventRow = (title: string, date: string, start: string, end: string, category: EventRow["category"], status: EventRow["status"]): EventRow => ({
  id: `ev-${date}-${title}`,
  date,
  start,
  end,
  title,
  note: "",
  category,
  remindBeforeMin: 10,
  status,
  untimed: false,
  remindAt: null,
  source: "manual",
  planId: null,
  createdAt: `${date}T00:00:00.000Z`,
  updatedAt: "",
});
const historyStore = createMemoryStore();
const historyRows: EventRow[] = [];
for (let i = 14; i >= 1; i -= 1) {
  const date = addDays(today, -i);
  historyRows.push(eventRow("晨间快走", date, "07:30", "07:50", "exercise", i % 7 === 0 ? "pending" : "done"));
  historyRows.push(eventRow("背英语单词", date, "20:30", "21:00", "study", i % 3 === 0 ? "done" : "pending"));
  historyRows.push(eventRow("写项目周报", date, "10:00", "11:00", "work", "done"));
}
const historyApi = () => createLocalApi(Promise.resolve(historyStore));

await step("从记录里看出规律", async () => {
  await historyStore.events.putMany(historyRows);
  const insight = await buildInsight(historyStore, settingsSchema.parse({}), new Date());
  eq(insight.patterns.weak, ["study"], "学习是总往后拖的");
  eq([...insight.patterns.strong].sort(), ["exercise", "work"], "锻炼和工作做得稳");
  eq(insight.patterns.bySlot.map((s) => s.slot), ["morning", "afternoon", "evening"], "按上午、下午、晚上分开看");
  eq(insight.patterns.habits.find((h) => h.title === "背英语单词")?.usualStart, "20:30", "常做的事通常几点做");
  eq([insight.patterns.avgPlanned, insight.patterns.avgDone], [3, 2.1], "平均每天排几项、完成几项");
  eq(insight.backlog.length, 8, "之前没做完的事（最多列 8 件）");
  check(describeContext(insight).includes("过去 28 天的完成规律") && describeContext(insight).includes("之前没做完的事"), "列出到手的数据", describeContext(insight));
  eq(normTitle("背 50 个英语单词"), "背英语单词", "去掉数字和单位");
  eq(normTitle("力量训练：上肢"), "力量训练", "去掉冒号后面的细节");
  eq(normTitle("户外跑步 5 公里"), "户外跑步", "去掉距离");
});

await step("排程贴合本人的规律", async () => {
  // 明确要“帮我安排”时，没说时间的事才替它定时间
  const { plan } = await historyApi().plan({ text: "帮我安排明天：晨间快走，背英语单词", date: addDays(today, 1) }, () => {});
  const walk = plan.blocks.find((b) => b.title === "晨间快走");
  const words = plan.blocks.find((b) => b.title === "背英语单词");
  eq([walk?.start, walk?.end], ["07:30", "08:15"], "常做的事放回平时做它的时间");
  eq([words?.start, words?.end], ["08:25", "08:55"], "总完不成的事换到完成率最高的时段，并缩短到 30 分钟");
  check(/平时做它的 07:30/.test(plan.analysis), "说明里讲了依据", plan.analysis);
  check(/上午/.test(plan.analysis) && /完成率最高/.test(plan.analysis), "说明里讲了为什么换时段", plan.analysis);
  check(plan.tips.some((t) => /只完成了 \d+%/.test(t) && /背英语单词/.test(t)), "提醒这类事最近完成得不好", plan.tips);
  check(plan.tips.some((t) => /之前还有 8 件没做完：「背英语单词」/.test(t)), "提醒之前没做完的事，但不加进计划；重名的只提一次", plan.tips);
  check(!plan.blocks.some((b) => b.title === "写项目周报"), "没提到的事不会被加进计划", plan.blocks);
  check(!plan.todos.length, "“帮我安排”出来的都是有时间块的", plan.todos);

  // 没说要安排、也没说时间：不替用户定时间，记成不限时间的待办
  const loose = (await historyApi().plan({ text: "晨间快走，背英语单词", date: addDays(today, 1) }, () => {})).plan;
  eq([loose.blocks.length, loose.todos.map((t) => [t.title, t.category])], [0, [["晨间快走", "exercise"], ["背英语单词", "study"]]], "没说时间的两件事，都是不限时间的待办");
  check(/不限时间的待办/.test(loose.analysis), "说明里讲清楚了为什么不排时间", loose.analysis);
});

await step("助手按记录给建议", async () => {
  const app = historyApi();
  const advice = await ask(app, "给我点建议");
  check(/学习/.test(advice.answer) && /上午/.test(advice.answer) && /%/.test(advice.answer), "建议点明做不成的类别和做得成的时段", advice.answer);
  check(/没做完/.test(advice.answer), "提到之前没做完的事", advice.answer);
  const patterns = await ask(app, "我最近表现怎么样");
  check(/过去 28 天/.test(patterns.answer) && /总往后拖的是学习/.test(patterns.answer), "按记录说出规律", patterns.answer);
  const schedule = await ask(app, "今天有什么安排");
  check(/之前还有 8 件没做完/.test(schedule.answer), "问安排时顺带提醒没做完的事", schedule.answer);
});

await step("总结对照近几天的记录", async () => {
  const app = historyApi();
  const clear = (await app.createReview(addDays(today, -3))).review;
  check(/清掉之前拖下的「背英语单词」/.test(clear.tomorrowFocus[0] ?? ""), "这天都做完了：把之前拖下的事定为明天的重点", clear.tomorrowFocus);
  const once = (await app.createReview(addDays(today, -2))).review;
  check(once.advice.some((a) => a.title === "给「背英语单词」留个小口子"), "第一次没做完：留个小口子", once.advice);
  const again = (await app.createReview(yesterday)).review;
  check(again.advice.some((a) => /只做 5 分钟/.test(a.title)), "同一件事连着没做：换一个更小的做法，不原样重复", again.advice);
  check(again.advice.some((a) => /学习的事拆小一点/.test(a.title) && /上午/.test(a.detail)), "点明长期做不成的类别和做得成的时段", again.advice);
  check(/完成 2\/3 项/.test(again.verdict), "总评里有完成情况", again.verdict);
  check(/比最近几篇的平均（\d+ 分）(高|低)/.test(again.verdict), "总评里和最近几篇比了分数", again.verdict);
});

await step("接着上一轮对话说", async () => {
  const app = freshApi();
  const first = await ask(app, "提醒我明天下午 3 点去取快递");
  const firstPlan = first.events.find((e) => e.type === "plan");
  // 日期说法抹掉后留下的事；口头引导词留着也无妨，排程和起标题时会去掉
  check(firstPlan?.type === "plan" && firstPlan.input === "提醒我 下午 3 点去取快递", "记下排程用的原话（去掉日期说法）", firstPlan);

  const later = (await ask(app, "后天呢")).events.find((e) => e.type === "plan");
  check(later?.type === "plan" && [later.plan.date, later.plan.blocks[0]?.start, later.plan.blocks[0]?.title].join() === [addDays(today, 2), "15:00", "去取快递"].join(), "换个日子重排", later);

  const more = (await ask(app, "再加一个晚上拉伸")).events.find((e) => e.type === "plan");
  check(more?.type === "plan" && more.plan.date === addDays(today, 2) && more.plan.blocks.length === 2 && more.plan.blocks.some((b) => b.title === "拉伸"), "在上一份计划上再加一件事", more?.plan);

  const todayPlan = (await ask(app, "那今天呢")).events.find((e) => e.type === "plan");
  check(todayPlan?.type === "plan" && todayPlan.plan.date === today, "也能换到今天", todayPlan?.plan.date);

  const tomorrow = await ask(app, "明天有什么安排");
  check(tomorrow.events.some((e) => e.type === "answer" && e.query === "schedule"), "记下这一句问的是日程", tomorrow.events);
  const dayAfter = await ask(app, "后天呢");
  check(/后天/.test(dayAfter.answer), "追问另一天的安排", dayAfter.answer);

  const turns = await app.chat();
  eq(turns.map((t) => t.user), ["提醒我明天下午 3 点去取快递", "后天呢", "再加一个晚上拉伸", "那今天呢", "明天有什么安排", "后天呢"], "每一轮都存了下来");
  eq(turns[1].planInput, "提醒我 下午 3 点去取快递", "追问的那一轮也记下排程原话");
  eq(turns[4].query, "schedule", "记下问的是日程");
});

await step("对话记录存在本机", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  await ask(app, "今天有什么安排");
  // 另一个接口实例读到同一段对话：重新打开应用时就是这样
  eq((await createLocalApi(Promise.resolve(store)).chat()).map((t) => t.user), ["今天有什么安排"], "重新打开后对话还在");

  const bundle = (await app.exportBundle(false)).bundle;
  eq(bundle.chat.length, 1, "备份里带着对话");
  const other = freshApi();
  await other.importBackup(await other.readBackup(JSON.stringify(bundle)), "replace");
  eq((await other.chat()).length, 1, "导入后对话还在");
  await other.importBackup(await other.readBackup(JSON.stringify(bundle)), "merge");
  eq((await other.chat()).length, 1, "合并时同一轮不重复");

  // 早先的备份没有对话记录
  const old = JSON.parse(JSON.stringify(bundle)) as Record<string, unknown>;
  delete old.chat;
  eq((await other.readBackup(JSON.stringify(old))).preview.chat, 0, "旧备份照常能读");

  await other.clearChat();
  eq((await other.chat()).length, 0, "可以只清掉对话");

  await ask(app, "记一笔咖啡 15");
  eq((await app.chat()).map((t) => t.produced), [[], ["actions"]], "接着聊，记下每一轮给出了什么");
  await app.wipeAll();
  eq((await app.chat()).length, 0, "清空全部数据时对话也清掉");
});

// ───────────── 真实模型那条路（用假的原生通道模拟接口） ─────────────

interface SeenMessage {
  role: string;
  content?: unknown;
  tool_call_id?: string;
  tool_calls?: Array<{ id: string; type: string; function: { name: string; arguments: string } }>;
}

interface SeenRequest {
  stream: boolean;
  tools?: unknown[];
  messages: SeenMessage[];
}

const reply = (message: Record<string, unknown>) => ({ status: 200, text: JSON.stringify({ choices: [{ message }] }) });
const toolCall = (id: string, name: string, args: unknown) => ({ id, type: "function", function: { name, arguments: JSON.stringify(args) } });

await step("工具清单", () => {
  eq(TOOL_DEFS.map((t) => t.name), ["query_ledger", "add_transaction", "query_events", "search_records", "add_event", "plan_day", "plan_goal", "get_health", "get_review", "get_report", "remember"], "十一个工具：查账、记账、查日程、找记录、加日程、排计划、拆目标、身体、总结、周报月报、记住用户的事");
  for (const tool of TOOL_DEFS) {
    const schema = tool.parameters as { type?: string; properties?: Record<string, unknown> };
    eq(schema.type, "object", `${tool.name} 的参数是对象`);
    check(Object.keys(schema.properties ?? {}).length > 0, `${tool.name} 有参数说明`);
    check(!("$schema" in tool.parameters), `${tool.name} 不带 $schema`);
    check(Object.values(schema.properties ?? {}).every((p) => typeof (p as { description?: unknown }).description === "string"), `${tool.name} 每个参数都有说明`);
  }
});

await step("助手（真实模型）：工具调用循环", async () => {
  const live = freshApi();
  await live.seedSample();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const boot = await live.bootstrap();
  eq(boot.aiMode, "live", "填了 Key 是真实模型");
  eq(boot.settings.ai.apiKeySet, true, "界面只知道有没有 Key");

  const requests: SeenRequest[] = [];
  const auth: string[] = [];
  setNativeHttp(async (req) => {
    const body = JSON.parse(req.body) as SeenRequest;
    requests.push(body);
    auth.push(req.headers.Authorization);
    if (requests.length === 1) return reply({ content: null, reasoning_content: "先查一下账本", tool_calls: [toolCall("call_1", "query_ledger", { startDate: `${today.slice(0, 7)}-01`, endDate: today })] });
    if (requests.length === 2) return reply({ content: null, tool_calls: [toolCall("call_2", "add_transaction", { type: "expense", amount: 12.5, category: "交通", note: "地铁" })] });
    return reply({ content: "这个月餐饮花得最多。地铁那 12.5 元我记下了，确认后保存。" });
  });

  const res = await ask(live, "这个月哪类花得最多？另外记一笔地铁 12.5");
  eq(requests.length, 3, "三轮对话");
  check(requests.every((r) => r.stream === false), "原生通道不走流式");
  check(auth.every((a) => a === "Bearer test-key"), "请求带上 Key");
  eq(requests[1].messages.at(-1)?.role, "tool", "工具结果交还给模型");
  // 接口要求把模型上一轮的调用请求原样带回：嵌套的 function: { name, arguments }，不是摊平的
  const sentCall = requests[1].messages.at(-2);
  eq([sentCall?.role, sentCall?.tool_calls?.[0]?.type, sentCall?.tool_calls?.[0]?.function.name, sentCall?.tool_calls?.[0]?.id], ["assistant", "function", "query_ledger", "call_1"], "调用请求按接口要求的格式带回");
  eq(Object.keys(sentCall?.tool_calls?.[0] ?? {}).sort(), ["function", "id", "type"], "只有 id、type、function 三个字段，没有摊平的 name、arguments");
  eq(requests[1].messages.at(-1)?.tool_call_id, "call_1", "工具结果对得上是哪一次调用");
  check(/amountYuan/.test(String(requests[2].messages.find((m) => m.role === "tool")?.content ?? "")), "交还的是账本数据");
  check(res.answer.includes("餐饮"), "模型给了回答", res.answer);
  check(res.events.some((e) => e.type === "reasoning"), "带回了思考过程");
  check(res.events.some((e) => e.type === "status" && e.text === "正在翻账本"), "执行时告诉用户在做什么", res.events);
  eq(res.actions.map((a) => a.kind), ["transaction"], "模型生成了待确认的操作");
  eq((await live.ledger(today, today)).transactions.filter((t) => t.source === "ai").length, 0, "确认前没有写入");
  await live.commitActions(res.actions);
  eq((await live.ledger(today, today)).transactions.filter((t) => t.source === "ai").map((t) => t.amountCents), [1250], "确认后写入");
});

await step("接口把调用请求摊平着返回时也认得", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  let n = 0;
  setNativeHttp(async () => {
    n += 1;
    if (n === 1) return reply({ content: null, tool_calls: [{ id: "flat_1", name: "get_health", arguments: "{}" }] });
    return reply({ content: "昨晚睡了 7 小时，深睡比例不错。" });
  });
  const res = await ask(live, "昨晚睡了多久");
  eq(n, 2, "照常走了工具循环");
  check(res.answer.includes("7 小时"), "拿到了最终回答", res.answer);
  setNativeHttp(null);
});

await step("角色卡与云模型参数只应用到聊天", async () => {
  const app = freshApi();
  const id = "persona_1111111111111111";
  const style = "先简短说结论，再给一行行动建议。";
  await app.updateSettings({
    ai: { apiKey: "test-role-key", baseUrl: "https://model.example/v1/", textModel: "text-model", visionModel: "vision-model", temperature: 0.2, topP: 0.8, maxTokens: 1200 },
    assistant: { activePersonaId: id, customPersonas: [{ id, name: "我的简报", instructions: style }] },
  });
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  setNativeHttp(async (request) => {
    calls.push({ url: request.url, body: JSON.parse(request.body) });
    return reply({ content: "正常" });
  });
  try {
    const result = await ask(app, "早上好");
    eq(result.answer, "正常", "角色卡仍通过助手入口使用");
    const [request] = calls;
    eq([request.body.model, request.body.temperature, request.body.top_p, request.body.max_tokens], ["text-model", 0.2, 0.8, 1200], "对话使用已保存的生成参数");
    check(JSON.stringify(request.body.messages).includes(style), "对话提示词包含自定义角色");
    check(request.url === "https://model.example/v1/chat/completions", "请求地址去掉重复斜杠");
    const connection = await app.testAi("text");
    eq([connection.ok, connection.model], [true, "text-model"], "文本连接探针读取文本模型配置");
    check(!JSON.stringify(calls.at(-1)?.body.messages).includes(style), "连接探针只发送固定测试内容");
    eq((await app.testAi("vision")).model, "vision-model", "识图连接探针读取视觉模型配置");
    check(JSON.stringify(calls.at(-1)?.body.messages).includes("data:image/png"), "识图连接探针附带测试图");
  } finally {
    setNativeHttp(null);
  }
  await checkRejects(() => app.updateSettings({ ai: { baseUrl: "http://model.example/v1" } }), /HTTPS/, "拒绝 HTTP 接口地址");
  await app.updateSettings({ ai: { baseUrl: "https://model.example/v1/" } });
  eq((await app.exportBundle(true)).bundle.settings.ai.apiKey, "test-role-key", "同一个地址保留 Key");
  const { bundle } = await app.exportBundle(false);
  const migrated = freshApi();
  await migrated.importBackup(await migrated.readBackup(JSON.stringify(bundle)), "replace");
  eq((await migrated.bootstrap()).settings.assistant.activePersonaId, id, "角色卡随设置一起迁移");
  await app.updateSettings({ ai: { baseUrl: "https://different.example/v1" } });
  eq((await app.exportBundle(true)).bundle.settings.ai.apiKey, "", "换地址不继续使用原来的 Key");
});

await step("本机模型与云端 Key 隔离，保留个人偏好和待确认操作", async () => {
  const app = freshApi();
  const id = "persona_aabbccddeeff1234";
  await app.updateSettings({
    ai: { provider: "device", apiKey: "mock-device-isolation", baseUrl: "https://model.example/v1", temperature: 0, topP: 0.65, maxTokens: 8000 },
    assistant: { activePersonaId: id, customPersonas: [{ id, name: "专注搭档", instructions: "用简短的清单回答" }], voiceInput: "system", voiceSpeak: true },
  });
  await app.addMemory({ kind: "preference", text: "喜欢在公园散步" });
  let network = 0;
  const requests: DeviceRequest[] = [];
  setNativeHttp(async () => { network++; throw new Error("不应使用网络"); });
  setDeviceTextGenerator(async (r) => { requests.push(r); return "<think>隐藏的推理</think>先散步十分钟。"; });
  try {
    const boot = await app.bootstrap();
    eq([boot.aiMode, boot.aiModel, boot.settings.ai.apiKeySet], ["device", "Qwen3 0.6B", true], "即使保存了 Key 也选择本机模型");
    const first = await ask(app, "有点疲惫，给我点建议");
    eq(first.answer, "先散步十分钟。", "只展示本机回复正文");
    eq((await app.chat()).at(-1)?.mode, "device", "本机来源保存在对话历史");
    const request = requests[0];
    eq([request.temperature, request.topP, request.maxTokens], [0, 0.65, 512], "保留 0 温度并限制输出长度");
    check(request.system?.includes("喜欢在公园散步") && request.system.includes("用简短的清单回答"), "个人记忆和自定义角色用于本机对话");
    check(!/mock-device-isolation|model\.example/.test(JSON.stringify(request)), "本机提示词不含接口地址和 Key");
    await ask(app, "还可以做点什么");
    check(requests.at(-1)?.system?.includes("先散步十分钟"), "本机对话带上一轮上下文");
    const before = requests.length;
    const plan = await ask(app, "提醒我明天下午三点去取快递");
    check(plan.events.some((e) => e.type === "plan" && e.plan.blocks.length > 0), "提醒走可确认的排程卡片");
    const todo = await ask(app, "记个待办，给小猫买粮");
    check(todo.events.some((e) => e.type === "plan" && e.plan.todos?.length) && !todo.answer.includes("没认出"), "不限时待办不误报没识别");
    const tx = await ask(app, "午饭 32 元");
    eq(tx.actions.length, 1, "本机模式下的记账也要确认");
    const saved = await ask(app, "确认");
    check(saved.events.some((e) => e.type === "confirmed"), "确认由程序执行");
    eq(requests.length, before, "排程和记账不交给小模型猜测");
    await checkRejects(() => app.analyzeImages([{ mime: "image/jpeg", base64: "AAAA" }]), /不支持识图/, "本机模式不上传图片或返回示例数据");
    const prefs = await app.voiceSettings();
    eq([prefs.voiceInput, prefs.speak], ["offline", false], "本机听写不用系统服务，关闭外部朗读");
    await checkRejects(() => app.transcribeSpeech(async () => { network++; throw new Error("不应发送录音"); }), /接口/, "本机模式阻止云端听写");
    eq((await app.testAi("vision")).ok, false, "不能通过连接测试触发云端识图");
    eq((await app.testAi("text")).aiMode, "device", "文本测试走本机");
    check(!requests.at(-1)?.system && !requests.at(-1)?.prompt.includes("公园"), "本机测试只用固定短句");
    const long = await ask(app, "散心".repeat(900));
    check(long.answer.includes("长度限制"), "过长的原话要求分段，不截断或改发云端");
    await app.dailyRecommendation();
    for (let n = 0; n < 13; n++) await ask(app, "陪我说一会儿话");
    check(requests.every((r) => new TextEncoder().encode(r.prompt + (r.system ?? "")).length <= 4500), "折叠对话后提示词仍在原生上限之内");
    const { bundle } = await app.exportBundle(false);
    const restored = freshApi();
    await restored.importBackup(await restored.readBackup(JSON.stringify(bundle)), "replace");
    eq((await restored.bootstrap()).aiMode, "device", "迁移后保留本机模式");
    setDeviceTextGenerator(null);
    const fallback = await ask(restored, "聊聊春天");
    check(fallback.answer.includes("没有切换到云端") && !fallback.actions.length, "没有原生引擎时说明原因，不把闲聊建成待办");
    setDeviceTextGenerator(async () => { throw new Error("可用内存不足"); });
    check((await ask(app, "聊聊音乐")).answer.includes("可用内存不足"), "加载失败给出原因");
    eq(network, 0, "有 Key 时本机对话、摘要、探针、语音、图片和每日建议均不联网");
    await app.updateSettings({ ai: { provider: "auto" } });
    eq([(await app.bootstrap()).aiMode, (await app.voiceSettings()).voiceInput], ["live", "system"], "只有主动切回云端才恢复已有设置");
  } finally {
    setNativeHttp(null);
    setDeviceTextGenerator(null);
  }
});

await step("真实模型失败时退回本地规则", async () => {
  const live = freshApi();
  await live.seedSample();
  await live.updateSettings({ ai: { apiKey: "bad-key" } });
  setNativeHttp(async () => ({ status: 401, text: JSON.stringify({ error: { message: "invalid api key", code: "1002" } }) }));
  const res = await ask(live, "今天有什么安排");
  const answer = res.events.find((e) => e.type === "answer");
  check(answer?.type === "answer" && answer.aiMode === "demo", "改用本地规则回答", answer);
  check(answer?.type === "answer" && /401/.test(answer.degraded ?? ""), "带上失败原因", answer);
  check(res.events.some((e) => e.type === "status" && /401/.test(e.text)), "告诉用户降级了", res.events);
  const test = await live.testAi();
  eq(test.ok, false, "测试连接如实报告失败");
  check(/401/.test(test.message), "错误说明", test.message);
  setNativeHttp(null);
});

await step("助手（真实模型）：带着数据和最近的对话", async () => {
  const live = freshApi();
  await live.seedSample();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const requests: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as SeenRequest);
    return reply({ content: requests.length === 1 ? "先把今天的事理一理。" : "后天的 15:00 我给你留了取快递的时间。" });
  });

  const first = await ask(live, "今天有什么安排");
  const system = String(requests[0].messages[0].content);
  eq(requests[0].messages.map((m) => m.role), ["system", "user"], "第一句没有历史");
  check(system.includes("【今天的安排】"), "提示词里有今天的安排", system.slice(0, 300));
  check(system.includes("【身体】") && system.includes("【过去 28 天里的规律】"), "有身体数据和过往的规律", system);
  check(system.includes("真实情况") && system.includes("不要擅自加进计划"), "要求贴着这个人的情况回答", system);
  eq(first.events[0], { type: "status", text: "正在读取你的安排、身体数据和账目" }, "先读数据再问模型");
  check(first.events.some((e) => e.type === "answer" && typeof e.context === "string" && e.context.length > 0), "回答注明参考了什么", first.events);

  await ask(live, "提醒我后天下午 3 点去取快递");
  eq(requests[1].messages.map((m) => m.role).join(), ["system", "user", "assistant", "user"].join(), "带上最近几轮对话");
  check(String(requests[1].messages[2].content).includes("先把今天的事理一理"), "上一轮的回答原样带上了");
  eq((await live.chat()).map((t) => t.mode), ["live", "live"], "真实模型下的对话也存了下来");
});

await step("模型排程时带回排程的原话", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  // 模型自己选了排程工具；用户原话里的“后天”它换成了日期传进来
  setNativeHttp(async (req) => {
    const body = JSON.parse(req.body) as SeenRequest;
    if (body.messages.at(-1)?.role === "user") return reply({ content: null, tool_calls: [toolCall("plan_1", "plan_day", { text: "后天下午 3 点去取快递", date: addDays(today, 2) })] });
    return reply({ content: "后天的 15:00 留给取快递。" });
  });
  const res = await ask(live, "帮我安排后天下午 3 点去取快递");
  const planEvent = res.events.find((e) => e.type === "plan");
  check(planEvent?.type === "plan" && planEvent.input === "下午 3 点去取快递", "计划带着去掉日期说法的原话", planEvent);
  eq((await live.chat())[0]?.planInput, "下午 3 点去取快递", "存进了对话记录");
  setNativeHttp(null);
});

await step("排程和总结的提示词带着历史", async () => {
  const live = freshApi();
  await live.seedSample();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const captured: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    captured.push(JSON.parse(req.body) as SeenRequest);
    return reply({
      content: JSON.stringify(
        captured.length === 1
          ? { date: addDays(today, 1), analysis: "", dayFocus: "", blocks: [{ start: "10:00", end: "11:00", category: "work", title: "写周报" }], tips: [], adjustments: "" }
          : { score: 70, verdict: "稳", sections: [], highlights: [], advice: [], tomorrowFocus: [] },
      ),
    });
  });
  const { plan } = await live.plan({ text: "上午写周报", date: addDays(today, 1) }, () => {});
  eq(plan.blocks.length, 1, "真实模型排程照常");
  const planSystem = String(captured[0].messages[0].content);
  check(planSystem.includes("过去的完成规律") && planSystem.includes("按类别"), "排程提示词里有完成规律", planSystem);
  check(planSystem.includes("贴合用户自己的规律") && planSystem.includes("之前没做完的事"), "要求按规律排、不擅自加事", planSystem);

  await live.createReview(yesterday);
  const reviewUser = String(captured[1].messages.at(-1)?.content);
  check(reviewUser.includes("之前几天的总结") && reviewUser.includes("完成规律"), "总结提示词里有近几篇总结和规律", reviewUser);
  check(String(captured[1].messages[0].content).includes("换一个更小、更具体的做法"), "要求不重复给过的建议");
  setNativeHttp(null);
});

await step("模型把数值写成文字：识图结果照常使用", async () => {
  // 用户实际遇到的情形：第三个指标的数值是文字。以前整份结果被判为不合法，退回示例数据
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  setNativeHttp(async () =>
    reply({
      content: "```json\n" +
        JSON.stringify({
          app: "小米运动健康",
          date: fmtDateCN(addDays(today, -1)),
          metrics: [
            { kind: "steps", label: "步数", value: "8,634", unit: "步" },
            { kind: "distance_km", label: "行走距离", value: "6120米", unit: "米" },
            { kind: "sleep_hours", label: "睡眠时长", value: "6小时50分", unit: "小时" },
            { kind: "spo2", label: "血氧", value: "98%", unit: "%" },
            { kind: "resting_hr", label: "静息心率", value: "58次/分", unit: "次/分" },
            { label: "深睡", value: "1.42", unit: "小时" },
            { label: "压力指数", value: 32, unit: "" },
            { kind: "sleep_score", label: "睡眠得分", value: "良好", unit: "分" },
            { kind: "weight", label: "体重", value: "—", unit: "公斤" },
          ],
          workouts: [{ type: "户外跑步", durationMin: "32分钟", distanceKm: "4.6公里", avgHr: "146", maxHr: 171, calories: "318千卡", pace: "6分57秒/公里" }],
          notes: ["没有看不清的地方"],
          summary: "今天走了 8634 步，昨晚睡了 6 小时 50 分。",
          confidence: "90%",
        }) +
        "\n```",
    }),
  );
  const res = await live.analyzeImages([{ mime: "image/jpeg", base64: "AAAA" }]);
  eq(res.aiMode, "live", "用的是真实模型的结果");
  check(res.degraded === undefined, "没有退回示例数据", res.degraded);
  eq(
    res.result.metrics.map((m) => [m.kind, m.value]),
    [
      ["steps", 8634],
      ["distance_km", 6.12],
      ["sleep_hours", 6.83],
      ["spo2", 98],
      ["resting_hr", 58],
      ["deep_sleep_hours", 1.42],
      ["stress", 32],
    ],
    "带单位的文字换算成数字；没写 kind 的按名字认；认不出的那一条丢掉",
  );
  const workout = res.result.workouts[0];
  eq(workout && [workout.durationMin, workout.distanceKm, workout.avgHr, workout.calories], [32, 4.6, 146, 318], "运动记录里的文字数值");
  check(res.result.notes.some((n) => /睡眠得分/.test(n) && /没认出来/.test(n)), "说明少了哪一项", res.result.notes);
  check(!res.result.notes.some((n) => /体重/.test(n)), "图里本来就没有的数，不必解释", res.result.notes);
  eq(res.result.date, addDays(today, -1), "截图上的日期");
  setNativeHttp(null);
});

await step("数值的各种写法", () => {
  eq([toNumber("1.2万"), toNumber("8.6k"), toNumber("三千步"), toNumber("412千卡"), toNumber("6.12km"), toNumber("约 6000 步")], [12000, 8600, 3000, 412, 6.12, 6000], "带单位的文字");
  eq([toNumber("N/A"), toNumber("--"), toNumber(""), toNumber(null), toNumber("良好"), toNumber("三十多块"), toNumber("三十五块五"), toNumber("五毛")], [null, null, null, null, null, null, 35.5, 0.5], "“没有”、认不出的、大概数；钱的小数");
  eq([durationMinutes("1h20m"), durationMinutes("半小时"), durationMinutes("一刻钟"), durationMinutes("6:50"), durationMinutes("58次/分")], [80, 30, 15, 410, null], "写成文字的时长");
  eq([toMetricValue("sleep_hours", "23:48-06:50"), toMetricValue("sleep_hours", 412, "分钟"), toMetricValue("sleep_hours", "23:48"), toMetricValue("sleep_hours", 0.5)], [7.03, 6.87, null, 0.5], "睡眠：时段、分钟、写成小数的都换成小时；把钟点当时长的不要");
  eq([toMetricValue("spo2", 0.98), toMetricValue("distance_km", "5120m"), toMetricValue("steps", -5)], [98, 5.12, null], "百分比、米、负数");
});

await step("通知识别和每日总结：写法不标准也照常使用", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const tomorrow = addDays(today, 1);
  let sent = "";
  setNativeHttp(async (req) => {
    sent = req.body;
    return reply({
      content: JSON.stringify({ is_event: "true", confidence: "92%", title: "项目周会", start: `${tomorrow}T15:00:00`, end: "", location: "3 楼会议室", category: "工作", remind_before_min: "30分钟", reason: "通知里写了时间和地点" }),
    });
  });
  const oldInput = { title: "项目管理群", text: "明天下午 3 点在 3 楼会议室开项目周会", sourceApp: "旧来源应用", channel: "phone" };
  const found = await live.ingestNotification(oldInput);
  check(sent.includes(oldInput.text) && !/旧来源应用|来源：|sourceApp/.test(sent), "识别请求不发送来源应用");
  check(found.item.origin === "paste" && !("sourceApp" in found.item) && !("channel" in found.item), "旧调用参数不会恢复自动来源");
  const extraction = found.item?.extraction;
  check(extraction?.isEvent === true && extraction.confidence === 0.92 && extraction.category === "work" && extraction.remindBeforeMin === 30, "通知识别：布尔值、百分数、中文分类都归一", extraction);
  const event = await live.acceptInbox(found.item!.id);
  eq([event.date, event.start, event.remindBeforeMin], [tomorrow, "15:00", 30], "带 T 的时刻写成日程");

  setNativeHttp(async () =>
    reply({
      content: JSON.stringify({
        score: "82分",
        verdict: "整体不错",
        sections: [
          { area: "学习情况", summary: "按计划完成了单词", status: "不错" },
          { area: "运动表现", summary: "没有运动", status: "不太好" },
          "今天工作完成了",
        ],
        highlights: "完成了周报",
        advice: ["早点休息：今晚十一点前上床", { suggestion: "多喝水", how: "每次 300 毫升" }],
        tomorrow_focus: [{ task: "完成「整理项目周报」" }],
      }),
    }),
  );
  const { review, degraded } = await live.createReview(yesterday);
  check(degraded === undefined, "没有退回规则", degraded);
  eq(review.score, 82, "分数写成了文字");
  eq(review.sections.map((s) => [s.area, s.status]), [["学习", "good"], ["运动", "poor"], ["身体", "ok"], ["工作", "ok"], ["消费", "ok"]], "五个领域补齐，说法不同的归到标准名下");
  eq(review.highlights, ["完成了周报"], "亮点写成了一个句子");
  eq(review.advice, [
    { title: "早点休息", detail: "今晚十一点前上床" },
    { title: "多喝水", detail: "每次 300 毫升" },
  ], "建议是句子、是换了字段名的对象，都整理成标题加说明");
  check(review.tomorrowFocus.length === 1 && /整理项目周报/.test(review.tomorrowFocus[0]), "明天的重点写成了对象，取出它写的那件事", review.tomorrowFocus);
  setNativeHttp(null);
});

await step("模型确实没给出可用内容时才退回", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  setNativeHttp(async () => reply({ content: "抱歉，这张图太模糊了，我看不清里面的数字。" }));
  const unreadable = await live.analyzeImages([{ mime: "image/jpeg", base64: "AAAA" }]);
  check(typeof unreadable.degraded === "string" && /JSON/.test(unreadable.degraded), "回答不是 JSON：如实退回并说明", unreadable.degraded);

  setNativeHttp(async () => reply({ content: JSON.stringify({ metrics: [{ kind: "steps", label: "步数", value: "看不清" }] }) }));
  const nothing = await live.analyzeImages([{ mime: "image/jpeg", base64: "AAAA" }]);
  check(nothing.degraded === undefined && nothing.result.metrics.length === 0, "一个数都没读出来：不编，也不算失败", nothing);
  check(nothing.result.notes.some((n) => /没认出来/.test(n)), "说明哪一项没读出来", nothing.result.notes);
  setNativeHttp(null);
});

await step("识图结果写成别的形状也认", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const shot = addDays(today, -1);
  setNativeHttp(async () =>
    reply({
      content: JSON.stringify({
        app: "小米运动健康",
        date: `${shot.slice(0, 4)}年${Number(shot.slice(5, 7))}月${Number(shot.slice(8, 10))}日`,
        // 指标写成了一个对象，没有 kind，数值带着单位
        metrics: { 步数: { value: "8,634 步", unit: "步" }, 睡眠时长: { value: "7 小时 12 分" }, spo2: 98 },
      }),
    }),
  );
  const res = await live.analyzeImages([{ mime: "image/jpeg", base64: "AAAA" }]);
  check(res.degraded === undefined, "没有退回示例数据", res.degraded);
  eq(res.result.metrics.map((m) => [m.kind, m.value]), [["steps", 8634], ["sleep_hours", 7.2], ["spo2", 98]], "对象形式的指标按名字认，数值换算");
  eq(res.result.date, shot, "日期写成了“2026年12月6日”");
  setNativeHttp(null);
});

await step("回答被截断、写法不标准时的其它补救", async () => {
  // 回答在半截被截断：把没关上的补齐，救回前面的内容
  eq(extractJsonObject('{"score": 70, "tips": ["早点休息", "多走'), { score: 70, tips: ["早点休息", "多走"] }, "截在列表里");
  eq(extractJsonObject('{"metrics": [{"kind": "steps", "label": "步数", "value'), { metrics: [{ kind: "steps", label: "步数" }] }, "截在字段值上");
  eq(extractJsonObject('{"date": "2026-12-08", "blocks": [{"start": "09:00"},],}'), { date: "2026-12-08", blocks: [{ start: "09:00" }] }, "末尾多出来的逗号");
  let refused = "";
  try {
    extractJsonObject("这张图太模糊了");
  } catch (err) {
    refused = err instanceof Error ? err.message : String(err);
  }
  check(/JSON/.test(refused), "真的不是 JSON 时如实报告", refused);

  // 时间写成“下午三点”“3pm”的
  eq([normalizeTimeInput("下午三点"), normalizeTimeInput("晚上十点半"), normalizeTimeInput("3pm"), normalizeTimeInput("10:30 AM"), normalizeTimeInput("12 am"), normalizeTimeInput("7:30")], ["15:00", "22:30", "15:00", "10:30", "00:00", "07:30"], "各种时间的写法");

  // 服务不支持“只输出 JSON”：去掉这个要求再问一次
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const bodies: Array<Record<string, unknown>> = [];
  setNativeHttp(async (req) => {
    const body = JSON.parse(req.body) as Record<string, unknown>;
    bodies.push(body);
    if ("response_format" in body) return { status: 400, text: JSON.stringify({ error: { message: "response_format is not supported" } }) };
    return reply({ content: JSON.stringify({ score: "70分", verdict: "平稳", sections: [], highlights: [], advice: [], tomorrowFocus: [] }) });
  });
  const { review, degraded } = await live.createReview(yesterday);
  check(degraded === undefined && review.score === 70, "去掉“只输出 JSON”的要求后重问成功", degraded);
  eq(bodies.length, 2, "一共问了两次");
  check(bodies[0].response_format !== undefined && !("response_format" in bodies[1]), "第一次带着，第二次不带了", bodies.map((b) => b.response_format));
  setNativeHttp(null);
});

await step("逗号隔开的几件事分开排", async () => {
  const two = (await historyApi().plan({ text: "晨间快走，背英语单词", date: addDays(today, 1) }, () => {})).plan;
  eq([...two.blocks, ...two.todos].map((b) => b.title), ["晨间快走", "背英语单词"], "两件事分开认");
  const merged = (await historyApi().plan({ text: "帮我安排：写季度总结，要 2 小时", date: addDays(today, 1) }, () => {})).plan;
  const long = merged.blocks[0];
  eq([long?.title, long ? toMinutes(long.end) - toMinutes(long.start) : null], ["写季度总结", 120], "只补充时长的半句并回上一件事");
  const errand = (await historyApi().plan({ text: "下午 3 点去取快递，记得带身份证", date: addDays(today, 1) }, () => {})).plan;
  eq(errand.blocks.map((b) => [b.start, b.title]), [["15:00", "去取快递记得带身份证"]], "对前一件事的叮嘱不另算一件事");
});

await step("工具直接执行", async () => {
  const settings = settingsSchema.parse({});
  const ctx: AgentContext = { store: createMemoryStore(), settings, now: new Date(), emit: () => {}, engine: createEngine(settings) };
  check(/JSON/.test((await executeTool("add_transaction", "{not json", ctx)).text), "参数不是 JSON");
  check(/金额/.test((await executeTool("add_transaction", JSON.stringify({ type: "expense", amount: -5, category: "餐饮" }), ctx)).text), "金额不合法");
  check(/没有/.test((await executeTool("no_such_tool", "{}", ctx)).text), "未知工具");
  // 没说时间：不替用户定时间，是不限时间的待办
  const added = await executeTool("add_event", JSON.stringify({ title: "牙医复查", date: addDays(today, 1), durationMinutes: 30 }), ctx);
  const action = added.actions?.[0];
  check(action?.kind === "event" && action.input.untimed === true && action.input.start === "" && action.input.end === "" && action.input.date === addDays(today, 1), "没说时间：不限时间的待办", added);
  check(action?.kind === "event" && action.input.remindBeforeMin === 0 && /不限时间/.test(added.text ?? ""), "不提醒，并告诉模型这是不限时间的", added.text);

  // 这件事平时什么时候做，加待办时也不替用户定时间
  const habitCtx: AgentContext = { ...ctx, store: historyStore, insight: await buildInsight(historyStore, settings, new Date()) };
  const habitual = await executeTool("add_event", JSON.stringify({ title: "背英语单词", date: addDays(today, 1), category: "study" }), habitCtx);
  check(habitual.actions?.[0]?.kind === "event" && habitual.actions[0].input.untimed === true, "有历史规律也不替用户定时间", habitual.actions?.[0]?.summary);

  // 模型把数字写成了文字：按工具清单里声明的类型换成数字，清单本身不变
  const priced = await executeTool("add_transaction", JSON.stringify({ type: "expense", amount: "32.5 元", category: "餐饮", note: "午饭" }), ctx);
  check(priced.actions?.[0]?.kind === "transaction" && priced.actions[0].input.amount === 32.5, "金额写成“32.5 元”也认", priced);
  const timed = await executeTool("add_event", JSON.stringify({ title: "牙医复查", date: addDays(today, 1), start: "14:00", durationMinutes: "30分钟", remindBeforeMin: "45 分钟" }), ctx);
  const timedAction = timed.actions?.[0];
  check(timedAction?.kind === "event" && timedAction.input.untimed === false && toMinutes(timedAction.input.end) - toMinutes(timedAction.input.start) === 30 && timedAction.input.remindBeforeMin === 45, "说了时间的：时长和提前提醒写成文字也认", timedAction?.summary);
  const broken = await executeTool("add_transaction", JSON.stringify({ type: "expense", amount: "三十多块", category: "餐饮" }), ctx);
  check(!broken.actions?.length && /金额/.test(broken.text), "只是个大概数的金额不猜，如实告诉模型", broken);
  const precise = await executeTool("add_transaction", JSON.stringify({ type: "expense", amount: "三十五块五", category: "餐饮" }), ctx);
  check(precise.actions?.[0]?.kind === "transaction" && precise.actions[0].input.amount === 35.5, "“三十五块五”是 35.5，不是 35", precise.text);
  const amountDef = (TOOL_DEFS.find((t) => t.name === "add_transaction")?.parameters as { properties: Record<string, { type?: string }> }).properties.amount;
  eq(amountDef.type, "number", "给模型看的清单保持原样");

  const empty: AgentEvent[] = [];
  await runAgent("   ", { store: ctx.store, settings }, (e) => empty.push(e));
  eq(empty.map((e) => e.type), ["error"], "空消息");
});

// ───────────── 微信里说“早上八点半上班”：要认出这是一件事 ─────────────

await step("中文数字的钟点", () => {
  eq(
    [
      normalizeClock("早上八点半上班"),
      normalizeClock("十点二十分交材料"),
      normalizeClock("三点一刻在校门口见"),
      normalizeClock("十一点半"),
      normalizeClock("八点零五分"),
      normalizeClock("两点钟楼下见"),
      normalizeClock("差一点就迟到了"),
      normalizeClock("早一点到"),
      normalizeClock("下午三点半开会"),
    ],
    [
      "早上8点30分上班",
      "10点20分交材料",
      "3点15分在校门口见",
      "11点30分",
      "8点5分",
      "2点0分钟楼下见",
      "差一点就迟到了",
      "早一点到",
      "下午3点30分开会",
    ],
    "“八点半”“十点二十”换成阿拉伯数字；“差一点”“早一点”不是钟点，原样留着",
  );
});

await step("模型给的时间各种写法", () => {
  const monday = new Date(2026, 11, 7, 7, 0);
  eq(
    [
      canonicalWhen("2026-12-08 15:00:00", monday),
      canonicalWhen("2026-12-08T15:00:00+08:00", monday),
      canonicalWhen("2026年12月8日 下午3点", monday),
      canonicalWhen("12月9号 9:30", monday),
      canonicalWhen("明晚八点半", monday),
      canonicalWhen("今早九点", monday),
      canonicalWhen("后天上午10点20分", monday),
      canonicalWhen("周三 下午3点", monday),
      canonicalWhen("下周三 9:00", monday),
      canonicalWhen("15时", monday),
      canonicalWhen("8:30 AM", monday),
      canonicalWhen("08:30", monday),
      canonicalWhen("08:30", new Date(2026, 11, 7, 10, 0)),
      canonicalWhen("10:00", monday, "2026-12-09"),
      canonicalWhen(830, monday),
      canonicalWhen("周五", monday),
      canonicalWhen("明天", monday),
      canonicalWhen("", monday),
      canonicalWhen("待定", monday),
      canonicalWhen(null, monday),
    ],
    [
      "2026-12-08 15:00",
      "2026-12-08 15:00",
      "2026-12-08 15:00",
      "2026-12-09 09:30",
      "2026-12-08 20:30",
      "2026-12-07 09:00",
      "2026-12-09 10:20",
      "2026-12-09 15:00",
      "2026-12-16 09:00",
      "2026-12-07 15:00",
      "2026-12-07 08:30",
      "2026-12-07 08:30",
      // 只写钟点、那天已经过了：顺延到第二天
      "2026-12-08 08:30",
      // 结束时间没写日子：跟着开始那一天
      "2026-12-09 10:00",
      "2026-12-07 08:30",
      "2026-12-11",
      "2026-12-08",
      "",
      "",
      "",
    ],
    "都整理成 YYYY-MM-DD HH:mm；只有日子的只写日子；认不出的是空",
  );
});

await step("多日之后：三天后、下周三、两周后、一个月后", () => {
  const monday = "2026-12-07";
  eq(
    [
      normalizeDateInput("三天后", monday),
      normalizeDateInput("10 天后", monday),
      normalizeDateInput("十五天后", monday),
      normalizeDateInput("两周后", monday),
      normalizeDateInput("1 周后", monday),
      normalizeDateInput("一个月后", monday),
      normalizeDateInput("下个月底", monday),
      normalizeDateInput("下周三", monday),
      normalizeDateInput("下周三", "2026-12-10"),
      normalizeDateInput("周三", monday),
      normalizeDateInput("三天后", "2026-12-28"),
    ],
    [
      "2026-12-10",
      "2026-12-17",
      "2026-12-22",
      "2026-12-21",
      "2026-12-14",
      "2027-01-07",
      // 认不出的说法退回原来的日子
      monday,
      // 周一说的“下周三”是下周的周三；周四说的就是最近的下一个周三
      "2026-12-16",
      "2026-12-16",
      // “周三”始终是最近的一个周三
      "2026-12-09",
      "2026-12-31",
    ],
    "各种“多日之后”的说法换算成日期",
  );
  eq(mentionedDay("三天后下午三点交报告", monday), "2026-12-10", "一句话里先说到的是哪个日子");
  eq(mentionedDay("提醒我下周三开会", monday), "2026-12-16", "下周三");
  eq(mentionedDay("明早八点半上班", monday), "2026-12-08", "明早");
  check(normalizeDateInput("一个月后", "2027-01-31") === "2027-02-28", "落在没有这一天的月份时取月末", normalizeDateInput("一个月后", "2027-01-31"));
});

await step("不限时间的待办：不设时间、不提醒，没做完一直顺延", async () => {
  const app = freshApi();
  const planEvent = (await ask(app, "记个待办：给妈妈买生日礼物")).events.find((e) => e.type === "plan");
  const draft = planEvent?.type === "plan" ? planEvent.plan : null;
  check(draft !== null && draft.blocks.length === 0 && draft.todos.map((t) => t.title).join() === "给妈妈买生日礼物", "没说时间：记成不限时间的待办，不排时间块", draft);
  if (!draft) return;
  const { events } = await app.confirmPlan(draft);
  const todo = events[0];
  check(todo?.untimed === true && todo.start === "" && todo.end === "" && todo.remindAt === null && todo.date === today, "建出来的待办没有钟点，也不提醒", todo);
  eq((await app.day(today)).events.map((e) => [e.title, e.untimed]), [["给妈妈买生日礼物", true]], "今天要面对的清单里有它");
  eq((await app.day(today)).progress.totalCount, 1, "计入今天的完成进度");

  // 指定几天之后：到了那一天才出现
  const later = (await ask(app, "三天后交报告")).events.find((e) => e.type === "plan");
  const laterDraft = later?.type === "plan" ? later.plan : null;
  check(laterDraft?.date === addDays(today, 3) && laterDraft.todos.map((t) => t.title).join() === "交报告", "“三天后”记在三天之后", laterDraft);
  if (laterDraft) await app.confirmPlan(laterDraft);
  check(!(await app.day(today)).events.some((e) => e.title === "交报告"), "今天还不用做，今天不出现");
  check((await app.day(addDays(today, 3))).events.some((e) => e.title === "交报告"), "到了那一天出现");

  // 之前留下的待办，没做完就一直顺延
  const old = await app.createEvent({ date: addDays(today, -3), start: "", end: "", untimed: true, title: "续借图书馆的书", category: "other" });
  check(old.untimed === true && old.remindAt === null, "手动建的也是不限时间、不提醒", old);
  eq((await app.day(today)).events.filter((e) => e.status === "pending").map((e) => e.title), ["给妈妈买生日礼物", "续借图书馆的书"], "之前没做完的待办顺延到今天");
  // 都没做完，所以往后每一天都带着三件（“交报告”原定三天后，到那天也没做完）。
  // 三件都没钟点，先记的在前；同一刻记下的按 id 排，所以这里只比集合
  eq((await app.day(addDays(today, 5))).events.map((e) => e.title).sort(), ["交报告", "给妈妈买生日礼物", "续借图书馆的书"].sort(), "往后每一天都带着它们");
  eq((await app.day(addDays(today, -3))).events.map((e) => e.title), ["续借图书馆的书"], "原定的那一天也还留着它");

  // 便利贴：写备注不会把它变成有时间的
  const noted = await app.updateEvent(todo!.id, { note: "订蛋糕，写一张卡片" });
  eq([noted?.note, noted?.untimed, noted?.start, noted?.remindAt], ["订蛋糕，写一张卡片", true, "", null], "备注存下了，待办还是不限时间的");
  await app.updateEvent(old.id, { note: "带上市民卡" });
  const schedule = await ask(app, "今天有什么安排");
  check(/待办 给妈妈买生日礼物/.test(schedule.answer) && /待办 续借图书馆的书（原定 .*顺延过来的）/.test(schedule.answer), "问安排时，把顺延过来的待办也说出来", schedule.answer);

  // 换手机时，不限时间的待办和便利贴上的备注也要跟着备份走
  const bundle = (await app.exportBundle(false)).bundle;
  const phone = freshApi();
  await phone.importBackup(await phone.readBackup(JSON.stringify(bundle)), "replace");
  const restored = (await phone.day(today)).events.find((e) => e.title === "给妈妈买生日礼物");
  eq([restored?.untimed, restored?.note, restored?.start, restored?.remindAt], [true, "订蛋糕，写一张卡片", "", null], "备份导入后，待办和便利贴上的备注都还在");

  // 做完就不再顺延
  await app.updateEvent(old.id, { status: "done" });
  eq((await app.day(today)).events.find((e) => e.id === old.id)?.status, "done", "当天还看得到它是已完成的");
  eq((await app.day(addDays(today, 1))).events.some((e) => e.id === old.id), false, "第二天不再带着它");
  eq((await app.day(addDays(today, -3))).events.find((e) => e.id === old.id)?.status, "done", "原定那一天留档，是已完成");
  eq((await app.day(today)).progress.percent, 50, "进度照常算：一件做完、一件没做完");

  // 有钟点的行程没做完不顺延，这是两回事
  const timed = await app.createEvent({ date: addDays(today, -2), start: "09:00", end: "10:00", title: "昨天的会" });
  eq([timed.untimed, (await app.day(today)).events.some((e) => e.id === timed.id)], [false, false], "有钟点的留在原定那一天");
  const store = createMemoryStore();
  await insertEvent(store, { date: addDays(today, -2), start: "", end: "", untimed: true, title: "不限时间的旧待办" }, "manual");
  await insertEvent(store, { date: addDays(today, -2), start: "09:00", end: "10:00", title: "有钟点的旧行程" }, "manual");
  const insight = await buildInsight(store, settingsSchema.parse({}), new Date());
  eq([insight.schedule.events.map((e) => e.title), insight.backlog.map((b) => b.title), insight.schedule.overdue], [["不限时间的旧待办"], ["有钟点的旧行程"], []], "读数据时：顺延的待办算进今天，不算“之前没做完的”，也不算过了时间");
  // 算完成规律时，还没做的不限时间待办不算“见分晓”：只有那件有钟点的算
  eq(insight.patterns.completion.total, 1, "还没做的不限时间待办不拉低完成率");
});

await step("不限时间和有钟点之间可以来回改", async () => {
  const app = freshApi();
  const todo = await app.createEvent({ date: today, start: "garbage", end: "", untimed: true, title: "取干洗的衣服", remindBeforeMin: 30 });
  check(todo.start === "" && todo.end === "" && todo.remindAt === null && todo.remindBeforeMin === 30, "不限时间的待办，传进来什么钟点都不存", todo);
  const timed = await app.updateEvent(todo.id, { untimed: false, start: "18:00", end: "19:00" });
  check(timed?.untimed === false && timed.start === "18:00" && timed.remindAt !== null, "改成有钟点的，提醒就有了", timed);
  const back = await app.updateEvent(todo.id, { untimed: true });
  check(back?.untimed === true && back.start === "" && back.end === "" && back.remindAt === null, "再改回不限时间，钟点和提醒都去掉", back);

  let message = "";
  try {
    await app.createEvent({ date: today, start: "", end: "", title: "没有时间的行程" });
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  check(/开始和结束时间/.test(message), "不说明是不限时间、又不给钟点的，会被拦下", message);

  // 旧备份里没有“不限时间”这个字段：读出来都是有钟点的
  const legacy = eventSchema.parse({ id: "ev-1", date: today, start: "09:00", end: "10:00", title: "旧数据", note: "", category: "work", remindBeforeMin: 10, status: "pending", remindAt: null });
  eq(legacy.untimed, false, "旧数据默认有时间");
});

await step("真实模型：没说时间也不替用户定时间", async () => {
  const app = freshApi();
  await app.updateSettings({ ai: { apiKey: "test-key" } });
  // 接口要求的形状是嵌套的 function: { name, description }
  const requests: Array<{ tools?: Array<{ function?: { name: string; description: string } }> }> = [];
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as (typeof requests)[number]);
    if (requests.length === 1) return reply({ content: null, tool_calls: [toolCall("c1", "add_event", { title: "买牛奶" })] });
    return reply({ content: "记下了，买牛奶是不限时间的待办。" });
  });
  const res = await ask(app, "记个待办，买牛奶");
  const action = res.actions[0];
  check(action?.kind === "event" && action.input.untimed === true && action.input.start === "" && action.input.date === today, "模型没传 start：建成不限时间的待办", action);
  const addEventDef = requests[0]?.tools?.find((t) => t.function?.name === "add_event")?.function?.description ?? "";
  check(/没说时间就不要传 start/.test(addEventDef), "给模型的工具说明里写明了这条规矩", addEventDef.slice(0, 60));

  // 模型按新格式回了一份只有待办的计划
  setNativeHttp(async () => reply({ content: JSON.stringify({ date: addDays(today, 2), analysis: "两件没说时间的事", blocks: [], todos: [{ title: "预约洗牙", category: "other" }, { title: "续费域名" }] }) }));
  const { plan } = await app.plan({ text: "后天预约洗牙，续费域名" }, () => {});
  eq([plan.blocks.length, plan.todos.map((t) => [t.title, t.category])], [0, [["预约洗牙", "other"], ["续费域名", "other"]]], "只有待办的计划也算一份计划");
  const saved = await app.confirmPlan(plan);
  eq(saved.events.map((e) => [e.title, e.untimed, e.date]), [["预约洗牙", true, addDays(today, 2)], ["续费域名", true, addDays(today, 2)]], "确认后都是不限时间的待办");

  // 有事项名却没有可用时间的“时间块”：按待办收下，不丢
  const rescued = coercePlanDraft({ date: today, blocks: [{ title: "回访客户", start: "", end: "" }], todos: "写错了形状" });
  eq([rescued.blocks.length, rescued.todos.map((t) => t.title)], [0, ["回访客户"]], "没有钟点的块按待办收下");
  setNativeHttp(null);
});

// ───────────── 助手记忆、对话摘要、对建议的取舍、每日推荐 ─────────────

await step("助手记忆：认得出哪些话值得长期记住", () => {
  const found = (text: string) => extractMemories(text).map((m) => [m.kind, m.text]);
  eq(found("记住我不吃香菜"), [["preference", "不吃香菜"]], "明确让记的");
  eq(found("我不喜欢早上开会，我习惯晚上 10 点睡"), [["preference", "不喜欢早上开会"], ["preference", "习惯晚上 10 点睡"]], "说自己的偏好和习惯：一句话里两件事分开记");
  eq(found("我每周三晚上要去健身房"), [["routine", "每周三晚上要去健身房"]], "固定在周几的安排");
  eq(found("我这个月想跑 100 公里"), [["goal", "这个月想跑 100 公里"]], "说出口的目标");
  eq(found("我在准备考研"), [["goal", "在准备考研"]], "进行中的目标");
  eq(found("我是学生"), [["fact", "是学生"]], "个人情况");
  // 一次性的安排、下的指令、随口一句，都不是长期的事。记错一条比漏掉一条更烦人，认不准的宁可不当成记忆
  for (const text of ["我明天上午要开会", "我想明天跑步 30 分钟", "我今天不喝咖啡", "我三天后准备游泳 40 分钟", "每天跑步 5 公里，上午背单词", "我不太舒服", "我不能明天去", "帮我记住下周三要体检", "提醒我明天开会", "帮我安排一下周末"]) {
    eq(found(text), [], `“${text}”不记`);
  }
});

await step("助手记忆：记下、不重复、说法反过来时旧的让位", async () => {
  const app = freshApi();
  const said = await ask(app, "记住我不吃香菜");
  check(/我记下了：不吃香菜/.test(said.answer), "告诉他记了什么", said.answer);
  check(/设置 → 助手记忆/.test(said.answer), "告诉他去哪里删", said.answer);
  eq((await app.memories()).map((m) => [m.kind, m.text, m.source, m.seen]), [["preference", "不吃香菜", "chat", 1]], "记下了一条");
  await ask(app, "记住我不吃香菜");
  eq((await app.memories()).map((m) => [m.text, m.seen]), [["不吃香菜", 2]], "同一件事再说一遍只累加次数");

  await ask(app, "我不喜欢早上开会");
  await ask(app, "记住我喜欢早上开会");
  eq((await app.memories()).map((m) => m.text), ["喜欢早上开会", "不吃香菜"], "说法反过来时，旧的那条让位");
  const recalled = await ask(app, "你记得我什么");
  check(/偏好：喜欢早上开会/.test(recalled.answer) && /偏好：不吃香菜/.test(recalled.answer) && !/不喜欢早上开会/.test(recalled.answer), "问它记得什么时照实说", recalled.answer);
  const later = await ask(app, "今天有什么安排");
  const answer = later.events.find((e) => e.type === "answer");
  check(answer?.type === "answer" && String(answer.context).includes("你让助手记住的事"), "回答注明参考了记住的事", answer);

  // 自己添加的
  const mine = await app.addMemory({ kind: "routine", text: "每周三晚上要去健身房" });
  eq([mine.kind, mine.source, mine.seen], ["routine", "manual", 1], "自己添加的");
  await app.forgetMemory(mine.id);
  eq((await app.memories()).map((m) => m.text), ["喜欢早上开会", "不吃香菜"], "可以删掉一条");

  // 换手机时记忆跟着备份走；两次导入不会重复
  const bundle = (await app.exportBundle(false)).bundle;
  eq(bundle.memories.map((m) => m.text), ["喜欢早上开会", "不吃香菜"], "备份里带着记忆");
  const phoneStore = createMemoryStore();
  const phone = createLocalApi(Promise.resolve(phoneStore));
  await phone.importBackup(await phone.readBackup(JSON.stringify(bundle)), "replace");
  await phone.importBackup(await phone.readBackup(JSON.stringify(bundle)), "merge");
  eq((await phone.memories()).map((m) => m.text), ["喜欢早上开会", "不吃香菜"], "导入后都在，合并时不重复");

  // 关掉“记住对话里说的话”
  await app.updateSettings({ assistant: { memory: false } });
  const off = await ask(app, "记住我不喝咖啡");
  check(!/我记下了/.test(off.answer), "关掉后不再从对话里记", off.answer);
  eq((await app.memories()).map((m) => m.text), ["喜欢早上开会", "不吃香菜"], "已经记下的还在");

  // 记满了：先淘汰对话里记下的、最久没提到的；自己添加的尽量留着
  for (let i = 1; i <= MEMORY_KEEP; i += 1) await app.addMemory({ kind: "fact", text: `自己添加的第 ${i} 条` });
  const full = await app.memories();
  eq(full.length, MEMORY_KEEP, `最多留 ${MEMORY_KEEP} 条`);
  check(!full.some((m) => m.source === "chat"), "让位的是对话里记下的", full.map((m) => m.source));

  await app.forgetAllMemories();
  eq(await app.memories(), [], "可以全部忘掉");
  let tooShort = "";
  try {
    await app.addMemory({ kind: "fact", text: "好" });
  } catch (err) {
    tooShort = err instanceof Error ? err.message : String(err);
  }
  check(/太短/.test(tooShort), "太短的记不下来", tooShort);
});

await step("对话摘要：窗口外的旧对话压成一段话", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  const lines = ["今天有什么安排", "今天花了多少", "今天身体数据怎么样"];
  for (let i = 0; i < CONTEXT_TURNS + FOLD_EVERY; i += 1) await ask(app, lines[i % 3]);
  eq(await store.kv.get("chatSummary"), undefined, "窗口外还不够一批时先不压");

  await ask(app, "今天有什么安排");
  const summary = chatSummarySchema.parse(await store.kv.get("chatSummary"));
  eq(summary.through, FOLD_EVERY, `窗口外的 ${FOLD_EVERY} 轮压进了摘要；最近 ${CONTEXT_TURNS} 轮原样留着`);
  check(/问过 4 次安排，问过 3 次身体数据，问过「今天花了多少」3 次/.test(summary.text), "摘要里说了这一段做过什么、问得最多的是什么", summary.text);
  eq((await app.chat()).length, CONTEXT_TURNS + FOLD_EVERY + 1, "对话记录本身都还在");
  const recalled = await ask(app, "我们之前聊过什么");
  check(recalled.answer.includes(summary.text), "问之前聊过什么时，拿摘要回答", recalled.answer);
  eq(chatSummarySchema.parse(await store.kv.get("chatSummary")).through, summary.through, "没攒够下一批时不重复压");

  // 对话记录裁掉最早的几轮之后，摘要的进度跟着往前挪，不会指错位置
  for (let i = 0; i < CHAT_KEEP; i += 1) await ask(app, "今天有什么安排");
  const kept = chatSummarySchema.parse(await store.kv.get("chatSummary"));
  const chat = await app.chat();
  eq(chat.length, CHAT_KEEP, `对话记录最多留 ${CHAT_KEEP} 轮`);
  // 没压进摘要的，只剩窗口里的几轮和不够一批的零头：摘要的进度和还留着的对话对得上，没有指错位置
  check(kept.through > 0 && chat.length - kept.through < FOLD_EVERY + CONTEXT_TURNS, "对话记录裁掉最早的几轮时，摘要的进度跟着往前挪", { summarized: kept.through, kept: chat.length });

  // 摘要跟着备份走；早先的备份里没有摘要
  const bundle = (await app.exportBundle(false)).bundle;
  eq(bundle.chatSummary, kept.text, "备份里带着摘要");
  const phoneStore = createMemoryStore();
  const phone = createLocalApi(Promise.resolve(phoneStore));
  await phone.importBackup(await phone.readBackup(JSON.stringify(bundle)), "replace");
  eq(chatSummarySchema.parse(await phoneStore.kv.get("chatSummary")).text, kept.text, "导入后摘要还在");
  const old = JSON.parse(JSON.stringify(bundle)) as Record<string, unknown>;
  delete old.chatSummary;
  delete old.memories;
  const parsedOld = await phone.readBackup(JSON.stringify(old));
  eq([parsedOld.preview.chat, parsedOld.preview.memories], [bundle.chat.length, 0], "早先的备份照常能读");

  await app.clearChat();
  eq([await store.kv.get("chat"), await store.kv.get("chatSummary")], [null, null], "只清对话时，摘要一起清掉");
});

await step("真实模型：摘要交给模型压，顺带记下长期的事", async () => {
  const store = createMemoryStore();
  const live = createLocalApi(Promise.resolve(store));
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const requests: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    const body = JSON.parse(req.body) as SeenRequest;
    requests.push(body);
    if (/对话摘要/.test(String(body.messages[0].content))) {
      return reply({ content: JSON.stringify({ summary: "用户最近在准备考研，问过几次安排。", memories: [{ kind: "goal", text: "在准备考研" }, { kind: "nope", text: "类别写错了的" }, { kind: "preference", text: "短" }] }) });
    }
    return reply({ content: "好的。" });
  });
  for (let i = 0; i <= CONTEXT_TURNS + FOLD_EVERY; i += 1) await ask(live, "今天有什么安排");
  const folds = () => requests.filter((r) => /对话摘要/.test(String(r.messages[0].content)));
  eq(folds().length, 1, "满了才压一次");
  const digestUser = String(folds()[0]?.messages[1]?.content);
  check(/新增的对话/.test(digestUser) && /用户：今天有什么安排/.test(digestUser), "把新增的几轮交给模型", digestUser.slice(0, 200));
  const summary = chatSummarySchema.parse(await store.kv.get("chatSummary"));
  eq([summary.text, summary.through], ["用户最近在准备考研，问过几次安排。", FOLD_EVERY], "摘要用的是模型压的那一份");
  eq((await live.memories()).map((m) => [m.kind, m.text, m.evidence]), [["goal", "在准备考研", "从更早的对话里整理出来的"]], "模型挑出来的长期的事记下了；类别写错、太短的不要");
  const last = requests.at(-1)!;
  eq(last.messages.slice(0, 2).map((m) => m.role), ["system", "system"], "摘要单独成一段，放在系统提示和最近几轮之间");
  check(String(last.messages[1].content).includes("用户最近在准备考研"), "摘要的内容带进了对话", last.messages[1].content);
  check(!String(last.messages[0].content).includes("用户最近在准备考研"), "同一段摘要不在系统提示里再写一遍");

  // 关掉“记住对话里说的话”：摘要照压，只是不再从中记新的
  await live.updateSettings({ assistant: { memory: false } });
  for (let i = 0; i < FOLD_EVERY; i += 1) await ask(live, "今天有什么安排");
  eq(folds().length, 2, "攒够一批又压了一次");
  eq((await live.memories()).length, 1, "关掉后没有记下新的");

  // 模型压不了：退回规则压的那一份，摘要照常有
  await live.updateSettings({ assistant: { memory: true } });
  for (let i = 0; i < 11; i += 1) await ask(live, "今天有什么安排");
  setNativeHttp(async (req) => (/对话摘要/.test(String((JSON.parse(req.body) as SeenRequest).messages[0].content)) ? { status: 500, text: "server error" } : reply({ content: "好的。" })));
  for (let i = 0; i < FOLD_EVERY; i += 1) await ask(live, "今天有什么安排");
  const fallback = chatSummarySchema.parse(await store.kv.get("chatSummary"));
  check(/问过「今天有什么安排」10 次/.test(fallback.text) && fallback.text.includes("用户最近在准备考研") && (fallback.text.match(/用户最近在准备考研/g) ?? []).length === 1, "模型压不了时：旧的留着，新的这一段用规则压，同一句不留两遍", fallback.text);
  setNativeHttp(null);
});

await step("真实模型：用 remember 记下长期的事", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const requests: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as SeenRequest);
    if (requests.length === 1) return reply({ content: null, tool_calls: [toolCall("mem_1", "remember", { kind: "preference", text: "不吃辣" })] });
    return reply({ content: "记住了，你不吃辣。" });
  });
  const res = await ask(live, "对了，不吃辣，点菜的时候注意");
  eq(requests.length, 2, "模型调了 remember，结果交回去后它再回复");
  eq(requests[1]?.messages.find((m) => m.role === "tool")?.content, "已记下（偏好）：不吃辣。回复里用一句话告诉用户你记下了这件事。", "告诉模型记下了");
  eq((await live.memories()).map((m) => [m.kind, m.text, m.source, m.evidence]), [["preference", "不吃辣", "chat", "对了，不吃辣，点菜的时候注意"]], "记下来了，依据是用户的原话");
  eq(res.answer, "记住了，你不吃辣。", "模型自己说了记住了，就不再替它说一遍");
  check(!String(requests[0]?.messages[0]?.content).includes("【关于用户，他自己说过的】"), "记之前，提示词里还没有这一段");
  await ask(live, "今天有什么安排");
  const next = String(requests[2]?.messages[0]?.content);
  check(next.includes("【关于用户，他自己说过的】") && next.includes("不吃辣"), "下一轮的提示词里带着这条记忆", next.slice(-260));
  const def = (requests[0]?.tools as Array<{ function: { name: string; description: string } }>).find((t) => t.function.name === "remember");
  check(def !== undefined && /一次性的日程和待办不用它/.test(def.function.description), "工具说明里写明了什么不该记", def?.function.description);

  // 规则已经先认出来了，模型又调了一次 remember：同一件事不重复记，“说过几次”也不多算
  let round = 0;
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as SeenRequest);
    round += 1;
    if (round === 1) return reply({ content: null, tool_calls: [toolCall("mem_2", "remember", { kind: "preference", text: "习惯晚上 10 点睡" })] });
    if (round === 2) return reply({ content: "好的，记住了。" });
    return reply({ content: "好的。" });
  });
  const twice = await ask(live, "我习惯晚上 10 点睡");
  eq(requests.at(-1)?.messages.find((m) => m.role === "tool")?.content, "这件事之前已经记过：习惯晚上 10 点睡", "告诉模型这条已经有了");
  eq((await live.memories()).find((m) => m.text === "习惯晚上 10 点睡")?.seen, 1, "同一句话只算说过一次");
  eq(twice.answer, "好的，记住了。", "模型自己说过记住了，就不再替它说一遍");

  // 规则先认出来了、模型没有调 remember：替它告诉用户一声
  const noted = await ask(live, "记住我不吃香菜");
  eq(noted.answer, "好的。\n（我记下了：不吃香菜。不想让我记，可以在 设置 → 助手记忆 里删掉。）", "回答后面补一句记了什么");

  // 关掉之后：模型调了也不记
  await live.forgetAllMemories();
  await live.updateSettings({ assistant: { memory: false } });
  const shadow: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    shadow.push(JSON.parse(req.body) as SeenRequest);
    if (shadow.length === 1) return reply({ content: null, tool_calls: [toolCall("mem_2", "remember", { kind: "fact", text: "是学生" })] });
    return reply({ content: "知道了。" });
  });
  const ignored = await ask(live, "我是学生");
  eq((await live.memories()).length, 0, "关掉后没有记下");
  check(!/我记下了/.test(ignored.answer), "也没有说记下了", ignored.answer);
  check(/关掉了/.test(String(shadow[1]?.messages.find((m) => m.role === "tool")?.content)), "告诉模型这一条没有记下");
  setNativeHttp(null);
});

await step("对建议的取舍：记下他留下了什么，之后照着排", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  // 三次建议里都有“晚上的学习”和“早上的运动”：学习他三次都去掉了
  for (let i = 0; i < 3; i += 1) await app.recordPlanFeedback("plan", [{ category: "study", start: "20:00", kept: false }, { category: "exercise", start: "07:30", kept: true }]);
  eq((await loadPlanFeedback(store)).map((f) => [f.source, f.items.map((i) => [i.category, i.slot, i.kept])]), [1, 2, 3].map(() => ["plan", [["study", "evening", false], ["exercise", "morning", true]]]), "每次取舍都记了下来");
  const taste = await loadPlanTaste(store);
  eq(taste.samples, 6, "一共反馈过 6 项");
  eq(taste.lowCombos, [{ category: "study", slot: "evening", total: 3, kept: 0 }], "至少看过 3 次、留下不到四成的组合，以后别再这样排");
  eq([isDisliked(taste, "study", "evening"), isDisliked(taste, "study", "morning"), isDisliked(taste, "exercise", "morning")], [true, false, false], "只认这一个组合");
  eq(taste.byCategory.map((c) => [c.category, c.kept, c.total]), [["study", 0, 3], ["work", 0, 0], ["exercise", 3, 3], ["other", 0, 0]], "按类别：保留了几项、给过几项");

  const insight = await buildInsight(store, settingsSchema.parse({}), new Date());
  eq(insight.taste.samples, 6, "读数据时一并读出来");
  check(describeContext(insight).includes("你对建议的取舍"), "回答会注明参考了取舍", describeContext(insight));

  // 晚上背单词是他常做的事。以前规则会放回 20:30；现在先去别的时段找
  const eveningStudy = async (target: Api) => {
    for (const date of [addDays(today, -7), addDays(today, -6), addDays(today, -4)]) {
      const event = await target.createEvent({ date, start: "20:30", end: "21:30", title: "背单词", category: "study" });
      await target.updateEvent(event.id, { status: "done" });
    }
    const { plan } = await target.plan({ text: "帮我安排明天背单词" }, () => {});
    return plan.blocks.map((b) => b.start);
  };
  const plain = freshApi();
  eq(await eveningStudy(plain), ["20:30"], "没有取舍时：放回他平时做这件事的时间");
  const learned = await eveningStudy(app);
  eq(learned.length, 1, "有的事照排");
  check(learned[0] !== undefined && toMinutes(learned[0]) < 18 * 60, "晚上的学习他三次都不要：换到别的时段", learned);

  // 填了 Key 时，口味写进排程的提示词
  await app.updateSettings({ ai: { apiKey: "test-key" } });
  const captured: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    captured.push(JSON.parse(req.body) as SeenRequest);
    return reply({ content: JSON.stringify({ date: addDays(today, 1), analysis: "", dayFocus: "", blocks: [], todos: [{ title: "背单词", category: "study" }] }) });
  });
  await app.plan({ text: "明天背单词" }, () => {});
  const system = String(captured[0]?.messages[0]?.content);
  check(/保留下来的一共 6 项/.test(system) && /学习 0\/3/.test(system) && /锻炼 3\/3/.test(system) && /基本都会被去掉的：晚上的学习/.test(system), "排程的提示词里带着他的口味", system);
  setNativeHttp(null);
});

/** 固定“现在”：2026-12-09 是周三。每日推荐跟星期几、几点有关，不能跟着真实时间跑 */
const wedAt = (hour: number, minute = 0) => new Date(2026, 11, 9, hour, minute, 0);
const DAY = "2026-12-09";

/** 两周的记录：周三、周五早上晨跑，周一、周二、周四晚上背单词；都做完了 */
async function twoWeeks(start = "20:30", end = "21:00") {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  const add = async (date: string, from: string, to: string, title: string, category: "exercise" | "study" | "work") => {
    const event = await insertEvent(store, { date, start: from, end: to, title, category }, "manual");
    await app.updateEvent(event.id, { status: "done" });
  };
  for (const date of ["2026-11-11", "2026-11-13", "2026-11-18", "2026-11-20", "2026-11-25", "2026-11-27", "2026-12-02", "2026-12-04"]) await add(date, "07:30", "08:00", "晨跑", "exercise");
  for (const date of ["2026-11-16", "2026-11-17", "2026-11-19", "2026-11-23", "2026-11-24", "2026-11-26", "2026-11-30", "2026-12-01", "2026-12-03", "2026-12-07", "2026-12-08"]) await add(date, start, end, "背单词", "study");
  return { store, app };
}
/** 再加上周三上午的周会（也都开完了） */
async function withWeeklyMeeting() {
  const { store, app } = await twoWeeks();
  for (const date of ["2026-11-18", "2026-11-25", "2026-12-02"]) await add(store, app, date, "10:00", "11:00", "开周会", "work");
  return { store, app };
}
async function add(store: ReturnType<typeof createMemoryStore>, app: Api, date: string, start: string, end: string, title: string, category: "exercise" | "study" | "work") {
  const event = await insertEvent(store, { date, start, end, title, category }, "manual");
  await app.updateEvent(event.id, { status: "done" });
}
const brief = (rec: { plan: PlanDraft } | null) => (rec ? [...rec.plan.blocks.map((b) => `${b.start}-${b.end} ${b.title}${b.eventId ? "（原有）" : ""}`), ...rec.plan.todos.map((t) => `待办 ${t.title}`)] : null);
const byStart = (events: EventItem[]) => [...events].sort((a, b) => a.start.localeCompare(b.start));

await step("每日推荐：固定在周几做的事、今天还没做的待办", async () => {
  const { app } = await twoWeeks();
  eq((await app.habits()).map((h) => [h.title, h.usualStart, h.weekdays]), [["背单词", "20:30", [1, 2, 4]], ["晨跑", "07:30", [3, 5]]], "从记录里看得出：晨跑多在周三、周五");

  // 今天是周三：晨跑放回平时的时间；这一周学习落下了，补一小段。一共两项，照他平时一天能完成多少
  const rec = await app.dailyRecommendation(wedAt(7));
  eq(brief(rec), ["07:30-08:00 晨跑", "20:30-21:00 学习 30 分钟"], "周三早上 7 点：晨跑、补一小段学习，各在平时的时间");
  check(rec !== null && rec.plan.blocks[0]?.note === "周三、周五你通常会在 07:30 做这件事" && /这一周平均每天学习 13 分钟/.test(rec.plan.blocks[1]?.note ?? ""), "每一项都说得出为什么是它、为什么是这个时间", rec?.plan.blocks);
  eq(rec && [rec.aiMode, rec.variant, rec.basedOn], ["demo", 1, ["过去 28 天的规律", "每日目标"]], "没填 Key：规则排的；照实说参考了哪些");

  // 排好的时间过去了：再打开时照着现在的时间重排，不让他对着一张过期的单子
  eq(await freshApi().dailyRecommendation(wedAt(7)), null, "什么记录都没有时不硬凑");
  const later = await app.dailyRecommendation(wedAt(9));
  eq(brief(later), ["20:30-21:00 学习 30 分钟"], "9 点再看：晨跑的时间已经过了，不再排");
  check(later !== null && later.variant === 2 && later.plan.tips.some((t) => /「晨跑」平时在 07:30，今天这个时间已经过了/.test(t)), "算第 2 版，并且提一句晨跑", later && [later.variant, later.plan.tips]);
  eq((await app.dailyRecommendation(wedAt(10)))?.variant, 2, "时间没有再过去就不重复重排");

  // 今天自己记的待办：给它找个时间，对应着原来那条
  const { app: withTodo } = await twoWeeks();
  const todo = await withTodo.createEvent({ date: DAY, start: "", end: "", untimed: true, title: "取快递", category: "other" });
  const plan = await withTodo.dailyRecommendation(wedAt(7));
  eq(brief(plan), ["07:30-08:00 晨跑", "15:00-15:30 取快递（原有）"], "今天的待办也给它找个时间");
  check(plan !== null && plan.basedOn.includes("今天的待办") && /「取快递」是之前留下的事/.test(plan.plan.analysis), "说明里讲了它会定上今天的时间", plan && [plan.basedOn, plan.plan.analysis]);
  if (!plan) return;
  const { events } = await withTodo.confirmPlan(plan.plan, wedAt(7));
  eq(byStart(events).map((e) => [e.id === todo.id, e.start, e.end, e.untimed, e.remindBeforeMin]), [[false, "07:30", "08:00", false, 15], [true, "15:00", "15:30", false, 10]], "确认后：晨跑是新建的，待办是原来那条，只是有了时间和提醒");
  eq((await withTodo.day(DAY)).events.map((e) => [e.title, e.start]), [["晨跑", "07:30"], ["取快递", "15:00"]], "今天只有这两条，没有重复的");
  await withTodo.setDailyRecommendationStatus("accepted", wedAt(7));
  eq(await withTodo.dailyRecommendation(wedAt(7)), null, "用掉了，今天不再出现");
});

await step("每日推荐：留下的事和昨天总结定的重点先排", async () => {
  const { store, app } = await withWeeklyMeeting();
  const todo = await insertEvent(store, { date: "2026-12-06", start: "", end: "", untimed: true, title: "续借图书馆的书", category: "other" }, "manual");
  const report = await insertEvent(store, { date: "2026-12-05", start: "15:00", end: "16:00", title: "整理项目周报", category: "work" }, "manual");
  await saveReview(store, reviewSchema.parse({ date: "2026-12-08", score: 75, verdict: "稳", tomorrowFocus: ["完成「整理项目周报」", "早点休息"], createdAt: "2026-12-08T22:00:00.000Z" }));

  const rec = await app.dailyRecommendation(wedAt(7));
  // 按要紧程度：没做完的待办、昨天定的重点在前，一共照他平时一天能完成多少。周报是工作，放在这类事平时的时间 10 点
  check(rec !== null && JSON.stringify(rec.plan.blocks.map((b) => [b.start, b.end, b.title, b.eventId])) === JSON.stringify([["10:00", "11:00", "整理项目周报", report.id], ["15:00", "15:30", "续借图书馆的书", todo.id]]), "留下的周报和待办都对应着原来那一条", rec?.plan.blocks);
  if (!rec) return;
  eq(rec.plan.todos.map((t) => [t.title, t.note]), [["早点休息", "昨天总结里给今天定的重点"]], "总结里没有对应安排的重点，记成待办");
  eq(rec.basedOn, ["之前没做完的待办", "昨天的总结", "过去 28 天的规律", "每日目标"], "照实说参考了哪些");
  check(rec.plan.analysis.startsWith("这几件都是之前留下的事，确认后给它们定上今天的时间。「早点休息」没有替你定时间，先放在待办里。"), "说明里只讲清单里看不出来的事：都是之前留下的、哪一件没定时间；不再把清单重复一遍", rec.plan.analysis);
  eq(rec.plan.tips, ["「开周会」平时在 10:00，今天这个时间已经过了或已经有安排，需要的话跟我说一声。", "还有 2 件可以做的事，但你最近平均每天完成 1.1 项，今天就不多排了。"], "没排进去的在提示里说一声");

  const { events } = await app.confirmPlan(rec.plan, wedAt(7));
  eq(byStart(events.filter((e) => !e.untimed)).map((e) => [e.id, e.date, e.start, e.end]), [[report.id, DAY, "10:00", "11:00"], [todo.id, DAY, "15:00", "15:30"]], "确认后：周报改到今天，待办有了时间，这两条都不是新建");
  eq(events.filter((e) => e.untimed).map((e) => e.title), ["早点休息"], "总结里那条是新建的待办");
  eq((await app.day(DAY)).events.map((e) => [e.title, e.start, e.untimed]), [["整理项目周报", "10:00", false], ["续借图书馆的书", "15:00", false], ["早点休息", "", true]], "今天：两件有了时间，加一条新的待办");
  eq([(await app.day("2026-12-06")).events.some((e) => e.id === todo.id), (await app.day("2026-12-05")).events.some((e) => e.id === report.id)], [false, false], "原来那两天不再带着它们");

  // 建议出来之后，原来那条待办被删掉了：那就照建议新建一条，不能因为找不到原来的就丢掉
  const { store: goneStore, app: gone } = await twoWeeks();
  const deleted = await insertEvent(goneStore, { date: "2026-12-06", start: "", end: "", untimed: true, title: "预约洗牙", category: "other" }, "manual");
  const before = await gone.dailyRecommendation(wedAt(7));
  await gone.deleteEvent(deleted.id);
  const revived = await gone.confirmPlan(before!.plan, wedAt(7));
  eq(byStart(revived.events).map((e) => [e.title, e.date, e.start]), [["晨跑", DAY, "07:30"], ["预约洗牙", DAY, "15:00"]], "原来的那条没了：照建议新建");
});

await step("每日推荐：记得他说过的话和对建议的取舍", async () => {
  // 说过的目标：这几天都没碰的话推一小段
  const goal = await twoWeeks();
  await goal.app.addMemory({ kind: "goal", text: "在准备考研" });
  const pushed = await goal.app.dailyRecommendation(wedAt(7));
  eq(brief(pushed), ["07:30-08:00 晨跑", "20:30-21:00 推进目标：在准备考研"], "目标归到学习，放在这类事平时的时间");
  check(pushed !== null && pushed.basedOn.includes("你让助手记住的事") && pushed.plan.blocks[1]?.note === "你说过你的目标：在准备考研", "说明是听他说的", pushed?.plan.blocks[1]);

  // 说过的固定安排正好是今天：放进去
  const gym = await twoWeeks();
  await gym.app.addMemory({ kind: "routine", text: "每周三晚上要去健身房" });
  const wednesday = await gym.app.dailyRecommendation(wedAt(7));
  eq(brief(wednesday), ["07:30-08:00 晨跑", "19:00-19:45 去健身房"], "“每周三晚上要去健身房”：今天正是周三");
  eq(wednesday?.plan.blocks[1]?.note, "你说过：每周三晚上要去健身房", "说得出为什么");
  const monday = await twoWeeks();
  await monday.app.addMemory({ kind: "routine", text: "每周三晚上要去健身房" });
  check(brief(await monday.app.dailyRecommendation(new Date(2026, 11, 14, 7)))?.every((line) => !line.includes("健身房")) === true, "周一不排周三的事");

  // 说过的习惯：“晚上 10 点以后不学习”。平时 22:15 背单词的人，学习的事都挪到 10 点之前
  const lateStudy = async (preference: boolean) => {
    const { app } = await twoWeeks("22:15", "22:45");
    await app.addMemory({ kind: "goal", text: "在准备考研" });
    if (preference) await app.addMemory({ kind: "preference", text: "晚上 10 点以后不学习" });
    return app.dailyRecommendation(wedAt(7));
  };
  const asUsual = await lateStudy(false);
  check(asUsual !== null && asUsual.plan.blocks.some((b) => b.category === "study" && toMinutes(b.start) >= 22 * 60), "平时就是这样：照常放在 22:15", asUsual && brief(asUsual));
  const earlier = await lateStudy(true);
  check(earlier !== null && earlier.plan.blocks.length > 0 && earlier.plan.blocks.every((b) => toMinutes(b.end) <= 22 * 60), "说过 10 点以后不学习：都排在 10 点之前", earlier && brief(earlier));
  check(earlier?.basedOn.includes("你让助手记住的事") === true, "参考了他说的话", earlier?.basedOn);

  // “不喜欢早上开会”：周三的周会不往早上排，并说清楚为什么
  const avoid = await withWeeklyMeeting();
  await avoid.app.addMemory({ kind: "preference", text: "不喜欢早上开会" });
  const noMeeting = await avoid.app.dailyRecommendation(wedAt(7));
  eq(brief(noMeeting), ["07:30-08:00 晨跑", "20:30-21:00 学习 30 分钟"], "周会没有排进去");
  check(noMeeting !== null && noMeeting.plan.tips.some((t) => /「开周会」平时在 10:00，但这个时段你基本不做这类事/.test(t)) && noMeeting.basedOn.includes("你让助手记住的事"), "提示里说了原因", noMeeting && [noMeeting.plan.tips, noMeeting.basedOn]);

  // 对建议的取舍：晚上的学习给过三次、三次都去掉了，不再往晚上排学习
  const taste = await withWeeklyMeeting();
  for (let i = 0; i < 3; i += 1) await taste.app.recordPlanFeedback("daily", [{ category: "study", start: "20:30", kept: false }]);
  const learned = await taste.app.dailyRecommendation(wedAt(7));
  eq(brief(learned), ["07:30-08:00 晨跑", "10:00-11:00 开周会"], "晚上的学习不再排；周会是固定安排，照旧");
  check(learned !== null && learned.plan.tips.some((t) => /「学习 30 分钟」本来想放在 20:30，但你基本不要这个时段的这类事/.test(t)) && learned.basedOn.includes("你对建议的取舍"), "提示里说了原因", learned && [learned.plan.tips, learned.basedOn]);
});

await step("每日推荐：一天一版，可以换、可以先不用、可以关掉", async () => {
  const { store: leftoverStore, app } = await withWeeklyMeeting();
  await insertEvent(leftoverStore, { date: "2026-12-06", start: "", end: "", untimed: true, title: "续借图书馆的书", category: "other" }, "manual");
  const first = await app.dailyRecommendation(wedAt(7));
  eq(brief(first), ["07:30-08:00 晨跑", "15:00-15:30 续借图书馆的书（原有）"], "第一次打开时排一版：留下的待办加一件固定安排");
  eq((await app.dailyRecommendation(wedAt(7)))?.variant, 1, "再读一次还是同一版，不重复排");
  const second = await app.regenerateDailyRecommendation(wedAt(7));
  eq(brief(second), ["10:00-11:00 开周会", "15:45-16:15 续借图书馆的书（原有）"], "换一版：留下的待办挪了时间，上一版排过的可选项让给别的");
  eq(second?.variant, 2, "算第 2 版");
  eq((await app.dailyRecommendation(wedAt(7)))?.variant, 2, "读到的也是新版");
  await app.setDailyRecommendationStatus("dismissed", wedAt(7));
  eq(await app.dailyRecommendation(wedAt(7)), null, "今天先不用了：不再出现");
  const nextDay = await app.dailyRecommendation(new Date(2026, 11, 10, 7));
  check(nextDay !== null && nextDay.variant === 1 && nextDay.date === "2026-12-10", "第二天重新排", nextDay);

  // 关掉这个功能
  await app.updateSettings({ assistant: { dailyPlan: false } });
  eq([await app.dailyRecommendation(new Date(2026, 11, 11, 7)), await app.regenerateDailyRecommendation(new Date(2026, 11, 11, 7))], [null, null], "关掉后不排");
  eq((await app.bootstrap()).settings.assistant.dailyPlan, false, "设置里存着");
  await app.updateSettings({ assistant: { dailyPlan: true } });
  check((await app.dailyRecommendation(new Date(2026, 11, 11, 7))) !== null, "再打开就恢复");

  // 今天先不用过、又把开关关了再打开：今天就能再看到，不用等到明天
  const { app: again } = await twoWeeks();
  await again.dailyRecommendation(wedAt(7));
  await again.setDailyRecommendationStatus("dismissed", wedAt(7));
  eq(await again.dailyRecommendation(wedAt(7)), null, "先不用了");
  await again.updateSettings({ assistant: { dailyPlan: false } });
  await again.updateSettings({ assistant: { dailyPlan: true } });
  const back = await again.dailyRecommendation(wedAt(7));
  check(back !== null && back.variant === 1, "关掉再打开：今天重新排一版", back);

  // 清空全部数据时一并清掉
  const store = createMemoryStore();
  const wiped = createLocalApi(Promise.resolve(store));
  await wiped.dailyRecommendation(wedAt(7));
  await wiped.recordPlanFeedback("plan", [{ category: "study", start: "20:30", kept: false }]);
  await wiped.addMemory({ kind: "fact", text: "是学生" });
  await wiped.wipeAll();
  eq([await store.kv.get("dailyPlan"), await store.kv.get("planFeedback"), await store.kv.get("memories"), await store.kv.get("chatSummary"), (await wiped.bootstrap()).settings.assistant.dailyPlan], [null, null, null, null, true], "清空全部数据时，这些也清掉；设置回到默认");
});

await step("真实模型的每日推荐：在底稿上编排，只认给过编号的行程", async () => {
  const { store, app } = await withWeeklyMeeting();
  const todo = await insertEvent(store, { date: "2026-12-06", start: "", end: "", untimed: true, title: "续借图书馆的书", category: "other" }, "manual");
  const report = await insertEvent(store, { date: "2026-12-05", start: "15:00", end: "16:00", title: "整理项目周报", category: "work" }, "manual");
  await saveReview(store, reviewSchema.parse({ date: "2026-12-08", score: 75, verdict: "稳", tomorrowFocus: ["完成「整理项目周报」"], createdAt: "2026-12-08T22:00:00.000Z" }));
  await app.updateSettings({ ai: { apiKey: "test-key" } });
  const requests: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as SeenRequest);
    return reply({
      content: JSON.stringify({
        date: DAY,
        analysis: "先把留下的周报做掉。",
        dayFocus: "周报",
        blocks: [
          { start: "16:00", end: "16:30", category: "other", title: "续借图书馆的书", eventId: todo.id },
          { start: "20:00", end: "21:00", category: "study", title: "模型自己加的事", eventId: "ev_编出来的编号" },
          { start: "14:00", end: "15:00", category: "work", title: "整理项目周报", eventId: report.id },
        ],
        todos: [{ title: "编的待办", category: "other", eventId: "ev_另一条编的" }],
      }),
    });
  });
  const rec = await app.dailyRecommendation(wedAt(7));
  check(rec !== null && rec.aiMode === "live" && rec.degraded === undefined, "用的是模型排的", rec && [rec.aiMode, rec.degraded]);
  if (!rec) return;
  eq(
    [...rec.plan.blocks].sort((a, b) => a.start.localeCompare(b.start)).map((b) => [b.start, b.title, b.eventId]),
    [["14:00", "整理项目周报", report.id], ["16:00", "续借图书馆的书", todo.id], ["20:00", "模型自己加的事", undefined]],
    "给过编号的原样带回；没给过的编号一律丢掉",
  );
  eq(rec.plan.todos.map((t) => [t.title, t.eventId]), [["编的待办", undefined]], "待办也一样");
  const system = String(requests[0]?.messages[0]?.content);
  check(system.includes(`对应行程 ${todo.id}`) && system.includes(`对应行程 ${report.id}`) && /原定 12月6日，一直没做完/.test(system) && /昨天总结里给今天定的重点/.test(system), "提示词里是本机挑出来的事：想放的时间、原因、对应哪一条", system);
  check(/【过去 28 天里的规律】/.test(system) && /不超过 2 项/.test(system) && /没给编号的不要自己编/.test(system), "带着他的规律、一天排多少、编号的规矩", system);
  eq(requests[0] && "tools" in requests[0], false, "排建议不用工具");

  // 确认后：两条是改原来的，“模型自己加的事”和那条待办才是新建
  const { events } = await app.confirmPlan(rec.plan, wedAt(7));
  eq(
    byStart(events.filter((e) => !e.untimed)).map((e) => [e.title, e.date, e.start, e.id === todo.id || e.id === report.id]),
    [["整理项目周报", DAY, "14:00", true], ["续借图书馆的书", DAY, "16:00", true], ["模型自己加的事", DAY, "20:00", false]],
    "改两条、新建一条",
  );
  eq(events.filter((e) => e.untimed).map((e) => e.title), ["编的待办"], "那条待办是新建的");
  eq((await app.day(DAY)).events.length, 4, "今天正好这四条");

  // 模型没给出能用的内容：用本机规则排的那一版，原因照实说
  setNativeHttp(async () => reply({ content: "抱歉，我排不出来。" }));
  const fallback = await app.regenerateDailyRecommendation(wedAt(7));
  check(fallback !== null && fallback.aiMode === "live" && typeof fallback.degraded === "string" && fallback.plan.blocks.length > 0, "退回本机规则排的那一版，并带上原因", fallback && [fallback.aiMode, fallback.degraded, brief(fallback)]);
  setNativeHttp(null);
});

await step("对话里说“确认”：上一轮待确认的账目真正写进账本", async () => {
  const app = freshApi();
  // 本机规则记两笔：先给出“待确认的账目”
  const proposed = await ask(app, "记一笔午饭 32，地铁 4 块");
  eq(proposed.actions.map((a) => a.kind), ["transaction", "transaction"], "先给出两笔待确认的账");
  eq((await app.ledger(today, today)).transactions.length, 0, "这时候账本里还没有");

  const confirmed = await ask(app, "确认");
  eq(confirmed.events.filter((e) => e.type === "confirmed").map((e) => (e as Extract<AgentEvent, { type: "confirmed" }>).transactions), [2], "对话里说确认：两笔写进去了");
  eq((await app.ledger(today, today)).transactions.map((t) => [t.note, t.amountCents, t.source]).sort(), [["地铁", 400, "ai"], ["午饭", 3200, "ai"]].sort(), "账本里确实有这两笔");
  check(/写进账本/.test(confirmed.answer) && /午饭/.test(confirmed.answer), "如实说存了什么", confirmed.answer);
  check(/本月支出到 36\.00 元，一共 2 笔/.test(confirmed.answer), "顺带报本月合计（程序算的，不是模型编的）", confirmed.answer);
  const again = await ask(app, "确认");
  check(/没有等你确认的内容/.test(again.answer), "再说一次确认：没有可写的了", again.answer);
  eq((await app.ledger(today, today)).transactions.length, 2, "不会重复写");

  // 先把卡片上的确认按钮用掉，对话里再说“确认”也不该再写一遍
  const other = freshApi();
  const batch = await ask(other, "记一笔咖啡 20");
  await other.commitActions(batch.actions);
  eq((await other.ledger(today, today)).transactions.length, 1, "卡片上确认写了 1 笔");
  const stale = await ask(other, "确认");
  check(/没有等你确认的内容/.test(stale.answer), "卡片确认过的那一批，不会因为一句“确认”再写一遍", stale.answer);
  eq((await other.ledger(today, today)).transactions.length, 1, "账本还是 1 笔");

  // “不要了”清掉等待中的那一批
  const dropped = freshApi();
  await ask(dropped, "记一笔打车 15");
  const cancel = await ask(dropped, "取消");
  check(/先不写进去/.test(cancel.answer), "说取消：这一批不要了", cancel.answer);
  const after = await ask(dropped, "确认");
  check(/没有等你确认的内容/.test(after.answer), "取消之后再确认，也不会补写");
  eq((await dropped.ledger(today, today)).transactions.length, 0, "账本里没有");
});

await step("对话里说“确认”：真实施工里的日程也一样，确认时不再问模型", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  let requests = 0;
  setNativeHttp(async () => {
    requests += 1;
    // 第一轮：模型要加一条不限时间的待办；第二轮：它只说等你确认
    if (requests === 1) return reply({ content: null, tool_calls: [toolCall("c1", "add_event", { title: "买牛奶" })] });
    return reply({ content: "记下了，等你确认。" });
  });
  const proposed = await ask(live, "记个待办，买牛奶");
  eq(proposed.actions.map((a) => a.kind), ["event"], "待确认的日程");
  check(/没有写|确认/.test(proposed.answer), "模型不能声称已经写好", proposed.answer);
  const before = requests;
  const confirmed = await ask(live, "好的");
  eq(requests, before, "在对话里确认：不再请求模型");
  eq(confirmed.events.filter((e) => e.type === "confirmed").map((e) => (e as Extract<AgentEvent, { type: "confirmed" }>).events), [1], "“好的”在有等确认的内容时也算确认");
  check(/加进日程/.test(confirmed.answer) && /买牛奶/.test(confirmed.answer), "如实说加了什么", confirmed.answer);
  check((await live.day(today)).events.some((e) => e.title === "买牛奶" && e.untimed), "待办真的写进去了");
  const turns = await live.chat();
  eq(turns.map((t) => t.produced.includes("actions")), [true, false], "给出待确认的那一轮记着；说确认的那一轮不重复标");
  check(/加进日程/.test(turns.at(-1)?.assistant ?? ""), "确认那一轮的回答也存进了对话记录", turns.at(-1));
  setNativeHttp(null);
});

await step("账单截图：读成一笔笔账，日期、收支、分类都对", () => {
  const parsed = coerceVisionResult(
    JSON.stringify({
      kind: "bill",
      app: "支付宝",
      summary: "一屏支付账单的交易记录",
      bills: [
        { date: "12月9日", time: "20:47", merchant: "缔美丝发艺", amount: "-30.00", type: "expense", category: "其他", account: "支付宝" },
        { date: "12月9日", time: "17:32", merchant: "新余市黄菊三津汤包", amount: 3, type: "expense", category: "餐饮", account: "支付宝" },
        { date: "12月8日", merchant: "余额宝-收益发放", amount: "+0.07", type: "income", category: "理财" },
        { date: "今天", merchant: "闲鱼寄件", amount: "5.56", type: "expense", category: "其他" },
        { merchant: "交易关闭的那笔", amount: 0, type: "expense" },
        { merchant: "没有金额" },
      ],
      notes: [],
    }),
  );
  eq(parsed.kind, "bill", "认出这是账单截图");
  eq(parsed.bills.length, 4, "读出了 4 笔；金额为 0、没有金额的不要");
  eq(parsed.bills[0] && [parsed.bills[0].merchant, parsed.bills[0].amount, parsed.bills[0].type, parsed.bills[0].time], ["缔美丝发艺", 30, "expense", "20:47"], "负数金额：支出 30");
  eq(parsed.bills[1] && [parsed.bills[1].merchant, parsed.bills[1].amount, parsed.bills[1].category], ["新余市黄菊三津汤包", 3, "餐饮"], "金额写成数字也认");
  eq(parsed.bills[2] && [parsed.bills[2].type, parsed.bills[2].amount], ["income", 0.07], "带加号的是收入");
  check(/^\d{4}-\d{2}-\d{2}$/.test(parsed.bills[0]?.date ?? ""), "只有月日的换成具体日期", parsed.bills[0]?.date);
  check(!parsed.notes.some((n) => /没有数值/.test(n)), "账单不再报“没有读出能用的数值”", parsed.notes);

  // 身体数据截图还是老样子
  const health = coerceVisionResult(JSON.stringify({ kind: "health", metrics: [{ kind: "steps", label: "步数", value: "8,634", unit: "步" }] }));
  eq([health.kind, health.metrics[0]?.value, health.bills.length], ["health", 8634, 0], "身体数据截图不受影响");
  // 什么都没读出来时如实说
  const empty = coerceVisionResult(JSON.stringify({ kind: "bill", bills: [], notes: [] }));
  check(empty.notes.some((n) => /账单截图里没有认出账目/.test(n)), "账单里一笔都没认出来时说清楚", empty.notes);
});

await step("账单截图：点一下记进账本", async () => {
  const app = freshApi();
  const before = (await app.ledger(today, today)).transactions.length;
  const actions = [
    { kind: "transaction" as const, input: { type: "expense" as const, amount: 30, category: "其他", account: "支付宝", note: "缔美丝发艺" }, summary: "支出 30 元" },
    { kind: "transaction" as const, input: { type: "expense" as const, amount: 3, category: "餐饮", account: "支付宝", note: "新余市黄菊三津汤包" }, summary: "支出 3 元" },
  ];
  const res = await app.commitActions(actions);
  eq(res.transactions.map((t) => [t.note, t.amountCents, t.type, t.category, t.source]), [["缔美丝发艺", 3000, "expense", "其他", "ai"], ["新余市黄菊三津汤包", 300, "expense", "餐饮", "ai"]], "按账单写进账本");
  eq((await app.ledger(today, today)).transactions.length, before + 2, "账本里多了这两笔");
  eq((await app.ledger(today, today)).summary.byCategory.some((c) => c.category === "餐饮"), true, "记账页按分类能看到");
  // 分类写错/为空的归到“其他”
  const fallback = await app.commitActions([{ kind: "transaction", input: { type: "expense", amount: 8, category: "理发", account: "", note: "理发" }, summary: "支出 8 元" }]);
  eq(fallback.transactions[0]?.category, "其他", "认不出的分类归到“其他”");
});

await step("语音听写：接口地址、模型和结果", async () => {
  const app = freshApi();
  await app.updateSettings({ ai: { apiKey: "test-key" } });
  const seen: SpeechRequest[] = [];
  const heard = await app.transcribeSpeech(async (req) => {
    seen.push(req);
    return { status: 200, text: JSON.stringify({ text: "记一笔午饭 20" }) };
  });
  eq(heard, "记一笔午饭 20", "听出来的就是这句话");
  eq(seen[0].url, "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions", "地址接在对话接口后面");
  eq(seen[0].model, "glm-asr-2512", "智谱默认用 glm-asr-2512");
  eq(seen[0].fields, { stream: "false" }, "智谱的听写带上 stream=false");
  eq(seen[0].apiKey, "test-key", "带上 Key");

  // 别的接口：不带 stream，模型默认 whisper-1
  const other = freshApi();
  await other.updateSettings({ ai: { apiKey: "k", baseUrl: "https://api.example.com/v1/" } });
  const otherSeen: SpeechRequest[] = [];
  const got = await other.transcribeSpeech(async (req) => {
    otherSeen.push(req);
    return { status: 200, text: JSON.stringify({ choices: [{ message: { content: "今天有点累" } }] }) };
  });
  eq(got, "今天有点累", "套在对话形状里的结果也认得");
  eq(otherSeen[0].url, "https://api.example.com/v1/audio/transcriptions", "去掉末尾的斜杠再接");
  eq([otherSeen[0].model, otherSeen[0].fields], ["whisper-1", {}], "别处默认 whisper-1，不带 stream");

  // 设置里自己填的听写模型优先
  const custom = freshApi();
  await custom.updateSettings({ ai: { apiKey: "k" }, assistant: { asrModel: "glm-asr" } });
  const customSeen: SpeechRequest[] = [];
  await custom.transcribeSpeech(async (req) => {
    customSeen.push(req);
    return { status: 200, text: JSON.stringify({ text: "好" }) };
  });
  eq(customSeen[0].model, "glm-asr", "用设置里填的听写模型");

  // 没接真实模型时不假装能听
  let message = "";
  try {
    await freshApi().transcribeSpeech(async () => ({ status: 200, text: "{}" }));
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  check(/AI 接入|API Key/.test(message), "没接真实模型时说清楚", message);
});

await step("语音听写：接口不支持、模型名不对、没听清", async () => {
  const app = freshApi();
  await app.updateSettings({ ai: { apiKey: "k" } });
  const fail = async (status: number, body: unknown): Promise<string> => {
    try {
      await app.transcribeSpeech(async () => ({ status, text: typeof body === "string" ? body : JSON.stringify(body) }));
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    return "";
  };
  check(/不支持语音听写/.test(await fail(404, { error: { message: "not found" } })), "404：接口不支持听写");
  check(/401/.test(await fail(401, { error: { message: "invalid api key", code: "1002" } })), "401：Key 不对");
  check(/余额不足/.test(await fail(429, { error: { code: "1113", message: "余额不足" } })), "429：余额不足");

  // “接口不支持听写”要能和别的错误分开：调用的人据此换成内置的离线识别
  const unsupported = async (status: number) => {
    try {
      await app.transcribeSpeech(async () => ({ status, text: "" }));
    } catch (err) {
      return isUnsupportedTranscriber(err);
    }
    return false;
  };
  eq([await unsupported(404), await unsupported(405), await unsupported(401), await unsupported(500)], [true, true, false, false], "只有 404、405 算接口不支持听写");

  // 模型名不存在：按这个接口的另一个默认名字再试一次
  const tried: string[] = [];
  const ok = await app.transcribeSpeech(async (req) => {
    tried.push(req.model);
    if (req.model === "glm-asr-2512") return { status: 400, text: JSON.stringify({ error: { code: "1211", message: "模型不存在，请检查模型代码。" } }) };
    return { status: 200, text: JSON.stringify({ text: "听到了" }) };
  });
  eq([tried, ok], [["glm-asr-2512", "glm-asr"], "听到了"], "新模型名不能用时退回老名字");

  let message = "";
  try {
    await app.transcribeSpeech(async () => ({ status: 400, text: JSON.stringify({ error: { code: "1211", message: "模型不存在" } }) }));
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  check(/听写模型/.test(message), "换来换去都不行时提示换听写模型", message);

  check(/没听清/.test(await fail(200, { text: "   " })), "空结果算没听清，不假装听见了");
  let network = "";
  try {
    await app.transcribeSpeech(async () => {
      throw new Error("连接模型接口失败：timeout");
    });
  } catch (err) {
    network = err instanceof Error ? err.message : String(err);
  }
  check(/timeout/.test(network), "网络失败原样告诉用户", network);

  // 语音对话的那几项设置
  const prefs = await app.voiceSettings();
  eq([prefs.speak, prefs.autoStop, prefs.continuous, prefs.voiceInput, prefs.asrModel], [true, true, false, "auto", ""], "默认：读回答、停顿自动发送、不连续、听写方式自动");
  await app.updateSettings({ assistant: { voiceContinuous: true, asrModel: "glm-asr", voiceInput: "offline" } });
  eq([(await app.voiceSettings()).continuous, (await app.voiceSettings()).voiceInput], [true, "offline"], "连续对话和听写方式能记住");
  check(!(await app.updateSettings({ assistant: { voiceInput: "cloud" as never } }).catch(() => null)), "听写方式只认那四种");
});

await step("语音听写选路：内置离线、手机自带、模型接口", async () => {
  const nothing = { offline: false, system: false, live: false };
  const onlyOffline: Parameters<typeof resolveVoiceInput>[1] = { offline: true, system: false, live: false };
  const offlineLive: Parameters<typeof resolveVoiceInput>[1] = { offline: true, system: false, live: true };
  const all: Parameters<typeof resolveVoiceInput>[1] = { offline: true, system: true, live: true };
  const offlineSystem: Parameters<typeof resolveVoiceInput>[1] = { offline: true, system: true, live: false };

  // 自动：手机自带的最优先，其次模型接口，最后内置的离线识别；都没填 Key 时用离线的，不用任何设置
  eq(resolveVoiceInput("auto", nothing), null, "什么都没有就不能用语音");
  eq(resolveVoiceInput("auto", onlyOffline), "offline", "没 Key、没有系统识别：用内置的离线识别");
  eq(resolveVoiceInput("auto", offlineLive), "model", "接了模型、没有系统识别：模型接口");
  eq(resolveVoiceInput("auto", offlineSystem), "system", "没 Key、有系统识别：手机自带的");
  eq(resolveVoiceInput("auto", all), "system", "什么都有：手机自带的优先");

  // 自己选的那一种：能用就用，不能用也不偷偷换成别的
  eq(resolveVoiceInput("offline", nothing), null, "选了离线识别却没有");
  eq(resolveVoiceInput("offline", onlyOffline), "offline", "选了离线识别");
  eq(resolveVoiceInput("system", onlyOffline), null, "选了手机自带的却没有");
  eq(resolveVoiceInput("system", offlineSystem), "system", "选了手机自带的");
  eq(resolveVoiceInput("model", offlineLive), "model", "选了模型接口");
  eq(resolveVoiceInput("model", onlyOffline), null, "选了模型接口却没接模型");

  for (const pref of ["auto", "offline", "system", "model"] as const) {
    check(/离线识别|听写方式/.test(voiceUnavailableNote(pref)), `用不了时告诉用户怎么办（${pref}）`, voiceUnavailableNote(pref));
  }

  // 手机自带的识别出错时的几种说法：没听到人说话不算出错
  eq([recognizerFailure(6).quiet, recognizerFailure(7).quiet, recognizerFailure(1).quiet, recognizerFailure(9).quiet], [true, true, false, false], "没听到、没听清算安静地停下");
  check(/联网/.test(recognizerFailure(2).message), "连不上服务要说它得联网", recognizerFailure(2).message);
  check(/麦克风/.test(recognizerFailure(9).message), "没给权限要说去哪里给", recognizerFailure(9).message);
  check(/代码 99/.test(recognizerFailure(99).message), "不认识的错误码把号码带出来", recognizerFailure(99).message);

  // 内置的离线识别给出的是一串一串的词：汉字之间的空格去掉，段和段之间补逗号
  eq(shapeOfflineTranscript(["记 一笔", "午饭 二十 块"]), "记一笔，午饭二十块", "去掉汉字之间的空格、段间补逗号");
  eq(shapeOfflineTranscript(["打开 wifi", "然后 关灯"]), "打开 wifi，然后关灯", "英文单词之间的空格留着");
  eq(shapeOfflineTranscript(["", "  ", "你好"]), "你好", "空的段不要");
  eq(shapeOfflineTranscript([]), "", "什么都没认出来");

  // 整理出来的句子，本机的记账规则要认得（没填 Key 时回答靠它）。说话常不带单位，数字又都是汉字
  const today = todayLocal();
  const spokenLedger = parseTransactions(shapeOfflineTranscript(["记 一笔", "午饭 二十", "地铁 四 块"]), today);
  eq(spokenLedger?.items.map((t) => [t.amount, t.note]), [[20, "午饭"], [4, "地铁"]], "离线认出来的两笔账");
  eq(spokenLedger?.ignored, 0, "“记一笔”只是开了个头，不算漏了金额的一句");
  eq(parseTransactions("记一笔咖啡十五", today)?.items.map((t) => [t.amount, t.category, t.note]), [[15, "餐饮", "咖啡"]], "说金额不带单位");
  eq(parseTransactions("记一笔，午饭二十块五", today)?.items.map((t) => [t.amount, t.note]), [[20.5, "午饭"]], "块五");
  eq(parseTransactions("记一下周三", today), null, "“周三”不是三块钱");
  eq(parseTransactions("记一下密码一二三四五", today), null, "念位数不是金额");
  eq(parseTransactions("记一笔午饭吃了两个人", today), null, "带别的单位的数不是金额");
  eq(parseTransactions("午饭二十", today), null, "没说在记账就不算");

  // 没填 Key 时，助手照着离线认出来的话把账记进待确认
  const app = freshApi();
  const spoken = await ask(app, shapeOfflineTranscript(["记 一笔", "打车 三十五 块"]));
  const action = spoken.actions[0];
  check(action?.kind === "transaction" && action.input.amount === 35, "语音说的账进了待确认", spoken.actions);
});

await step("语音朗读的文本：去掉排版、太长只读前面", () => {
  eq(speechable("好的\n- 午饭 20 元\n- 地铁 4 元"), "好的。午饭 20 元。地铁 4 元。", "分行接成句子");
  eq(speechable("**重点**：多喝水"), "重点：多喝水。", "去掉强调符号");
  eq(speechable("```\n代码\n```"), "（一段内容在屏幕上）。", "整段代码只提一句");
  const long = speechable("啊".repeat(400));
  check(long.length < 260 && /后面的内容在屏幕上看/.test(long), "太长只读前面一段", long.length);
});

await step("语音对话的圈：听、想、读、再听", async () => {
  const states: string[] = [];
  const heard: string[] = [];
  const spoken: string[] = [];
  let hushed = 0;
  let dropped = 0;
  let turn = 0;
  const loop = new VoiceLoop(
    {
      listen: async (onPhase) => {
        onPhase("listening");
        turn += 1;
        if (turn === 3) throw new VoiceStop("没听到你说话", true);
        onPhase("transcribing");
        return `第 ${turn} 句`;
      },
      reply: async (text) => {
        heard.push(text);
        return `回答 ${turn}`;
      },
      speak: async (text) => {
        spoken.push(text);
      },
      hush: async () => {
        hushed += 1;
      },
      drop: async () => {
        dropped += 1;
      },
      update: (state: VoiceState) => states.push(`${state.phase}${state.note ? `:${state.note}` : ""}`),
    },
    0,
  );
  await loop.begin(true);
  eq(heard, ["第 1 句", "第 2 句"], "连续说了两句");
  eq(spoken, ["回答 1", "回答 2"], "两句回答都读了");
  check(states.indexOf("listening") < states.indexOf("thinking") && states.indexOf("thinking") < states.indexOf("speaking"), "状态按顺序走", states);
  eq(loop.phase, "idle", "没听到人说话就停下");
  eq(loop.continuous, false, "停下之后不再自动听");
  check(states.at(-1)?.includes("没听到你说话"), "把为什么停下告诉用户", states.at(-1));
  eq(hushed + dropped, 0, "正常走完不用打断，也不用丢弃");

  // 读完之前一直停在 speaking；点了结束就回到空闲
  let release: (() => void) | null = null;
  const single = new VoiceLoop(
    {
      listen: async () => "记一笔午饭 20",
      reply: async () => "好，等你确认",
      speak: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      hush: async () => release?.(),
      drop: async () => undefined,
      update: () => undefined,
    },
    0,
  );
  const running = single.begin(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  eq(single.phase, "speaking", "把回答读出来的时候停在 speaking");
  await single.end();
  await running;
  eq(single.phase, "idle", "结束之后回到空闲");

  // 正在读的时候又点话筒：打断它，接着听下一句
  let first = true;
  const flow: string[] = [];
  const interrupt = new VoiceLoop(
    {
      listen: async () => (first ? ((first = false), "第一句") : "第二句"),
      reply: async (text) => `答 ${text}`,
      speak: () => new Promise<void>((resolve) => setTimeout(resolve, 40)),
      hush: async () => undefined,
      drop: async () => undefined,
      update: (state) => flow.push(state.phase),
    },
    0,
  );
  const firstTurn = interrupt.begin(false);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await interrupt.begin(false);
  await firstTurn;
  eq(flow.filter((p) => p === "listening").length, 2, "打断之后又听了一句");
  eq(interrupt.phase, "idle", "第二句读完就停");

  // 打断朗读的同时结束整个对话，异步停止朗读返回后不能重新开麦。
  let listens = 0;
  let releaseSpeech!: () => void;
  const speech = new Promise<void>((resolve) => { releaseSpeech = resolve; });
  const closing = new VoiceLoop({
    listen: async () => { listens += 1; return "第一句"; },
    reply: async () => "回答",
    speak: () => speech,
    hush: () => speech,
    drop: async () => undefined,
    update: () => undefined,
  });
  const started = closing.begin();
  await new Promise((resolve) => setTimeout(resolve, 0));
  eq(closing.phase, "speaking", "先进入朗读状态");
  const second = closing.begin();
  const stop = closing.end();
  releaseSpeech();
  await Promise.all([started, second, stop]);
  eq([listens, closing.phase], [1, "idle"], "打断朗读时退出，不再开麦");

  let rounds = 0;
  const gap = new VoiceLoop({
    listen: async () => { rounds += 1; return "一句"; },
    reply: async () => "答复",
    speak: async () => { setTimeout(() => { gap.continuous = false; }, 0); },
    drop: async () => undefined,
    hush: async () => undefined,
    update: () => undefined,
  }, 10);
  await gap.begin(true);
  eq([rounds, gap.phase], [1, "idle"], "两句之间关闭连续对话，下一句不自动开始");
});

await step("生活记录：自然语言与语音共用待确认流程", async () => {
  const store = createMemoryStore();
  const api = createLocalApi(Promise.resolve(store));
  const first = await ask(api, "昨晚睡了七个半小时，今天跑步三十分钟，走了八千步，打卡阅读");
  eq(first.actions.map((a) => a.kind), ["health", "health", "health", "habit"], "一次识别多项，中文数字也能说");
  eq([(await api.day(today)).records.length, (await api.habitLog()).length], [0, 0], "确认之前不落库");
  const restart = createLocalApi(Promise.resolve(store));
  const result = await ask(restart, "确认");
  check(result.events.some((e) => e.type === "confirmed" && e.entries === 4 && e.events === 0), "重启后确认写入生活数据，不生成日程", result);
  const day = await api.day(today);
  eq([day.summary.sleepHours, day.summary.workoutMinutes, day.summary.workouts[0]?.type, day.summary.steps], [7.5, 30, "跑步", 8000], "昨晚睡眠按起床日，运动类型和步数保留");
  eq((await api.day(yesterday)).summary.sleepHours, null, "昨晚的数据不重复到前一天");
  eq(await api.habitLog(), [{ title: "阅读", dates: [today] }], "习惯和日期都在本机");
  await ask(api, "确认");
  eq((await api.day(today)).summary.workoutCount, 1, "重复确认不重复记运动");
  const question = await ask(api, "昨晚睡了多久");
  check(!question.actions.length && question.answer.includes("7 小时 30 分"), "提问会回读已保存的睡眠", question.answer);
  const workout = await ask(api, "今天运动了多久");
  check(!workout.actions.length && workout.answer.includes("30 分钟"), "对话可以查运动时长", workout.answer);
  const second = await ask(api, "昨天游泳一小时十五分钟，打卡散步，今天喝水三百毫升，体重一百二十斤");
  eq(second.actions.map((a) => a.input.date), [yesterday, yesterday, today, today], "跨日分句按说出的日期切换");
  const chosen = second.actions.filter((a) => a.kind !== "habit");
  const saved = await api.commitActions(chosen, second.actions);
  eq(saved.entries, 3, "逐项勾选后可以只保存身体记录");
  await ask(api, "保存");
  eq([(await api.day(yesterday)).summary.workoutMinutes, (await api.habitLog()).length], [75, 1], "卡片确认后没有再保存未选中的习惯");
  await ask(api, "喝了0.5升水");
  await ask(api, "确认");
  const updated = (await api.day(today)).summary;
  eq([updated.waterMl, updated.weight], [800, 60], "饮水按杯相加，升和斤可转换");
  const cancel = await ask(api, "记录睡眠八小时二十分");
  eq(cancel.actions.length, 1, "可以补记精确到分钟的睡眠");
  check((await ask(api, "取消")).events.some((e) => e.type === "cancelled"), "语音取消也撤销卡片");
  await ask(api, "确认");
  eq((await api.day(today)).summary.sleepHours, 7.5, "取消不会改写睡眠");
  const overnight = await ask(api, "昨晚十一点半睡，今早七点起床");
  const sleep = overnight.actions[0];
  check(sleep?.kind === "health" && sleep.input.value === 7.5 && sleep.input.date === today, "明确的入睡、起床钟点可跨午夜换算", sleep);
  await ask(api, "取消");
  const night = await ask(api, "昨晚打卡散步，今天步数8650");
  eq(night.actions.map((a) => a.input.date), [yesterday, today], "昨晚的打卡归昨天，步数可省略后缀");
  await ask(api, "取消");
  const tomorrow = await ask(api, "提醒我明天早上八点跑步三十分钟");
  const plan = tomorrow.events.find((e) => e.type === "plan")?.plan;
  const run = plan?.blocks[0];
  eq([tomorrow.actions.length, plan?.date, run?.title, run?.start, run?.end], [0, addDays(today, 1), "跑步", "08:00", "08:30"], "未来提醒生成半小时计划，不当作已完成运动");
  const study = await ask(api, "明天八点看书一个半小时");
  eq(study.events.find((e) => e.type === "plan")?.plan.blocks[0]?.end, "09:30", "排程保留中文的一个半小时");
  await ask(api, "取消");
  for (const text of ["运动了三十多分钟", "昨天睡了二十五小时", "睡了七小时九十分", "喝水约一升", "没打卡阅读", "不要记录睡眠七小时"]) {
    const reply = await ask(api, text);
    check(!reply.actions.some((a) => a.kind === "habit" || a.kind === "health"), "概数、否定和错误时长不创建生活记录", text);
  }
  await checkRejects(() => api.commitActions([
    { kind: "habit", input: { title: "测试回滚", date: today }, summary: "打卡" },
    { kind: "health", input: { date: today, kind: "steps", value: NaN, label: "步数", unit: "步", workoutType: "" }, summary: "损坏的步数" },
  ]), /没有保存/, "混合批次保存失败时报错");
  eq((await api.habitLog()).length, 1, "事务回滚前一条已经处理的打卡");
  await ask(api, "打卡冥想");
  await api.clearChat();
  await ask(api, "确认");
  eq((await api.habitLog()).length, 1, "清空对话后不再提交已经看不到的打卡");
});

await step("习惯打卡：跨日、连续记录、个性化与分项迁移", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  await app.changeHabit({ type: "add", title: "  拉伸 " });
  await checkRejects(() => app.changeHabit({ type: "add", title: "拉 伸" }), /已经有/, "同名习惯不重复添加");
  await checkRejects(() => app.changeHabit({ type: "check", title: "拉伸", date: addDays(today, 1), done: true }), /过去/, "未来不能提前打卡");
  for (const delta of [-9, -3, -2, -1, -1]) await app.changeHabit({ type: "check", title: "拉伸", date: addDays(today, delta), done: true });
  const info = await buildInsight(store, settingsSchema.parse({}));
  eq(info.checkins[0], { title: "拉伸", done: false, week: 3, streak: 3 }, "连续到昨天，近七天不含更早的记录");
  check(describeContext(info).includes("习惯打卡"), "对话说明包含习惯依据");
  check((await ask(app, "给我点建议")).answer.includes("拉伸"), "本地建议参考最近的打卡");
  await ask(app, "打卡拉伸，打卡拉伸");
  await ask(app, "确认");
  const stats = await ask(app, "我的打卡情况");
  check(stats.answer.includes("连续 4 天") && !stats.actions.length, "查打卡情况不会再记一条", stats.answer);
  await app.changeHabit({ type: "check", title: "拉伸", date: yesterday, done: false });
  eq((await buildInsight(store, settingsSchema.parse({}))).checkins[0].streak, 1, "撤销昨天的打卡会重算连续天数");
  const exported = await app.exportSelectedBundle(false, ["habits"]);
  eq(Object.keys(exported.bundle.sections), ["habits"], "只导出打卡不夹带其他生活数据");
  const other = freshApi();
  await other.saveRecords([{ kind: "sleep_hours", date: today, value: 7, label: "睡眠" }]);
  const input = await other.readBackup(JSON.stringify(exported.bundle));
  eq([input.preview.groups, input.preview.habits], [["habits"], 1], "预览按习惯数量显示");
  await other.importBackup(input, "replace");
  eq(await other.habitLog(), await app.habitLog(), "换机后保存全部历史打卡");
  eq((await other.day(today)).summary.sleepHours, 7, "只覆盖习惯不影响睡眠");
  await other.changeHabit({ type: "check", title: "拉伸", date: yesterday, done: true });
  await other.importBackup(input, "merge");
  eq((await other.habitLog())[0].dates.length, 5, "合并同名习惯时保留双方日期并去重");
  const bad = await other.readBackup(JSON.stringify({ ...exported.bundle, sections: { habits: [{ title: "拉伸", dates: ["2026-02-30"] }] } }));
  await checkRejects(() => other.importBackup(bad, "replace"), /损坏/, "无效日期不能用来覆盖打卡");
  const legacy = (await app.exportBundle(false)).bundle;
  eq(legacy.habits, await app.habitLog(), "完整备份包含习惯和打卡日期");
  const older = await other.readBackup(JSON.stringify({ ...legacy, habits: undefined }));
  await other.importBackup(older, "replace");
  eq((await other.habitLog())[0].dates.length, 5, "覆盖旧版备份时，未包含的习惯记录保留");
  const blank = await other.readBackup(JSON.stringify({ ...exported.bundle, sections: { habits: [] } }));
  await other.importBackup(blank, "replace");
  eq(await other.habitLog(), [], "明确选择空习惯分组可以覆盖");
  await app.wipeAll();
  eq(await app.habitLog(), [], "清空全部数据包括打卡");
});

await step("打卡和运动数据影响每日建议", async () => {
  const { app } = await twoWeeks();
  await app.changeHabit({ type: "add", title: "晨跑" });
  await app.changeHabit({ type: "check", title: "晨跑", date: DAY, done: true });
  await app.saveRecords([{ kind: "workout", date: DAY, value: 50, label: "晨跑", workoutType: "跑步", unit: "分钟" }]);
  const rec = await app.dailyRecommendation(wedAt(7));
  check(rec !== null && !rec.plan.blocks.some((b) => b.category === "exercise") && rec.basedOn.includes("习惯打卡"), "已打卡且运动达标，不重复建议晨跑或补运动", rec);
  eq((await app.day(DAY)).events.length, 0, "打卡不会写入日程");
});

await step("日记：只存纯文本，处理跨页编辑、单项备份和旧备份", async () => {
  const app = freshApi();
  const other = freshApi();
  const note = { date: yesterday, group: "旅行", title: "慢车", text: "  第一行\n<b>窗外是树</b>\n# 第二行\n" };
  const first = await app.saveDiary(note);
  eq((await app.readDiary(first)).text, note.text, "缩进、换行和标签原样保留");
  check(!("text" in first), "目录没有正文");
  await checkRejects(() => app.saveDiary({ ...note, text: "  \n" }), /正文/, "空正文不能保存");
  await checkRejects(() => app.saveDiary({ ...note, date: "2026-02-29" }), /日期/, "拒绝不存在的日期");
  await checkRejects(() => app.saveDiary({ ...note, text: {} as string }), /正文/, "不接受富文本对象");
  const changed = await app.saveDiary({ ...note, group: "出行" }, first);
  eq((await app.diaryIndex()).length, 1, "改组是更新，不另建日记");
  await checkRejects(() => app.deleteDiary(first), /修改/, "旧页面不能删除其他页面刚改的日记");
  await checkRejects(() => app.saveDiary(note, first), /修改/, "旧草稿不能覆盖新内容");
  const { bundle } = await app.exportSelectedBundle(false, ["diary"]);
  eq(Object.keys(bundle.sections), ["diary"], "单独导出日记");
  check(!JSON.stringify(await app.exportSelectedBundle(false, ["reviews", "chat"])).includes("窗外是树"), "回顾和聊天备份不包含日记");
  const parsed = await other.readBackup(JSON.stringify(bundle));
  eq(parsed.preview.diary, 1, "日记导入预览数量");
  await other.importBackup(parsed, "replace");
  await other.importBackup(parsed, "merge");
  eq((await other.diaryIndex()).length, 1, "重复合并不重复写入");
  const copy = await other.readDiary((await other.diaryIndex())[0]);
  eq(copy.text, note.text, "分项恢复保留正文");
  eq(copy.group, "出行", "分项恢复保留分组");
  const full = (await app.exportBundle(false)).bundle;
  eq(full.diary[0].text, note.text, "完整备份保留正文");
  const legacy = await other.readBackup(JSON.stringify({ ...full, diary: undefined }));
  await other.importBackup(legacy, "replace");
  eq((await other.diaryIndex()).length, 1, "旧备份覆盖不能清空日记");
  const bad = await other.readBackup(JSON.stringify({ ...full, diary: [{ ...copy, text: null }] }));
  await checkRejects(() => other.importBackup(bad, "replace"), /损坏/, "损坏的备份不能覆盖");
  const blank = await other.readBackup(JSON.stringify({ ...full, diary: [] }));
  await other.importBackup(blank, "replace", ["diary"]);
  eq(await other.diaryIndex(), [], "明确选择空分类可以覆盖");
  await app.deleteDiary(changed);
  eq(await app.diaryIndex(), [], "删除后目录和正文不可读");
  await checkRejects(() => app.readDiary(changed), /删除/, "旧引用不可再读");
  await app.saveDiary(note);
  await app.wipeAll();
  eq(await app.diaryIndex(), [], "清空本机时清除日记");
});

await step("日记授权：只允许指定日期和分组，日记问答不沉淀到普通对话", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  const note = { date: today, group: "生活", title: "小记", text: "榕树下的蓝围巾" };
  const chosen = await app.saveDiary(note);
  const past = await app.saveDiary({ ...note, date: yesterday, text: "昨天的橘子" });
  const work = await app.saveDiary({ ...note, group: "工作", text: "周会纪要" });
  const second = await app.saveDiary({ ...note, group: "读书", text: "第九章" });
  const scope: DiaryScope = { target: "demo", from: today, to: today, groups: ["生活"], entries: [chosen] };
  const events: AgentEvent[] = [];
  const askWith = (selection: DiaryScope) => app.agent("记住我喜欢松鼠，日记写了什么？", (e) => events.push(e), selection);
  await askWith(scope);
  const local = JSON.stringify(events);
  check(local.includes(note.text) && !/橘子|周会纪要|第九章/.test(local), "本机规则只给出选中日记的摘录");
  await checkRejects(() => askWith({ ...scope, entries: [work] }), /范围/, "范围外的分组不能读");
  await checkRejects(() => askWith({ ...scope, entries: [past] }), /范围/, "范围外的日期不能读");
  await checkRejects(() => askWith({ ...scope, groups: [] }), /范围/, "空分组不能放宽为全部");
  await checkRejects(() => askWith({ ...scope, to: yesterday }), /范围/, "错误的日期范围被拒绝");
  const network: string[] = [];
  const generated: DeviceRequest[] = [];
  setDeviceTextGenerator(async (request) => { generated.push(request); return "本机日记结果"; });
  setNativeHttp(async (request) => { network.push(request.body); return reply({ content: "云端日记结果" }); });
  try {
    await app.updateSettings({ ai: { provider: "device", apiKey: "test-key" } });
    await askWith({ ...scope, target: "device" });
    check(generated[0].prompt.includes(note.text) && !/橘子|纪要|第九章/.test(generated[0].prompt), "本机模型只接收授权正文");
    const long = await app.saveDiary({ ...note, text: "松".repeat(2000) });
    await checkRejects(() => askWith({ ...scope, target: "device", entries: [long] }), /长度/, "本机超长不截断、不转发");
    eq(network.length, 0, "本机模式没有网络请求");
    await app.updateSettings({ ai: { provider: "auto" } });
    await checkRejects(() => askWith({ ...scope, target: "device" }), /模型/, "更换模型后不能沿用授权");
    const { settings, aiMode } = await app.bootstrap();
    const cloud = { ...scope, target: diaryTarget(aiMode, settings.ai), from: yesterday, entries: [chosen, past, second], groups: ["生活", "读书"] };
    await askWith(cloud);
    eq(network.length, 1, "只有经授权的云端问答发出请求");
    check([note.text, "第九章", "昨天的橘子"].every((t) => network[0].includes(t)), "多组与日期两端均可读取");
    check(!/周会纪要|松松松/.test(network[0]) && !JSON.parse(network[0]).tools, "云端无未选日记、无工具权限");
    eq(await app.chat(), [], "日记问答不进入持久历史");
    eq(await app.memories(), [], "日记问题不生成长期记忆");
    const get = store.kv.get;
    let reads = 0;
    store.kv.get = (key) => { if (key.startsWith("diary")) reads++; return get(key); };
    await ask(app, "陪我聊聊天");
    eq(reads, 0, "普通对话不调用日记读取");
    check(!/蓝围巾|喜欢松鼠|日记结果|周会纪要/.test(network[1]), "下一轮提示词中没有之前的日记与问答");
    await app.saveDiary({ ...note, text: "更新后的日记" }, chosen);
    await checkRejects(() => askWith(cloud), /修改/, "选中后修改的日记不会传给模型");
    await app.updateSettings({ ai: { baseUrl: "https://other.example.org/v1", apiKey: "test-key" } });
    await checkRejects(() => askWith(cloud), /模型/, "更换云端地址后原授权失效");
    eq(network.length, 2, "拒绝过期的授权不产生请求");
  } finally {
    setNativeHttp(null);
    setDeviceTextGenerator(null);
  }
});

// ───────────── 回忆：搜索和时间线 ─────────────

await step("回忆：搜日程、账目和总结，日记要自己打开开关才搜", async () => {
  const app = freshApi();
  await app.createEvent({ date: addDays(today, -40), start: "14:00", end: "15:00", title: "牙医复查", note: "带医保卡", category: "other" });
  await app.createEvent({ date: addDays(today, -3), start: "", end: "", untimed: true, title: "买牙线", category: "other" });
  await app.createTransaction({ type: "expense", amount: 280, category: "医疗", note: "看牙", date: addDays(today, -40) });
  await app.createTransaction({ type: "expense", amount: 20, category: "餐饮", note: "午饭", date: addDays(today, -1) });
  await app.saveDiary({ date: addDays(today, -2), group: "生活", title: "牙疼", text: "今天牙有点疼，约了周五看牙。" });

  const plain = await app.search("牙");
  eq(plain.hits.map((h) => [h.kind, h.title]), [["event", "买牙线"], ["event", "牙医复查"], ["transaction", "看牙"]], "新的在前，日程、待办、账目都找得到");
  eq(plain.counts, { event: 2, transaction: 1, review: 0, diary: 0 }, "每类各几条");
  eq(plain.diary, false, "默认不搜日记");
  eq((await app.search("牙 医保")).hits.map((h) => h.title), ["牙医复查"], "几个词都要出现，备注里也算");
  eq((await app.search("   ")).hits, [], "只有空白时不搜");
  eq((await app.search("没有这个词")).hits, [], "找不到时是空的");
  check((await app.search("医保")).hits[0]?.snippet.includes("医保"), "片段里带着命中的词");

  const withDiary = await app.search("牙", { diary: true });
  eq(withDiary.hits.filter((h) => h.kind === "diary").map((h) => [h.title, h.group, typeof h.revision]), [["牙疼", "生活", "string"]], "打开开关后日记也找得到，带着打开它要用的版本号");
  eq(withDiary.counts.diary, 1, "日记一条");
  eq((await app.search("牙", { diary: true })).hits.length, 4, "再搜一次还是这些");

  const day = await app.timeline(addDays(today, -40));
  eq(day.entries.map((e) => [e.kind, e.title, e.detail]), [["event", "牙医复查", "14:00–15:00 · 还没做 · 带医保卡"], ["transaction", "看牙", "支出 280.00 元 · 医疗"]], "那一天的日程和账目");
  const diaryDay = await app.timeline(addDays(today, -2));
  eq(diaryDay.entries.map((e) => [e.kind, e.title, e.detail, typeof e.revision]), [["diary", "牙疼", "生活 · 14 字", "string"]], "时间线里的日记只看目录，不读正文");
  if (!today.endsWith("-02-29")) {
    const lastYear = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
    await app.createEvent({ date: lastYear, start: "09:00", end: "10:00", title: "去年的今天", category: "other" });
    eq((await app.timeline(today)).yearsAgo.map((y) => [y.date, y.entries.map((e) => e.title)]), [[lastYear, ["去年的今天"]]], "往年今日");
  }

  const store = createMemoryStore();
  await insertEvent(store, { date: today, start: "09:00", end: "10:00", title: "去看牙医", category: "other" }, "manual");
  await saveReview(store, { id: "", date: today, score: 80, verdict: "很充实", sections: [], highlights: ["按时去看了牙医"], advice: [], tomorrowFocus: [], model: "demo", createdAt: new Date().toISOString(), updatedAt: "" });
  eq((await searchRecords(store, "按时")).hits.map((h) => [h.kind, h.title]), [["review", "很充实"]], "总结里的亮点也找得到");
  eq((await searchLoose(store, "去看牙医")).hits.map((h) => h.title), ["去看牙医"], "整段找得到");
  eq((await searchLoose(store, "看牙齿")).hits.map((h) => h.title), ["去看牙医"], "整段找不到时，拿开头两个字再碰一下");
  eq((await searchLoose(store, "飞")).hits, [], "只有两个字以下的不再碰");
});

await step("回忆：助手帮着找记录，但不找日记", async () => {
  const app = freshApi();
  await app.createEvent({ date: addDays(today, -40), start: "14:00", end: "15:00", title: "牙医复查", category: "other", status: "done" });
  await app.createEvent({ date: addDays(today, -3), start: "", end: "", untimed: true, title: "买牙线", category: "other" });
  await app.createTransaction({ type: "expense", amount: 280, category: "医疗", note: "看牙", date: addDays(today, -40) });
  await app.saveDiary({ date: today, group: "生活", title: "", text: "今天想起该去看牙了。" });

  eq([searchKeyword("上次去看牙是什么时候"), searchKeyword("帮我找一下看牙的记录"), searchKeyword("我有没有记过牙医")], ["看牙", "看牙", "牙医"], "从一句话里取出要找的事");
  const last = await ask(app, "上次看牙是什么时候");
  check(/最近一次是/.test(last.answer) && /「看牙」/.test(last.answer), "问“上次是什么时候”，先把最近的一次摆出来", last.answer);
  check(!/今天想起该去看牙/.test(last.answer), "回答里没有日记正文", last.answer);
  const found = await ask(app, "找一下和牙有关的记录");
  check(/买牙线/.test(found.answer) && /牙医复查/.test(found.answer) && !/今天想起该去看牙/.test(found.answer), "相关的日程都列出来，日记不出现", found.answer);
  const diary = await ask(app, "找一下关于牙的日记");
  check(/日记我不找/.test(diary.answer) && /也搜日记/.test(diary.answer), "让它找日记时，说明到哪里自己搜", diary.answer);
  const arranged = await ask(app, "帮我安排一下，先查一下资料再写周报");
  check(!/没找到和/.test(arranged.answer), "安排事情时不会被当成找记录", arranged.answer);
  const nothing = await ask(app, "搜一下飞艇");
  check(/没找到和「飞艇」有关/.test(nothing.answer), "找不到时照实说", nothing.answer);
  eq((await app.chat()).length, 5, "找记录的这几轮都记进了对话记录");
});

await step("回忆：云端模型的找记录工具不碰日记", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  await live.createEvent({ date: addDays(today, -10), start: "", end: "", untimed: true, title: "预约体检", category: "other" });
  await live.saveDiary({ date: today, group: "生活", title: "体检", text: "今天想起要体检。" });
  const requests: SeenRequest[] = [];
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as SeenRequest);
    if (requests.length === 1) return reply({ content: null, tool_calls: [toolCall("call_1", "search_records", { keyword: "体检" })] });
    return reply({ content: "你十天前记过一条待办「预约体检」。" });
  });
  try {
    const res = await ask(live, "上次体检是什么时候");
    const toolText = String(requests[1].messages.find((m) => m.role === "tool")?.content ?? "");
    check(/预约体检/.test(toolText) && !/今天想起要体检/.test(toolText), "工具只交还日程，不交还日记正文", toolText);
    check(/不搜索日记/.test(String(requests[0].messages[0]?.content)), "提示词里写明日记不让助手读");
    eq(res.actions, [], "找记录不产生待确认的操作");
  } finally {
    setNativeHttp(null);
  }
});

// ───────────── 周报、月报 ─────────────

await step("周报月报：按周、按月汇总，要点只写算得出来的", async () => {
  const app = freshApi();
  const monday = addDays(today, -((parseDateKey(today).getDay() + 6) % 7));
  const lastMonday = addDays(monday, -7);
  const event = (date: string, title: string, status: "done" | "pending") => app.createEvent({ date, start: "09:00", end: "10:00", title, category: "study", status });
  // 今天一定在本周和本月里，所以这一周的数据是确定的
  await event(today, "背单词", "done");
  await event(today, "跑步", "done");
  await event(today, "读论文", "pending");
  await event(lastMonday, "上周的事一", "done");
  await event(lastMonday, "上周的事二", "pending");
  await event(lastMonday, "上周的事三", "pending");
  await app.createTransaction({ type: "expense", amount: 20, category: "餐饮", note: "午饭", date: today });
  await app.createTransaction({ type: "expense", amount: 4, category: "交通", note: "地铁", date: today });
  await app.changeHabit({ type: "add", title: "睡前阅读" });
  await app.changeHabit({ type: "check", title: "睡前阅读", date: today, done: true });
  const weekDays = Math.round((parseDateKey(today).getTime() - parseDateKey(monday).getTime()) / 86_400_000) + 1;

  const week = await app.report("week");
  check(week !== null, "本周有报告");
  if (week) {
    eq([week.from, week.to, week.label], [monday, today, `本周（${fmtDateCN(monday)}至今）`], "本周从周一起，到今天为止");
    eq([week.events.total, week.events.done, week.events.percent, week.events.previousPercent], [3, 2, 67, 33], "排了几项、完成几项、完成率，和上一期比");
    eq(week.habits.map((h) => [h.title, h.done, h.days]), [["睡前阅读", 1, weekDays]], "习惯打卡按这一期的天数算");
    eq([week.ledger.expenseCents, week.ledger.count, week.ledger.recordDays, week.ledger.previousDailyCents], [2400, 2, 1, null], "账目合计；上一期没有账目时不比");
    eq(week.notes[0], "排了 3 项，完成了 2 项（67%），比上一期的 33% 高了 34 个百分点。", "要点里的数字都算得出来");
    check(week.notes.includes(`习惯打卡：「睡前阅读」1/${weekDays} 天。`), "习惯一句", week.notes);
    const daily = (24 / weekDays).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    check(week.notes.includes(`支出 24.00 元，1 天有账目，日均 ${daily} 元，花得最多的是餐饮（20.00 元，占 83%）。`), "账目一句", week.notes);
    check(!week.notes.some((n) => /身体|总结|日记/.test(n)), "没有的数据不提", week.notes);
  }

  // 上周那三天可能落在本月，也可能落在上个月，看今天是几号
  const lastWeekMonth = lastMonday.slice(0, 7);
  const month = await app.report("month");
  check(month !== null, "本月有报告");
  if (month) eq([month.from, month.to, month.events.total, month.events.previousPercent], [`${today.slice(0, 7)}-01`, today, lastWeekMonth === today.slice(0, 7) ? 6 : 3, lastWeekMonth === today.slice(0, 7) ? null : 33], "本月：范围到今天为止，上个月没排过事时完成率是 null");

  const last = await app.report("week", lastMonday);
  check(last !== null && last.events.total === 3 && last.events.percent === 33 && last.to === addDays(lastMonday, 6), "上周的报告是完整的七天");
  eq(await app.report("week", addDays(today, 14)), null, "还没开始的那一周没有报告");

  const empty = await freshApi().report("week");
  eq(empty?.notes, ["这段时间还没有任何记录。"], "什么都没记时只有一句");
  // 不看今天是几号都要成立：上一期一件事都没排时，完成率是“没有”，不是 0
  eq([empty?.events.percent, empty?.events.previousPercent], [null, null], "什么都没排时，这一期和上一期的完成率都是“没有”");
  const onlyNow = freshApi();
  await onlyNow.createEvent({ date: today, start: "09:00", end: "10:00", title: "只有这一期", category: "study", status: "done" });
  eq([(await onlyNow.report("week"))?.events.previousPercent, (await onlyNow.report("month"))?.events.percent], [null, 100], "上一期没排过事时不和它比；这一期的完成率照算");

  const asked = await ask(app, "这周总结");
  check(/排了 3 项，完成了 2 项（67%）/.test(asked.answer) && /计划 → 更多 → 周报/.test(asked.answer), "问助手，它照着要点念", asked.answer);
  check(/排了 3 项，完成了 1 项（33%）/.test((await ask(app, "上周总结")).answer), "问上周，按上周的算");
  const monthly = await ask(app, "来份月报");
  check(/排了 \d+ 项，完成了 \d+ 项/.test(monthly.answer) && /月报/.test(monthly.answer), "月报按月算", monthly.answer);
  const task = await ask(app, "明天下午整理周报");
  check(!/排了 \d+ 项，完成了/.test(task.answer), "“整理周报”是在安排一件事，不是要看周报", task.answer);
});

// ───────────── 分享到拾光 ─────────────

await step("分享到拾光：没认出事项的文字不留底", async () => {
  const app = freshApi();
  const plain = await app.ingestNotification({ title: "", text: "今晚的落日很好看，风也温柔。", origin: "share" });
  eq(plain.item.status, "ignored", "没有带时间的事项");
  await app.dropInbox(plain.item.id);
  eq(await app.inbox(), [], "丢掉之后收件箱里没有它");
  const withEvent = await app.ingestNotification({ title: "", text: "【提醒】明天上午 10 点到社区医院复诊，记得带卡。", origin: "share" });
  check(withEvent.item.status === "pending" && withEvent.item.origin === "share", "带时间的认出来了，来路只写“别的应用分享”", withEvent.item);
  await app.dropInbox("nb_不存在");
  eq((await app.inbox()).length, 1, "丢一条不存在的，不出错也不影响别的");
  await app.acceptInbox(withEvent.item.id, {});
  await app.dropInbox(withEvent.item.id);
  eq((await app.inbox()).map((i) => i.status), ["accepted"], "已经加进日程的那条留着：日程的来路靠它");
});

// ───────────── 目标：拆成几步 ─────────────

await step("目标：从一句话里认出目标和期限", () => {
  const start = parseDateKey(today);
  const monthEnd = todayLocal(new Date(start.getFullYear(), start.getMonth() + 1, 0));
  const goal = (text: string) => {
    const r = parseGoal(text, today);
    return r && [r.goal, r.deadline, r.deadlineGiven];
  };
  eq(goal("我想在三个月内跑完十公里，帮我拆成步骤"), ["跑完十公里", todayLocal(new Date(start.getFullYear(), start.getMonth() + 3, start.getDate())), true], "目标不带“我想”和期限，期限三个月后");
  eq(goal("帮我把跑完十公里拆成几步"), ["跑完十公里", addDays(today, 28), false], "没说期限按四周算");
  eq(goal("十天之内减掉两公斤，分成几步来做")?.slice(1), [addDays(today, 10), true], "几天之内");
  eq(goal("明年去日本，分阶段")?.[1], `${start.getFullYear() + 1}-12-31`, "明年");
  eq(goal("这个月底跑量到 80 公里，帮我拆成几步")?.[1], monthEnd, "月底");
  eq(goal("我要在 1 月 5 日前交论文，帮我拆解一下")?.[1], today.endsWith("-01-05") || today > `${start.getFullYear()}-01-05` ? `${start.getFullYear() + 1}-01-05` : `${start.getFullYear()}-01-05`, "今年的这一天过了，说的是明年");
  eq([goal("目标：学会做十道菜，分阶段进行")?.[0], goal("跑完十公里这个目标帮我拆一下")?.[0], goal("我要在 1 月 5 日前交论文，帮我拆解一下")?.[0]], ["学会做十道菜", "跑完十公里", "交论文"], "“拆”的动作在目标前面、后面都认得");
  eq([goal("帮我把这个目标拆成几步"), goal("这个目标怎么拆"), goal("我想拆开看看")], [null, null, null], "没说出目标本身时不乱猜");
  eq(
    [isGoalPlanQuery("买了个拆装玩具 50 块"), isGoalPlanQuery("帮我制定一个学习计划"), isGoalPlanQuery("先别拆，我自己来"), isGoalPlanQuery("跑完十公里，拆一下"), isGoalPlanQuery("把学会游泳分成四个阶段")],
    [false, false, false, true, true],
    "是不是要把目标拆成几步",
  );
  eq([isGoalProgressQuery("我的目标进展怎么样"), isGoalProgressQuery("我有什么目标"), isGoalProgressQuery("今天有什么安排")], [true, true, false], "是不是在问进展");
});

await step("目标：本机规则拆不了步骤，照实说，不替用户编", async () => {
  const app = freshApi();
  const res = await ask(app, "我想在三个月内跑完十公里，帮我拆成步骤");
  check(/本机规则做不了/.test(res.answer) && !/拆成了 \d+ 步/.test(res.answer), "说明自己拆不了", res.answer);
  eq(res.actions, [], "没有待确认的操作");
  check(/把「跑完十公里」记成了你的一个目标/.test(res.answer), "目标还是记下来了", res.answer);
  eq((await app.memories()).map((m) => [m.kind, m.text]), [["goal", "跑完十公里"]], "记成一条目标");
  eq((await app.report("week"))?.goals, [{ title: "跑完十公里", total: 0, done: 0, next: null }], "还没拆出步骤的目标也列在周报里");
  check(/跑完十公里：还没拆出步骤/.test((await ask(app, "我的目标进展怎么样")).answer), "问进展时照实说", (await app.chat()).at(-1)?.assistant);
  const unnamed = await ask(app, "帮我拆成几步");
  check(/没听出来你想拆的是哪个目标/.test(unnamed.answer), "没说目标时请他再说一遍", unnamed.answer);
  const day = await ask(app, "帮我拆一下明天的事");
  check(!/没听出来你想拆的是哪个目标/.test(day.answer), "“拆一下明天的事”是在排某一天，不是拆目标", day.answer);
  const toy = await ask(app, "买了个拆装玩具 50 块");
  eq(toy.actions.map((a) => a.kind), ["transaction"], "“拆装玩具”是一笔账");

  // 关掉了“记住对话里说的话”：目标不进记忆，但也不瞒着
  const quiet = freshApi();
  await quiet.updateSettings({ assistant: { memory: false } });
  const off = await ask(quiet, "把学会游泳分成四个阶段");
  check(!/记成了/.test(off.answer) && /本机规则做不了/.test(off.answer), "不记也不说记了", off.answer);
  eq(await quiet.memories(), [], "记忆里没有多出东西");
});

await step("目标：本机模型拆出步骤，日期由应用核对，确认后才写入", async () => {
  const app = freshApi();
  await app.updateSettings({ ai: { provider: "device" } });
  const requests: DeviceRequest[] = [];
  setDeviceTextGenerator(async (r) => {
    requests.push(r);
    return '{"steps":[{"title":"买一双跑鞋","days":0},{"title":"快走 3 公里","days":"7"},{"title":"慢跑 5 公里","days":5},{"title":"跑完十公里","days":900},{"title":"没有日子"},{"title":"","days":3}]}';
  });
  try {
    const res = await ask(app, "帮我把跑完十公里拆成几步");
    eq(requests.length, 1, "只问了一次本机模型");
    check(requests[0].prompt.includes("目标：跑完十公里") && requests[0].prompt.includes(`0 到 28 之间`) && !requests[0].system?.includes("跑完十公里"), "提示词里只有目标、今天和期限的天数", requests[0].prompt);
    eq(requests[0].temperature, 0.2, "拆步骤要稳，温度调低");
    const label = (date: string, title: string) => `${fmtDateCN(date)}（${weekdayLabel(date)}）待办 ${title}`;
    eq(
      res.actions.map((a) => a.summary),
      [label(today, "买一双跑鞋"), label(addDays(today, 5), "慢跑 5 公里"), label(addDays(today, 7), "快走 3 公里"), label(addDays(today, 28), "跑完十公里")],
      "按日期排好；太晚的挪到期限上，没有日子的丢掉",
    );
    check(
      res.actions.every((a) => a.kind === "event" && a.input.untimed && a.input.note === "目标：跑完十公里" && a.input.remindBeforeMin === 0 && a.input.category === "other"),
      "每一步是不限时间的待办，不提醒，备注第一行写着目标",
      res.actions,
    );
    check(/拆成了 4 步/.test(res.answer) && /你没说期限，我先按四周排/.test(res.answer) && /确认后才写入/.test(res.answer), "说清几步、期限是自己定的、还没写入", res.answer);
    eq((await app.events(today, addDays(today, 60))).length, 0, "确认之前什么都没写入");

    const confirmed = await ask(app, "确认");
    check(confirmed.events.some((e) => e.type === "confirmed" && e.events === 4), "确认后写入四条", confirmed.events);
    const saved = await app.events(today, addDays(today, 60));
    for (const title of ["买一双跑鞋", "慢跑 5 公里"]) await app.updateEvent(saved.find((e) => e.title === title)!.id, { status: "done" });
    eq((await app.report("week"))?.goals, [{ title: "跑完十公里", total: 4, done: 2, next: { date: addDays(today, 7), title: "快走 3 公里", overdue: false } }], "周报里的目标进展按日程算");
    const progress = await ask(app, "我的目标进展怎么样");
    check(/跑完十公里：4 步做完了 2 步，下一步是 .+「快走 3 公里」/.test(progress.answer), "问进展时照着记录说", progress.answer);
    check(requests.length === 1, "问进展不用再问模型");
  } finally {
    setDeviceTextGenerator(null);
  }
});

await step("目标：本机模型拆不出来、被打断时照实说", async () => {
  const app = freshApi();
  await app.updateSettings({ ai: { provider: "device" } });
  setDeviceTextGenerator(async () => "我不知道该怎么拆。");
  try {
    const res = await ask(app, "两周内学会做红烧肉，帮我拆成几步");
    check(/本机模型这次没拆出能用的步骤/.test(res.answer) && !res.actions.length, "没拆出来就直说", res.answer);
    check(/记成了你的一个目标/.test(res.answer), "目标还是记下来了", res.answer);
  } finally {
    setDeviceTextGenerator(null);
  }
  setDeviceTextGenerator(async () => '{"steps":[{"title":"第一步","days":1}]}');
  try {
    const one = await ask(app, "一个月内练出腹肌，拆成几步");
    check(/没拆出能用的步骤/.test(one.answer) && !one.actions.length, "只有一步能用时不算拆出来", one.answer);
  } finally {
    setDeviceTextGenerator(null);
  }
  setDeviceTextGenerator(async () => {
    throw new Error("已取消生成");
  });
  try {
    const before = (await app.memories()).length;
    const stopped = await ask(app, "三个月内学会弹吉他，帮我拆成几步");
    eq(stopped.answer, "已停止，这次没有拆。", "用户停下时不兜底、不编");
    eq((await app.memories()).length, before, "停下了就不记目标");
  } finally {
    setDeviceTextGenerator(null);
  }
});

await step("目标：云端模型给出步骤，工具核对后等用户确认", async () => {
  const live = freshApi();
  await live.updateSettings({ ai: { apiKey: "test-key" } });
  const requests: SeenRequest[] = [];
  const steps = [
    { title: "读第一到三章", date: addDays(today, 7), start: "20:00", durationMinutes: 30, category: "study", detail: "睡前读" },
    { title: "读第四到六章", date: "2026-13-45" },
    { title: "读到第十二章", date: addDays(today, 3) },
    { title: "读完最后一章", date: addDays(today, 45) },
  ];
  setNativeHttp(async (req) => {
    requests.push(JSON.parse(req.body) as SeenRequest);
    if (requests.length === 1) return reply({ content: null, tool_calls: [toolCall("call_1", "plan_goal", { goal: "读完《人类简史》", steps: steps.slice(0, 1) })] });
    if (requests.length === 2) return reply({ content: null, tool_calls: [toolCall("call_2", "plan_goal", { goal: "读完《人类简史》", deadline: addDays(today, 30), steps })] });
    return reply({ content: "我把读完《人类简史》拆成了 3 步，等你确认。" });
  });
  try {
    const res = await ask(live, "一个月内读完人类简史，帮我拆成几步");
    check(/plan_goal/.test(String(requests[0].messages[0]?.content)), "提示词里写明什么时候用这个工具");
    // 对话是一路累加的，要看最后一次工具调用交还了什么
    const lastTool = (req: SeenRequest) => String(req.messages.filter((m) => m.role === "tool").at(-1)?.content ?? "");
    check(/参数不合法/.test(lastTool(requests[1])), "只有一步时退回去让它改", requests[1].messages.at(-1));
    const outcome = lastTool(requests[2]);
    check(/拆成 3 步/.test(outcome) && /这个目标也记下来了/.test(outcome) && !/睡前读/.test(outcome), "核对之后的结果交还给模型", outcome);
    const label = (date: string, title: string) => `${fmtDateCN(date)}（${weekdayLabel(date)}）待办 ${title}`;
    eq(
      res.actions.map((a) => a.summary),
      [label(addDays(today, 3), "读到第十二章"), `${fmtDateCN(addDays(today, 7))}（${weekdayLabel(addDays(today, 7))}）20:00–20:30 读第一到三章`, label(addDays(today, 30), "读完最后一章")],
      "不存在的日期丢掉，晚于期限的挪到期限上",
    );
    const timed = res.actions.find((a) => a.summary.includes("20:00"));
    check(timed?.kind === "event" && !timed.input.untimed && timed.input.note === "目标：读完《人类简史》\n睡前读" && timed.input.category === "study", "带钟点的是日程，补充说明写在备注第二行", timed);
    eq(res.answer, "我把读完《人类简史》拆成了 3 步，等你确认。", "回答是模型的话，没有另外插一句");
    eq((await live.memories()).map((m) => [m.kind, m.text]), [["goal", "读完《人类简史》"]], "目标记进助手记忆");
    eq((await live.events(today, addDays(today, 60))).length, 0, "确认之前什么都没写入");
    const confirmed = await ask(live, "确认");
    check(confirmed.events.some((e) => e.type === "confirmed" && e.events === 3), "确认后写入三条", confirmed.events);
  } finally {
    setNativeHttp(null);
  }
});

await step("主题：取色和混色", () => {
  eq(normalizeHex("#ABC"), "#aabbcc", "三位的展开成六位");
  eq(normalizeHex("F8F2E9"), "#f8f2e9", "不带井号、大写也认");
  eq(normalizeHex("#12345"), null, "位数不对不认");
  eq(normalizeHex("红色"), null, "颜色名不认");
  eq(mix("#000000", "#ffffff", 0.5), "#808080", "对半混");
  eq(mix("#102030", "#ffffff", 0), "#102030", "比例是 0 还是原来的颜色");
  eq(luminance("#000000"), 0, "黑的亮度是 0");
  check(Math.abs(luminance("#ffffff") - 1) < 1e-9, "白的亮度是 1");
  check(Math.abs(contrast("#000000", "#ffffff") - 21) < 1e-9, "黑白对比度是 21");
  eq(contrast("#777777", "#777777"), 1, "同色对比度是 1");
  eq(contrast("#000000", "#ffffff"), contrast("#ffffff", "#000000"), "对比度和前后顺序无关");
  check(contrast(ensureContrast("#ffe600", "#ffffff", 4.5), "#ffffff") >= 4.5, "浅底上的黄字会加深到够");
  check(contrast(ensureContrast("#202020", "#101010", 4.5), "#101010") >= 4.5, "深底上的深字会提亮到够");
  eq(isDarkPaper("#141a2a"), true, "深蓝的底按深色算");
  eq(isDarkPaper("#f6f6f7"), false, "纸白是浅色");
});

await step("主题：名单、配好的背景和生成的 CSS 对得上", () => {
  const presets = PRESET_THEMES.map((preset) => preset.id);
  eq(new Set(presets).size, presets.length, "内置主题的名单不重复");
  check(presets.length >= 6, "浅色的内置主题至少六套", presets);
  check(presets.every((id) => THEME_OPTIONS.includes(id)), "每套内置主题都在能选的名单里", THEME_OPTIONS);
  check(THEME_OPTIONS.includes("custom") && THEME_OPTIONS.includes("system") && THEME_OPTIONS.includes("dark"), "还有自定义、跟随系统和深色");
  eq(Object.keys(THEME_NAMES).sort(), [...THEME_OPTIONS].sort(), "每套主题都有名字");
  eq(new Set(Object.values(THEME_NAMES)).size, THEME_OPTIONS.length, "主题名不重复");
  eq(Object.keys(BACKGROUND_NAMES).sort(), [...BACKGROUND_OPTIONS].sort(), "每张背景都有名字");
  check(PRESET_THEMES.every((preset) => BACKGROUND_OPTIONS.includes(preset.background)), "每套主题配的背景都是自带的那些");
  check(PRESET_THEMES.every((preset) => !isDarkPaper(preset.paper)), "内置的那几套都是浅色的");
  const css = presetThemesCss();
  for (const id of ["light", ...presets]) check(css.includes(`[data-theme="${id}"]{`), `CSS 里有 ${id} 这一套`);
  eq((css.match(/\[data-theme="/g) ?? []).length, presets.length + 1, "CSS 里一套不多一套不少");
  eq(css.includes(":root"), false, "不带 :root：外观页的小预览套一层 data-theme 就能用");
  const names = Object.keys(deriveTheme(DEFAULT_ACCENT, DEFAULT_PAPER));
  check(names.every((name) => name.startsWith("--")), "变量名都以 -- 开头", names);
  eq(names.includes("--color-paper") && names.includes("--color-accent-ink") && names.includes("--glass-tint"), true, "底色、主色上的字、环境光都有");
  check(css.split("\n").every((block) => /^\[data-theme="[a-z]+"\]\{color-scheme:light;(--[a-z-]+:(#[0-9a-f]{6}|rgba\([0-9., ]+\));)+\}$/.test(block)), "CSS 里只有配色方案和变量声明", css.split("\n")[0]);
  eq(pairedBackground("mint"), "mint", "薄荷配薄荷汽水");
  eq(pairedBackground("light"), undefined, "纸白不带背景");
  for (const theme of ["light", "dark", "system", "custom"] as const) eq(defaultBackground(theme), "none", `${THEME_NAMES[theme]} 默认不带背景`);
  for (const preset of PRESET_THEMES) eq(defaultBackground(preset.id), preset.background, `${THEME_NAMES[preset.id]} 默认带配好的背景`);
  eq(appearanceLabel("light", "none"), "纸白", "不带背景时只写主题名");
  eq(appearanceLabel("mint", "mint"), "薄荷 · 带背景", "带了背景");
  eq(appearanceLabel("dark", "warm"), "深色 · 带背景", "深色也能配背景");
  eq(appearanceLabel("custom", "custom"), "自定义 · 自己的图", "自己的图");
  eq(appearanceLabel("sakura", "custom"), "樱粉 · 自己的图", "内置主题也能用自己的图");
});

await step("主题：每套内置主题和自己在调色盘里能配出的颜色，字的对比度都够", () => {
  const ratio = (fore: string, back: string) => contrast(fore, back);
  const lightPapers = [...PAPER_SWATCHES_LIGHT, "#ffffff"];
  const hardPapers = [...PAPER_SWATCHES_DARK, "#000000", "#808080", "#9a9a9a", "#5a5a5a", "#c0c0c0"];
  const accents = [...ACCENT_SWATCHES, "#ffffff", "#ffe600", "#ff00ff", "#123456", "#000000"];
  const light = [...PRESET_THEMES.map((preset) => [preset.id, preset.accent, preset.paper] as const), ...accents.flatMap((accent) => lightPapers.map((paper) => [`${accent} 配 ${paper}`, accent, paper] as const))];
  const hard = accents.flatMap((accent) => hardPapers.map((paper) => [`${accent} 配 ${paper}`, accent, paper] as const));
  const problems: Array<[string, string, number]> = [];
  const expect = (id: string, label: string, got: number, want: number) => {
    if (got < want - 1e-9) problems.push([id, label, Math.round(got * 100) / 100]);
  };
  const common = (id: string, vars: ReturnType<typeof deriveTheme>) => {
    expect(id, "正文和底色", ratio(vars["--color-ink"], vars["--color-paper"]), 4.5);
    expect(id, "正文和卡片", ratio(vars["--color-ink"], vars["--color-card"]), 4.5);
    expect(id, "次要的字和卡片", ratio(vars["--color-ink-soft"], vars["--color-card"]), 4.5);
    expect(id, "最淡的字和卡片", ratio(vars["--color-ink-faint"], vars["--color-card"]), 2.6);
    expect(id, "主色的字和卡片", ratio(vars["--color-accent"], vars["--color-card"]), 3.2);
    expect(id, "深一档的主色和卡片", ratio(vars["--color-accent-deep"], vars["--color-card"]), 4.6);
    expect(id, "主色按钮上的字", ratio(vars["--color-accent-ink"], vars["--color-accent"]), 3.2);
    expect(id, "深一档主色上的字", ratio(vars["--color-accent-deep-ink"], vars["--color-accent-deep"]), 3.2);
  };
  for (const [id, accent, paper] of light) {
    const vars = deriveTheme(accent, paper);
    common(id, vars);
    expect(id, "浅底上正文和底色", ratio(vars["--color-ink"], vars["--color-paper"]), 12);
    eq(vars["--color-paper"], paper, `${id}：底色原样用`);
  }
  for (const [id, accent, paper] of hard) common(id, deriveTheme(accent, paper));
  check(problems.length === 0, `${light.length + hard.length} 组配色都达标`, problems.slice(0, 12));
  eq(deriveTheme(DEFAULT_ACCENT, DEFAULT_PAPER)["--color-accent-ink"], "#ffffff", "默认主题：主色按钮上还是白字");
  check(PRESET_THEMES.every((preset) => deriveTheme(preset.accent, preset.paper)["--color-accent-ink"] === "#ffffff"), "内置主题的按钮上也都是白字");
  eq(isDarkPaper(deriveTheme("#ffffff", "#141a2a")["--color-accent-ink"]), true, "深底上主色很浅时，按钮上换成深色的字");
  eq(isDarkPaper(deriveTheme("#ffffff", "#141a2a")["--color-accent-deep-ink"]), true, "深一档的主色压不住白字时也换");
  eq(deriveTheme("not-a-color", "nope")["--color-paper"], DEFAULT_PAPER, "主色和底色都不认识时用默认的");
  eq(deriveTheme("#ABC", "#123")["--color-accent"], deriveTheme("#aabbcc", "#112233")["--color-accent"], "三位的颜色先展开再算");
  const different = new Set(PRESET_THEMES.map((preset) => deriveTheme(preset.accent, preset.paper)["--color-accent"]));
  eq(different.size, PRESET_THEMES.length, "每套主题的主色都不一样");
});

await step("主题设置", async () => {
  const defaults = { theme: "light", accent: DEFAULT_ACCENT, paper: DEFAULT_PAPER, background: "none" };
  const app = freshApi();
  eq((await app.bootstrap()).settings.appearance, defaults, "默认是纸白、不带背景");
  for (const theme of THEME_OPTIONS) {
    eq((await app.updateSettings({ appearance: { theme } })).appearance.theme, theme, `能换成 ${THEME_NAMES[theme]}`);
  }
  for (const background of BACKGROUND_OPTIONS) {
    eq((await app.updateSettings({ appearance: { background } })).appearance.background, background, `背景能换成 ${BACKGROUND_NAMES[background]}`);
  }
  const chosen = { theme: "custom", accent: "#7659c7", paper: "#141a2a", background: "custom" } as const;
  eq((await app.updateSettings({ appearance: chosen })).appearance, chosen, "自定义主题的四个值都存下来");
  await app.updateSettings({ profile: { name: "小林" } });
  eq((await app.bootstrap()).settings.appearance, chosen, "改别的设置不影响外观");
  const parsed = await app.readBackup(JSON.stringify((await app.exportBundle(false)).bundle));
  const other = freshApi();
  await other.importBackup(parsed, "replace");
  eq((await other.bootstrap()).settings.appearance, chosen, "主题、颜色和背景的选择跟着备份走");
  await checkRejects(() => app.updateSettings({ appearance: { theme: "蓝色" as never } }), /主题|theme|选项|无效|Invalid/i, "不认识的主题名会被拦下");
  await checkRejects(() => app.updateSettings({ appearance: { background: "星空" as never } }), /背景|background|选项|无效|Invalid/i, "不认识的背景会被拦下");
  await checkRejects(() => app.updateSettings({ appearance: { accent: "紫色" } }), /颜色|color|格式|无效|Invalid/i, "主色不是 #rrggbb 会被拦下");
  await checkRejects(() => app.updateSettings({ appearance: { paper: "#12345" } }), /颜色|color|格式|无效|Invalid/i, "底色不是 #rrggbb 会被拦下");
  eq((await app.bootstrap()).settings.appearance, chosen, "被拦下的修改不会存进去");
  await app.wipeAll();
  eq((await app.bootstrap()).settings.appearance, defaults, "清空后回到默认");
});

await step("主题设置：旧版本留下的数据和备份照常能读，存坏了的不拖累别的设置", async () => {
  // 1.7 及更早版本存的外观只有 theme 一项
  const store = createMemoryStore();
  await store.kv.set("appearance", { theme: "dark" });
  await store.kv.set("profile", { name: "小林" });
  const old = createLocalApi(Promise.resolve(store));
  const settings = (await old.bootstrap()).settings;
  eq(settings.appearance, { theme: "dark", accent: DEFAULT_ACCENT, paper: DEFAULT_PAPER, background: "none" }, "旧的外观读出来，缺的补上默认值");
  eq(settings.profile.name, "小林", "别的设置照旧");
  eq((await old.updateSettings({ appearance: { theme: "system" } })).appearance.theme, "system", "接着改也行");
  // 存着的值不认识（比如从新版本退回来），外观落回默认，别的设置不受影响
  const broken = createMemoryStore();
  await broken.kv.set("appearance", { theme: "starlight", accent: "blue", paper: 42, background: "galaxy" });
  await broken.kv.set("profile", { name: "小林" });
  const app = createLocalApi(Promise.resolve(broken));
  const recovered = (await app.bootstrap()).settings;
  eq(recovered.appearance, { theme: "light", accent: DEFAULT_ACCENT, paper: DEFAULT_PAPER, background: "none" }, "不认识的值都落回默认");
  eq(recovered.profile.name, "小林", "别的设置读得出来");
  // 旧版本的备份文件：外观里只有 theme；读进来不算是坏的
  const source = freshApi();
  await source.updateSettings({ profile: { name: "阿远" } });
  const file = JSON.parse(JSON.stringify((await source.exportBundle(false)).bundle)) as { settings: Record<string, unknown> };
  file.settings = { ...file.settings, appearance: { theme: "sakura" } };
  const parsed = await app.readBackup(JSON.stringify(file));
  eq(parsed.preview.invalidByGroup.settings ?? 0, 0, "旧备份的外观不算坏");
  await app.importBackup(parsed, "replace");
  eq((await app.bootstrap()).settings.appearance, { theme: "sakura", accent: DEFAULT_ACCENT, paper: DEFAULT_PAPER, background: "none" }, "旧备份里的主题导进来，缺的补上默认值");
  // 备份里的主题名不认识（更新版本做的备份）：和别的设置一样，整组设置不导，照实报出来
  const newer = JSON.parse(JSON.stringify((await source.exportBundle(false)).bundle)) as { settings: Record<string, unknown> };
  newer.settings = { ...newer.settings, appearance: { theme: "starlight" } };
  const flagged = await app.readBackup(JSON.stringify(newer));
  eq(flagged.preview.invalidByGroup.settings, 1, "不认识的主题名会被报出来");
  // 备份里的颜色不是 #rrggbb
  const odd = JSON.parse(JSON.stringify((await source.exportBundle(false)).bundle)) as { settings: Record<string, unknown> };
  odd.settings = { ...odd.settings, appearance: { theme: "custom", accent: "purple", paper: "#f8f2e9" } };
  eq((await app.readBackup(JSON.stringify(odd))).preview.invalidByGroup.settings, 1, "颜色写错的也不导");
});

await step("背景图：自己选的图只存在本机，不进备份", async () => {
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const image = { dataUrl: png, width: 780, height: 1688, setAt: "2026-12-19T09:00:00.000Z" };
  const app = freshApi();
  eq(await app.wallpaper(), null, "没选过是 null");
  eq(await app.setWallpaper(image), image, "存进去，原样返回");
  eq(await app.wallpaper(), image, "再读还在");
  await app.updateSettings({ appearance: { theme: "light", background: "custom" } });
  const exported = JSON.stringify((await app.exportBundle(true)).bundle);
  check(!exported.includes("base64") && !exported.includes("wallpaper"), "导出的备份文件里没有图");
  const selected = JSON.stringify((await app.exportSelectedBundle(true, ["settings"])).bundle);
  check(!selected.includes("base64"), "只导出设置时也没有");
  // 太大、格式不对
  await checkRejects(() => app.setWallpaper({ ...image, dataUrl: `data:image/webp;base64,${"A".repeat(WALLPAPER_MAX_CHARS)}` }), /太大/, "太大了会被拦下");
  await checkRejects(() => app.setWallpaper({ ...image, dataUrl: "data:image/svg+xml;base64,AAAA" }), /格式不对/, "SVG 不收");
  await checkRejects(() => app.setWallpaper({ ...image, dataUrl: "data:text/html;base64,PGh0bWw-" }), /格式不对/, "不是图片的不收");
  await checkRejects(() => app.setWallpaper({ ...image, dataUrl: "https://example.com/a.png" }), /格式不对/, "网址不收");
  await checkRejects(() => app.setWallpaper({ ...image, width: 0 }), /格式不对/, "尺寸不对的不收");
  eq(await app.wallpaper(), image, "被拦下的不会把原来那张冲掉");
  // 存在存储里的那份坏了：当作没有，不抛错
  const store = createMemoryStore();
  await store.kv.set(WALLPAPER_KEY, { dataUrl: "data:image/png;base64,%%%%", width: 10, height: 10, setAt: "" });
  eq(await loadWallpaper(store), null, "存坏了读出来是 null");
  await saveWallpaper(store, { ...image, dataUrl: "data:image/jpeg;base64,/9j/AAE=" });
  check(String((await loadWallpaper(store))?.dataUrl).startsWith("data:image/jpeg"), "JPEG 的也认");
  // 删掉
  const cleaned = await app.setWallpaper(null);
  eq(cleaned, null, "传 null 是删掉");
  eq(await app.wallpaper(), null, "删掉后读不到");
  await app.setWallpaper(image);
  await app.wipeAll();
  eq(await app.wallpaper(), null, "全部清空时一起清掉");
  eq((await app.bootstrap()).settings.appearance.background, "none", "背景的设置也回到默认");
});

// ───────────── 拾光套餐（卡密 + 设备绑定） ─────────────

/**
 * 冒充套餐服务器：照 relay-site/app/relay.php 的规矩做真的验签（P-256 + DER）、算次数、认时间戳。
 * 记下每次请求，测试里据此断言“带了设备号、签名对得上、换新走的是刷新凭证”。
 */
function planServer(options: { limit?: number; clockOffset?: number; rebindHours?: number } = {}) {
  const state = {
    limit: options.limit ?? 200,
    used: 0,
    exhausted: false,
    /** 服务器比这台机器快多少秒 */
    clockOffset: options.clockOffset ?? 0,
    expires: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    /** 下次激活时按这句话拒绝（试“卡密已到期”这类情况） */
    reject: "",
    /** 激活时收到的公钥和卡密 */
    publicKey: "",
    code: "",
    /** 每张卡的绑定：卡密 → 设备编号和上次自助换机的时刻（0 是还没换过）。照 relay.php 的规矩 */
    rebindHours: options.rebindHours ?? 24,
    bindings: new Map<string, { device: string; reboundAt: number }>(),
    verify: null as CryptoKey | null,
    access: new Set<string>(),
    refresh: new Set<string>(),
    retired: new Set<string>(),
    nonces: new Set<string>(),
    issued: 0,
  };
  const calls: Array<{ path: string; auth: string; device: string; signed: boolean }> = [];
  const digest = async (text: string) => {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
    return Array.from(hash).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  /** 验一个带凭证的请求：时间戳、随机数、签名，缺一不可 */
  const check = async (url: string, headers: Record<string, string>, body: string): Promise<string> => {
    const timestamp = String(headers["X-Plan-Timestamp"] ?? "");
    const nonce = String(headers["X-Plan-Nonce"] ?? "");
    const signature = String(headers["X-Plan-Signature"] ?? "");
    if (!timestamp || !nonce || !signature || !state.verify) return "signature";
    const now = Math.floor(Date.now() / 1000) + state.clockOffset;
    if (!/^\d+$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300) return "clock";
    if (state.nonces.has(nonce)) return "replay";
    const data = `POST\n${new URL(url).pathname}\n${timestamp}\n${nonce}\n${await digest(body)}`;
    const raw = derToRaw(Uint8Array.from(Buffer.from(signature, "base64")));
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, state.verify, Uint8Array.from(raw), new TextEncoder().encode(data));
    if (!ok) return "signature";
    state.nonces.add(nonce);
    return "";
  };
  const issue = () => {
    state.issued += 1;
    const access = `tk_a${state.issued}`;
    const refresh = `rf_${state.issued}`;
    state.access.add(access);
    state.refresh.add(refresh);
    return { token: access, refresh };
  };
  const answer = () => ({
    ok: true,
    expiresAt: state.expires,
    baseUrl: "https://plan.example/llm/chat/completions.php",
    textModel: "shiguang-chat",
    visionModel: "shiguang-vision",
    dailyLimit: state.limit,
    usedToday: state.used,
  });
  const mock = async (req: { url: string; headers: Record<string, string>; body: string }): Promise<{ status: number; text: string; headers?: Record<string, string> }> => {
    const path = new URL(req.url).pathname;
    const auth = String(req.headers.Authorization ?? "").replace(/^Bearer\s+/i, "");
    const device = String(req.headers["X-Plan-Device"] ?? "");
    if (path.endsWith("/activate.php")) {
      const body = JSON.parse(req.body) as { code?: string; deviceId?: string; publicKey?: string };
      calls.push({ path, auth, device: String(body.deviceId ?? ""), signed: true });
      if (body.code === "BAD-CODE") return { status: 403, text: JSON.stringify({ ok: false, message: "卡密不对", code: "code" }) };
      if (state.reject) return { status: 403, text: JSON.stringify({ ok: false, message: state.reject, code: "expired" }) };
      const code = String(body.code ?? "");
      const device = String(body.deviceId ?? "");
      const publicKey = String(body.publicKey ?? "");
      const bound = state.bindings.get(code);
      if (bound && bound.device !== device) {
        /* 照 relay.php 的规矩：换到别的设备按「换机间隔」自助换绑，退掉旧设备的全部凭证；
           间隔设成 0 就只能卖家解绑；间隔没到时告知还要等多久。同一台设备（重装、公钥换了）不走这里 */
        if (state.rebindHours === 0) return { status: 409, text: JSON.stringify({ ok: false, message: "这张卡密已经绑在别的设备上，需要卖家解绑后才能激活这台手机", code: "device" }) };
        const wait = bound.reboundAt > 0 ? bound.reboundAt + state.rebindHours * 3_600_000 - Date.now() : 0;
        if (wait > 0) return { status: 409, text: JSON.stringify({ ok: false, message: `这张卡密已经绑在别的设备上。${Math.ceil(wait / 3_600_000)} 小时后在这台手机上重新点「激活」就能换过来，急用联系卖家解绑`, code: "device", rebindAfter: Math.ceil(wait / 1000) }) };
        bound.device = device;
        bound.reboundAt = Date.now();
        state.access.clear();
        state.refresh.clear();
      } else if (!bound) {
        state.bindings.set(code, { device, reboundAt: 0 });
      }
      try {
        state.verify = await crypto.subtle.importKey("spki", Uint8Array.from(Buffer.from(publicKey, "base64")), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
      } catch {
        return { status: 400, text: JSON.stringify({ ok: false, message: "设备公钥不可用", code: "key" }) };
      }
      state.code = code;
      state.publicKey = publicKey;
      return { status: 200, text: JSON.stringify({ ...answer(), ...issue(), tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString() }) };
    }
    const lookedUp = path.endsWith("/validate.php") ? state.refresh.has(auth) : state.access.has(auth);
    const code = lookedUp ? await check(req.url, req.headers, req.body) : (state.retired.has(auth) ? "replayed" : "invalid");
    calls.push({ path, auth, device, signed: code !== "signature" && code !== "clock" });
    if (code === "clock") return { status: 401, text: JSON.stringify({ ok: false, message: "手机时间和服务器差得太多", code, serverTime: Math.floor(Date.now() / 1000) + state.clockOffset }) };
    if (code === "replayed") {
      state.refresh.clear();
      state.access.clear();
      return { status: 401, text: JSON.stringify({ ok: false, message: "这份凭证已经用过了", code }) };
    }
    if (code) return { status: 401, text: JSON.stringify({ ok: false, message: "凭证或签名不对", code }) };
    if (path.endsWith("/validate.php")) {
      state.refresh.delete(auth);
      state.retired.add(auth);
      return { status: 200, text: JSON.stringify({ ...answer(), ...issue(), tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString() }) };
    }
    if (state.exhausted) {
      return {
        status: 429,
        text: JSON.stringify({ ok: false, message: `今天的 ${state.limit} 次已经用完了，北京时间 0 点恢复`, code: "limit", limit: state.limit, used: state.used, retryAfter: 3600 }),
        headers: { "X-Plan-Limit": String(state.limit), "X-Plan-Used": String(state.used), "X-Plan-Remaining": "0", "Retry-After": "3600" },
      };
    }
    state.used += 1;
    return {
      status: 200,
      text: JSON.stringify({ choices: [{ message: { content: "好。" } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
      headers: { "X-Plan-Limit": String(state.limit), "X-Plan-Used": String(state.used), "X-Plan-Remaining": String(Math.max(0, state.limit - state.used)) },
    };
  };
  return { mock, calls, state };
}

await step("套餐：激活、到期、暂停都按本机的记录判断", async () => {
  const app = freshApi();
  await app.seedSample();
  const shipped = { ...PLAN_SERVICE };
  // 默认指向 api.ianit.top；先清空，验证“没配地址”时的样子
  PLAN_SERVICE.apiBase = "";
  PLAN_SERVICE.buyUrl = "";
  PLAN_SERVICE.modelBase = "";
  const off = await app.bootstrap();
  eq([off.plan.serviceReady, off.plan.active], [false, false], "没配服务地址时没有套餐入口");
  await checkRejects(() => app.activatePlan("SHIGUANG-1234"), /套餐服务还没开通/, "没配地址时激活会被拦下");

  PLAN_SERVICE.apiBase = "https://plan.example/api";
  PLAN_SERVICE.modelBase = "https://plan.example/v1";
  PLAN_SERVICE.buyUrl = "https://plan.example/buy";
  try {
    const ready = await app.bootstrap();
    eq(ready.plan.serviceReady, true, "配上地址后出现入口");
    const device = await app.planDeviceId();
    check(/^dev_[a-f0-9]{16}$/.test(device), "设备编号是随机生成的", device);
    eq(await app.planDeviceId(), device, "设备编号一直不变");
    eq(planBuyLink(device, "monthly"), `https://plan.example/buy?device=${device}&plan=monthly`, "购买页带上设备编号和套餐");

    const sent: Array<Record<string, unknown>> = [];
    let expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const planMock = async (req: { url: string; body: string }) => {
      const body = JSON.parse(req.body) as Record<string, unknown>;
      sent.push({ url: req.url, ...body });
      if (req.url.endsWith("/activate.php") && body.code === "BAD-CODE") return { status: 403, text: JSON.stringify({ ok: false, message: "卡密不对" }) };
      return { status: 200, text: JSON.stringify({ ok: true, token: `tk_${sent.length}`, refresh: `rf_${sent.length}`, tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(), expiresAt: expires, baseUrl: "https://plan.example/llm/chat/completions.php", textModel: "shiguang-chat", visionModel: "shiguang-vision" }) };
    };
    setNativeHttp(planMock);

    await checkRejects(() => app.activatePlan("BAD-CODE"), /卡密不对/, "卡密不对时如实说");
    await checkRejects(() => app.activatePlan("SHI"), /完整卡密/, "太短的卡密不发请求");

    const activated = await app.activatePlan("SHIGUANG-1234-5678");
    eq([activated.active, activated.daysLeft, activated.paused], [true, 30, false], "激活后能用，还剩 30 天");
    eq(activated.codeHint, "••••5678", "界面上只显示卡密尾号");
    eq(sent.at(-1)?.deviceId, device, "激活时带上这台设备的编号");
    eq(sent.at(-1)?.url, "https://plan.example/api/activate.php", "入口是 .php 文件（目录地址会被服务器跳转）");
    check(typeof sent.at(-1)?.publicKey === "string" && String(sent.at(-1)?.publicKey).length > 40, "激活时把设备公钥交给服务器（之后每个请求都用它验签）", sent.at(-1)?.publicKey);

    // 云端请求改用套餐的地址和凭证
    const boot = await app.bootstrap();
    eq([boot.aiMode, boot.aiModel], ["live", "shiguang-chat"], "开通后是云端，模型用套餐给的");
    eq(boot.settings.ai.apiKeySet, false, "套餐的凭证不当作「用户自己填的 Key」显示");
    const requests: Array<{ url: string; auth: string }> = [];
    setNativeHttp(async (req) => {
      if (req.url.includes("plan.example/api")) return planMock(req);
      requests.push({ url: req.url, auth: req.headers.Authorization ?? "" });
      return reply({ content: "好。" });
    });
    await ask(app, "今天有什么安排");
    eq(requests[0]?.url, "https://plan.example/llm/chat/completions.php", "对话走套餐给的接口：以 .php 结尾的地址原样用");
    check(/^Bearer tk_/.test(requests[0]?.auth ?? ""), "带上套餐的凭证", requests[0]?.auth);

    // 暂停：回到用户自己的配置
    eq((await app.setPlanPaused(true)).active, false, "暂停后不算在用");
    eq((await app.bootstrap()).aiMode, "demo", "暂停后回到本机规则");
    await app.setPlanPaused(false);
    eq((await app.bootstrap()).aiMode, "live", "重新用上又是云端");

    // 到期：本机按到期时间判断，不联网也知道
    expires = new Date(Date.now() - 1000).toISOString();
    const lapsed = await app.activatePlan("SHIGUANG-RENEW-0000");
    eq([lapsed.active, lapsed.expired, lapsed.daysLeft], [false, true, 0], "到期后不能用");
    eq((await app.bootstrap()).aiMode, "demo", "到期后回到本机规则");
    eq((await app.bootstrap()).plan.codeHint, "••••0000", "到期后还能看到原来的卡密");
    eq((await app.setPlanPaused(true)).paused, true, "到期后记录还能动");

    // 换一台「设备」用同一张卡密：服务端会自助换机，直接换绑成功（间隔和拒绝的说法在下面一步里细测）
    expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const other = freshApi();
    const switched = await other.activatePlan("SHIGUANG-1234-5678");
    eq(switched.active, true, "换设备后用同一张卡密激活也能成（服务端自助换机）");

    // 清掉记录
    const removed = await app.removePlan();
    eq([removed.active, removed.codeHint], [false, ""], "移除后没有记录");
    eq((await app.bootstrap()).plan.serviceReady, true, "移除后入口还在，可以再买");
  } finally {
    Object.assign(PLAN_SERVICE, shipped);
    setNativeHttp(null);
  }
});

await step("套餐：设备号、签名、换新凭证和每日上限", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  await app.seedSample();
  const shipped = { ...PLAN_SERVICE };
  PLAN_SERVICE.apiBase = "https://plan.example/api";
  PLAN_SERVICE.modelBase = "https://plan.example/llm/chat/completions.php";
  const server = planServer({ limit: 3 });
  try {
    setNativeHttp(server.mock);
    const device = await app.planDeviceId();

    // 激活：公钥交上去，之后每个请求都带设备号和签名
    const activated = await app.activatePlan("SHIGUANG-SIGN-0001");
    eq(server.state.code, "SHIGUANG-SIGN-0001", "服务器收到了卡密");
    check(server.state.publicKey.length > 40, "服务器收到了设备公钥", server.state.publicKey);
    eq([activated.active, activated.usedToday, activated.dailyLimit], [true, 0, 3], "激活后能用，今天 0 次，上限 3");

    await ask(app, "今天有什么安排");
    const chat = server.calls.filter((call) => call.path.endsWith("/completions.php"));
    eq(chat.length, 1, "一次对话调了一次模型");
    eq(chat[0].device, device, "模型请求带上了这台设备的编号");
    eq(chat[0].signed, true, "签名对得起发出去的内容（服务器用激活时的公钥验过）");
    check(/^tk_/.test(chat[0].auth), "带的是访问凭证", chat[0].auth);
    eq((await app.bootstrap()).plan.usedToday, 1, "服务器报的用量记进了本机");

    // 凭证快到期：用刷新凭证换一对新的，之后用新的
    const before = (await store.kv.get(PLAN_KEY)) as Record<string, unknown>;
    await store.kv.set(PLAN_KEY, { ...before, tokenExpiresAt: new Date(Date.now() + 60_000).toISOString() });
    await ask(app, "今天还有什么");
    const validates = server.calls.filter((call) => call.path.endsWith("/validate.php"));
    eq(validates.length, 1, "快过期时先用刷新凭证换新");
    check(/^rf_/.test(validates[0].auth), "换新带的是刷新凭证", validates[0].auth);
    eq(validates[0].signed, true, "换新也要签名");
    const after = (await store.kv.get(PLAN_KEY)) as Record<string, unknown>;
    check(String(after.refresh) !== String(before.refresh) && String(after.token) !== String(before.token), "换到了新的一对凭证");
    const lastChat = server.calls.filter((call) => call.path.endsWith("/completions.php")).at(-1);
    check(lastChat?.auth === String(after.token), "下一次对话用的是新的访问凭证", lastChat?.auth);

    // 刷新凭证在服务器上作废了（比如被别人用掉、或者整串被作废）：用卡密在这台设备上重新激活，不用麻烦用户
    await store.kv.set(PLAN_KEY, { ...after, refresh: "rf_revoked", token: "tk_revoked", tokenExpiresAt: new Date(Date.now() + 60_000).toISOString() });
    server.calls.length = 0;
    await ask(app, "今天还有安排吗");
    const recovered = await app.bootstrap();
    eq(recovered.plan.active, true, "换新被拒之后仍然是开通状态");
    check(server.calls.some((call) => call.path.endsWith("/activate.php")), "用卡密在这台设备上重新激活了", server.calls.map((call) => call.path));

    // 今天的次数用完了：不再请求套餐的接口，回到本机规则；到点自动恢复
    server.state.used = 3;
    server.state.exhausted = true;
    await ask(app, "今天还有什么");
    const limited = await app.bootstrap();
    eq(limited.aiMode, "demo", "今天的次数用完后回到本机规则");
    check(limited.plan.exhausted, "界面上知道是今天的次数用完了");
    eq(limited.plan.usedToday, 3, "界面上显示今天用了 3 次");
    const fresh = await app.bootstrap();
    eq(fresh.plan.active, true, "次数用完不算到期，卡密还在有效期内");

    // 服务器里被拒绝（例如卡密已到期）：如实说出来，不把原因藏起来
    server.state.exhausted = false;
    server.state.used = 0;
    server.state.reject = "卡密已到期";
    await checkRejects(() => app.activatePlan("SHIGUANG-SIGN-0001"), /卡密已到期/, "服务器拒绝时如实说");
  } finally {
    Object.assign(PLAN_SERVICE, shipped);
    setNativeHttp(null);
  }
});

await step("套餐：重装和换机", async () => {
  const shipped = { ...PLAN_SERVICE };
  PLAN_SERVICE.apiBase = "https://plan.example/api";
  PLAN_SERVICE.modelBase = "https://plan.example/llm/chat/completions.php";
  const server = planServer();
  try {
    setNativeHttp(server.mock);
    // 安卓应用里设备编号来自系统（ANDROID_ID），重装应用它也不变。测试里把它钉住，当成同一台手机
    setPlanDeviceId(async () => "0123456789abcdef");
    const first = createLocalApi(Promise.resolve(createMemoryStore()));
    await first.activatePlan("SHIGUANG-REBIND-0001");
    eq((await first.bootstrap()).plan.active, true, "第一次激活成功");

    // 重装：本机的套餐记录和密钥对都没了；设备编号不变（来自系统），密钥对是新生成的 → 激活直接成，不用解绑
    setPlanSigner(await webSigner());
    const reinstalledStore = createMemoryStore();
    const reinstalled = createLocalApi(Promise.resolve(reinstalledStore));
    eq(await reinstalled.planDeviceId(), await first.planDeviceId(), "重装后设备编号不变（来自系统）");
    const again = await reinstalled.activatePlan("SHIGUANG-REBIND-0001");
    eq([again.active, again.codeHint], [true, "••••0001"], "重装后用原卡密重新激活，不用解绑");

    // 换到另一台手机：第一次自助换绑直接成；旧手机的凭证全部退掉
    setPlanDeviceId(async () => "fedcba9876543210");
    setPlanSigner(await webSigner());
    const second = createLocalApi(Promise.resolve(createMemoryStore()));
    const moved = await second.activatePlan("SHIGUANG-REBIND-0001");
    eq(moved.active, true, "换新手机第一次换绑直接成");

    // 旧手机（重装后的那台）的凭证已经退掉：换新被拒（刷新凭证作废 → 用卡密重新激活 → 间隔没到），原因记进 lastError
    const old = (await reinstalledStore.kv.get(PLAN_KEY)) as Record<string, unknown>;
    await reinstalledStore.kv.set(PLAN_KEY, { ...old, tokenExpiresAt: new Date(Date.now() + 60_000).toISOString() });
    await ask(reinstalled, "今天有什么安排");
    const stale = await reinstalled.bootstrap();
    eq(stale.aiMode, "demo", "旧手机的凭证退掉后回到本机规则");
    check(/绑在别的设备/.test(stale.plan.lastError), "原因记进了本机", stale.plan.lastError);

    // 间隔没到时，第三台手机换机被拒，错误里写清楚还要等多久
    setPlanDeviceId(async () => "1111222233334444");
    setPlanSigner(await webSigner());
    const third = freshApi();
    await checkRejects(() => third.activatePlan("SHIGUANG-REBIND-0001"), /绑在别的设备[\s\S]*小时后/, "间隔没到时换机被拒，说清楚还要等多久");

    // 间隔过了：换机成功
    const bound = server.state.bindings.get("SHIGUANG-REBIND-0001");
    if (!bound) throw new Error("测试里没有找到绑定记录");
    bound.reboundAt = Date.now() - 25 * 3_600_000;
    setPlanDeviceId(async () => "5555666677778888");
    const fourth = freshApi();
    eq((await fourth.activatePlan("SHIGUANG-REBIND-0001")).active, true, "过了间隔，换机成功");

    // 卖家把自助换机关掉（间隔 0）：提示找卖家解绑
    server.state.rebindHours = 0;
    setPlanDeviceId(async () => "9999aaaabbbbcccc");
    const fifth = freshApi();
    await checkRejects(() => fifth.activatePlan("SHIGUANG-REBIND-0001"), /卖家解绑/, "关掉自助换机时，提示找卖家解绑");

    // 设备编号的钩子读不到、或者给的东西不合式：退回应用自己生成的随机编号
    setPlanDeviceId(async () => {
      throw new Error("模拟系统编号读不到");
    });
    const sixth = freshApi();
    check(/^dev_/.test(await sixth.planDeviceId()), "系统编号读不到时退回随机编号");
    setPlanDeviceId(async () => "短");
    check(/^dev_/.test(await freshApi().planDeviceId()), "不合式的编号不采用");
  } finally {
    setPlanDeviceId(null);
    setPlanSigner(null);
    Object.assign(PLAN_SERVICE, shipped);
    setNativeHttp(null);
  }
});

await step("套餐：手机时间不准时按服务器的时间校正", async () => {
  const store = createMemoryStore();
  const app = createLocalApi(Promise.resolve(store));
  await app.seedSample();
  const shipped = { ...PLAN_SERVICE };
  PLAN_SERVICE.apiBase = "https://plan.example/api";
  PLAN_SERVICE.modelBase = "https://plan.example/llm/chat/completions.php";
  // 服务器比这台手机快 400 秒：第一次签名一定被拒，校正之后才行
  const server = planServer({ clockOffset: 400 });
  try {
    setNativeHttp(server.mock);
    await app.activatePlan("SHIGUANG-CLOCK-0001");
    await ask(app, "今天有什么安排");
    const chats = server.calls.filter((call) => call.path.endsWith("/completions.php"));
    eq(chats.length, 2, "第一次被时间戳拦下，按服务器的时间校正后重试成功");
    eq(server.state.used, 1, "只算了一次");
    const record = (await store.kv.get(PLAN_KEY)) as Record<string, unknown>;
    check(Math.abs(Number(record.clockSkew) - 400) <= 2, "把和服务器的时间差记在本机，之后的请求都用它", record.clockSkew);
  } finally {
    Object.assign(PLAN_SERVICE, shipped);
    setNativeHttp(null);
  }
});

await step("套餐：只有安卓应用能开通", async () => {
  const shipped = { ...PLAN_SERVICE };
  PLAN_SERVICE.apiBase = "https://plan.example/api";
  PLAN_SERVICE.buyUrl = "https://plan.example/buy";
  try {
    setPlanPlatform(false);
    const app = freshApi();
    const off = await app.bootstrap();
    eq([off.plan.serviceReady, off.plan.androidOnly], [false, true], "网页版：没有开通入口，说明只在安卓应用里提供");
    await checkRejects(() => app.activatePlan("SHIGUANG-1234"), /套餐服务还没开通/, "网页版不能激活");
    setPlanPlatform(true);
    const on = await app.bootstrap();
    eq([on.plan.serviceReady, on.plan.androidOnly], [true, false], "安卓应用：入口正常");
  } finally {
    setPlanPlatform(true);
    Object.assign(PLAN_SERVICE, shipped);
  }
});

await step("套餐：用户自己填的 Key 在套餐到期后照旧能用", async () => {
  const app = freshApi();
  await app.updateSettings({ ai: { baseUrl: "https://mine.example/v1", apiKey: "my-own-key" } });
  const shipped = { ...PLAN_SERVICE };
  PLAN_SERVICE.apiBase = "https://plan.example/api";
  PLAN_SERVICE.modelBase = "https://plan.example/v1";
  try {
    setNativeHttp(async (req) => {
      if (req.url.includes("plan.example/api")) {
        return { status: 200, text: JSON.stringify({ ok: true, token: "tk_plan", refresh: "rf_plan", tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(), expiresAt: new Date(Date.now() + 10 * 86_400_000).toISOString() }) };
      }
      return reply({ content: "好。" });
    });
    await app.activatePlan("SHIGUANG-9999");
    const urls: string[] = [];
    setNativeHttp(async (req) => {
      urls.push(req.url);
      return reply({ content: "好。" });
    });
    await ask(app, "今天有什么安排");
    check(urls[0]?.startsWith("https://plan.example/v1/"), "套餐在用时走套餐的接口", urls[0]);
    // 暂停之后回到用户自己填的地址和 Key
    await app.setPlanPaused(true);
    await ask(app, "今天有什么安排");
    check(urls.at(-1)?.startsWith("https://mine.example/v1/"), "暂停后回到自己的接口", urls.at(-1));
    // 用户的地址和 Key 一直没被改掉
    const settings = (await app.bootstrap()).settings.ai;
    eq([settings.baseUrl, settings.apiKeyHint], ["https://mine.example/v1", "••••-key"], "自己的配置原样留着");
  } finally {
    Object.assign(PLAN_SERVICE, shipped);
    setNativeHttp(null);
  }
});

// ───────────── 云端备份（打包、加密、上传、换手机取回） ─────────────

const KEY_A = backupKeyFromBytes(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]));
const KEY_B = backupKeyFromBytes(new Uint8Array([241, 242, 243, 244, 245, 246, 247, 248, 249, 250]));
const KEY_C = backupKeyFromBytes(new Uint8Array([201, 202, 203, 204, 205, 206, 207, 208, 209, 210]));

await step("云端备份：密钥、压缩包和加密", async () => {
  eq(KEY_A.length, 16, "备份密钥是 16 位");
  check(!/[01IL]/.test(KEY_A), "不含 0、1、I、L 这些容易看错的字符", KEY_A);
  check([...KEY_A].every((char) => char >= "2" && char <= "Z"), "只用约定的字母表", KEY_A);
  check(!/I|L/.test(backupKeyFromBytes(new Uint8Array(10))) && backupKeyFromBytes(new Uint8Array(10)) === "2".repeat(16), "全是 0 的字节编成 16 个“2”");
  eq([...backupKeyToBytes(KEY_A)!], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], "能还原成原来的字节");
  eq([...backupKeyToBytes("2".repeat(16))!], new Array(10).fill(0), "每一位都认得出来");
  eq(backupKeyToBytes(KEY_A.slice(1)), null, "少一位认不出");
  eq(backupKeyToBytes(KEY_A.slice(0, 15) + "0"), null, "字母表里没有的字符认不出");
  eq(formatBackupKey(KEY_A), KEY_A.match(/.{4}/g)!.join("-"), "显示时四位一组");
  eq(parseBackupKey(`${KEY_A.slice(0, 4).toLowerCase()} ${KEY_A.slice(4, 8).toLowerCase()}-${KEY_A.slice(8)}`), KEY_A, "大小写、空格、横线都可以不讲究");
  eq(parseBackupKey("随便填的"), "", "不对的密钥返回空");

  const identity = await cloudIdentity(KEY_A);
  eq([identity.id.length, identity.auth.length], [43, 43], "编号和凭证都是 43 位");
  eq((await cloudIdentity(KEY_A)).auth, identity.auth, "同一把密钥每次派生出的凭证一样");
  check((await cloudIdentity(KEY_B)).id !== identity.id && (await cloudIdentity(KEY_B)).auth !== identity.auth, "不同的密钥派生出不同的编号和凭证");

  // 压缩包：里面是和“导出备份”同一种格式的 JSON，指纹只看内容
  const app = freshApi();
  await app.seedSample();
  const bundle = (await app.exportBundle(false)).bundle;
  const first = await packArchive(bundle, "测试机");
  const again = await packArchive({ ...bundle, exportedAt: "2099-01-01T00:00:00.000Z" }, "测试机");
  eq(again.fingerprint, first.fingerprint, "导出时间变了，指纹不变");
  check((await packArchive({ ...bundle, chat: [...bundle.chat] }, "测试机")).fingerprint === first.fingerprint, "内容一样指纹就一样");
  check((await packArchive({ ...bundle, transactions: bundle.transactions.slice(1) }, "测试机")).fingerprint !== first.fingerprint, "内容变了指纹就变");
  const opened = unpackArchive(first.bytes);
  eq(opened.manifest?.device, "测试机", "压缩包里带着设备名");
  eq(opened.manifest?.counts.transactions, bundle.transactions.length, "压缩包里带着各类条数");
  eq((await app.readBackup(opened.text)).preview.transactions, bundle.transactions.length, "解出来的 JSON 能直接走导入流程");
  check(first.bytes.length < JSON.stringify(bundle).length, "压缩之后比原来的 JSON 小", [first.bytes.length, JSON.stringify(bundle).length]);

  // 加密：一段以内的和跨多段的都要能原样解回来
  const small = new TextEncoder().encode("拾光的备份");
  const sealedSmall = await sealBytes(small, KEY_A);
  eq([...(await openBytes(sealedSmall, KEY_A))], [...small], "小文件加密后能解开");
  check(!new TextDecoder().decode(sealedSmall).includes("拾光"), "密文里看不到明文");
  const big = new Uint8Array(2.5 * 1024 * 1024 + 777);
  for (let i = 0; i < big.length; i += 1) big[i] = (i * 31 + (i >> 8)) & 255;
  const sealedBig = await sealBytes(big, KEY_A);
  eq(sealedBig.length, 46 + 3 * 4 + big.length + 3 * 16, "文件头 46 字节，每段 4 字节长度 + 16 字节校验");
  eq((await openBytes(sealedBig, KEY_A)).length, big.length, "跨三段的文件能解开");
  eq(await sha256Hex(small), createHash("sha256").update(small).digest("hex"), "校验值和 Node 算的一样");

  // 密钥不对、被改动、缺一段、多一个字节、换顺序，都打不开，报的是同一句话
  const broken = /密钥不对|被改动过/;
  await checkRejects(() => openBytes(sealedBig, KEY_B), broken, "密钥不对打不开");
  const tampered = sealedBig.slice();
  tampered[46 + 4 + 100] ^= 1;
  await checkRejects(() => openBytes(tampered, KEY_A), broken, "改了一个字节打不开");
  await checkRejects(() => openBytes(sealedBig.slice(0, sealedBig.length - 9), KEY_A), broken, "缺了尾巴打不开");
  await checkRejects(() => openBytes(new Uint8Array([...sealedSmall, 0]), KEY_A), broken, "后面多一个字节打不开");
  await checkRejects(() => openBytes(sealedBig.slice(0, 46), KEY_A), broken, "只有文件头打不开");
  const chunk = 1024 * 1024 + 16;
  const frame = 4;
  const swapped = sealedBig.slice();
  swapped.set(sealedBig.subarray(46 + frame + chunk, 46 + 2 * (frame + chunk)), 46);
  swapped.set(sealedBig.subarray(46, 46 + frame + chunk), 46 + frame + chunk);
  await checkRejects(() => openBytes(swapped, KEY_A), broken, "两段换了顺序打不开");
  const header = sealedBig.slice();
  header[25] ^= 1;
  await checkRejects(() => openBytes(header, KEY_A), broken, "改了文件头打不开");
  const length = sealedBig.slice();
  length[38] ^= 1;
  await checkRejects(() => openBytes(length, KEY_A), /头信息不对|被改动过/, "改了总长度打不开");
  await checkRejects(() => openBytes(new Uint8Array(80), KEY_A), /不是拾光的云端备份/, "别的文件不认");

  eq(chatCompletionsUrl("https://open.example/v1"), "https://open.example/v1/chat/completions", "普通接口地址后面拼 /chat/completions");
  eq(chatCompletionsUrl("https://api.example/api/llm/chat/completions.php"), "https://api.example/api/llm/chat/completions.php", "以 .php 结尾的地址原样用");
});

/** 一个按协议写的本机假服务器：记下每个用户的凭证和备份，校验值、去重都照着做 */
async function fakeBackupServer() {
  interface Stored { id: string; createdAt: string; size: number; sha: string; fingerprint: string; device: string; bytes: Buffer }
  const vaults = new Map<string, { auth: string; objects: Stored[]; pending: Map<string, Buffer[]>; created: number }>();
  const seen: Array<{ path: string; id: string; auth: string; authHeader: boolean; bytes: number; planToken: string }> = [];
  const state = { failUploads: 0 };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (part: Buffer) => chunks.push(part));
    req.on("end", () => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
        res.end(JSON.stringify(body));
      };
      if (req.method === "OPTIONS") {
        res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] ?? "*" });
        res.end();
        return;
      }
      const path = new URL(req.url ?? "/", "http://x").pathname;
      const id = String(req.headers["x-backup-id"] ?? "");
      const auth = String(req.headers["authorization"] ?? "");
      seen.push({ path, id, auth, authHeader: auth.startsWith("Bearer "), bytes: Buffer.concat(chunks).length, planToken: String(req.headers["x-plan-token"] ?? "") });
      if (path === "/api/backup/bind.php") {
        const found = vaults.get(id);
        if (found && found.auth !== auth) return json(401, { ok: false, message: "凭证不对" });
        if (!found) vaults.set(id, { auth, objects: [], pending: new Map(), created: Date.now() });
        const vault = vaults.get(id)!;
        return json(200, { ok: true, vault: { created: !found, backups: vault.objects.length, bytes: vault.objects.reduce((sum, item) => sum + item.size, 0), keep: 10 } });
      }
      const vault = vaults.get(id);
      if (!vault || vault.auth !== auth) return json(401, { ok: false, message: "凭证不对" });
      if (path === "/api/backup/list.php") return json(200, { ok: true, backups: vault.objects.map(({ bytes: _bytes, ...rest }) => rest) });
      if (path === "/api/backup/upload.php") {
        if (state.failUploads > 0) {
          state.failUploads -= 1;
          req.socket.destroy();
          return;
        }
        const upload = String(req.headers["x-backup-upload"] ?? "");
        if (!vault.pending.has(upload)) vault.pending.set(upload, []);
        vault.pending.get(upload)![Number(req.headers["x-backup-part"])] = Buffer.concat(chunks);
        return json(200, { ok: true, received: Number(req.headers["x-backup-part"]) });
      }
      if (path === "/api/backup/commit.php") {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { upload: string; parts: number; size: number; sha256: string; fingerprint: string; device: string };
        const parts = vault.pending.get(body.upload) ?? [];
        if (parts.length !== body.parts) return json(400, { ok: false, message: "还有分段没有传完" });
        const bytes = Buffer.concat(parts);
        const sha = createHash("sha256").update(bytes).digest("hex");
        if (bytes.length !== body.size || sha !== body.sha256) return json(400, { ok: false, message: "备份的校验值对不上" });
        const latest = vault.objects[0];
        if (latest && latest.fingerprint === body.fingerprint) {
          vault.pending.delete(body.upload);
          const { bytes: _bytes, ...rest } = latest;
          return json(200, { ok: true, skipped: true, backup: rest });
        }
        const stored: Stored = { id: String(vault.objects.length + 1), createdAt: new Date().toISOString(), size: bytes.length, sha, fingerprint: body.fingerprint, device: body.device, bytes };
        vault.objects.unshift(stored);
        vault.pending.delete(body.upload);
        const { bytes: _bytes, ...rest } = stored;
        return json(200, { ok: true, backup: rest });
      }
      if (path === "/api/backup/download.php") {
        const stored = vault.objects.find((item) => item.id === (JSON.parse(Buffer.concat(chunks).toString()) as { id: string }).id);
        if (!stored) return json(404, { ok: false, message: "这份备份已经不在了" });
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Access-Control-Allow-Origin": "*", "Access-Control-Expose-Headers": "x-backup-sha256", "X-Backup-Sha256": stored.sha });
        res.end(stored.bytes);
        return;
      }
      if (path === "/api/backup/delete.php") {
        const body = JSON.parse(Buffer.concat(chunks).toString()) as { id?: string; all?: boolean };
        if (body.all) vault.objects = [];
        else vault.objects = vault.objects.filter((item) => item.id !== body.id);
        return json(200, { ok: true });
      }
      json(404, { ok: false, message: "没有这个接口" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}/api/backup`,
    vaults,
    seen,
    state,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

await step("云端备份：绑定、上传、换手机取回、删除", async () => {
  const server = await fakeBackupServer();
  const shipped = { ...CLOUD_SERVICE };
  const shippedPlan = { ...PLAN_SERVICE };
  CLOUD_SERVICE.apiBase = "";
  /* 云端备份是套餐专享：每个要用备份的“手机”都要先有一份可用的套餐 */
  const plan = planServer();
  const activateOn = async (api: Api, code = "SHIGUANG-CLOUD-0001") => {
    PLAN_SERVICE.apiBase = "https://plan.example/api";
    PLAN_SERVICE.modelBase = "https://plan.example/llm/chat/completions.php";
    setNativeHttp(plan.mock);
    try {
      await api.activatePlan(`${code}-${Math.random().toString(16).slice(2, 6)}`);
    } finally {
      setNativeHttp(null);
    }
  };
  const phoneStore = createMemoryStore();
  const phone = createLocalApi(Promise.resolve(phoneStore));
  await phone.seedSample();
  const off = await phone.bootstrap();
  eq([off.cloud.serviceReady, off.cloud.hasKey, off.cloud.planReady], [false, false, false], "没配服务地址时只有占位");
  await checkRejects(() => phone.createCloudBackupKey("测试机"), /还没开通/, "没配地址时生成不了能用的密钥");

  CLOUD_SERVICE.apiBase = server.base;
  try {
    const locked = await phone.bootstrap();
    eq([locked.cloud.serviceReady, locked.cloud.planReady], [true, false], "配了地址、但还没有套餐：备份还开不了");
    await activateOn(phone);
    eq((await phone.bootstrap()).cloud.planReady, true, "开通套餐之后可以备份");
    const key = await phone.createCloudBackupKey("测试机");
    check(/^[2-9A-HJKM-Z]{16}$/.test(key), "密钥是 16 位约定字符（没有 0、1、I、L）", key);
    const fresh = (await phone.bootstrap()).cloud;
    eq([fresh.hasKey, fresh.confirmed, fresh.bound, fresh.auto], [true, false, false, false], "刚生成：有了密钥，还没确认、没绑定、不自动");
    eq(fresh.keyHint, `••••${key.slice(-4)}`, "界面上只显示尾号");
    check(!JSON.stringify(fresh).includes(key), "给界面的状态里没有密钥原文");
    await checkRejects(() => phone.createCloudBackupKey("测试机"), /已经有一把/, "已经有密钥时不覆盖");
    await checkRejects(() => phone.runCloudBackup(), /先确认/, "没确认保存之前不备份");

    /* 有密钥、但套餐没了的时候，绑定这一步也要被拦下（说明门槛在数据层，不是只在界面上） */
    await phone.removePlan();
    eq((await phone.bootstrap()).cloud.planReady, false, "套餐移除之后备份也用不了");
    await checkRejects(() => phone.bindCloudBackup(), /拾光套餐/, "没有可用的套餐时绑定被拦下");
    await activateOn(phone, "SHIGUANG-CLOUD2");
    eq((await phone.bootstrap()).cloud.planReady, true, "重新开通之后又能用");

    const bound = await phone.bindCloudBackup();
    eq([bound.vault.created, bound.vault.backups, bound.vault.keep], [true, 0, 10], "绑定：新建的保险箱，还没有备份");
    eq((await phone.bootstrap()).cloud.bound, true, "绑定后状态变了");

    // 备份：压缩、加密、分段上传、提交
    const progress: string[] = [];
    const first = await phone.runCloudBackup((p) => progress.push(p.stage));
    const firstSize = first.skipped ? 0 : first.size;
    check(first.skipped === false && firstSize > 1000, "第一次备份真的传上去了", first);
    eq(progress.at(-1), "commit", "进度走到提交");
    const uploads = server.seen.filter((call) => call.path.endsWith("upload.php"));
    eq(uploads.length, 1, "示例数据不到一段，只传了一次");
    check(uploads.every((call) => call.authHeader && call.id.length === 43 && uploads[0]!.id === call.id), "每个请求都带同一个编号和 Bearer 凭证");
    const gated = server.seen.filter((call) => call.path.endsWith("bind.php") || call.path.endsWith("commit.php"));
    check(gated.every((call) => /^tk_/.test(call.planToken)), "绑定和提交带着套餐凭证（X-Plan-Token），取回和删除不用", gated.map((call) => call.planToken.slice(0, 6)));
    const stored = server.vaults.get(uploads[0]!.id)!.objects[0]!;
    eq(stored.size, firstSize, "服务器记下的大小和传上去的一样");
    check(!stored.bytes.includes(Buffer.from("晨间快走")) && !stored.bytes.includes(Buffer.from("shiguang-backup")), "服务器上只有密文");
    eq(stored.device, "测试机", "服务器记下是哪台设备传的");
    const done = (await phone.bootstrap()).cloud;
    eq([done.bound, done.lastSize, done.lastError], [true, firstSize, ""], "本机记下了这次备份");

    const second = await phone.runCloudBackup();
    eq([second.skipped, server.vaults.get(uploads[0]!.id)!.objects.length], [true, 1], "内容没变、刚备过：不重复上传");

    // 大一点的备份要分段传：每一段一个请求，提交时核对总长度。
    // 直接往账本里放一万五千笔、备注是随机字符（压不小），让数据超过一段（2 MiB）
    const filler = Array.from({ length: 15_000 }, (_, index) => ({
      id: `tx_fill_${index}`, type: "expense" as const, amountCents: index, category: "餐饮", account: "",
      note: randomBytes(150).toString("base64").slice(0, 200),
      date: "2026-01-01", source: "manual" as const, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
    }));
    await phoneStore.ledger.putMany(filler);
    await phone.updateSettings({ profile: { name: "小林" } });
    server.state.failUploads = 1;
    const third = await phone.runCloudBackup();
    const thirdSize = third.skipped ? 0 : third.size;
    check(third.skipped === false && thirdSize > 2 * 1024 * 1024, "断了一次网，重试之后传完；这份超过一段", third);
    const later = server.seen.filter((call) => call.path.endsWith("upload.php")).length;
    check(later > uploads.length + 1, "超过一段的备份分成了多次上传（外加一次重试）", later);
    eq(server.vaults.get(uploads[0]!.id)!.objects.length, 2, "云端现在有两份");
    eq((await phone.listCloudBackups()).length, 2, "列表里也是两份，新的在前");

    // 自动备份：不到时候不做；到了时候做一次；失败记下原因、不抛出
    const autoStore = createMemoryStore();
    const auto = createLocalApi(Promise.resolve(autoStore));
    await auto.seedSample();
    await activateOn(auto, "SHIGUANG-AUTO");
    await auto.adoptCloudBackupKey(formatBackupKey(KEY_B), "新手机");
    const start = Date.now();
    eq(await maybeAutoBackup(autoStore, start + 3 * 86_400_000), false, "没开自动备份时不做");
    await auto.setCloudBackupOptions({ auto: true });
    eq(await maybeAutoBackup(autoStore, start + 3 * 86_400_000), true, "开着、从没备份过：做一次");
    eq(await maybeAutoBackup(autoStore, start + 3 * 86_400_000 + 1000), false, "刚试过（成功或失败都算），半小时内不再试");
    eq(await maybeAutoBackup(autoStore, start + 3 * 86_400_000 + 2 * 3_600_000), false, "离上一次备份不到一天：不做");
    await autoStore.ledger.putMany(filler.slice(0, 500).map((row) => ({ ...row, id: `auto_${row.id}` })));
    const day = start + 4 * 86_400_000;
    eq(await maybeAutoBackup(autoStore, day), true, "过了一天、内容有变化：再备份一次");
    const autoKey = server.vaults.get((await cloudIdentity(KEY_B)).id)!;
    eq(autoKey.objects.length, 2, "云端有了两份");
    setCloudFetch(async () => {
      throw new TypeError("fetch failed");
    });
    await autoStore.ledger.putMany(filler.slice(500, 600).map((row) => ({ ...row, id: `auto_${row.id}` })));
    eq(await maybeAutoBackup(autoStore, day + 86_400_000), false, "断网时自动备份失败，但不出错");
    eq(autoKey.objects.length, 2, "失败不会在云端留下半份");
    check(/连不上/.test((await auto.bootstrap()).cloud.lastError), "失败原因记在本机", (await auto.bootstrap()).cloud.lastError);
    setCloudFetch(null);
    eq(await maybeAutoBackup(autoStore, day + 2 * 86_400_000), true, "网络好了再试就成功");
    eq((await auto.bootstrap()).cloud.lastError, "", "成功后清掉失败原因");

    // 换手机：输入密钥 → 绑定 → 看到云端的备份 → 取回 → 导入
    const newPhone = freshApi();
    await activateOn(newPhone, "SHIGUANG-NEWPHONE");
    await checkRejects(() => newPhone.adoptCloudBackupKey("不是密钥", "新手机"), /16 位/, "乱填的密钥被拦下");
    const adopted = await newPhone.adoptCloudBackupKey(`${key.slice(0, 4).toLowerCase()} ${key.slice(4)}`, "新手机");
    eq([adopted.vault.created, adopted.vault.backups], [false, 2], "同一把密钥：不是新建，看得到原来的两份");
    const unknown = await (async () => { const other = freshApi(); await activateOn(other, "SHIGUANG-OTHER"); return other.adoptCloudBackupKey(KEY_C, "新手机"); })();
    eq([unknown.vault.created, unknown.vault.backups], [true, 0], "另一把密钥：是另一个用户，没有备份");
    const rows = await newPhone.listCloudBackups();
    eq(rows.length, 2, "新手机列得出云端的备份");
    const parsed = await newPhone.downloadCloudBackup(rows[0]!.id);
    eq(parsed.preview.transactions, (await phone.ledger("2000-01-01", "2100-12-31")).transactions.length, "解开之后和旧手机上的账目一样多");
    eq(parsed.bundle.settings.profile.name, "小林", "设置也在备份里");
    eq(parsed.preview.hasApiKey, false, "默认不带 AI Key");
    await newPhone.importBackup(parsed, "merge");
    eq((await newPhone.ledger("2000-01-01", "2100-12-31")).transactions.length, parsed.preview.transactions, "导入之后新手机上有这些账目");
    eq((await newPhone.bootstrap()).cloud.hasKey, true, "导入不影响这台手机的备份密钥");

    // 连 AI Key 一起备份的选项
    await phone.updateSettings({ ai: { baseUrl: "https://mine.example/v1", apiKey: "sk-test-key-123456" } });
    await phone.setCloudBackupOptions({ includeKey: true });
    await phone.runCloudBackup();
    const withKey = await newPhone.downloadCloudBackup((await newPhone.listCloudBackups())[0]!.id);
    eq([withKey.preview.hasApiKey, withKey.bundle.settings.ai.apiKey], [true, "sk-test-key-123456"], "勾选之后备份里带着 Key（服务器上仍是密文）");

    // 删除与解除绑定
    await newPhone.deleteCloudBackup(rows[1]!.id);
    eq((await newPhone.listCloudBackups()).length, 2, "删掉一份之后剩两份");
    await phone.forgetCloudBackup(true);
    eq([(await phone.bootstrap()).cloud.hasKey, (await newPhone.listCloudBackups()).length], [false, 0], "连云端一起删：本机忘掉密钥，云端清空");
    eq((await phone.bootstrap()).cloud.keyHint, "", "设置首页不再显示这把密钥");
    await checkRejects(() => phone.runCloudBackup(), /备份密钥/, "忘掉之后不能备份");
  } finally {
    Object.assign(CLOUD_SERVICE, shipped);
    Object.assign(PLAN_SERVICE, shippedPlan);
    setNativeHttp(null);
    setCloudFetch(null);
    await server.close();
  }
});

// ───────────── 1.10：预算、周期账单、倒数日、本机规则的提醒、撤销 ─────────────

await step("预算：这个月用掉多少、一天还能花多少", async () => {
  eq(
    budgetView("2026-12", 300_000, 218_800, "2026-12-22"),
    { month: "2026-12", monthlyCents: 300_000, spentCents: 218_800, leftCents: 81_200, usedPercent: 73, daysLeft: 10, perDayCents: 8120 },
    "按月算：剩 812 元过 10 天，一天 81.2 元",
  );
  const none = budgetView("2026-12", 0, 5000, "2026-12-01");
  eq([none.usedPercent, none.perDayCents, none.leftCents], [null, null, -5000], "没有设预算时不算比例，也不算一天能花多少");
  const past = budgetView("2026-11", 300_000, 100_000, "2026-12-01");
  eq([past.daysLeft, past.perDayCents], [0, null], "看已经过去的月份：没有剩几天可言");
  eq(budgetView("2026-12", 100_00, 120_00, "2026-12-10").leftCents, -20_00, "花超了，剩下的是负数");
  const api = freshApi();
  eq(await api.budget(), { monthlyCents: 0, bills: [] }, "一开始没有预算，也没有周期账单");
  await api.setBudget(250_000);
  eq((await api.budget()).monthlyCents, 250_000, "预算存下来了");
  await api.setBudget(0);
  eq((await api.budget()).monthlyCents, 0, "填 0 是取消预算");
  await checkRejects(() => api.setBudget(-5), /金额/, "预算不能是负数");
  eq(dueDateOf(5, "2031-03"), "2031-03-05", "每月几号换算成日期");
});

await step("周期账单：到了日子自动记一笔，一个月只记一次", async () => {
  const store = createMemoryStore();
  const rent = await saveBill(store, { title: "房租", amount: 1200, day: 5, category: "居家" });
  eq([rent.amountCents, rent.category], [120_000, "居家"], "金额换成分，分类照写的");
  // 把“上一次记账”拨到上个月，接下来按固定的日子推
  await store.kv.set("recurringBills", (await loadBills(store)).map((bill) => ({ ...bill, lastPosted: "2031-02" })));
  eq((await applyRecurringBills(store, "2031-03-04")).length, 0, "日子还没到：不记");
  const posted = await applyRecurringBills(store, "2031-03-05");
  eq(
    posted.map((p) => [p.transaction.date, p.transaction.amountCents, p.transaction.note, p.transaction.category]),
    [["2031-03-05", 120_000, "周期账单：房租", "居家"]],
    "到了日子自动记一笔，备注里写明是周期账单",
  );
  eq((await applyRecurringBills(store, "2031-03-06")).length, 0, "同一个月不重复记");
  eq((await applyRecurringBills(store, "2031-04-04")).length, 0, "下个月日子没到：不记");
  eq((await applyRecurringBills(store, "2031-04-07")).map((p) => p.transaction.date), ["2031-04-05"], "过了日子才打开应用：按该付的那一天记");
  eq((await listTransactions(store, "2031-01-01", "2031-12-31")).length, 2, "两个月各一笔");
  await checkRejects(() => saveBill(store, { title: "坏日子", amount: 10, day: 29 }), /每月几号/, "日子只能写 1 到 28");
  await checkRejects(() => saveBill(store, { title: "坏金额", amount: 0, day: 3 }), /周期账单/, "金额要大于 0");
  const unknown = await saveBill(store, { title: "别的", amount: 10, day: 3, category: "没有的分类" });
  eq(unknown.category, "其他", "不认识的分类归到其他");
  const edited = await saveBill(store, { title: "房租（涨了）", amount: 1300, day: 5 }, rent.id);
  eq([edited.id, edited.amountCents, edited.lastPosted], [rent.id, 130_000, "2031-04"], "改已有的那条：编号不变，接着上次记账的月份");
  eq(await deleteBill(store, unknown.id), true, "删掉一条");
  eq(await deleteBill(store, "bill_nope"), false, "删不存在的：什么也不动");

  // 刚加进来的那条，这个月的日子已经过了就不补记
  const api = freshApi();
  const dayOfMonth = Number(today.slice(8, 10));
  if (dayOfMonth > 1) {
    const state = await api.saveBill({ title: "话费", amount: 30, day: dayOfMonth - 1 });
    eq(state.bills[0]?.lastPosted, today.slice(0, 7), "加进来时这个月的日子已经过了：这个月不补记");
    eq(await api.applyRecurringBills(), 0, "所以这个月不会自动记它");
    await api.deleteBill(state.bills[0]!.id);
  }
  if (dayOfMonth < 28) {
    const state = await api.saveBill({ title: "会员", amount: 15, day: 28 });
    eq([state.bills[0]?.lastPosted, await api.applyRecurringBills()], [null, 0], "日子还没到的：先不记，等到了日子再记");
  }
});

await step("倒数日：每年重复的算到下一年，不重复的留在原来那天", async () => {
  eq(nextOccurrence({ date: "1990-03-08", yearly: true }, "2026-12-20"), "2027-03-08", "生日：今年过完了算到明年");
  eq(nextOccurrence({ date: "1990-03-08", yearly: true }, "2027-03-08"), "2027-03-08", "就是今天的那一次");
  eq(nextOccurrence({ date: "2026-12-25", yearly: false }, "2026-12-20"), "2026-12-25", "不重复的停在原来那一天");
  eq(nextOccurrence({ date: "2000-02-29", yearly: true }, "2027-01-01"), "2027-02-28", "2 月 29 日的纪念日，平年过 28 日");
  eq(nextOccurrence({ date: "2000-02-29", yearly: true }, "2028-01-01"), "2028-02-29", "闰年还是 29 日");
  eq(countdownLabel({ date: "2026-12-20", yearly: false }, "2026-12-20"), "就是今天", "就是今天");
  eq(countdownLabel({ date: "2026-12-21", yearly: false }, "2026-12-20"), "明天", "明天");
  eq(countdownLabel({ date: "2026-12-25", yearly: false }, "2026-12-20"), "还有 5 天", "还有几天");
  eq(countdownLabel({ date: "2026-12-17", yearly: false }, "2026-12-20"), "已经过去 3 天", "过去的写过去几天");

  const api = freshApi();
  await api.saveCountdown({ title: "妈妈生日", date: "1990-03-08", yearly: true });
  await api.saveCountdown({ title: "考试", date: addDays(today, 5) });
  await api.saveCountdown({ title: "搬家", date: addDays(today, -3) });
  const list = await api.countdowns();
  const upcoming: Array<[string, number]> = [["考试", 5], ["妈妈生日", countdownDays({ date: "1990-03-08", yearly: true }, today)]];
  eq(list.map((c) => c.title), [...upcoming.sort((a, b) => a[1] - b[1]).map((x) => x[0]), "搬家"], "还没到的按远近排在前，已经过去的排在最后");
  eq(list.find((c) => c.title === "考试")?.next, addDays(today, 5), "接下来那一次的日子");
  check(new Set(list.map((c) => c.id)).size === 3, "每条有自己的编号");
  await api.deleteCountdown(list.find((c) => c.title === "考试")!.id);
  eq((await api.countdowns()).map((c) => c.title).sort(), ["搬家", "妈妈生日"].sort(), "删掉一条");
  await checkRejects(() => api.saveCountdown({ title: "", date: today }), /倒数日/, "要有名字");
  await checkRejects(() => api.saveCountdown({ title: "坏日期", date: "2031-02-30" }), /倒数日/, "日期不合法");
});

await step("本机规则的提醒和早晚简报：只看本机自己的记录", async () => {
  const store = createMemoryStore();
  const day = "2031-03-20";
  const now = Date.parse("2031-03-20T10:00:00");
  eq(await buildNotices(store, day, now), [], "什么都没有：什么也不提醒");
  eq(await briefLines(store, day, now), { morning: "今天还没有安排，想说点什么可以直接告诉我", evening: "花一分钟写写今天的总结" }, "空着的一天，简报只说一句");

  await saveBudget(store, 300_000);
  await insertTransaction(store, { type: "expense", amount: 2500, category: "购物", note: "", date: "2031-03-10" });
  await insertTransaction(store, { type: "income", amount: 8000, category: "工资", note: "", date: "2031-03-10" });
  const budgetNotice = (await buildNotices(store, day, now)).find((n) => n.id === "budget");
  check(budgetNotice?.text.includes("83%") && budgetNotice.text.includes("500 元") && budgetNotice.where === "ledger", "预算用掉八成以上提醒；收入不算进支出", budgetNotice?.text);
  await insertTransaction(store, { type: "expense", amount: 600, category: "购物", note: "", date: "2031-03-11" });
  eq((await buildNotices(store, day, now)).find((n) => n.id === "budget")?.text, "这个月的预算已经超了 100 元", "超了就直说超了多少");

  const dates = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => addDays(day, from + i));
  await store.kv.set("habitLog", [
    { title: "阅读", dates: dates(-5, -1) },
    { title: "拉伸", dates: [...dates(-3, -1), day] },
    { title: "刚开的", dates: [] },
  ]);
  const habitNotice = (await buildNotices(store, day, now)).find((n) => n.id === "habit:阅读");
  eq([habitNotice?.kind, habitNotice?.where], ["habit", "habits"], "连着打了好几天、今天还没打卡的习惯，提醒一句");
  eq((await buildNotices(store, day, now)).filter((n) => n.kind === "habit").length, 1, "打过卡的不提；还没连起来的也不提");

  for (let i = 0; i < BUSY_DAY; i++) {
    const hour = String(8 + i).padStart(2, "0");
    await insertEvent(store, { date: day, start: `${hour}:00`, end: `${hour}:30`, title: `第 ${i + 1} 件事`, category: "other" }, "manual");
  }
  check((await buildNotices(store, day, now)).find((n) => n.id === "schedule")?.text.includes(`${BUSY_DAY} 项`), "一天里没做的、有钟点的安排太多，提醒排得满了");

  await saveBill(store, { title: "话费", amount: 30, day: 22 });
  await store.kv.set("recurringBills", (await loadBills(store)).map((bill) => ({ ...bill, lastPosted: null })));
  eq((await buildNotices(store, day, now)).find((n) => n.id === "bill:话费")?.text, "话费还有 2 天到期，30 元", "周期账单快到期了提醒一声");

  await saveCountdown(store, { title: "领证纪念日", date: day, yearly: true });
  await saveCountdown(store, { title: "体检", date: addDays(day, 1) });
  eq((await buildNotices(store, day, now)).filter((n) => n.kind === "countdown").map((n) => n.text), ["今天是领证纪念日", "明天是体检"], "倒数日就在今天或明天的，提醒一声");

  eq((await briefLines(store, day, now)).morning, "今天有 6 项安排，今天是领证纪念日，明天是体检，打开看看先做哪一件", "早间简报：先说今天的事，最多三句，最后说打开看看");
  check((await briefLines(store, day, now)).evening.startsWith("今天的安排做完了 0 项，还有 6 项，2 个习惯还没打卡。"), "晚间提醒先说今天做完了多少", await briefLines(store, day, now));

  // 刚自动记进去的周期账单：这一会儿之内提醒一句
  await insertTransaction(store, { type: "expense", amount: 1200, category: "居家", note: `${BILL_NOTE}房租`, date: today });
  const fresh = (await buildNotices(store, today, Date.now())).filter((n) => n.kind === "posted");
  eq(fresh.map((n) => n.text), ["周期账单自动记了一笔：房租。记错了就到记账页改掉"], "刚自动记进去的，提醒一声");
  eq((await briefLines(store, today, Date.now())).morning, "今天还没有安排，房租已经自动记账，3 个习惯还没打卡，想说点什么可以直接告诉我", "早间简报里也带一句");
  eq((await buildNotices(store, today, Date.now() + 31 * 60_000)).some((n) => n.kind === "posted"), false, "过了半小时就不再提");
});

await step("备份：预算、周期账单、倒数日跟着走，旧备份里没有也不碍事", async () => {
  const phone = freshApi();
  await phone.setBudget(200_000);
  await phone.saveBill({ title: "房租", amount: 1200, day: 5 });
  await phone.saveCountdown({ title: "妈妈生日", date: "1990-03-08", yearly: true });
  await phone.createTransaction({ type: "expense", amount: 12, category: "餐饮", note: "饭" });
  await phone.createEvent({ date: today, start: "09:00", end: "09:30", title: "事" });
  const full = (await phone.exportBundle(false)).bundle;
  eq([full.budget?.monthlyCents, full.bills?.length, full.countdowns?.length], [200_000, 1, 1], "完整备份里带着这三项");

  const other = freshApi();
  await other.setBudget(100_000);
  await other.saveCountdown({ title: "本机的", date: today });
  await other.importBackup(await other.readBackup(JSON.stringify(full)), "replace");
  const restored = await other.budget();
  eq([restored.monthlyCents, restored.bills.map((b) => b.title)], [200_000, ["房租"]], "覆盖导入：预算和周期账单换成备份里的");
  eq((await other.countdowns()).map((c) => c.title), ["妈妈生日"], "覆盖导入：倒数日换成备份里的");

  const third = freshApi();
  await third.setBudget(50_000);
  await third.saveCountdown({ title: "本机的", date: today });
  await third.importBackup(await third.readBackup(JSON.stringify(full)), "merge");
  eq([(await third.budget()).monthlyCents, (await third.countdowns()).map((c) => c.title).sort()], [50_000, ["妈妈生日", "本机的"]], "合并导入：设过的预算不覆盖，倒数日合并");

  const eventsOnly = (await phone.exportSelectedBundle(false, ["events"])).bundle;
  eq(Object.keys(eventsOnly.sections).sort(), ["countdowns", "events"], "只备份日程时，倒数日跟着走");
  const legacy = JSON.parse(JSON.stringify(full)) as Record<string, unknown>;
  delete legacy.budget;
  delete legacy.bills;
  delete legacy.countdowns;
  const kept = freshApi();
  await kept.setBudget(99_000);
  await kept.importBackup(await kept.readBackup(JSON.stringify(legacy)), "replace");
  eq((await kept.budget()).monthlyCents, 99_000, "旧备份里没有这几项：覆盖导入也不动本机的");

  const broken = JSON.parse(JSON.stringify(full)) as Record<string, unknown>;
  broken.bills = [{ id: "x" }];
  broken.countdowns = [{ title: "没有编号" }];
  eq((await kept.readBackup(JSON.stringify(broken))).preview.invalidByGroup, { events: 1, records: 0, habits: 0, diary: 0, transactions: 1, inbox: 0, reviews: 0, chat: 0, memories: 0, settings: 0 }, "坏掉的周期账单算在账目里，坏掉的倒数日算在日程里");
});

await step("撤销：确认后写进去的能撤回来，之后改过的不动", async () => {
  const api = freshApi();
  const saved = await api.commitActions([
    { kind: "transaction", input: { type: "expense", amount: 32, category: "餐饮", note: "午饭" }, summary: "" },
    { kind: "event", input: { date: today, start: "12:00", end: "13:00", title: "午休", category: "other" }, summary: "" },
    { kind: "habit", input: { title: "阅读", date: today }, summary: "" },
    { kind: "health", input: { date: today, kind: "weight", label: "体重", value: 70.2, unit: "kg" }, summary: "" },
  ] as ProposedAction[]);
  const record = saved.record;
  eq([record.transactionIds.length, record.eventIds.length, record.habits.length, record.entryIds.length], [1, 1, 1, 1], "写进去的四样各记下了编号");
  // 把那件日程勾成完成：它就算改过了
  await api.updateEvent(record.eventIds[0]!, { status: "done" });
  eq(await api.undoCommit(record), { undone: 3, kept: 1 }, "账目、打卡、身体数据撤回来；勾过完成的那件日程不动");
  eq([(await api.ledger(today, today)).transactions.length, (await api.habitLog())[0]?.dates, (await api.healthRecords(today, today)).length], [0, [], 0], "三样都不在了");
  check((await api.day(today)).events.some((e) => e.id === record.eventIds[0]), "改过的那条还在");
  eq(await api.undoCommit(record), { undone: 0, kept: 1 }, "再撤一次：没有东西可撤了");

  const plain = freshApi();
  const again = await plain.commitActions([{ kind: "transaction", input: { type: "expense", amount: 10, category: "交通", note: "" }, summary: "" }] as ProposedAction[]);
  eq(await plain.undoCommit(again.record), { undone: 1, kept: 0 }, "没改过的直接撤掉");

  // 对话里说“确认”写进去的也能撤
  const chat = freshApi();
  const first = await ask(chat, "记一笔打车 18");
  check(first.actions.length === 1 && first.actions[0]?.kind === "transaction", "助手先给出待确认的一笔", first.actions.map((a) => a.kind));
  const second = await ask(chat, "确认");
  const confirmed = second.events.find((e) => e.type === "confirmed");
  check(confirmed?.type === "confirmed" && confirmed.record?.transactionIds.length === 1, "对话里说“确认”时，也记下写进去的是哪一笔", confirmed);
  if (confirmed?.type === "confirmed" && confirmed.record) {
    eq([await chat.undoCommit(confirmed.record), (await chat.ledger(today, today)).transactions.length], [{ undone: 1, kept: 0 }, 0], "撤回来之后账本里没有这一笔");
  }
});

await step("习惯的统计：最长连着多少天、累计多少次", async () => {
  eq(bestStreak(["2026-12-01", "2026-12-02", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"]), 4, "不连着的两段里取长的那段");
  eq(bestStreak([]), 0, "一天都没打过是 0");
  eq(
    habitStats([{ title: "a", dates: ["2026-12-01", "2026-12-02"] }, { title: "b", dates: Array.from({ length: 5 }, (_, i) => addDays("2026-12-01", i)) }]),
    { habits: 2, total: 7, best: 5 },
    "累计次数和最长连续",
  );

  // 成就卡片：做到的写上是哪一天，没做到的写差多少
  const none = habitMilestones([]);
  check(none.every((m) => m.at === null), "一次都没打过：一枚都没做到", none.map((m) => m.at));
  eq(none.find((m) => m.id === "total100")?.hint, "还差 100 次", "没做到的写差多少");
  const week = Array.from({ length: 7 }, (_, i) => addDays("2026-12-01", i));
  const got = habitMilestones([
    { title: "早睡", dates: week },
    { title: "读书", dates: ["2026-12-01", "2026-12-02", "2026-12-04"] },
    { title: "拉伸", dates: ["2026-12-05"] },
    { title: "还没开始", dates: [] },
  ]);
  const atOf = (id: string) => got.find((m) => m.id === id)?.at;
  eq(atOf("first"), "2026-12-01", "第一次打卡是哪一天");
  eq(atOf("streak3"), "2026-12-03", "连到第三天的那一天");
  eq(atOf("streak7"), "2026-12-07", "连到第七天的那一天");
  eq(atOf("streak30"), null, "没连到 30 天");
  eq(got.find((m) => m.id === "streak30")?.hint, "最长连过 7 天", "没做到的写最长连过多少");
  eq(atOf("three"), "2026-12-05", "第三个打过卡的习惯是哪一天开始的：没打过卡的不算");
  eq([atOf("total100"), got.find((m) => m.id === "total100")?.hint], [null, "还差 89 次"], "一共才 11 次，不到 100 次");
  const hundred = habitMilestones([{ title: "一个", dates: Array.from({ length: 100 }, (_, i) => addDays("2026-08-01", i)) }]);
  eq([hundred.find((m) => m.id === "total100")?.at, hundred.find((m) => m.id === "streak100")?.at, hundred.find((m) => m.id === "streak30")?.at], ["2026-11-08", "2026-11-08", "2026-08-30"], "第 100 次、连到第 30 / 100 天各是哪一天");
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);