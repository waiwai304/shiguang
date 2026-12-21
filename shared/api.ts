// 各层之间"一次操作进出什么"的类型。现在是纯本地应用，界面、业务逻辑和 AI 之间仍然共用这些形状。
import type {
  ChatTurn,
  EventInput,
  EventItem,
  HealthRecord,
  HealthSummary,
  InboxItem,
  MemoryItem,
  PlanDraft,
  Review,
  Settings,
  Transaction,
  TransactionInput,
  VisionResult,
  VisionWorkout,
} from "./schemas";
import type { Category, MemoryKind, HealthRecordInput } from "./schemas";
import type { DiaryEntry } from "./diary";
import type { Budget, RecurringBill } from "./budget";
import type { Countdown } from "./countdown";
import type { HabitLog } from "./habits";
import type { PlanPublic } from "./plan";
import type { CloudPublic } from "./cloud";

/** demo 本机规则，live 云端接口，device 本机文字模型 */
export type AiMode = "demo" | "live" | "device";

/** 给界面用的设置：不带 Key 本身，只说明有没有、尾号是什么 */
export type PublicSettings = Omit<Settings, "ai"> & {
  ai: Omit<Settings["ai"], "apiKey"> & { apiKeySet: boolean; apiKeyHint: string };
};

/** 用户自己在设置里添加的一条记忆 */
export interface MemoryInput {
  kind: MemoryKind;
  text: string;
}

/** 每天第一次打开时排的那一版今天的建议。只是建议，确认之后才写进日程 */
export interface DailyRecommendation {
  date: string;
  plan: PlanDraft;
  /** 参考了哪些数据 */
  basedOn: string[];
  aiMode: AiMode;
  degraded?: string;
  /** 第几版；“换一版”会加一 */
  variant: number;
}

/** 从记录里看出来的一件常做的事。不另外保存，每次从行程里算 */
export interface HabitSummary {
  title: string;
  category: Category;
  count: number;
  /** 完成率；没有做完/没做完之分时为 null */
  rate: number | null;
  /** 最常开始的时间；很分散时为 null */
  usualStart: string | null;
  /** 通常做多久 */
  durationMin: number | null;
  /** 多在周几做（0 是周日）：[] 是差不多每天，null 是看不出规律 */
  weekdays: number[] | null;
}

/** 识图卡片里的一张缩略图。图片只在内存里，不落盘 */
export interface UploadRef {
  id: string;
  url: string;
}

export interface DayBundle {
  date: string;
  events: EventItem[];
  records: HealthRecord[];
  summary: HealthSummary;
  review: Review | null;
}

export interface TrendPoint {
  date: string;
  steps: number | null;
  sleepHours: number | null;
  workoutMinutes: number;
  studyMinutes: number;
  workMinutes: number;
  doneCount: number;
  totalCount: number;
  score: number | null;
}

/** 进度与完成时长按分类汇总 */
export interface CategoryProgress {
  category: string;
  plannedMin: number;
  doneMin: number;
  doneCount: number;
  totalCount: number;
}

export interface ProgressSummary {
  doneCount: number;
  totalCount: number;
  doneMin: number;
  plannedMin: number;
  percent: number;
  byCategory: CategoryProgress[];
}

export interface BootstrapResponse {
  now: string;
  today: string;
  aiMode: AiMode;
  aiModel: string;
  settings: PublicSettings;
  /** 套餐状态：有没有开通、还能用几天 */
  plan: PlanPublic;
  /** 云端备份的状态：有没有密钥、上次什么时候备份 */
  cloud: CloudPublic;
  inboxPending: number;
  hasSampleData: boolean;
}

/** 生成计划的过程中陆续发生的事件 */
export type PlanStreamEvent =
  | { type: "status"; text: string }
  | { type: "reasoning"; delta: string }
  | { type: "result"; plan: PlanDraft; aiMode: AiMode; degraded?: string }
  | { type: "error"; message: string };

export interface VisionResponse {
  result: VisionResult;
  aiMode: AiMode;
  degraded?: string;
}

export interface ExtractResponse {
  item: InboxItem;
  aiMode: AiMode;
  degraded?: string;
}

export type AiProbeTarget = "text" | "vision";

export interface AiTestResponse {
  ok: boolean;
  aiMode: AiMode;
  model: string;
  message: string;
  latencyMs: number;
}

// ───────────── 记账 ─────────────

export interface LedgerCategoryTotal {
  category: string;
  amountCents: number;
  count: number;
  /** 占支出的百分比，0 到 100 */
  percent: number;
}

export interface LedgerSummary {
  expenseCents: number;
  incomeCents: number;
  balanceCents: number;
  count: number;
  /** 只统计支出的分类排行，从多到少 */
  byCategory: LedgerCategoryTotal[];
}

export interface LedgerMonthTotal {
  month: string;
  expenseCents: number;
  incomeCents: number;
}

// ───────────── 智能助手 ─────────────

/** AI 在对话里想替用户做的事。先给用户过目，确认后才写入 */
export type ProposedAction =
  | { kind: "transaction"; input: TransactionInput; summary: string }
  | { kind: "event"; input: EventInput; summary: string }
  | { kind: "health"; input: HealthRecordInput; summary: string }
  | { kind: "habit"; input: { title: string; date: string }; summary: string };

/** 和助手说一句话的过程中，陆续发生的事 */export type AgentEvent =
  | { type: "status"; text: string }
  | { type: "reasoning"; delta: string }
  | { type: "plan"; plan: PlanDraft; aiMode: AiMode; degraded?: string; /** 排这份计划所依据的原话（已去掉日期说法）。用户接着说“后天呢”时沿用 */ input?: string }
  | {
      type: "answer";
      text: string;
      aiMode: AiMode;
      degraded?: string;
      /** 这次回答参考了本机的哪些数据 */
      context?: string;
      /** 这一句问的是日程还是身体数据。用户接着问“那明天呢”时沿用 */
      query?: "schedule" | "health";
    }
  | { type: "actions"; actions: ProposedAction[]; aiMode: AiMode; degraded?: string }
  /** 用户在对话里说“确认”：上一轮的待确认内容刚刚真正写进去了 */
  | { type: "cancelled" }
  | { type: "confirmed"; events: number; transactions: number; entries: number; timed: boolean; /** 写进去的是哪几条：卡片上的“撤销”靠它 */ record?: CommitRecord }
  | { type: "error"; message: string };

/** 确认之后真正写进去的东西。记下它们的编号，卡片上的“撤销”靠这个 */
export interface CommitRecord {
  eventIds: string[];
  transactionIds: string[];
  entryIds: string[];
  habits: Array<{ title: string; date: string }>;
}

/** 每个月的支出预算和周期账单 */
export interface BudgetState {
  /** 0 表示没有设预算 */
  monthlyCents: number;
  bills: RecurringBill[];
}

/** 本机规则看出来的、今天值得留意的事。不读通知，只看这台手机上自己的记录 */
export interface Notice {
  id: string;
  kind: "budget" | "habit" | "schedule" | "bill" | "countdown" | "posted";
  text: string;
  /** 点进去到哪里看 */
  where: "ledger" | "habits" | "countdown" | "events";
}

// ───────────── 备份 ─────────────

/** 导出给另一台手机导入的完整备份 */
export interface ExportBundle {
  format: "shiguang-backup";
  version: 1;
  exportedAt: string;
  appName: string;
  /** 不带 Key 的导出里 apiKey 是空字符串 */
  settings: Settings;
  events: EventItem[];
  records: HealthRecord[];
  habits: HabitLog[];
  diary: DiaryEntry[];
  transactions: Transaction[];
  inbox: InboxItem[];
  reviews: Review[];
  /** 和助手的对话记录。换手机时一起带过去，助手才记得之前聊过什么 */
  chat: ChatTurn[];
  /** 更早的对话压成的摘要（对话记录只留最近几十轮） */
  chatSummary: string;
  /** 助手记下的关于用户的事：偏好、情况、目标、固定安排 */
  memories: MemoryItem[];
  /** 1.10 起才有：月预算、周期账单、倒数日。更早的备份里没有这三项 */
  budget?: Budget;
  bills?: RecurringBill[];
  countdowns?: Countdown[];
}

export const BACKUP_GROUPS = ["events", "records", "habits", "diary", "transactions", "inbox", "reviews", "chat", "memories", "settings"] as const;
export type BackupGroup = (typeof BACKUP_GROUPS)[number];

/** 分项备份里跟着分组一起走的几项：预算和周期账单跟着“账目”，倒数日跟着“日程” */
export type BackupExtras = "budget" | "bills" | "countdowns";

export interface SelectiveExportBundle {
  format: "shiguang-selective-backup";
  version: 2;
  exportedAt: string;
  appName: string;
  // 放在 sections 内，让旧版在尝试覆盖数据前拒绝读取这种格式。
  sections: Partial<Pick<ExportBundle, Exclude<BackupGroup, "chat"> | BackupExtras> & {
    chat: { turns: ChatTurn[]; summary: string };
  }>;
}

/** 选好备份文件后、正式导入前给用户看的内容概要 */
export interface ImportPreview {
  exportedAt: string;
  events: number;
  records: number;
  habits: number;
  diary: number;
  transactions: number;
  inbox: number;
  reviews: number;
  chat: number;
  /** 助手记下的事 */
  memories: number;
  /** 文件明确包含的分组，包括内容为空的分组。 */
  groups: BackupGroup[];
  invalidByGroup: Partial<Record<BackupGroup, number>>;
  /** 文件里认不出来、会被跳过的条数 */
  invalid: number;
  hasApiKey: boolean;
  profileName: string;
}

export interface ImportSummary {
  events: number;
  records: number;
  habits: number;
  diary: number;
  transactions: number;
  inbox: number;
  reviews: number;
  chat: number;
  memories: number;
}

export interface DayDetail extends DayBundle {
  progress: ProgressSummary;
  workouts: VisionWorkout[];
}

// ───────────── 回忆：搜索和时间线 ─────────────

export type SearchKind = "event" | "transaction" | "review" | "diary";

/** 搜索结果里的一条记录 */
export interface SearchHit {
  kind: SearchKind;
  id: string;
  date: string;
  /** 标题或备注 */
  title: string;
  /** 命中处前后的一小段 */
  snippet: string;
  status?: EventItem["status"];
  /** 只有日记才有：分组、正文长度，和打开它要用的版本号 */
  group?: string;
  length?: number;
  revision?: string;
}

export interface SearchResult {
  /** 实际拿来搜的几个词 */
  terms: string[];
  hits: SearchHit[];
  /** 每类各找到多少条（截断之前） */
  counts: Record<SearchKind, number>;
  /** 日记有没有参加 */
  diary: boolean;
}

export type TimelineKind = "event" | "transaction" | "diary" | "habit";

/** 某一天记下的一件事 */
export interface TimelineEntry {
  kind: TimelineKind;
  id: string;
  date: string;
  title: string;
  /** 一行补充：时间、状态、金额或分组 */
  detail: string;
  status?: EventItem["status"];
  category?: string;
  /** 只有日记才有：打开它要用的版本号 */
  revision?: string;
}

export interface TimelineDay {
  date: string;
  entries: TimelineEntry[];
  /** 这一天写过的总结的综合分；没写过时为 null */
  score: number | null;
  /** 往年的同一个月、同一天：有记录的最近三年 */
  yearsAgo: Array<{ date: string; entries: TimelineEntry[] }>;
}

// ───────────── 周报、月报 ─────────────

export type ReportKind = "week" | "month";

/** 一类事在这段时间里的完成情况 */
export interface ReportCategory {
  category: string;
  total: number;
  done: number;
  /** 完成了的时长，分钟 */
  minutes: number;
}

export interface ReportHabit {
  title: string;
  /** 这段时间里打了卡的天数 */
  done: number;
  /** 这段时间一共几天（到今天为止） */
  days: number;
  /** 上一期打了卡的天数 */
  previous: number;
}

/** 一个目标走到了哪一步。步骤是日程里备注写着“目标：…”的那些事 */
export interface ReportGoal {
  title: string;
  total: number;
  done: number;
  /** 还没做的步骤里最近的一条 */
  next: { date: string; title: string; /** 这一步的日子已经过了 */ overdue?: boolean } | null;
}

export interface PeriodReport {
  kind: ReportKind;
  /** 实际统计的范围；to 不晚于今天 */
  from: string;
  to: string;
  label: string;
  /** 上一期：完整的七天或一个自然月 */
  previous: { from: string; to: string; label: string };
  /** 有过记录的天数 */
  activeDays: number;
  events: { total: number; done: number; percent: number | null; /** 完成了的时长，分钟 */ minutes: number; previousPercent: number | null; byCategory: ReportCategory[] };
  habits: ReportHabit[];
  ledger: { expenseCents: number; incomeCents: number; count: number; /** 有账目的天数 */ recordDays: number; byCategory: LedgerCategoryTotal[]; /** 上一期的日均支出；上一期没有账目时为 null */ previousDailyCents: number | null };
  health: { /** 有身体数据的天数 */ days: number; avgSteps: number | null; avgSleepHours: number | null; workoutMinutes: number; previousAvgSleepHours: number | null };
  reviews: { count: number; avgScore: number | null; best: { date: string; score: number } | null };
  /** 这段时间写了几篇日记（只数目录，不读正文） */
  diaryCount: number;
  /** 完成次数最多的几件事 */
  topDone: Array<{ title: string; count: number }>;
  goals: ReportGoal[];
  /** 由规则从数据里挑出来的几句要点。没有的数据不提 */
  notes: string[];
}
