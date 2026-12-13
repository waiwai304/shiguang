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
import type { HabitLog } from "./habits";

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
  | { type: "confirmed"; events: number; transactions: number; entries: number; timed: boolean }
  | { type: "error"; message: string };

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
  transactions: Transaction[];
  inbox: InboxItem[];
  reviews: Review[];
  /** 和助手的对话记录。换手机时一起带过去，助手才记得之前聊过什么 */
  chat: ChatTurn[];
  /** 更早的对话压成的摘要（对话记录只留最近几十轮） */
  chatSummary: string;
  /** 助手记下的关于用户的事：偏好、情况、目标、固定安排 */
  memories: MemoryItem[];
}

export const BACKUP_GROUPS = ["events", "records", "habits", "transactions", "inbox", "reviews", "chat", "memories", "settings"] as const;
export type BackupGroup = (typeof BACKUP_GROUPS)[number];

export interface SelectiveExportBundle {
  format: "shiguang-selective-backup";
  version: 2;
  exportedAt: string;
  appName: string;
  // 放在 sections 内，让旧版在尝试覆盖数据前拒绝读取这种格式。
  sections: Partial<Pick<ExportBundle, Exclude<BackupGroup, "chat">> & {
    chat: { turns: ChatTurn[]; summary: string };
  }>;
}

/** 选好备份文件后、正式导入前给用户看的内容概要 */
export interface ImportPreview {
  exportedAt: string;
  events: number;
  records: number;
  habits: number;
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
