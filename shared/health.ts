// 健康数据的元信息、指标名归一化和按日汇总。前端展示和后端计算共用同一套规则。
import type { HealthKind, HealthSummary, VisionWorkout } from "./schemas";

export interface KindMeta {
  label: string;
  unit: string;
  /** 展示时保留的小数位 */
  digits: number;
  group: "activity" | "sleep" | "heart" | "body";
}

export const HEALTH_KIND_META: Record<HealthKind, KindMeta> = {
  steps: { label: "步数", unit: "步", digits: 0, group: "activity" },
  distance_km: { label: "行走距离", unit: "公里", digits: 2, group: "activity" },
  calories: { label: "总消耗", unit: "千卡", digits: 0, group: "activity" },
  active_calories: { label: "活动消耗", unit: "千卡", digits: 0, group: "activity" },
  floors: { label: "爬楼", unit: "层", digits: 0, group: "activity" },
  stand_hours: { label: "站立时长", unit: "小时", digits: 1, group: "activity" },
  workout: { label: "运动时长", unit: "分钟", digits: 0, group: "activity" },
  sleep_hours: { label: "睡眠时长", unit: "小时", digits: 2, group: "sleep" },
  deep_sleep_hours: { label: "深睡", unit: "小时", digits: 2, group: "sleep" },
  light_sleep_hours: { label: "浅睡", unit: "小时", digits: 2, group: "sleep" },
  rem_sleep_hours: { label: "快速眼动", unit: "小时", digits: 2, group: "sleep" },
  sleep_score: { label: "睡眠得分", unit: "分", digits: 0, group: "sleep" },
  resting_hr: { label: "静息心率", unit: "次/分", digits: 0, group: "heart" },
  avg_hr: { label: "平均心率", unit: "次/分", digits: 0, group: "heart" },
  max_hr: { label: "最高心率", unit: "次/分", digits: 0, group: "heart" },
  hrv: { label: "心率变异", unit: "毫秒", digits: 0, group: "heart" },
  spo2: { label: "血氧", unit: "%", digits: 1, group: "heart" },
  stress: { label: "压力指数", unit: "", digits: 0, group: "heart" },
  weight: { label: "体重", unit: "公斤", digits: 1, group: "body" },
  bmi: { label: "BMI", unit: "", digits: 1, group: "body" },
  body_fat: { label: "体脂率", unit: "%", digits: 1, group: "body" },
  water: { label: "饮水量", unit: "毫升", digits: 0, group: "body" },
  other: { label: "其他", unit: "", digits: 2, group: "body" },
};

const KIND_ALIASES: Record<string, HealthKind> = {
  step: "steps",
  distance: "distance_km",
  km: "distance_km",
  calorie: "calories",
  kcal: "calories",
  active_calorie: "active_calories",
  sleep: "sleep_hours",
  deep_sleep: "deep_sleep_hours",
  light_sleep: "light_sleep_hours",
  rem_sleep: "rem_sleep_hours",
  sleep_quality: "sleep_score",
  resting_heart_rate: "resting_hr",
  heart_rate: "resting_hr",
  average_hr: "avg_hr",
  max_heart_rate: "max_hr",
  oxygen: "spo2",
  floor: "floors",
  stand: "stand_hours",
  // 界面上和识图结果里用的中文名：模型把指标名写成中文时也认得出来
  步数: "steps",
  行走距离: "distance_km",
  距离: "distance_km",
  总消耗: "calories",
  卡路里: "calories",
  活动消耗: "active_calories",
  睡眠时长: "sleep_hours",
  睡眠: "sleep_hours",
  深度睡眠: "deep_sleep_hours",
  深睡: "deep_sleep_hours",
  浅睡: "light_sleep_hours",
  快速眼动: "rem_sleep_hours",
  睡眠得分: "sleep_score",
  睡眠评分: "sleep_score",
  静息心率: "resting_hr",
  平均心率: "avg_hr",
  最高心率: "max_hr",
  心率变异: "hrv",
  血氧饱和度: "spo2",
  血氧: "spo2",
  压力指数: "stress",
  压力: "stress",
  体重: "weight",
  体脂率: "body_fat",
  体脂: "body_fat",
  饮水量: "water",
  爬楼: "floors",
  站立时长: "stand_hours",
  运动时长: "workout",
};

/** 模型或用户给的指标名五花八门，统一成标准 kind；认不出的归到 other */
export function normalizeKind(input: string): HealthKind {
  const key = input.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (key in HEALTH_KIND_META) return key as HealthKind;
  return KIND_ALIASES[key] ?? "other";
}

/** 汇总所需的最小记录形态，数据库行和接口对象都能直接传进来 */
export interface SummaryInput {
  kind: string;
  value: number;
  createdAt: string;
  source?: string;
  workoutType?: string;
  detail?: unknown;
  note?: string;
}

function detailOf(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      // 不是 JSON
    }
  }
  return {};
}

/** 把一条运动记录还原成识图结果里的结构 */
export function toWorkout(r: SummaryInput): VisionWorkout {
  const d = detailOf(r.detail);
  const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    type: r.workoutType || "运动",
    durationMin: r.value,
    distanceKm: num(d.distanceKm),
    avgHr: num(d.avgHr),
    maxHr: num(d.maxHr),
    calories: num(d.calories),
    pace: typeof d.pace === "string" ? d.pace : "",
    steps: num(d.steps),
    note: r.note ?? "",
  };
}

export function emptySummary(): HealthSummary {
  return {
    steps: null,
    distanceKm: null,
    calories: null,
    activeCalories: null,
    sleepHours: null,
    deepSleepHours: null,
    sleepScore: null,
    restingHr: null,
    spo2: null,
    stress: null,
    weight: null,
    waterMl: null,
    workoutMinutes: 0,
    workoutCount: 0,
    workouts: [],
  };
}

const LAST_WINS: Array<[HealthKind, keyof HealthSummary]> = [
  ["steps", "steps"],
  ["distance_km", "distanceKm"],
  ["calories", "calories"],
  ["active_calories", "activeCalories"],
  ["sleep_hours", "sleepHours"],
  ["deep_sleep_hours", "deepSleepHours"],
  ["sleep_score", "sleepScore"],
  ["resting_hr", "restingHr"],
  ["spo2", "spo2"],
  ["stress", "stress"],
  ["weight", "weight"],
];

/**
 * 把一天里的记录汇总成一份。
 * 同一指标有多条时取最新的一条：手表数据是分几次同步进来的，最新的一条最接近当天最终值。
 */
export function summarize(records: SummaryInput[]): HealthSummary {
  const s = emptySummary();
  const latest = new Map<HealthKind, number>();

  for (const r of [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    if (!Number.isFinite(r.value)) continue;
    const kind = normalizeKind(r.kind);
    latest.set(kind, r.value);
    // 手动和对话录入按杯累加。截图是截至该次记录的总量，之后喝的水再追加。
    if (kind === "water" && r.value >= 0) {
      s.waterMl = (r.source === "vision" ? 0 : s.waterMl ?? 0) + r.value;
    }
    if (kind === "workout" && r.value > 0) {
      s.workoutMinutes += r.value;
      s.workouts.push(toWorkout(r));
    }
  }

  for (const [kind, key] of LAST_WINS) {
    const value = latest.get(kind);
    if (value !== undefined) Object.assign(s, { [key]: value });
  }
  s.workoutMinutes = Math.round(s.workoutMinutes * 10) / 10;
  s.workoutCount = s.workouts.length;
  return s;
}

export function hasHealthData(h: HealthSummary): boolean {
  return [h.steps, h.sleepHours, h.restingHr, h.spo2, h.stress, h.weight, h.calories, h.distanceKm, h.waterMl].some((v) => v !== null) || h.workoutMinutes > 0;
}

const HOUR_KINDS = new Set(["sleep_hours", "deep_sleep_hours", "light_sleep_hours", "rem_sleep_hours"]);

/** 数值的可读写法；以小时计的时长写成 "7 小时 12 分" */
export function formatHealthValue(kind: string, value: number): string {
  const normalized = normalizeKind(kind);
  if (HOUR_KINDS.has(normalized)) {
    const total = Math.round(value * 60);
    const h = Math.floor(total / 60);
    const m = total % 60;
    return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分`;
  }
  return value.toFixed(HEALTH_KIND_META[normalized].digits);
}

/** 一条记录的完整写法：时长类已经带了单位，其余在数字后面补上记录自己的单位 */
export function formatHealthRecord(kind: string, value: number, unit: string): string {
  if (HOUR_KINDS.has(normalizeKind(kind)) || !unit) return formatHealthValue(kind, value);
  return `${formatHealthValue(kind, value)} ${unit}`;
}
