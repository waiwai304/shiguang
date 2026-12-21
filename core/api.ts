// 界面唯一的数据入口：把 core/ 里的业务逻辑收拢成一组方法，直接在应用里调用。
// 存储是哪一种（手机上的 IndexedDB、测试用的内存）由调用方决定，界面不关心。

import { createEngine, resolveAiMode } from "./ai/engine";
import { askDiary } from "./ai/diary";
import { deleteDiary, diaryIndex, readDiary, saveDiary } from "./diary";
import type { DiaryEntry, DiaryInput, DiaryItem, DiaryScope } from "../shared/diary";
import { LiveEngine } from "./ai/live";
import type { SourceImage } from "./vision";
import { analyzeImages } from "./vision";
import { changeHabit, loadHabitLog, type HabitChange } from "./habit-log";
import { habitKey, type HabitLog } from "../shared/habits";
import { applyRecurringBills, deleteBill, loadBills, loadBudget, saveBill, saveBudget } from "./budget";
import { countdownViews, deleteCountdown, loadCountdowns, saveCountdown } from "./countdown";
import { buildNotices } from "./notices";
import type { CountdownView } from "../shared/countdown";
import { lifeReply } from "./agent/life-log";
import { commitBatch, runAgent } from "./agent";
import { createReview, getReview, listReviews } from "./review";
import { acceptInbox, dismissInbox, ingestNotification, listInbox, pendingCount } from "./inbox";
import { buildTrend, progressOf } from "./stats";
import { confirmPlan, generatePlan } from "./planner";
import type { ConfirmResult, GeneratedPlan } from "./planner";
import { clearDailyPlan, loadDailyPlan, recommendDay, saveDailyPlan } from "./daily";
import { dayEvents, deleteEvent, insertEvent, listEvents, updateEvent } from "./events";
import { deleteRecord, insertRecords, listRecords } from "./health";
import { deleteTransaction, insertTransaction, listTransactions, monthlyTotals, summarizeLedger, updateTransaction } from "./ledger";
import { clearSample, hasSample, seedSample } from "./seed";
import { loadSettings, updateSettings } from "./settings";
import { activatePlan, deviceIdOf, ensurePlan, loadPlan, notePlanClock, notePlanLimited, notePlanUsage, planHeaderProvider, planPublic, refreshPlan, removePlan, setPlanPaused, withPlan } from "./plan";
import { setChatHeaderProvider, setChatHooks } from "./ai/client";
import type { PlanPublic } from "../shared/plan";
import {
  adoptCloudKey, backupNow, bindCloud, cloudPublic, createCloudKey, deleteCloudBackup, downloadCloudBackup,
  forgetCloud, listCloudBackups, maybeAutoBackup, revealCloudKey, setCloudOptions,
} from "./cloud";
import type { CloudBackupEntry, CloudBackupResult, CloudProgress, CloudPublic, CloudVault } from "../shared/cloud";
import { backupFileName, exportAll, exportSelected, importBackup, readBackup } from "./transfer";
import type { ParsedBackup } from "./transfer";
import { appendChat, loadChat, recentTurns } from "./chat";
import { clearChat as clearChatStore } from "./chat";
import { buildInsight } from "./insight";
import { recordPlanFeedback as savePlanFeedback } from "./feedback";
import { addMemory as putMemory, forgetAllMemories as removeAllMemories, forgetMemory as removeMemory, loadMemories, memoriesStamp } from "./memory";
import { foldChat } from "./summary";
import { dayTimeline, searchRecords } from "./search";
import { buildReport } from "./report";
import { clearPendingActions, isCancelText, isConfirmText, isStrongConfirmText, loadPendingActions, savePendingActions } from "./pending";
import { DEVICE_MODEL, testDeviceModel } from "./ai/device";
import { transcribeSpeech, voicePrefsOf, type SpeechSend, type VoicePrefs } from "./voice";
import { newId, nowIso } from "./ids";
import type { Store } from "./store";
import { addDays, normalizeDateInput, todayLocal, toMinutes } from "../shared/dates";
import { summarize } from "../shared/health";
import type {
  AgentEvent,
  AiProbeTarget,
  AiTestResponse,
  BackupGroup,
  BootstrapResponse,
  BudgetState,
  CommitRecord,
  DailyRecommendation,
  DayDetail,
  ExportBundle,
  ExtractResponse,
  HabitSummary,
  ImportSummary,
  LedgerMonthTotal,
  LedgerSummary,
  MemoryInput,
  Notice,
  PlanStreamEvent,
  ProposedAction,
  PublicSettings,
  PeriodReport,
  ReportKind,
  SearchResult,
  SelectiveExportBundle,
  TimelineDay,
  TrendPoint,
  VisionResponse,
} from "../shared/api";
import type { Category, ChatTurn, DailyPlanRecord, EventItem, HealthRecord, InboxItem, MemoryItem, PlanDraft, Review, Settings, SettingsUpdate, Transaction, Wallpaper } from "../shared/schemas";
import { loadWallpaper, saveWallpaper } from "./wallpaper";

export interface LedgerResponse {
  from: string;
  to: string;
  transactions: Transaction[];
  summary: LedgerSummary;
  /** 截止 to 的最近几个月的月度收支 */
  months: LedgerMonthTotal[];
}

/** 界面会用到的全部数据操作 */
export interface LocalApi {
  bootstrap(): Promise<BootstrapResponse>;
  day(date: string): Promise<DayDetail>;
  events(from: string, to: string): Promise<EventItem[]>;
  trend(days: number): Promise<TrendPoint[]>;

  createEvent(input: unknown): Promise<EventItem>;
  updateEvent(id: string, patch: unknown): Promise<EventItem>;
  deleteEvent(id: string): Promise<void>;
  plan(input: { text: string; date?: string }, emit: (e: PlanStreamEvent) => void): Promise<GeneratedPlan>;
  confirmPlan(draft: PlanDraft, now?: Date): Promise<ConfirmResult>;

  healthRecords(from: string, to: string): Promise<HealthRecord[]>;
  saveRecords(records: unknown[], source?: "manual" | "vision"): Promise<{ saved: HealthRecord[]; skipped: number }>;
  deleteRecord(id: string): Promise<void>;
  analyzeImages(images: SourceImage[]): Promise<VisionResponse>;

  ingestNotification(input: { title: string; text: string; origin?: "paste" | "share" }): Promise<ExtractResponse>;
  inbox(status?: InboxItem["status"]): Promise<InboxItem[]>;
  acceptInbox(id: string, overrides?: Record<string, unknown>): Promise<EventItem>;
  dismissInbox(id: string): Promise<void>;
  /** 把收件箱里的这一条直接丢掉，不留底。已经加进日程的那条不行：日程的来路靠它 */
  dropInbox(id: string): Promise<void>;
  reviews(days: number): Promise<Review[]>;
  createReview(date: string): Promise<{ review: Review; degraded?: string }>;

  ledger(from: string, to: string, months?: number): Promise<LedgerResponse>;
  createTransaction(input: unknown): Promise<Transaction>;
  updateTransaction(id: string, patch: unknown): Promise<Transaction>;
  deleteTransaction(id: string): Promise<void>;

  // ───────────── 预算、周期账单、倒数日、本机规则的提醒 ─────────────
  budget(): Promise<BudgetState>;
  /** monthlyCents 为 0 是取消预算 */
  setBudget(monthlyCents: number): Promise<BudgetState>;
  /** 加一条周期账单；给了 id 是改那一条 */
  saveBill(input: unknown, id?: string): Promise<BudgetState>;
  deleteBill(id: string): Promise<BudgetState>;
  /** 到了日子的周期账单自动记进账本。应用打开时调一次，返回记了几笔 */
  applyRecurringBills(): Promise<number>;
  countdowns(): Promise<CountdownView[]>;
  saveCountdown(input: unknown, id?: string): Promise<CountdownView[]>;
  deleteCountdown(id: string): Promise<CountdownView[]>;
  /** 今天值得留意的事：只看本机的记录，不读通知 */
  notices(): Promise<Notice[]>;
  /** 把一次确认写进去的东西撤掉。之后改过的那几条不动，数在 kept 里 */
  undoCommit(record: CommitRecord): Promise<{ undone: number; kept: number }>;

  // ───────────── 回忆 ─────────────

  /** 在日程、待办、账目和每日总结里找关键词。diary 为真时连日记一起找，只能由用户在“回忆”页里自己打开 */
  search(query: string, options?: { diary?: boolean }): Promise<SearchResult>;
  /** 某一天记下的东西，和往年的同一天 */
  timeline(date: string): Promise<TimelineDay>;
  /** 周报或月报，全部由本机的记录算出来。anchor 所在的那一周（周一起）或那一个自然月；这一期还没开始时为 null */
  report(kind: ReportKind, anchor?: string): Promise<PeriodReport | null>;

  /** 和助手说一句话；过程中的回答、计划、待确认操作通过 emit 陆续给出。每句话都会先读本机数据，并带上最近几轮对话和更早对话的摘要 */
  agent(text: string, emit: (e: AgentEvent) => void, diary?: DiaryScope): Promise<void>;
  diaryIndex(): Promise<DiaryItem[]>;
  /** 打开一篇日记。只需要它的编号和版本号：改过或删掉之后，旧的那个版本号就打不开了 */
  readDiary(ref: Pick<DiaryItem, "id" | "revision">): Promise<DiaryEntry>;
  saveDiary(input: DiaryInput, original?: Pick<DiaryItem, "id" | "revision">): Promise<DiaryItem>;
  deleteDiary(item: Pick<DiaryItem, "id" | "revision">): Promise<void>;
  /** 这台手机上保存的对话记录，由早到晚 */
  chat(): Promise<ChatTurn[]>;
  /** 清空对话记录。助手记下的偏好、行程、账目这些数据不受影响 */
  clearChat(): Promise<void>;
  /** 用户确认后，把待确认的操作写进去 */
  commitActions(actions: ProposedAction[], original?: ProposedAction[]): Promise<{ events: EventItem[]; transactions: Transaction[]; entries: number; record: CommitRecord }>;
  /** 用户不要这一批了：清掉“对话里说确认”要用的记录 */
  discardPendingActions(actions?: ProposedAction[]): Promise<void>;
  /**
   * 语音对话：把原生层刚录的一段话交给模型接口听成文字。录音一直在原生层，
   * 这里只把接口地址、Key 和模型名交给 send，由应用在手机上发出去。听不出来时抛出给用户看的说明
   */
  transcribeSpeech(send: SpeechSend): Promise<string>;
  /** 语音对话用的那几项设置此刻的值 */
  voiceSettings(): Promise<VoicePrefs>;

  /** 助手记下的关于用户的事，最近提到过的在前 */
  memories(): Promise<MemoryItem[]>;
  /** 用户自己在设置里添加一条记忆 */
  addMemory(input: MemoryInput): Promise<MemoryItem>;
  forgetMemory(id: string): Promise<void>;
  forgetAllMemories(): Promise<void>;
  /** 从记录里看出来的常做的事：几次、通常几点、多在周几。不另外保存 */
  habits(): Promise<HabitSummary[]>;
  habitLog(): Promise<HabitLog[]>;
  changeHabit(change: HabitChange): Promise<void>;
  /** 记下用户对一份建议计划的取舍：哪些建议留下来了 */
  recordPlanFeedback(source: "plan" | "daily", items: Array<{ category: Category; start?: string; kept: boolean }>): Promise<void>;

  /** 每天第一次打开时按记录排的一版今天的建议。今天已经用过、或者关掉了这个功能时为 null */
  dailyRecommendation(now?: Date): Promise<DailyRecommendation | null>;
  /** 不喜欢这一版：再排一版 */
  regenerateDailyRecommendation(now?: Date): Promise<DailyRecommendation | null>;
  /** 今天这版用掉了，或者先不用了 */
  setDailyRecommendationStatus(status: "accepted" | "dismissed", now?: Date): Promise<void>;

  updateSettings(patch: SettingsUpdate): Promise<PublicSettings>;
  testAi(target?: AiProbeTarget): Promise<AiTestResponse>;

  // ───────────── 自己选的背景图（只在本机，不进备份） ─────────────

  /** 存着的背景图；没选过是 null */
  wallpaper(): Promise<Wallpaper | null>;
  /** 换一张；传 null 是删掉 */
  setWallpaper(image: Wallpaper | null): Promise<Wallpaper | null>;

  // ───────────── 套餐（按月订阅的云端模型） ─────────────

  /** 用卡密开通这台手机。卡密在服务端和设备绑定 */
  activatePlan(code: string): Promise<PlanPublic>;
  /** 重新问一次服务端：到期时间、凭证以这次为准 */
  refreshPlan(): Promise<PlanPublic>;
  /** 先不用套餐的接口 / 再用上 */
  setPlanPaused(paused: boolean): Promise<PlanPublic>;
  /** 在这台手机上删掉套餐记录。卡密在服务端仍然有效 */
  removePlan(): Promise<PlanPublic>;
  /** 这台手机的编号：买卡密时带上，卖家把卡密绑到它上面 */
  planDeviceId(): Promise<string>;

  // ───────────── 云端备份（打包、加密后存到发行方的服务器，靠备份密钥找回） ─────────────

  /** 生成一把新的备份密钥。返回密钥原文，界面只在用户确认保存之前显示它 */
  createCloudBackupKey(device: string): Promise<string>;
  /** 换手机：输入以前保存的备份密钥，交给服务端认一次 */
  adoptCloudBackupKey(input: string, device: string): Promise<{ key: string; vault: CloudVault }>;
  /** 让服务端认一次本机的密钥：生成之后第一次用，或者上一次没连上 */
  bindCloudBackup(): Promise<{ vault: CloudVault }>;
  setCloudBackupOptions(patch: { auto?: boolean; includeKey?: boolean }): Promise<CloudPublic>;
  /** 密钥原文。界面要先问过用户 */
  revealCloudBackupKey(): Promise<string>;
  /** 现在备份一次 */
  runCloudBackup(onProgress?: (progress: CloudProgress) => void): Promise<CloudBackupResult>;
  /** 到点了的自动备份：没开、不到时候、正在做都返回 false；失败原因记在本机，不抛出 */
  autoCloudBackup(): Promise<boolean>;
  listCloudBackups(): Promise<CloudBackupEntry[]>;
  /** 取回一份备份并解开，内容和“导入备份”选好文件之后拿到的一样 */
  downloadCloudBackup(id: string): Promise<ParsedBackup>;
  /** 删掉云端的一份；"all" 是全部。本机的密钥留着 */
  deleteCloudBackup(target: string | "all"): Promise<void>;
  /** 在这台手机上忘掉备份密钥。deleteRemote 为真时连云端的备份一起删 */
  forgetCloudBackup(deleteRemote: boolean): Promise<void>;

  seedSample(): Promise<void>;
  clearSample(): Promise<void>;
  /** 清空这台手机上的全部数据 */
  wipeAll(): Promise<void>;

  exportBundle(includeKey: boolean): Promise<{ bundle: ExportBundle; fileName: string }>;
  exportSelectedBundle(includeKey: boolean, groups: readonly BackupGroup[]): Promise<{ bundle: SelectiveExportBundle; fileName: string }>;
  readBackup(text: string): Promise<ParsedBackup>;
  importBackup(parsed: ParsedBackup, mode: "merge" | "replace", groups?: readonly BackupGroup[]): Promise<ImportSummary>;
}

/** 预算和周期账单一起读出来 */
async function budgetStateOf(store: Store): Promise<BudgetState> {
  const [budget, bills] = await Promise.all([loadBudget(store), loadBills(store)]);
  return { monthlyCents: budget.monthlyCents, bills };
}

/** 倒数日排好序给页面看 */
async function countdownStateOf(store: Store): Promise<CountdownView[]> {
  return countdownViews(await loadCountdowns(store), todayLocal());
}

/** 返回给界面时抹掉 Key 本身 */
export function toPublicSettings(s: Settings): PublicSettings {
  const { apiKey, ...ai } = s.ai;
  return { ...s, ai: { ...ai, apiKeySet: apiKey.trim().length > 0, apiKeyHint: apiKey ? `••••${apiKey.slice(-4)}` : "" } };
}

/** 用户在对话里确认了上一轮的待确认内容之后，如实说存了什么、这个月花到哪了 */
async function savedActionsAnswer(store: Store, actions: ProposedAction[], transactions: Transaction[], events: EventItem[]): Promise<string> {
  const lines = actions.map((action) => `- ${action.summary}`);
  const head = transactions.length && !events.length ? "好，都写进账本了：" : events.length && !transactions.length ? "好，都加进日程了：" : "好，都写进去了：";
  const parts = [head, ...lines];
  if (transactions.length) {
    const monthStart = `${todayLocal().slice(0, 7)}-01`;
    const rows = await listTransactions(store, monthStart, todayLocal());
    const expense = rows.filter((t) => t.type === "expense");
    const total = expense.reduce((sum, t) => sum + t.amountCents, 0);
    parts.push("", `本月支出到 ${(total / 100).toFixed(2)} 元，一共 ${expense.length} 笔。`);
  }
  return parts.filter((line) => line !== undefined).join("\n");
}

/** 存下来的那一版建议，去掉“今天用过没有”的状态 */
function toRecommendation(stored: DailyPlanRecord): DailyRecommendation {
  return { date: stored.date, plan: stored.plan!, basedOn: stored.basedOn, aiMode: stored.aiMode, degraded: stored.degraded, variant: stored.variant };
}

export function createLocalApi(storePromise: Promise<Store>): LocalApi {
  const today = () => todayLocal();
  const dayOf = (value?: string) => normalizeDateInput(value ?? "", today());

  /**
   * 喂给模型的那份设置：套餐在用时，地址和凭证换成套餐的（凭证快过期会先换一对新的）。
   * 界面、备份、提醒里显示的还是用户自己填的那份（loadSettings）。
   */
  const aiSettings = async (store: Store): Promise<Settings> => withPlan(await loadSettings(store), await ensurePlan(store));

  // 走套餐的模型请求要带上设备号和这台手机的签名；服务器报回来的用量、“今天用完了”记进本机
  setChatHeaderProvider(planHeaderProvider(() => storePromise));
  setChatHooks({
    onPlanLimited: async (used, limit, retryAfter) => {
      await notePlanLimited(await storePromise, used, limit, retryAfter);
      await dataChanged();
    },
    onPlanUsage: async (used, limit) => {
      await notePlanUsage(await storePromise, used, limit);
    },
    onPlanClock: async (serverTime) => {
      await notePlanClock(await storePromise, serverTime);
    },
  });

  async function dayDetail(date: string): Promise<DayDetail> {
    const store = await storePromise;
    // 不限时间、还没做完的待办会从更早的日子顺延过来，所以这里读的是“这一天要面对的”，不只是这一天记下的
    const [events, records, review] = await Promise.all([dayEvents(store, date), listRecords(store, date, date), getReview(store, date)]);
    const summary = summarize(records);
    return { date, events, records, summary, review, progress: progressOf(events), workouts: summary.workouts };
  }

  /** 每次写入后发一个"数据变了"的信号：界面据此重新读取，装成应用后系统通知也据此重排 */
  async function dataChanged(): Promise<void> {
    if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("shiguang:data-changed"));
  }

  return {
    async bootstrap(): Promise<BootstrapResponse> {
      const store = await storePromise;
      const settings = await loadSettings(store);
      // 显示用的是“实际会用的那份”：套餐在用时，模式是云端、模型名取套餐给的
      const effective = withPlan(settings, await loadPlan(store));
      return {
        now: new Date().toISOString(),
        today: today(),
        aiMode: resolveAiMode(effective.ai),
        aiModel: effective.ai.provider === "device" ? DEVICE_MODEL : effective.ai.textModel,
        settings: toPublicSettings(settings),
        plan: await planPublic(store),
        cloud: await cloudPublic(store),
        inboxPending: await pendingCount(store),
        hasSampleData: await hasSample(store),
      };
    },

    day: async (date) => dayDetail(dayOf(date)),

    events: async (from, to) => listEvents(await storePromise, dayOf(from), dayOf(to)),

    trend: async (days) => buildTrend(await storePromise, today(), Math.min(90, Math.max(2, Math.round(days) || 14))),

    // ───────────── 行程 ─────────────

    async createEvent(input) {
      const event = await insertEvent(await storePromise, input, "manual");
      await dataChanged();
      return event;
    },

    async updateEvent(id, patch) {
      const event = await updateEvent(await storePromise, id, patch);
      if (!event) throw new Error("没有找到这条行程");
      await dataChanged();
      return event;
    },

    async deleteEvent(id) {
      await deleteEvent(await storePromise, id);
      await dataChanged();
    },

    plan: async (input, emit) => generatePlan(await storePromise, await aiSettings(await storePromise), input, emit),

    async confirmPlan(draft, now = new Date()) {
      const result = await confirmPlan(await storePromise, await loadSettings(await storePromise), draft, "", now);
      await dataChanged();
      return result;
    },

    // ───────────── 身体数据 ─────────────

    healthRecords: async (from, to) => listRecords(await storePromise, dayOf(from), dayOf(to)),

    async saveRecords(records, source = "manual") {
      const result = await insertRecords(await storePromise, records, source);
      await dataChanged();
      return result;
    },

    async deleteRecord(id) {
      await deleteRecord(await storePromise, id);
      await dataChanged();
    },

    analyzeImages: async (images) => analyzeImages(await aiSettings(await storePromise), images),

    // ───────────── 通知收件箱 ─────────────

    ingestNotification: async (input) => {
      const store = await storePromise;
      const res = await ingestNotification(store, await aiSettings(store), input);
      await dataChanged();
      return res;
    },

    inbox: async (status) => listInbox(await storePromise, status),

    async acceptInbox(id, overrides = {}) {
      const event = await acceptInbox(await storePromise, id, overrides);
      await dataChanged();
      return event;
    },

    async dismissInbox(id) {
      await dismissInbox(await storePromise, id);
      await dataChanged();
    },

    async dropInbox(id) {
      const store = await storePromise;
      const row = await store.inbox.get(id);
      if (row && row.status !== "accepted") {
        await store.inbox.delete(id);
        await dataChanged();
      }
    },

    // ───────────── 每日总结 ─────────────

    reviews: async (days) => listReviews(await storePromise, addDays(today(), -(Math.min(90, Math.max(1, Math.round(days) || 14)) - 1)), today()),

    async createReview(date) {
      const res = await createReview(await storePromise, await aiSettings(await storePromise), date ?? today());
      await dataChanged();
      return res;
    },

    // ───────────── 记账 ─────────────

    async ledger(from, to, months = 6) {
      const store = await storePromise;
      const start = dayOf(from);
      const end = dayOf(to);
      const transactions = await listTransactions(store, start, end);
      return { from: start, to: end, transactions, summary: summarizeLedger(transactions), months: await monthlyTotals(store, Math.min(24, Math.max(1, months)), end) };
    },

    async createTransaction(input) {
      const row = await insertTransaction(await storePromise, input, "manual");
      await dataChanged();
      return row;
    },

    async updateTransaction(id, patch) {
      const row = await updateTransaction(await storePromise, id, patch);
      if (!row) throw new Error("没有找到这笔账");
      await dataChanged();
      return row;
    },

    deleteTransaction: async (id) => {
      await deleteTransaction(await storePromise, id);
      await dataChanged();
    },

    // ───────────── 预算、周期账单、倒数日、本机规则的提醒 ─────────────

    budget: async () => budgetStateOf(await storePromise),

    async setBudget(monthlyCents) {
      await saveBudget(await storePromise, monthlyCents);
      await dataChanged();
      return budgetStateOf(await storePromise);
    },

    async saveBill(input, id) {
      await saveBill(await storePromise, input, id);
      await dataChanged();
      return budgetStateOf(await storePromise);
    },

    async deleteBill(id) {
      await deleteBill(await storePromise, id);
      await dataChanged();
      return budgetStateOf(await storePromise);
    },

    async applyRecurringBills() {
      const posted = await applyRecurringBills(await storePromise);
      if (posted.length) await dataChanged();
      return posted.length;
    },

    countdowns: async () => countdownStateOf(await storePromise),

    async saveCountdown(input, id) {
      await saveCountdown(await storePromise, input, id);
      await dataChanged();
      return countdownStateOf(await storePromise);
    },

    async deleteCountdown(id) {
      await deleteCountdown(await storePromise, id);
      await dataChanged();
      return countdownStateOf(await storePromise);
    },

    notices: async () => buildNotices(await storePromise),

    async undoCommit(record) {
      const store = await storePromise;
      const result = await store.atomicWrite(async (db) => {
        let undone = 0;
        let kept = 0;
        // 之后改过的（勾了完成、改过金额）就不动了：撤销只收回原样没动的那几条。
        // 修改时间和创建时间可能落在同一毫秒里，所以日程再看一眼状态
        const untouched = (row: { createdAt: string; updatedAt: string; status?: string }) => row.updatedAt <= row.createdAt && row.status !== "done" && row.status !== "skipped";
        for (const id of record.transactionIds) {
          const row = await db.ledger.get(id);
          if (!row) continue;
          if (!untouched(row)) kept += 1;
          else {
            await db.ledger.delete(id);
            undone += 1;
          }
        }
        for (const id of record.eventIds) {
          const row = await db.events.get(id);
          if (!row) continue;
          if (!untouched(row)) kept += 1;
          else {
            await db.events.delete(id);
            undone += 1;
          }
        }
        // 行在就删、就算一项：不靠 delete 的返回值（手机上的存储和内存实现给的不一样）
        for (const id of record.entryIds) {
          if (!(await db.healthRecords.get(id))) continue;
          await db.healthRecords.delete(id);
          undone += 1;
        }
        for (const habit of record.habits) {
          const item = (await loadHabitLog(db)).find((row) => habitKey(row.title) === habitKey(habit.title));
          if (!item?.dates.includes(habit.date)) continue;
          await changeHabit(db, { type: "check", title: item.title, date: habit.date, done: false });
          undone += 1;
        }
        return { undone, kept };
      });
      await dataChanged();
      return result;
    },

    search: async (query, options = {}) => searchRecords(await storePromise, query, { diary: options.diary === true }),
    timeline: async (date) => dayTimeline(await storePromise, dayOf(date)),
    report: async (kind, anchor) => buildReport(await storePromise, await aiSettings(await storePromise), kind, dayOf(anchor)),

    // ───────────── 智能助手 ─────────────

    diaryIndex: async () => diaryIndex(await storePromise),
    readDiary: async (ref) => readDiary(await storePromise, ref),
    async saveDiary(input, original) {
      const item = await (await storePromise).atomicWrite((db) => saveDiary(db, input, original));
      await dataChanged();
      return item;
    },
    async deleteDiary(item) {
      await (await storePromise).atomicWrite((db) => deleteDiary(db, item));
      await dataChanged();
    },

    agent: async (text, emit, diary) => {
      const store = await storePromise;
      const settings = await aiSettings(store);
      const trimmed = text.trim();
      // 在任何记忆、摘要、待确认操作前分流。没有授权时普通调用不会查询日记目录。
      if (diary !== undefined) return askDiary(store, settings, diary, trimmed, emit);
      // 上一轮给出的待确认内容：用户在对话里说“确认/保存”时直接写进去，
      // 不再交给模型——否则模型会顺着“确认”两个字说“都存下了”，账本其实没动
      const pending = await loadPendingActions(store);
      if (pending && isCancelText(trimmed)) {
        await clearPendingActions(store);
        emit({ type: "cancelled" });
        const answer = "好，这次先不写进去。";
        emit({ type: "answer", text: answer, aiMode: pending.mode });
        await appendChat(store, { id: newId("ch"), at: nowIso(), user: trimmed, assistant: answer, mode: pending.mode, produced: [] });
        return;
      }
      if (pending && isConfirmText(trimmed)) {
        emit({ type: "status", text: "正在把待确认的内容写进去" });
        const { events, transactions, entries, record } = await store.atomicWrite(async (db) => {
          if ((await loadPendingActions(db))?.id !== pending.id) throw new Error("待确认内容已经变化，请重新查看");
          const saved = await commitBatch(db, pending.actions);
          await clearPendingActions(db);
          return saved;
        });
        await dataChanged();
        emit({ type: "confirmed", events: events.length, transactions: transactions.length, entries, timed: events.some((e) => !e.untimed), record });
        const answer = await savedActionsAnswer(store, pending.actions, transactions, events);
        emit({ type: "answer", text: answer, aiMode: pending.mode });
        await appendChat(store, { id: newId("ch"), at: nowIso(), user: trimmed, assistant: answer, mode: pending.mode, produced: [] });
        return;
      }
      if (!pending && isStrongConfirmText(trimmed)) {
        // 没有等确认的东西时，“确认”不该交给模型编一段“已经存好了”
        const answer = "现在没有等你确认的内容。要记账直接说花了多少；排好的安排也要在卡片上过目后才会写进日程。";
        emit({ type: "answer", text: answer, aiMode: resolveAiMode(settings.ai) });
        await appendChat(store, { id: newId("ch"), at: nowIso(), user: trimmed, assistant: answer, mode: resolveAiMode(settings.ai), produced: [] });
        return;
      }
      // 明确的生活记录在本机解析。此处不调用模型，也不把这句话当作日程或长期偏好。
      const life = await lifeReply(store, trimmed, today());
      if (life) {
        const { answer, actions } = life;
        if (actions.length) await savePendingActions(store, actions, "demo");
        emit({ type: "answer", text: answer, aiMode: "demo" });
        if (actions.length) emit({ type: "actions", actions, aiMode: "demo" });
        await appendChat(store, {
          id: newId("ch"), at: nowIso(), user: trimmed, assistant: answer,
          mode: "demo", produced: actions.length ? ["actions"] : [],
        });
        return;
      }
      // 窗口外的旧对话攒够一批了，先压成摘要：这次的回答就用得上更早的上下文
      await foldChat(store, settings).catch(() => undefined);
      // 这一轮说了什么、助手答了什么，结束后存进对话记录，下一次接着聊
      const turn: ChatTurn = { id: newId("ch"), at: nowIso(), user: trimmed, assistant: "", mode: "demo", produced: [] };
      const emitted: ProposedAction[] = [];
      // 对话里可能记下了关于用户的事（偏好、目标）：记下了才通知界面重新读，周报里的目标进展才跟得上
      const memoriesBefore = await memoriesStamp(store);
      await runAgent(text, { store, settings, history: recentTurns(await loadChat(store)) }, (ev) => {
        if (ev.type === "answer") {
          turn.assistant = [turn.assistant, ev.text].filter(Boolean).join("\n\n");
          turn.mode = ev.aiMode;
          if (ev.query) turn.query = ev.query;
        } else if (ev.type === "plan") {
          turn.produced.push("plan");
          turn.mode = ev.aiMode;
          turn.planDate = ev.plan.date;
          if (ev.input) turn.planInput = ev.input;
        } else if (ev.type === "actions") {
          turn.produced.push("actions");
          turn.mode = ev.aiMode;
          emitted.push(...ev.actions);
        }
        emit(ev);
      });
      if ((await memoriesStamp(store)) !== memoriesBefore) await dataChanged();
      // 记住这一批待确认的内容：下一句“确认”要能接上
      if (emitted.length) await savePendingActions(store, emitted, turn.mode);
      if (turn.user) await appendChat(store, turn);
    },

    chat: async () => loadChat(await storePromise),

    async clearChat() {
      const store = await storePromise;
      await store.atomicWrite(async (db) => {
        await clearChatStore(db);
        await clearPendingActions(db);
      });
      await dataChanged();
    },

    async commitActions(actions, original = actions) {
      const store = await storePromise;
      const result = await store.atomicWrite(async (db) => {
        const saved = await commitBatch(db, actions);
        // 旧卡片或截图里的账单不应取消正在等待确认的新一批。
        const pending = await loadPendingActions(db);
        if (pending && JSON.stringify(pending.actions) === JSON.stringify(original)) await clearPendingActions(db);
        return saved;
      });
      await dataChanged();
      return result;
    },

    async discardPendingActions(actions) {
      const store = await storePromise;
      // 只清掉这一张卡片对应的那一批：更早的卡片被划掉时，不能把新一批也清掉
      if (actions) {
        const pending = await loadPendingActions(store);
        if (!pending) return;
        if (JSON.stringify(pending.actions) !== JSON.stringify(actions)) return;
      }
      await clearPendingActions(store);
    },

    // ───────────── 语音对话 ─────────────

    transcribeSpeech: async (send) => transcribeSpeech(await aiSettings(await storePromise), send),

    async voiceSettings() {
      return voicePrefsOf(await aiSettings(await storePromise));
    },

    // ───────────── 助手记忆与每日推荐 ─────────────

    memories: async () => loadMemories(await storePromise),

    async addMemory(input) {
      const { memory } = await putMemory(await storePromise, { kind: input.kind, text: input.text, source: "manual" });
      await dataChanged();
      return memory;
    },

    async forgetMemory(id) {
      await removeMemory(await storePromise, id);
      await dataChanged();
    },

    async forgetAllMemories() {
      await removeAllMemories(await storePromise);
      await dataChanged();
    },

    habitLog: async () => loadHabitLog(await storePromise),
    async changeHabit(change) {
      const store = await storePromise;
      await store.atomicWrite((db) => changeHabit(db, change));
      await dataChanged();
    },

    habits: async () => {
      const store = await storePromise;
      return buildInsight(store, await loadSettings(store))
        .then((insight) => insight.patterns.habits)
        .then((habits) => habits.map(({ title, category, count, rate, usualStart, durationMin, weekdays }) => ({ title, category, count, rate, usualStart, durationMin, weekdays })));
    },

    recordPlanFeedback: async (source, items) => {
      await savePlanFeedback(await storePromise, source, items);
    },

    /** now 只在测试里指定；平时就是此刻 */
    async dailyRecommendation(now = new Date()) {
      const store = await storePromise;
      const settings = await aiSettings(store);
      if (!settings.assistant.dailyPlan) return null;
      const stored = await loadDailyPlan(store);
      // 一天只排一次：排过的今天不再动，用掉了或先不用了就不再出现
      if (stored?.date === todayLocal(now)) {
        if (stored.status !== "pending" || !stored.plan) return null;
        // 排好的时间里有已经过了的：照着现在的时间再排一版，别让他对着一张过期的单子
        const nowMin = now.getHours() * 60 + now.getMinutes();
        const passed = stored.plan.blocks.filter((b) => toMinutes(b.end) <= nowMin);
        if (passed.length > 0) {
          const again = await recommendDay(store, settings, now, stored.variant + 1);
          if (again) {
            await saveDailyPlan(store, { ...again, status: "pending", createdAt: nowIso() });
            return again;
          }
          // 再排也排不出来：全都过了就不必再显示，还有没过的照旧给他看
          if (passed.length === stored.plan.blocks.length) return null;
        }
        return toRecommendation(stored);
      }
      // 没有可以参考的东西时不留记录：等有了记录，下次打开再排
      const rec = await recommendDay(store, settings, now);
      if (rec) await saveDailyPlan(store, { ...rec, status: "pending", createdAt: nowIso() });
      return rec;
    },

    async regenerateDailyRecommendation(now = new Date()) {
      const store = await storePromise;
      const settings = await aiSettings(store);
      if (!settings.assistant.dailyPlan) return null;
      const stored = await loadDailyPlan(store);
      const earlier = stored?.date === todayLocal(now) ? stored : null;
      // 用户要换一版：带着上一版去排，别又给出同一份
      const rec = await recommendDay(store, settings, now, (earlier?.variant ?? 0) + 1, { fresh: true, previous: earlier?.plan });
      if (rec) await saveDailyPlan(store, { ...rec, status: "pending", createdAt: nowIso() });
      return rec;
    },

    async setDailyRecommendationStatus(status, now = new Date()) {
      const store = await storePromise;
      const stored = await loadDailyPlan(store);
      if (!stored || stored.date !== todayLocal(now)) return;
      await saveDailyPlan(store, { ...stored, status });
    },

    // ───────────── 设置 ─────────────

    async updateSettings(patch) {
      const store = await storePromise;
      const before = await loadSettings(store);
      const settings = await updateSettings(store, patch);
      // 重新打开“每天推荐”时，把今天那一版的去留清掉：不然今天用掉过或先不用过，要等到明天才会再出现
      if (!before.assistant.dailyPlan && settings.assistant.dailyPlan) await clearDailyPlan(store);
      // 保存后通知原生层重新登记系统提醒。
      await dataChanged();
      return toPublicSettings(settings);
    },

    wallpaper: async () => loadWallpaper(await storePromise),

    async setWallpaper(image) {
      const saved = await saveWallpaper(await storePromise, image);
      await dataChanged();
      return saved;
    },

    async testAi(target): Promise<AiTestResponse> {
      const settings = await aiSettings(await storePromise);
      if (settings.ai.provider === "device") return testDeviceModel(target);
      const engine = target && settings.ai.provider === "auto" ? new LiveEngine(settings.ai) : createEngine(settings);
      const model = target === "text" ? settings.ai.textModel : engine.model;
      try {
        const res = await engine.test(target);
        return { ok: res.ok, aiMode: engine.mode, model, message: res.message, latencyMs: res.latencyMs };
      } catch (err) {
        return { ok: false, aiMode: engine.mode, model, message: err instanceof Error ? err.message : String(err), latencyMs: 0 };
      }
    },

    // ───────────── 套餐 ─────────────

    async activatePlan(code) {
      const plan = await activatePlan(await storePromise, code);
      await dataChanged();
      return plan;
    },

    async refreshPlan() {
      const plan = await refreshPlan(await storePromise);
      await dataChanged();
      return plan;
    },

    async setPlanPaused(paused) {
      const plan = await setPlanPaused(await storePromise, paused);
      await dataChanged();
      return plan;
    },

    async removePlan() {
      const plan = await removePlan(await storePromise);
      await dataChanged();
      return plan;
    },

    planDeviceId: async () => deviceIdOf(await storePromise),

    // ───────────── 云端备份 ─────────────

    async createCloudBackupKey(device) {
      const key = await createCloudKey(await storePromise, device);
      await dataChanged();
      return key;
    },

    async adoptCloudBackupKey(input, device) {
      const result = await adoptCloudKey(await storePromise, input, device);
      await dataChanged();
      return result;
    },

    async bindCloudBackup() {
      const result = await bindCloud(await storePromise);
      await dataChanged();
      return result;
    },

    async setCloudBackupOptions(patch) {
      const state = await setCloudOptions(await storePromise, patch);
      await dataChanged();
      return state;
    },

    revealCloudBackupKey: async () => revealCloudKey(await storePromise),

    async runCloudBackup(onProgress) {
      const result = await backupNow(await storePromise, onProgress);
      await dataChanged();
      return result;
    },

    async autoCloudBackup() {
      const done = await maybeAutoBackup(await storePromise);
      if (done) await dataChanged();
      return done;
    },

    listCloudBackups: async () => listCloudBackups(await storePromise),

    downloadCloudBackup: async (id) => downloadCloudBackup(await storePromise, id),

    async deleteCloudBackup(target) {
      await deleteCloudBackup(await storePromise, target);
      await dataChanged();
    },

    async forgetCloudBackup(deleteRemote) {
      await forgetCloud(await storePromise, deleteRemote);
      await dataChanged();
    },

    // ───────────── 示例数据、清空、备份 ─────────────

    async seedSample() {
      await seedSample(await storePromise, true);
      await dataChanged();
    },

    async clearSample() {
      await clearSample(await storePromise);
      await dataChanged();
    },

    async wipeAll() {
      const store = await storePromise;
      // 仅在用户确认全部清空时清除所有表，包括已停用功能遗留的键。
      await store.atomicWrite(async (db) => {
        await Promise.all([
          db.events.clear(),
          db.healthRecords.clear(),
          db.ledger.clear(),
          db.inbox.clear(),
          db.reviews.clear(),
          db.kv.clear(),
        ]);
      });
      await dataChanged();
    },

    exportBundle: async (includeKey) => ({ bundle: await exportAll(await storePromise, includeKey), fileName: backupFileName() }),
    exportSelectedBundle: async (includeKey, groups) => ({ bundle: await exportSelected(await storePromise, includeKey, groups), fileName: backupFileName() }),

    readBackup: async (text) => readBackup(text),

    async importBackup(parsed, mode, groups) {
      const summary = await importBackup(await storePromise, parsed, mode, groups);
      await dataChanged();
      return summary;
    },
  };
}
