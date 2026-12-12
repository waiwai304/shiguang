// AI 引擎的统一接口。演示引擎和真实模型引擎都实现它，上层业务不关心用的是哪个。
import type { AiProbeTarget, CategoryProgress, PlanStreamEvent } from "../../shared/api";
import type {
  EventItem,
  Extraction,
  HealthSummary,
  PlanDraft,
  Profile,
  Review,
  VisionResult,
} from "../../shared/schemas";
import type { Patterns } from "../insight";
import type { PlanTaste } from "../feedback";
import type { MemoryItem } from "../../shared/schemas";

export interface TrendLite {
  date: string;
  steps: number | null;
  sleepHours: number | null;
  workoutMinutes: number;
  doneCount: number;
  totalCount: number;
}

export interface PlanContext {
  /** 要排程的日期 */
  date: string;
  now: Date;
  profile: Profile;
  /** 这一天已有的行程 */
  existing: EventItem[];
  /** 这一天的身体数据汇总 */
  health: HealthSummary;
  trend: TrendLite[];
  /** 这天之前一段时间里的完成规律：哪类事做得成、常做的事通常几点做 */
  patterns: Patterns;
  /** 之前的日子没做完的 */
  backlog: Array<{ date: string; title: string; category: string }>;
  /** 这天之前最近的一篇总结 */
  lastReview: { date: string; score: number; advice: string[]; tomorrowFocus: string[] } | null;
  /** 用户自己说过的偏好、目标、固定安排 */
  memory?: MemoryItem[];
  /** 用户对助手给过的计划留下多少 */
  taste?: PlanTaste | null;
}

export interface ExtractInput {
  title: string;
  text: string;
  sourceApp: string;
  receivedAt: Date;
}

/** 某一天的收支情况，写总结时用 */
export interface SpendingSummary {
  /** 当天的支出，单位分 */
  expenseCents: number;
  /** 当天的收入，单位分 */
  incomeCents: number;
  /** 当天支出最多的几个分类 */
  topCategories: Array<{ category: string; amountCents: number }>;
  /** 本月到前一天为止的日均支出，单位分；本月还没有别的记录时为 null */
  monthDailyAverageCents: number | null;
}

export interface ReviewContext {
  date: string;
  profile: Profile;
  percent: number;
  doneCount: number;
  totalCount: number;
  byCategory: CategoryProgress[];
  events: Array<{ title: string; category: string; status: string; start: string; end: string }>;
  health: HealthSummary;
  trend: TrendLite[];
  /** 昨天总结里给今天定下的重点 */
  yesterdayFocus: string[];
  spending: SpendingSummary;
  /** 这天之前一段时间里的完成规律 */
  patterns: Patterns;
  /** 这天之前的几篇总结，由近到远 */
  recentReviews: Array<{ date: string; score: number; advice: string[]; tomorrowFocus: string[] }>;
  /** 这天之前没做完的事，由早到晚 */
  backlog: Array<{ date: string; title: string }>;
  /** 用户自己说过的偏好、目标、固定安排 */
  memory?: MemoryItem[];
}

export interface Degradeable {
  /** 真实模型失败、改用演示引擎时，记录失败原因 */
  degraded?: string;
}

export interface Engine {
  readonly mode: "demo" | "live";
  readonly model: string;
  plan(input: { text: string; ctx: PlanContext }, emit: (e: PlanStreamEvent) => void): Promise<PlanDraft & Degradeable>;
  vision(images: Array<{ mime: string; base64: string }>): Promise<{ result: VisionResult } & Degradeable>;
  extract(item: ExtractInput): Promise<{ extraction: Extraction } & Degradeable>;
  review(ctx: ReviewContext): Promise<Review & Degradeable>;
  test(target?: AiProbeTarget): Promise<{ ok: boolean; message: string; latencyMs: number }>;
}
