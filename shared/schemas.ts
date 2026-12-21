// 前后端共用的数据模型与校验规则。
// AI 的输出先经过这里的宽松归一化，再进入数据库，避免模型格式抖动影响业务。
import { z } from "zod";
import { normalizeDateInput, normalizeTimeInput, todayLocal } from "./dates";
import { BACKGROUND_OPTIONS, DEFAULT_ACCENT, DEFAULT_PAPER, THEME_OPTIONS, type BackgroundId, type ThemeId } from "./themes";

// ───────────── 分类 ─────────────

export const CATEGORIES = ["study", "work", "exercise", "other"] as const;
export const categorySchema = z.enum(CATEGORIES);
export type Category = z.infer<typeof categorySchema>;

/** 类别的颜色。写的是 CSS 变量，浅色、深色主题各自的值在 web/src/index.css 里 */
export const CATEGORY_META: Record<Category, { label: string; color: string; soft: string }> = {
  study: { label: "学习", color: "var(--color-study)", soft: "var(--color-study-soft)" },
  exercise: { label: "锻炼", color: "var(--color-exercise)", soft: "var(--color-exercise-soft)" },
  work: { label: "工作", color: "var(--color-work)", soft: "var(--color-work-soft)" },
  other: { label: "生活", color: "var(--color-other)", soft: "var(--color-other-soft)" },
};

/** 分类不确定时原样返回，适合展示模型或用户给的任意字符串 */
export function categoryLabel(category: string): string {
  return categoryMeta(category).label;
}

/** 分类不确定时退回“生活”的样式 */
export function categoryMeta(category: string): { label: string; color: string; soft: string } {
  return CATEGORY_META[category as Category] ?? CATEGORY_META.other;
}

export const EVENT_STATUSES = ["pending", "done", "skipped"] as const;
export const eventStatusSchema = z.enum(EVENT_STATUSES);
export type EventStatus = z.infer<typeof eventStatusSchema>;

export const EVENT_SOURCES = ["ai", "manual", "inbox", "sample"] as const;
export const eventSourceSchema = z.enum(EVENT_SOURCES);

// ───────────── 时间与日期 ─────────────

export const timeRegex = /^([01]\d|2[0-3]):[0-5]\d$/;
export const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
export const timeSchema = z.string().regex(timeRegex, "时间格式应为 HH:mm");
export const dateSchema = z.string().regex(dateRegex, "日期格式应为 YYYY-MM-DD");

/** 尽量把任意输入修成合法 HH:mm，修不了就丢掉 */
const lenientTime = z.preprocess((v) => normalizeTimeInput(v) ?? v, timeSchema);

// ───────────── 个人画像 ─────────────

export const profileSchema = z.object({
  name: z.string().max(20).default(""),
  wakeTime: timeSchema.default("07:00"),
  sleepTime: timeSchema.default("23:00"),
  workStart: timeSchema.default("09:00"),
  workEnd: timeSchema.default("18:00"),
  fitnessLevel: z.enum(["beginner", "intermediate", "advanced"]).default("beginner"),
  /** 这段时间想达成的事，自由文本 */
  goals: z.string().max(500).default(""),
  /** 作息偏好、身体情况、忌口等，自由文本 */
  habits: z.string().max(500).default(""),
  targets: z
    .object({
      stepsPerDay: z.number().int().min(0).default(8000),
      sleepHours: z.number().min(0).max(16).default(7.5),
      studyMinutesPerDay: z.number().int().min(0).default(120),
      workoutMinutesPerDay: z.number().int().min(0).default(45),
    })
    .default({ stepsPerDay: 8000, sleepHours: 7.5, studyMinutesPerDay: 120, workoutMinutesPerDay: 45 }),
});
export type Profile = z.output<typeof profileSchema>;

// ───────────── AI 接入配置 ─────────────

export const DEFAULT_AI_BASE_URL = "https://open.bigmodel.cn/api/paas/v4";
/** 智谱当前的原生多模态模型，能识图也支持结构化输出 */
export const DEFAULT_AI_MODEL = "glm-5.3-flash";

export const aiSettingsSchema = z.object({
  /** auto 有 Key 时联网，device 只用本机模型和规则，demo 只用规则 */
  provider: z.enum(["auto", "demo", "device"]).default("auto"),
  baseUrl: z.string().default(DEFAULT_AI_BASE_URL),
  apiKey: z.string().default(""),
  visionModel: z.string().default(DEFAULT_AI_MODEL),
  textModel: z.string().default(DEFAULT_AI_MODEL),
  temperature: z.number().min(0).max(2).nullable().default(null),
  topP: z.number().gt(0).max(1).nullable().default(null),
  maxTokens: z.number().int().min(1).max(131072).nullable().default(null),
});
export type AiSettings = z.output<typeof aiSettingsSchema>;

// ───────────── 提醒设置 ─────────────

export const reminderSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  defaultLeadMinutes: z.number().int().min(0).max(240).default(10),
  morningBrief: z.boolean().default(true),
  morningBriefTime: timeSchema.default("07:30"),
  eveningReview: z.boolean().default(true),
  eveningReviewTime: timeSchema.default("21:30"),
});
export type ReminderSettings = z.output<typeof reminderSettingsSchema>;

// ───────────── 外观（主题和背景） ─────────────

/** 用哪一套主题。名单在 shared/themes.ts；这里再导出一次，外面照旧从 schemas 拿 */
export type ThemeOption = ThemeId;
const HEX_6 = /^#[0-9a-f]{6}$/;

/** AI 助手的消息样式，设置 → 对话主题里选 */
export const chatThemeSchema = z.enum(["wechat", "classic", "qq", "plain"]);
export type ChatTheme = z.infer<typeof chatThemeSchema>;

/**
 * 外观设置：改设置、读备份时用它。没写的字段落回默认（旧版本的备份里只有 theme 一项），
 * 写了却不认识的值会被拦下
 */
export const appearanceSchema = z.object({
  /** 用哪一套主题 */
  theme: z.enum(THEME_OPTIONS).default("light"),
  /** 自定义主题的主色和底色（#rrggbb），只在 theme 是 custom 时用 */
  accent: z.string().regex(HEX_6).default(DEFAULT_ACCENT),
  paper: z.string().regex(HEX_6).default(DEFAULT_PAPER),
  /** 背景图：none 不用；custom 是自己选的图（图本身另存，见 core/wallpaper.ts，不进备份） */
  background: z.enum(BACKGROUND_OPTIONS).default("none"),
});
export type AppearanceSettings = z.output<typeof appearanceSchema>;
export type BackgroundOption = BackgroundId;

/** 存着的值不认识（比如从新版本退回来、手工改过）就当没写，落到默认值上：外观不值得让整份设置读不出来 */
const oneOf = <T extends string>(value: unknown, options: readonly T[]): T | undefined => (options.includes(value as T) ? (value as T) : undefined);
const hexOrUndefined = (value: unknown): string | undefined => (typeof value === "string" && HEX_6.test(value) ? value : undefined);
/** default 要写在内层：外层 input 不是 undefined 时，外层的 default 不会管预处理出来的 undefined */
export const storedAppearanceSchema = appearanceSchema.extend({
  theme: z.preprocess((value: unknown) => oneOf(value, THEME_OPTIONS), z.enum(THEME_OPTIONS).default("light")),
  accent: z.preprocess(hexOrUndefined, z.string().regex(HEX_6).default(DEFAULT_ACCENT)),
  paper: z.preprocess(hexOrUndefined, z.string().regex(HEX_6).default(DEFAULT_PAPER)),
  background: z.preprocess((value: unknown) => oneOf(value, BACKGROUND_OPTIONS), z.enum(BACKGROUND_OPTIONS).default("none")),
});

/** 自己选的背景图：在手机上缩小、压过，以 data 地址存在本机 */
export const wallpaperSchema = z.object({
  dataUrl: z.string().startsWith("data:image/"),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
  setAt: z.string(),
});
export type Wallpaper = z.output<typeof wallpaperSchema>;

// ───────────── 助手（记忆与每日推荐） ─────────────

export const MAX_PERSONAS = 12;
export const personaSchema = z.object({
  id: z.string().regex(/^persona_[a-f0-9]{16}$/),
  name: z.string().trim().min(1).max(24),
  instructions: z.string().trim().min(1).max(400),
});
export type CustomPersona = z.output<typeof personaSchema>;

export const assistantSettingsSchema = z.object({
  /** 把对话里说到的偏好、习惯、目标、固定安排记下来 */
  memory: z.boolean().default(true),
  /** 每天第一次打开时，按记录推荐今天的安排 */
  dailyPlan: z.boolean().default(true),
  activePersonaId: z.string().max(40).default("shiguang"),
  customPersonas: z.array(personaSchema).max(MAX_PERSONAS).default([]),
  /** 语音对话：用语音说的话，助手的回答也读出来 */
  voiceSpeak: z.boolean().default(true),
  /** 语音对话：说完停顿一下就自动发送；关掉后要再点一下话筒才算说完 */
  voiceAutoStop: z.boolean().default(true),
  /** 语音对话：回答读完后自动接着听，不用每句都点话筒 */
  voiceContinuous: z.boolean().default(false),
  /**
   * 语音听写用什么（把说的话换成文字）：
   * auto 自动挑：手机自带的优先，其次模型接口，最后内置的离线识别；
   * offline 只用安装包里带的离线识别（不用 Key、不联网）；system 只用手机自带的；model 只用模型接口
   */
  voiceInput: z.enum(["auto", "offline", "system", "model"]).default("auto"),
  /** 语音对话用的听写模型。留空时按接口地址选：智谱是 glm-asr-2512，别处是 whisper-1 */
  asrModel: z.string().default(""),
  /**
   * AI 助手的消息样式：wechat 照微信（绿气泡带尾巴和头像，现在的默认）；
   * classic 经典（改版前那种整块的圆角卡片）；qq 照 QQ（蓝气泡、圆头像）；plain 纯文字（没有气泡，像一份文字记录）
   */
  chatTheme: chatThemeSchema.default("wechat"),
});
export type AssistantSettings = z.output<typeof assistantSettingsSchema>;

// ───────────── 设置聚合 ─────────────

export const settingsSchema = z.object({
  profile: profileSchema.prefault({}),
  ai: aiSettingsSchema.prefault({}),
  reminders: reminderSettingsSchema.prefault({}),
  appearance: appearanceSchema.prefault({}),
  assistant: assistantSettingsSchema.prefault({}),
});
export type Settings = z.output<typeof settingsSchema>;
/** 读存在本机的设置时用它：外观里不认识的值落回默认，别的照旧严格 */
export const storedSettingsSchema = settingsSchema.extend({ appearance: storedAppearanceSchema.prefault({}) });

/** 两层以内的"部分字段"：每一层都可以只写要改的字段 */
type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? Partial<T[K]> : T[K] };

/**
 * 局部更新：传了什么就改什么，没提到的字段保持原值。
 * ai.apiKey 传空字符串表示清除 Key。
 * 注意不要用 schema 去 parse 整个请求体，那会把没传的 apiKey 填成空字符串。
 */
export type SettingsUpdate = { [K in keyof Settings]?: DeepPartial<Settings[K]> };

// ───────────── 计划 ─────────────

export const planBlockSchema = z.object({
  start: lenientTime,
  end: lenientTime,
  category: categorySchema.default("other"),
  title: z.string().min(1).max(60),
  note: z.string().max(300).default(""),
  remindBeforeMin: z.number().int().min(0).max(240).default(10),
  /** 对应一条已有的行程（顺延过来的待办、之前没做完的事）：确认后是给它定时间或改到这天，不是新建一条 */
  eventId: z.string().optional(),
});
export type PlanBlock = z.output<typeof planBlockSchema>;

/** 计划里不限时间的待办：没有钟点、不提醒，没做完就一直顺延 */
export const planTodoSchema = z.object({
  title: z.string().min(1).max(60),
  category: categorySchema.default("other"),
  note: z.string().max(300).default(""),
  /** 对应一条已有的待办：确认后什么都不用新建，它本来就在 */
  eventId: z.string().optional(),
});
export type PlanTodo = z.output<typeof planTodoSchema>;

export const planDraftSchema = z.object({
  date: z.string(),
  /** 对你输入的理解与分析 */
  analysis: z.string().default(""),
  /** 这一天的重点 */
  dayFocus: z.string().default(""),
  blocks: z.array(planBlockSchema).default([]),
  /** 没说时间的事：记成不限时间的待办 */
  todos: z.array(planTodoSchema).default([]),
  tips: z.array(z.string()).default([]),
  /** 根据身体数据做的调整说明 */
  adjustments: z.string().default(""),
});
export type PlanDraft = z.output<typeof planDraftSchema>;

export const planInputSchema = z.object({
  text: z.string().trim().min(1, "先说说你今天想做什么").max(2000),
  /** 不传默认今天 */
  date: z.string().optional(),
});
export type PlanInput = z.infer<typeof planInputSchema>;

// ───────────── 行程 ─────────────

/** 行程的钟点：各种写法先换成 HH:mm；不限时间的待办没有钟点，是空字符串 */
const eventTime = z.preprocess((v) => (typeof v === "string" && !v.trim() ? "" : normalizeTimeInput(v) ?? v), z.string().regex(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/, "时间格式应为 HH:mm"));

export const eventInputSchema = z
  .object({
    date: z.string(),
    start: eventTime,
    end: eventTime,
    title: z.string().trim().min(1).max(80),
    note: z.string().max(500).default(""),
    category: categorySchema.default("other"),
    remindBeforeMin: z.number().int().min(0).max(240).default(10),
    status: eventStatusSchema.default("pending"),
    /** 不限时间的待办：没有钟点，不提醒；没做完就一直顺延到后面的日子 */
    untimed: z.boolean().default(false),
  })
  .refine((e) => e.untimed || (Boolean(e.start) && Boolean(e.end)), "不限时间的待办以外，需要写明开始和结束时间");
export type EventInput = z.output<typeof eventInputSchema>;

export const eventSchema = eventInputSchema.extend({
  id: z.string(),
  source: eventSourceSchema.default("manual"),
  /** 本地时间的 ISO 字符串，null 表示不再提醒 */
  remindAt: z.string().nullable(),
  /** 创建和最后修改的时刻。两台手机之间合并数据时，以它判断哪一份更新 */
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
});
export type EventItem = z.output<typeof eventSchema>;

export const eventPatchSchema = z.object({
  status: eventStatusSchema.optional(),
  title: z.string().trim().min(1).max(80).optional(),
  note: z.string().max(500).optional(),
  date: z.string().optional(),
  start: eventTime.optional(),
  end: eventTime.optional(),
  category: categorySchema.optional(),
  remindBeforeMin: z.number().int().min(0).max(240).optional(),
  untimed: z.boolean().optional(),
});

// ───────────── 健康数据 ─────────────

export const HEALTH_KINDS = [
  "steps",
  "distance_km",
  "calories",
  "active_calories",
  "sleep_hours",
  "deep_sleep_hours",
  "light_sleep_hours",
  "rem_sleep_hours",
  "sleep_score",
  "resting_hr",
  "avg_hr",
  "max_hr",
  "hrv",
  "spo2",
  "stress",
  "weight",
  "bmi",
  "body_fat",
  "water",
  "floors",
  "stand_hours",
  "workout",
  "other",
] as const;
export const healthKindSchema = z.enum(HEALTH_KINDS);
export type HealthKind = z.infer<typeof healthKindSchema>;

/** 识图结果里一条运动记录 */
export const visionWorkoutSchema = z.object({
  type: z.string().default("运动"),
  durationMin: z.number().min(0).default(0),
  distanceKm: z.number().min(0).nullable().default(null),
  avgHr: z.number().min(0).nullable().default(null),
  maxHr: z.number().min(0).nullable().default(null),
  calories: z.number().min(0).nullable().default(null),
  pace: z.string().default(""),
  steps: z.number().int().min(0).nullable().default(null),
  note: z.string().default(""),
});
export type VisionWorkout = z.output<typeof visionWorkoutSchema>;

/** 识图结果里一条指标 */
export const visionMetricSchema = z.object({
  kind: z.string().default("other"),
  label: z.string().default(""),
  value: z.number(),
  unit: z.string().default(""),
  detail: z.record(z.string(), z.unknown()).optional(),
});
export type VisionMetric = z.output<typeof visionMetricSchema>;

/** 记账流水：VisionBill 的 type 和记账模块一致 */
export const visionBillSchema = z.object({
  /** 交易日期 YYYY-MM-DD */
  date: z.string().default(""),
  /** 交易时刻 HH:mm，没有就空 */
  time: z.string().default(""),
  /** 商户或对方 */
  merchant: z.string().default(""),
  /** 金额（元，正数）；是收入还是支出看 type */
  amount: z.number().min(0).default(0),
  type: z.enum(["expense", "income"]).default("expense"),
  /** 记账分类；认不准留空，保存时会归到“其他” */
  category: z.string().default(""),
  /** 付款方式：微信 / 支付宝 / 银行卡 / 现金 / 其他 */
  account: z.string().default(""),
});
export type VisionBill = z.output<typeof visionBillSchema>;

export const visionResultSchema = z.object({
  /** health：身体数据；bill：支付/账单截图；other：都不是 */
  kind: z.enum(["health", "bill", "other"]).default("health"),
  /** 截图来自哪个 App */
  app: z.string().default(""),
  /** 截图里显示的日期，认不出为空 */
  date: z.string().default(""),
  metrics: z.array(visionMetricSchema).default([]),
  workouts: z.array(visionWorkoutSchema).default([]),
  /** 账单截图上的一笔笔账 */
  bills: z.array(visionBillSchema).default([]),
  notes: z.array(z.string()).default([]),
  summary: z.string().default(""),
  confidence: z.number().min(0).max(1).default(0.8),
});
export type VisionResult = z.output<typeof visionResultSchema>;

export const healthRecordInputSchema = z.object({
  date: z.string(),
  kind: z.string(),
  label: z.string().max(30),
  value: z.number(),
  unit: z.string().max(10).default(""),
  workoutType: z.string().max(30).default(""),
  detail: z.record(z.string(), z.unknown()).optional(),
});
export type HealthRecordInput = z.infer<typeof healthRecordInputSchema>;

export const healthRecordSchema = healthRecordInputSchema.extend({
  id: z.string(),
  source: z.enum(["vision", "manual", "sample"]).default("manual"),
  createdAt: z.string(),
});
export type HealthRecord = z.output<typeof healthRecordSchema>;

/** 某一天的健康汇总，null 表示没有数据 */
export const healthSummarySchema = z.object({
  steps: z.number().nullable(),
  distanceKm: z.number().nullable(),
  calories: z.number().nullable(),
  activeCalories: z.number().nullable(),
  sleepHours: z.number().nullable(),
  deepSleepHours: z.number().nullable(),
  sleepScore: z.number().nullable(),
  restingHr: z.number().nullable(),
  spo2: z.number().nullable(),
  stress: z.number().nullable(),
  weight: z.number().nullable(),
  waterMl: z.number().nullable().default(null),
  workoutMinutes: z.number(),
  workoutCount: z.number(),
  workouts: z.array(visionWorkoutSchema),
});
export type HealthSummary = z.output<typeof healthSummarySchema>;

// ───────────── 通知收件箱 ─────────────

export const INBOX_STATUSES = ["pending", "accepted", "dismissed", "ignored"] as const;
export const inboxStatusSchema = z.enum(INBOX_STATUSES);

export const extractionSchema = z.object({
  isEvent: z.boolean().default(false),
  confidence: z.number().min(0).max(1).default(0),
  title: z.string().default(""),
  /** "YYYY-MM-DD HH:mm"，认不出为空 */
  start: z.string().default(""),
  end: z.string().default(""),
  location: z.string().default(""),
  category: categorySchema.default("other"),
  remindBeforeMin: z.number().int().min(0).max(240).default(30),
  /** 为什么判断这是一个行程 */
  reason: z.string().default(""),
});
export type Extraction = z.output<typeof extractionSchema>;

const textOrigin = z.enum(["paste", "share", "sample"]);

export const inboxItemSchema = z.object({
  id: z.string(),
  receivedAt: z.string(),
  origin: textOrigin.or(z.literal("legacy")).optional(),
  // 兼容旧数据中的两种固定标签，丢弃其他来源信息。
  sourceApp: z.unknown().optional(),
  title: z.string().default(""),
  text: z.string().default(""),
  status: inboxStatusSchema.default("pending"),
  extraction: extractionSchema.nullable(),
  eventId: z.string().nullable(),
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
}).transform(({ sourceApp, ...item }) => ({
  ...item,
  origin: item.origin ?? (sourceApp === "示例通知" ? "sample" : sourceApp === "别的应用分享" ? "share" : "legacy"),
} as const));
export type InboxItem = z.output<typeof inboxItemSchema>;

/** 用户主动提交的文字或内置示例 */
export const inboxIngestSchema = z.object({
  title: z.string().max(200).default(""),
  text: z.string().max(2000).default(""),
  origin: textOrigin.default("paste"),
});

export const inboxAcceptSchema = z.object({
  date: z.string().optional(),
  start: z.string().optional(),
  end: z.string().optional(),
  remindBeforeMin: z.number().int().min(0).max(240).optional(),
  /** true：建成不限时间的待办；false：一定要有具体时间 */
  untimed: z.boolean().optional(),
});

// ───────────── 每日总结 ─────────────

export const reviewSectionSchema = z.object({
  area: z.string(),
  summary: z.string(),
  status: z.enum(["good", "ok", "poor"]).default("ok"),
});
export const reviewSchema = z.object({
  id: z.string().default(""),
  date: z.string(),
  score: z.number().min(0).max(100).default(0),
  verdict: z.string().default(""),
  sections: z.array(reviewSectionSchema).default([]),
  highlights: z.array(z.string()).default([]),
  advice: z.array(z.object({ title: z.string(), detail: z.string() })).default([]),
  tomorrowFocus: z.array(z.string()).default([]),
  /** 产生它的模型名，演示引擎为 demo */
  model: z.string().default("demo"),
  createdAt: z.string(),
  updatedAt: z.string().default(""),
});
export type Review = z.output<typeof reviewSchema>;

// ───────────── 对话记录 ─────────────

/** 和助手的一轮对话。存在本机，每次对话时把最近几轮交给助手当上下文，所以它其实就是助手的记性 */
export const chatTurnSchema = z.object({
  id: z.string(),
  /** 这一轮结束的时刻 */
  at: z.string(),
  user: z.string(),
  /** 助手的文字回答；只给出了计划或待确认的操作时为空 */
  assistant: z.string().default(""),
  mode: z.enum(["demo", "live", "device"]).default("demo"),
  /** 这一轮还给出了什么 */
  produced: z.array(z.enum(["plan", "actions"])).default([]),
  /** 排计划时用的原话（已去掉日期说法）和排的日子。用户接着说“后天呢”“再加一个”时要靠它 */
  planInput: z.string().optional(),
  planDate: z.string().optional(),
  /** 这一句问的是日程还是身体数据。用户接着问“那明天呢”时沿用 */
  query: z.enum(["schedule", "health"]).optional(),
});
export type ChatTurn = z.output<typeof chatTurnSchema>;

/** 更早的对话压成的摘要。对话记录只留最近几十轮，再往前的靠它，助手才不会“翻脸不认” */
export const chatSummarySchema = z.object({
  text: z.string().default(""),
  /** 存下来的对话记录里，最早的有几轮已经压进了摘要 */
  through: z.number().int().min(0).default(0),
  updatedAt: z.string().default(""),
});
export type ChatSummary = z.output<typeof chatSummarySchema>;

// ───────────── 助手记忆 ─────────────

/** 助手记下的关于用户的一件事 */
export const MEMORY_KINDS = ["preference", "fact", "goal", "routine"] as const;
export const MEMORY_KIND_LABELS: Record<MemoryKind, string> = { preference: "偏好", fact: "情况", goal: "目标", routine: "固定安排" };
export const MEMORY_SOURCE_LABELS: Record<MemoryItem["source"], string> = { chat: "对话里说的", manual: "自己添加的" };

export const memorySchema = z.object({
  id: z.string(),
  kind: z.enum(MEMORY_KINDS),
  /** 一句话，说的是事情本身，不带“我”：比如“习惯晚上 8 点左右跑步” */
  text: z.string().min(1).max(120),
  /** 对话里说的，还是用户自己添加的 */
  source: z.enum(["chat", "manual"]).default("chat"),
  /** 依据：当时的原话 */
  evidence: z.string().default(""),
  /** 同一件事说过几次：说得越多越靠前 */
  seen: z.number().int().min(1).default(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type MemoryItem = z.output<typeof memorySchema>;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

/** 给助手提过的计划，用户保留了哪些、去掉了哪些。助手据此越用越贴合这个人的口味 */
export const planFeedbackSchema = z.object({
  id: z.string(),
  at: z.string(),
  /** 来自对话里的计划草案，还是计划页的每日推荐 */
  source: z.enum(["plan", "daily"]).default("plan"),
  items: z.array(
    z.object({
      category: categorySchema,
      /** 上午、下午还是晚上 */
      slot: z.enum(["morning", "afternoon", "evening"]),
      kept: z.boolean(),
    }),
  ),
});
export type PlanFeedback = z.output<typeof planFeedbackSchema>;

/** 每天第一次打开时生成的那一版建议。一天只生成一次，“换一版”会覆盖它 */
export const dailyPlanSchema = z.object({
  date: z.string(),
  status: z.enum(["pending", "accepted", "dismissed", "none"]).default("pending"),
  plan: planDraftSchema.optional(),
  /** 参考了哪些数据 */
  basedOn: z.array(z.string()).default([]),
  aiMode: z.enum(["demo", "live", "device"]).default("demo"),
  degraded: z.string().optional(),
  /** 第几版 */
  variant: z.number().int().min(1).default(1),
  createdAt: z.string().default(""),
});
export type DailyPlanRecord = z.output<typeof dailyPlanSchema>;

// ───────────── 记账 ─────────────

export const LEDGER_EXPENSE_CATEGORIES = ["餐饮", "交通", "购物", "居家", "娱乐", "医疗", "教育", "人情", "旅行", "运动", "通讯", "其他"] as const;
export const LEDGER_INCOME_CATEGORIES = ["工资", "奖金", "红包", "兼职", "理财", "退款", "其他"] as const;
export const LEDGER_ACCOUNTS = ["微信", "支付宝", "现金", "银行卡", "其他"] as const;

/** 各分类在界面里的颜色：流水前面的小圆点、分类排行条、助手给出的待确认账目都用它 */
export const LEDGER_COLORS: Record<string, string> = {
  餐饮: "#c8553d",
  交通: "#3b5b92",
  购物: "#8a6a9c",
  居家: "#8a7748",
  娱乐: "#b0632f",
  医疗: "#3f7f8b",
  教育: "#5c7f4f",
  人情: "#c77b58",
  旅行: "#2f6f8c",
  运动: "#a84f6a",
  通讯: "#6b655b",
  其他: "#a39b8e",
  工资: "#4f6b4a",
  奖金: "#6b8f4e",
  红包: "#c8553d",
  兼职: "#7c6aa6",
  理财: "#3b7f6b",
  退款: "#6b655b",
};

/** 新增一笔账时的输入：金额单位是元 */
export const transactionInputSchema = z.object({
  type: z.enum(["expense", "income"]).default("expense"),
  amount: z.number().positive("金额要大于 0"),
  category: z.string().trim().max(20).default("其他"),
  account: z.string().trim().max(20).default(""),
  note: z.string().trim().max(200).default(""),
  /** 不传默认今天 */
  date: z.string().optional(),
});
export type TransactionInput = z.output<typeof transactionInputSchema>;
export type TransactionType = TransactionInput["type"];

/** 金额以“分”的整数存放，避免小数运算的误差 */
export const transactionSchema = z.object({
  id: z.string(),
  type: z.enum(["expense", "income"]),
  amountCents: z.number().int().min(0),
  category: z.string().max(20),
  account: z.string().max(20).default(""),
  note: z.string().max(200).default(""),
  date: z.string(),
  source: z.enum(["manual", "ai", "sample"]).default("manual"),
  createdAt: z.string().default(""),
  updatedAt: z.string().default(""),
});
export type Transaction = z.output<typeof transactionSchema>;

/** 把用户给的金额换算成分；认不出的按 0 */
export function toCents(amount: number): number {
  return Math.round(amount * 100);
}

/** 分换回元的字符串，固定两位小数 */
export function formatYuan(cents: number, withSymbol = true): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const text = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
  return withSymbol ? `${sign}¥${text}` : `${sign}${text}`;
}

// ───────────── 工具 ─────────────

const FIELD_LABELS: Record<string, string> = {
  title: "标题",
  text: "内容",
  date: "日期",
  start: "开始时间",
  end: "结束时间",
  value: "数值",
  kind: "指标",
  records: "健康数据",
  name: "名字",
  goals: "目标",
  habits: "习惯",
  apiKey: "API Key",
  baseUrl: "接口地址",
  visionModel: "模型名",
  textModel: "模型名",
  blocks: "时间块",
  category: "分类",
  note: "备注",
  remindBeforeMin: "提前提醒的分钟数",
  uploadIds: "图片",
  amount: "金额",
  account: "支付方式",
};

/** 把 zod 的英文报错转成给用户看的中文 */
export function describeZodError(err: z.ZodError): string {
  const issue = err.issues[0];
  if (!issue) return "参数不合法";
  // 校验规则里自己写好的中文提示，原样用
  if (/[\u4e00-\u9fff]/.test(issue.message)) return issue.message;
  const label = FIELD_LABELS[String(issue.path[issue.path.length - 1] ?? "")] ?? "内容";
  if (issue.code === "invalid_type") return issue.input === undefined ? `缺少${label}` : `${label}的格式不对`;
  if (issue.code === "too_small") return `${label}太小了`;
  if (issue.code === "too_big") return `${label}超出限制了`;
  if (issue.code === "invalid_value") return `${label}不在可选项里`;
  return `${label}不合法`;
}

/** 把 snake_case 键转成 camelCase，模型两种风格都会输出 */
export function camelizeKeys<T>(input: T): T {
  if (Array.isArray(input)) return input.map((v) => camelizeKeys(v)) as T;
  if (input && typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      const key = k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
      out[key] = camelizeKeys(v);
    }
    return out as T;
  }
  return input;
}

/** 回答在半截被截断时，把没关上的引号和括号补上、没写完的那一项去掉，能救回前面的内容 */
function closeDangling(text: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  for (const ch of text) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") stack.pop();
  }
  let out = inString ? `${text}"` : text;
  // 截在对象里的：“"备注":”或者只剩半个字段名，把这一项去掉。列表里的字符串是完整的，留着
  if (stack[stack.length - 1] === "{") {
    out = out
      .replace(/(?<=[{,])\s*"[^"]*"\s*:\s*$/, "")
      .replace(/(?<=[{,])\s*"[^"]*"\s*$/, "");
  }
  out = out.replace(/,\s*$/, "");
  for (const open of stack.reverse()) out += open === "{" ? "}" : "]";
  return out;
}

/** 从模型输出里抠出 JSON 对象，容忍 ```json 围栏和前后闲话 */
export function extractJsonObject(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced ? fenced[1] : text).trim();
  const candidates = [body];
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(body.slice(first, last + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c);
    } catch {
      // 先按原样试，不行再修一修
    }
    try {
      // 末尾多一个逗号的去掉；回答在半截被截断的，把没关上的补齐，救回前面的内容
      return JSON.parse(closeDangling(c.replace(/,\s*([}\]])/g, "$1")));
    } catch {
      // 试下一个候选
    }
  }
  throw new Error("模型没有返回可解析的 JSON");
}

/** 计划草案的宽松版：时间与日期在这里被修正，非法的块直接丢弃 */
const lenientPlanBlock = z
  .object({
    start: z.unknown().optional(),
    end: z.unknown().optional(),
    category: z.unknown().optional(),
    title: z.unknown().optional(),
    note: z.unknown().optional(),
    remind_before_min: z.unknown().optional(),
    remindBeforeMin: z.unknown().optional(),
    eventId: z.unknown().optional(),
  })
  .loose();

/** 对应已有行程的那个编号：只收文字，别的东西一律当没有 */
const eventIdOf = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, 40) : undefined);

export function coercePlanDraft(raw: unknown, fallbackDate: string = todayLocal()): PlanDraft {
  const obj = camelizeKeys(extractJsonObjectIfNeeded(raw)) as Record<string, unknown>;
  const blocksRaw = Array.isArray(obj.blocks) ? obj.blocks : [];
  const date = normalizeDateInput(obj.date, fallbackDate);

  const blocks: PlanBlock[] = [];
  const todos: PlanTodo[] = [];
  /** 不限时间的待办：只要有事项名就收下 */
  const addTodo = (raw: unknown) => {
    const v = (raw ?? {}) as Record<string, unknown>;
    const title = typeof v.title === "string" ? v.title.trim().slice(0, 60) : "";
    if (!title) return;
    const category = categorySchema.safeParse(v.category);
    const eventId = eventIdOf(v.eventId);
    todos.push({ title, category: category.success ? category.data : "other", note: typeof v.note === "string" ? v.note.slice(0, 300) : "", ...(eventId ? { eventId } : {}) });
  };
  // 模型写在 todos 里的
  for (const t of [obj.todos, obj.toDos, obj.tasks, obj.untimed].find((v) => Array.isArray(v)) ?? []) addTodo(t);

  for (const b of blocksRaw) {
    const parsed = lenientPlanBlock.safeParse(b);
    if (!parsed.success) continue;
    const v = parsed.data;
    const start = normalizeTimeInput(v.start);
    const end = normalizeTimeInput(v.end);
    const title = typeof v.title === "string" ? v.title.trim().slice(0, 60) : "";
    if (!title) continue;
    // 有事项名却没有可用的时间：按不限时间的待办收下，不丢
    if (!start || !end || start >= end) {
      addTodo(b);
      continue;
    }
    const category = categorySchema.safeParse(v.category);
    const remindRaw = v.remindBeforeMin ?? v.remind_before_min;
    const remind = typeof remindRaw === "number" && remindRaw >= 0 && remindRaw <= 240 ? Math.round(remindRaw) : 10;
    const eventId = eventIdOf(v.eventId);
    blocks.push({
      start,
      end,
      category: category.success ? category.data : "other",
      title,
      note: typeof v.note === "string" ? v.note.slice(0, 300) : "",
      remindBeforeMin: remind,
      ...(eventId ? { eventId } : {}),
    });
  }

  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.trim()).filter(Boolean) : []);
  return {
    date,
    analysis: str(obj.analysis),
    dayFocus: str(obj.dayFocus ?? obj.day_focus ?? obj.focus),
    blocks,
    todos,
    tips: strList(obj.tips),
    adjustments: str(obj.adjustments ?? obj.adjustment),
  };
}

function extractJsonObjectIfNeeded(raw: unknown): unknown {
  if (typeof raw === "string") return extractJsonObject(raw);
  return raw;
}

/** 把日期字符串或 "YYYY-MM-DD HH:mm" 拆成日期与时间 */
export function splitDateTime(v: unknown, fallbackDate: string): { date: string; time: string | null } {
  if (typeof v !== "string" || !v.trim()) return { date: fallbackDate, time: null };
  const s = v.trim().replace("T", " ");
  const m = s.match(/^(\d{4}[-/]\d{1,2}[-/]\d{1,2})[日号]?\s*(.*)$/);
  if (m) {
    const date = normalizeDateInput(m[1].replace(/\//g, "-"), fallbackDate);
    return { date, time: normalizeTimeInput(m[2]) };
  }
  // 只有时间的写法，按当天算；时间已过则顺延到明天
  const time = normalizeTimeInput(s);
  if (time) {
    const now = new Date();
    const nowKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const nowTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const passed = fallbackDate === nowKey && time < nowTime;
    return { date: passed ? normalizeDateInput("tomorrow", fallbackDate) : fallbackDate, time };
  }
  return { date: normalizeDateInput(s, fallbackDate), time: null };
}
