// 模型给出的结构化内容总会有出入：数字写成文字（“6小时50分”“98%”）、字段换了个名字、取值不在约定范围里。
// 这里尽量把它修成应用要的形状：能修的修，修不了的只丢那一条并说明原因，不让整份结果作废。
import type { Category, Extraction, HealthKind, Review, VisionBill, VisionMetric, VisionResult, VisionWorkout } from "../../shared/schemas";
import { camelizeKeys, categorySchema, dateRegex, extractJsonObject, extractionSchema, reviewSchema, visionResultSchema, visionWorkoutSchema } from "../../shared/schemas";
import { addDays, diffDays, normalizeDateInput, normalizeTimeInput, parseDateKey, toDateKey, toMinutes, todayLocal } from "../../shared/dates";
import { HEALTH_KIND_META, normalizeKind } from "../../shared/health";
import { AiHttpError } from "./client";
import { normalizeClock } from "./rules";

// ───────────── 基础：取文字、取数字 ─────────────

const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
const round = (n: number, digits = 0) => {
  const factor = 10 ** digits;
  return Math.round(n * factor) / factor;
};
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** 列表里的每一项都当成一句话：是对象就把里面的文字拼起来 */
function stringList(v: unknown): string[] {
  if (!Array.isArray(v)) return typeof v === "string" && v.trim() ? [v.trim()] : [];
  return v.flatMap((item) => {
    if (typeof item === "string") return item.trim() ? [item.trim()] : [];
    if (typeof item === "number") return [String(item)];
    if (isObject(item)) {
      const line = Object.values(item).map(text).filter(Boolean).join("：");
      return line ? [line] : [];
    }
    return [];
  });
}

const CN_DIGIT: Record<string, string> = { 零: "0", 〇: "0", 一: "1", 二: "2", 两: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };

/** 句子里的中文数字换成阿拉伯数字：“六小时五十分”→“6小时50分”，“半小时”→“0.5小时” */
function arabicDigits(s: string): string {
  if (!/[零〇一二两三四五六七八九十半]/.test(s)) return s;
  return s
    .replace(/([一二两三四五六七八九])?十([一二三四五六七八九])?/g, (_, tens: string | undefined, ones: string | undefined) => String((tens ? Number(CN_DIGIT[tens]) : 1) * 10 + (ones ? Number(CN_DIGIT[ones]) : 0)))
    .replace(/[零〇一二两三四五六七八九]/g, (d) => CN_DIGIT[d])
    .replace(/半(?=小时|个?钟头|h)/g, "0.5");
}

/** 统一写法：全角转半角、中文数字转阿拉伯数字、去掉千分位的逗号和空格 */
const prep = (raw: string) => arabicDigits(raw.normalize("NFKC")).replace(/[,，\s]/g, "");

/** 模型用这些表示“图里没有这个数” */
const PLACEHOLDER_RE = /^(?:-+|—+|–+|~+|[?？]+|\/+|无|暂无|未知|没有|未检测到|null|none|n\/a)$/i;

/** 一段文字里最前面的那个数；“1.2万”“三千”“8.6k”按单位放大，“三十五块五”“五毛”是钱的小数 */
function leadingNumber(s: string): number | null {
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  let n = Number(m[0]);
  const tail = s.slice((m.index ?? 0) + m[0].length).toLowerCase();
  if (tail.startsWith("万") || /^w(?![a-z])/.test(tail)) n *= 10_000;
  // “千卡”“公里”“kcal”里的千和 k 不是单位
  else if (/^(?:千(?![卡米])|k(?![a-z]))/.test(tail)) n *= 1_000;
  // “三十五块五”“一块五毛”：“块”“元”后面跟着的是角
  const jiao = tail.match(/^[块元](\d)(?:[毛角])?$/);
  if (jiao) n += Number(jiao[1]) / 10;
  // “五毛”“五角”：不到一块钱
  else if (/^[毛角](?:\d)?$/.test(tail)) n /= 10;
  // “三十多块”“十几分钟”只是个大概：宁可认不出，也不当成准数
  else if (/多|几|左右|上下|余/.test(tail)) return null;
  return Number.isFinite(n) ? n : null;
}

/** 模型写的数值尽量变成数字：认得出“8,634”“98%”“58次/分”“1.2万”；认不出返回 null */
export function toNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof raw !== "string") return null;
  const s = prep(raw);
  if (!s || PLACEHOLDER_RE.test(s)) return null;
  return leadingNumber(s);
}

const DURATION_RE = /^(?:(\d+(?:\.\d+)?)(?:个小时|小时|钟头|时|hrs?|h))?(?:(\d+(?:\.\d+)?)(?:分钟|分|min|m|′)(?![/每]))?(?:(\d+(?:\.\d+)?)(?:秒钟|秒|secs?|s))?$/i;
const CLOCK_RE = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;

/** 写成文字的时长换成分钟：“6小时50分”“1h20m”“40分钟”“6:50”“半小时”“一刻钟”；不像时长的返回 null */
export function durationMinutes(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const s = prep(raw);
  if (!s || PLACEHOLDER_RE.test(s)) return null;
  const clock = s.match(CLOCK_RE);
  const d = clock ? null : s.match(DURATION_RE);
  let minutes: number | null = null;
  if (clock) minutes = Number(clock[1]) * 60 + Number(clock[2]) + Number(clock[3] ?? 0) / 60;
  else if (d && (d[1] || d[2] || d[3])) minutes = Number(d[1] ?? 0) * 60 + Number(d[2] ?? 0) + Number(d[3] ?? 0) / 60;
  else if (s.includes("刻钟")) minutes = (leadingNumber(s) ?? 1) * 15;
  return minutes !== null && minutes >= 0 && minutes <= 7 * 24 * 60 ? minutes : null;
}

/** 睡眠这类写成一段时间的：“23:48-06:50”换成分钟，跨过半夜也算 */
function timeSpanMinutes(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const m = prep(raw).match(/^(\d{1,2}):(\d{2})[-~—–至到]+(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const from = Number(m[1]) * 60 + Number(m[2]);
  const to = Number(m[3]) * 60 + Number(m[4]);
  const diff = (to - from + 1440) % 1440;
  return diff > 0 ? diff : null;
}

// ───────────── 识图结果 ─────────────

const HOUR_KINDS = new Set<string>(["sleep_hours", "deep_sleep_hours", "light_sleep_hours", "rem_sleep_hours", "stand_hours"]);
const PERCENT_KINDS = new Set<string>(["spo2", "body_fat"]);

/** 这条指标是什么：先看模型写的 kind，认不出再用它的名字认 */
function pickKind(kindText: string, label: string): HealthKind {
  const snake = kindText.trim().replace(/([a-z\d])([A-Z])/g, "$1_$2").replace(/[\s-]+/g, "_");
  const byKind = normalizeKind(snake);
  if (byKind !== "other") return byKind;
  const byLabel = normalizeKind(label);
  if (byLabel !== "other") return byLabel;
  // 模型自己起的名字里带着标准名字的也算：step_count、sleep_duration
  const key = snake.toLowerCase();
  const hinted = (Object.keys(HEALTH_KIND_META) as HealthKind[]).find((k) => key.includes(k) || (k === "steps" && key.includes("step")) || (k === "calories" && key.includes("calor")));
  return hinted ?? "other";
}

/** 一条指标的数值，按这个指标该有的单位换算；认不出返回 null */
export function toMetricValue(kind: string, raw: unknown, unit?: unknown): number | null {
  const k = normalizeKind(kind);
  const unitText = text(unit).toLowerCase();
  const digits = toNumber(raw);

  if (HOUR_KINDS.has(k)) {
    // 写成“6小时50分”“412分钟”“23:48-06:50”的都换成小时
    const saysMinutes = (unitText.includes("分") || unitText.includes("min")) && !unitText.includes("小时");
    const minutes = durationMinutes(raw) ?? timeSpanMinutes(raw) ?? (digits === null ? null : saysMinutes || digits > 24 ? digits : digits * 60);
    const hours = minutes === null ? null : round(minutes / 60, 2);
    // 睡 20 个小时以上、站立超过一天，只可能是把钟点当成了时长
    return hours !== null && hours <= (k === "stand_hours" ? 24 : 20) ? hours : null;
  }
  if (PERCENT_KINDS.has(k)) return digits === null ? null : digits > 0 && digits <= 1 ? round(digits * 100, 1) : digits;
  if (k === "distance_km" && digits !== null) {
    // 写成米的换成公里
    const written = (typeof raw === "string" ? prep(raw) : "").toLowerCase();
    return /[米m]/.test(written) && !/公里|千米|km|kilomet/.test(written) ? round(digits / 1000, 2) : digits;
  }
  return digits !== null && digits >= 0 ? digits : null;
}

function coerceMetric(raw: unknown, notes: string[]): VisionMetric | null {
  const m = isObject(raw) ? raw : {};
  const label = text(m.label ?? m.name ?? m.metric);
  const kind = pickKind(text(m.kind ?? m.type ?? m.name), label);
  const rawValue = m.value ?? m.val ?? m.number;
  const value = toMetricValue(kind, rawValue, m.unit);
  if (value === null) {
    // 确实给了数、只是没认出来的，告诉用户少了哪一项；图里本来就没有的不提
    const shown = typeof rawValue === "number" ? String(rawValue) : text(rawValue);
    if (shown && !PLACEHOLDER_RE.test(prep(shown))) notes.push(`「${label || HEALTH_KIND_META[kind].label}」的数值“${shown.slice(0, 20)}”没认出来，没有录入`);
    return null;
  }
  return {
    kind,
    label: label || HEALTH_KIND_META[kind].label,
    value,
    unit: text(m.unit) || HEALTH_KIND_META[kind].unit,
    ...(isObject(m.detail) ? { detail: m.detail } : {}),
  };
}

const positive = (n: number | null) => (n === null || n <= 0 ? null : round(n, 2));

function coerceWorkout(raw: unknown): VisionWorkout | null {
  const w = isObject(raw) ? raw : {};
  const durationRaw = w.durationMin ?? w.duration ?? w.minutes ?? w.durationMinutes;
  const durationMin = clamp(durationMinutes(durationRaw) ?? toNumber(durationRaw) ?? 0, 0, 1440);
  const distanceKm = positive(toMetricValue("distance_km", w.distanceKm ?? w.distance));
  let avgHr = positive(toNumber(w.avgHr ?? w.avgHeartRate ?? w.heartRate));
  let maxHr = positive(toNumber(w.maxHr ?? w.maxHeartRate));
  if (avgHr !== null && maxHr !== null && avgHr > maxHr) [avgHr, maxHr] = [maxHr, avgHr];
  const calories = positive(toNumber(w.calories ?? w.kcal));
  const steps = positive(toNumber(w.steps));
  // 时长、距离、消耗都没有的运动记录没有信息量，不留
  if (durationMin <= 0 && distanceKm === null && calories === null) return null;
  return visionWorkoutSchema.parse({
    type: (text(w.type) || text(w.name) || text(w.sport) || "运动").slice(0, 30),
    durationMin: round(durationMin, 1),
    distanceKm,
    avgHr,
    maxHr,
    calories,
    pace: text(w.pace).slice(0, 30),
    steps: steps === null ? null : Math.round(steps),
    note: text(w.note).slice(0, 200),
  });
}

/** 截图上是哪一天：认不出的留空，保存时再按当天算 */
function visionDate(v: unknown): string {
  // “2026年12月6日”“2026/12/06”“12月6日”都先写成 2026-12-06、12-6
  const s = text(v)
    .replace(/年/g, "-")
    .replace(/[/.月]/g, "-")
    .replace(/日/g, "")
    .trim();
  if (!s) return "";
  // 带着时刻的“2026-12-06 21:30”只取日期
  const full = s.match(/^\d{4}-\d{1,2}-\d{1,2}/);
  if (full) return normalizeDateInput(full[0], "");
  const today = todayLocal();
  const resolved = normalizeDateInput(s, today);
  // 认不出的说法会被当成今天：只有确实写着今天、或者本来就是这几天的时候才留
  const meansToday = /今天|today/i.test(s) || s === today;
  return dateRegex.test(resolved) && (resolved !== today || meansToday) ? resolved : "";
}

/** 模型有时会把结果再包一层，或者直接给一串指标 */
function unwrap(value: unknown): Record<string, unknown> {
  let v: unknown = value;
  for (let i = 0; i < 3 && isObject(v); i += 1) {
    const inner = v.result ?? v.data ?? v.output;
    if (!isObject(inner) && !Array.isArray(inner)) break;
    v = inner;
  }
  if (Array.isArray(v)) return v.every((item) => isObject(item) && "value" in item) ? { metrics: v } : isObject(v[0]) ? v[0] : {};
  return isObject(v) ? v : {};
}

/** 把模型回的一段文字当成 JSON 读出来 */
function modelJson(content: string): Record<string, unknown> {
  try {
    return unwrap(camelizeKeys(extractJsonObject(content)));
  } catch {
    throw new AiHttpError("模型没有返回可解析的 JSON，回答可能被截断了");
  }
}

/** 指标有时写成一个对象而不是列表：{ "steps": { "value": 8634, "unit": "步" }, "spo2": 98 }。统一成列表 */
function metricList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  if (!isObject(v)) return [];
  return Object.entries(v).map(([kind, item]) => (isObject(item) ? { ...item, kind: item.kind ?? kind } : { kind, value: item }));
}

/** 账单上的“12月9日”没有年份：按今天推算；落在未来的当作去年 */
function billDate(v: unknown): string {
  const s = text(v)
    .replace(/年/g, "-")
    .replace(/[/.月]/g, "-")
    .replace(/日/g, "")
    .trim();
  if (!s) return "";
  const today = todayLocal();
  const resolved = normalizeDateInput(s, today);
  if (!dateRegex.test(resolved)) return "";
  return diffDays(resolved, today) < -1 ? addDays(resolved, -365) : resolved;
}

/** 账单截图上的一行：商户、金额、收支、日期、分类。金额为正数，是收是支看 type */
function coerceBill(raw: unknown): VisionBill | null {
  const b = isObject(raw) ? raw : {};
  const merchant = text(b.merchant ?? b.title ?? b.name ?? b.note).slice(0, 60);
  const rawAmount = b.amount ?? b.money ?? b.value ?? b.amountYuan;
  const amount = toNumber(rawAmount);
  if (amount === null || Math.abs(amount) <= 0) return null;
  // 模型有时把“分”写进数字、把单位单列出来：>100000 且写着“分”的换回元
  const yuan = Math.abs(amount) > 100000 && /分/.test(text(b.unit)) ? Math.abs(amount) / 100 : Math.abs(amount);
  const direction = `${text(b.type)} ${text(b.direction)} ${text(b.income)}`.toLowerCase();
  const signedNegative = typeof rawAmount === "number" ? rawAmount < 0 : /^-|^[－−]/.test(text(rawAmount));
  const type: VisionBill["type"] = /income|收入|入账|退款|收益/.test(direction) ? "income" : "expense";
  const date = billDate(b.date ?? b.day ?? b.time) || "";
  const time = normalizeTimeInput(b.clock ?? (b.time && date ? b.time : "")) ?? "";
  return {
    date,
    time: time && date ? time : "",
    merchant,
    amount: round(yuan, 2),
    type: type || (signedNegative ? "expense" : "expense"),
    category: text(b.category).slice(0, 10),
    account: text(b.account ?? b.payMethod ?? b.channel).slice(0, 10),
  };
}

/** 识图结果：数值写成文字的换算过来，认不出的那一条丢掉并说明 */
export function coerceVisionResult(content: string): VisionResult {
  const o = modelJson(content);
  const notes = stringList(o.notes);
  const metrics = metricList(o.metrics).flatMap((raw) => {
    const metric = coerceMetric(raw, notes);
    return metric ? [metric] : [];
  });
  const workouts = (Array.isArray(o.workouts) ? o.workouts : []).flatMap((raw) => {
    const workout = coerceWorkout(raw);
    return workout ? [workout] : [];
  });
  const billsRaw = Array.isArray(o.bills) ? o.bills : Array.isArray(o.transactions) ? o.transactions : Array.isArray(o.records) ? o.records : [];
  const bills = billsRaw.flatMap((raw) => {
    const bill = coerceBill(raw);
    return bill ? [bill] : [];
  });
  const declared = text(o.kind ?? o.screenType ?? o.screen_type).toLowerCase();
  const kind: VisionResult["kind"] = declared === "bill" || (declared !== "health" && bills.length > 0) ? "bill" : declared === "other" && !metrics.length && !workouts.length ? "other" : "health";
  if (kind === "health" && !metrics.length && !workouts.length) notes.push("没有从图里读出能用的数值，可以换一张更清楚的截图");
  if (kind === "bill" && !bills.length) notes.push("这张账单截图里没有认出账目，可以换一张更清楚的截图");
  if (kind === "other") notes.push("这张图里没有认出身体数据，也没有认出账目");

  const confidence = toNumber(o.confidence ?? o.confidenceLevel);
  const parsed = visionResultSchema.safeParse({
    kind,
    app: text(o.app).slice(0, 30),
    date: visionDate(o.date),
    metrics,
    workouts,
    bills,
    notes: notes.slice(0, 8),
    summary: stringList(o.summary).join(" ").slice(0, 500),
    // 模型把把握写成 0 到 100 的，换成 0 到 1
    confidence: clamp(confidence === null ? 0.8 : confidence > 1 ? confidence / 100 : confidence, 0, 1),
  });
  if (!parsed.success) throw new AiHttpError("模型返回的识图结果修不好，请再试一次");
  return parsed.data;
}

// ───────────── 通知里的事项 ─────────────

function toBool(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return typeof v === "string" && /^(?:true|yes|y|是|1)$/i.test(v.trim());
}

/** 0 到 1 的比例；写成百分数或者 0 到 100 的，都换成 0 到 1 */
function toRatio(v: unknown): number | null {
  const n = toNumber(v);
  return n === null ? null : n > 1 ? n / 100 : n;
}

/** 分类：标准的英文值、中文说法都认 */
function toCategory(v: unknown): Category {
  const s = text(v).toLowerCase();
  const standard = categorySchema.safeParse(s);
  if (standard.success) return standard.data;
  if (/study|学习|上课|作业|复习|考试|培训/.test(s)) return "study";
  if (/work|工作|会议|开会|汇报|面试|截止/.test(s)) return "work";
  if (/exercise|运动|锻炼|健身|跑步|训练/.test(s)) return "exercise";
  return "other";
}

/** “明天”“下周三”“明早”这类说法换算成日期，以 base 那天为准 */
function dayWordToKey(word: string, base: string): string {
  const week = word.match(/(下)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (week) {
    const key = normalizeDateInput(`周${week[2]}`, base);
    // “下周三”：这一周还没过完时，最近的一个周三是本周的，要再往后推一周
    const leftInWeek = 7 - ((parseDateKey(base).getDay() + 6) % 7);
    return week[1] && diffDays(base, key) < leftInWeek ? addDays(key, 7) : key;
  }
  return normalizeDateInput(word.replace(/^(?:明早|明晚|明晨|次日)$/, "明天").replace(/^(?:今早|今晨|今晚)$/, "今天"), base);
}

const WHEN_CLOCK_RE = /(?:凌晨|清早|早上|早晨|上午|中午|下午|傍晚|晚上|晚间|夜间|睡前)?\s*(\d{1,2})\s*(?:[:点时]\s*(?:半|\d{1,2})?\s*分?|\s*(?:am|pm))/i;

/**
 * 模型给的时间各种写法都有：“2026-12-08T15:00:00”“明天早上 8 点”“周三 下午3点”“8:30 AM”。
 * 统一成 "YYYY-MM-DD HH:mm"；只有日子没有钟点的写成 "YYYY-MM-DD"；认不出返回空字符串。
 * 没写日子的钟点按 base 那天算（给了 defaultDay 就按它），base 那天已经过了这个钟点就顺延到第二天。
 */
export function canonicalWhen(value: unknown, base: Date, defaultDay: string | null = null): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    const time = normalizeTimeInput(value);
    return time ? `${defaultDay ?? toDateKey(base)} ${time}` : "";
  }
  // 全角字符换成半角，“八点半”“十点二十”先写成阿拉伯数字，“15时”写成“15点”
  const s = normalizeClock(text(value).normalize("NFKC").replace(/\s+/g, " ").trim()).replace(/(\d{1,2})\s*时(?!\s*(?:间|区|差|代|期|刻|候|辰))/g, "$1点");
  if (!s) return "";
  const today = toDateKey(base);

  let day: string | null = null;
  let rest = s;
  const full = s.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})/);
  const monthDay = full ? null : s.match(/(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日号]?/);
  const word = full || monthDay ? null : s.match(/大后天|后天|明天|明早|明晚|明晨|今天|今晚|今早|今晨|次日|下?(?:周|星期|礼拜)[一二三四五六日天]/);
  if (full) {
    day = normalizeDateInput(`${full[1]}-${full[2]}-${full[3]}`, today);
    rest = s.replace(full[0], " ");
  } else if (monthDay) {
    day = normalizeDateInput(`${monthDay[1]}月${monthDay[2]}日`, today);
    rest = s.replace(monthDay[0], " ");
  } else if (word) {
    day = dayWordToKey(word[0], today);
    rest = s.replace(word[0], " ");
  }

  // “明晚八点”“今早九点”：早晚写在日子上，钟点前面没有，要补回去才换算得出晚上 8 点
  const dayPeriod = word && /晚/.test(word[0]) ? "晚上" : word && /早|晨/.test(word[0]) ? "早上" : "";
  const clock = rest.match(WHEN_CLOCK_RE);
  const time = clock ? normalizeTimeInput(dayPeriod + clock[0]) : null;
  if (!time) return day ?? "";
  if (day ?? defaultDay) return `${day ?? defaultDay} ${time}`;
  const passed = toMinutes(time) < base.getHours() * 60 + base.getMinutes();
  return `${passed ? addDays(today, 1) : today} ${time}`;
}

/** 通知识别结果：布尔值、比例、分类写法不标准的都归一，时间整理成统一写法。receivedAt 是收到通知的时刻，相对说法按它推算 */
export function coerceExtraction(content: string, receivedAt: Date = new Date()): Extraction {
  const o = modelJson(content);
  const remind = toNumber(o.remindBeforeMin);
  const start = canonicalWhen(o.start ?? o.startAt ?? o.startTime, receivedAt);
  const end = canonicalWhen(o.end ?? o.endAt ?? o.endTime, receivedAt, start ? normalizeDateInput(start.slice(0, 10), toDateKey(receivedAt)) : null);
  const parsed = extractionSchema.safeParse({
    // 没说是不是事项、却给了时间的，当作是
    isEvent: o.isEvent !== undefined ? toBool(o.isEvent) : Boolean(start),
    confidence: clamp(toRatio(o.confidence) ?? 0.5, 0, 1),
    title: text(o.title ?? o.event ?? o.task).slice(0, 40),
    start,
    end,
    location: text(o.location ?? o.place).slice(0, 60),
    category: toCategory(o.category),
    remindBeforeMin: remind === null ? 30 : clamp(Math.round(remind), 0, 240),
    reason: text(o.reason ?? o.explanation).slice(0, 200),
  });
  return parsed.success ? parsed.data : extractionSchema.parse({});
}

// ───────────── 每日总结 ─────────────

type Status = "good" | "ok" | "poor";
type Section = { area: string; summary: string; status: Status };

const AREAS = ["学习", "运动", "身体", "工作", "消费"];

function toStatus(v: unknown): Status {
  if (typeof v === "number") return v >= 0.8 ? "good" : v >= 0.5 ? "ok" : "poor";
  const s = text(v).toLowerCase();
  // 先看差的：“不太好”“不够稳”里有“好”“稳”，但说的是差
  if (/不太|不够|不理想|没做好|差|不佳|不好|欠|不足|未达|没有?完成|落后|拖延|poor|bad|weak|low|miss/.test(s)) return "poor";
  if (/好|优|佳|达标|完成|不错|棒|稳|good|great|excellent|high|done/.test(s)) return "good";
  return "ok";
}

/** 五个领域的总结：字段名不同、写法不同的都归到约定的五个领域上，缺的补一句说明 */
function coerceSections(v: unknown): Section[] {
  const items: unknown[] = Array.isArray(v) ? v : isObject(v) ? Object.entries(v).map(([area, value]) => (isObject(value) ? { ...value, area: value.area ?? area } : { area, summary: value })) : [];
  // 没写是哪个领域的，从内容里找
  const areaOf = (named: string, summary: string) => named || AREAS.find((a) => summary.includes(a)) || "其他";
  const given = items.flatMap((item): Section[] => {
    if (typeof item === "string") return item.trim() ? [{ area: areaOf("", item.trim()), summary: item.trim(), status: "ok" }] : [];
    if (!isObject(item)) return [];
    const summary = text(item.summary ?? item.content ?? item.detail ?? item.text ?? item.description ?? item.comment);
    const named = text(item.area ?? item.name ?? item.title ?? item.category ?? item.aspect);
    const area = areaOf(named, summary);
    return summary || named ? [{ area: area.slice(0, 20), summary: summary.slice(0, 300), status: toStatus(item.status ?? item.rating ?? item.level ?? item.evaluation) }] : [];
  });

  const merged = new Map<string, Section>();
  for (const section of given) {
    // 模型把领域写成“学习情况”“运动表现”的，归到标准名下
    const key = AREAS.find((a) => section.area.includes(a)) ?? section.area;
    const prev = merged.get(key);
    merged.set(key, prev ? { ...prev, summary: [prev.summary, section.summary].filter(Boolean).join(" ") } : { ...section, area: key });
  }
  return [
    ...AREAS.map((area): Section => merged.get(area) ?? { area, summary: "模型没有给出这一部分的内容。", status: "ok" }),
    ...[...merged.values()].filter((s) => !AREAS.includes(s.area)),
  ];
}

/** 没给分数时，按各个领域的状态估一个 */
function estimatedScore(sections: Section[]): number {
  return Math.round(sections.reduce((sum, s) => sum + (s.status === "good" ? 85 : s.status === "poor" ? 40 : 65), 0) / Math.max(1, sections.length));
}

function coerceAdvice(v: unknown): Array<{ title: string; detail: string }> {
  if (!Array.isArray(v)) return [];
  const split = (s: string) => {
    const m = s.match(/^(.{2,30}?)[:：]\s*(.+)$/);
    return m ? { title: m[1].trim(), detail: m[2].trim() } : { title: s.slice(0, 40), detail: "" };
  };
  return v
    .flatMap((item): Array<{ title: string; detail: string }> => {
      if (typeof item === "string") return item.trim() ? [split(item.trim())] : [];
      if (!isObject(item)) return [];
      const title = text(item.title ?? item.heading ?? item.name ?? item.suggestion ?? item.advice ?? item.tip ?? item.summary);
      const detail = text(item.detail ?? item.description ?? item.how ?? item.content ?? item.action ?? item.reason ?? item.text ?? item.explanation);
      if (!title && !detail) return [];
      // 只有详细说明的：第一句当标题
      return [title ? { title, detail } : split(detail)];
    })
    .map((a) => ({ title: a.title.slice(0, 40), detail: a.detail.slice(0, 300) }))
    .slice(0, 5);
}

/** 明天要做的事：对象形式的取它写的那件事 */
function focusList(v: unknown): string[] {
  if (!Array.isArray(v)) return stringList(v);
  return v.flatMap((item) => {
    if (isObject(item)) {
      const focus = text(item.task ?? item.title ?? item.item ?? item.thing ?? item.focus ?? item.event);
      return focus ? [focus] : stringList([item]);
    }
    return stringList(item);
  });
}

/** 0 到 100 的分数；写成 0 到 1 的、带“分”字的都换过来，超出的截到范围内 */
function toScore(v: unknown): number {
  const n = toNumber(v);
  return n === null ? 0 : clamp(Math.round(n <= 1 ? n * 100 : n), 0, 100);
}

/** 每日总结：分数、状态、建议的写法不标准的都归一，缺的领域补上 */
export function coerceReview(content: string): Review {
  const o = modelJson(content);
  const sections = coerceSections(o.sections);
  const parsed = reviewSchema.safeParse({
    score: text(o.score) === "" ? estimatedScore(sections) : toScore(o.score),
    verdict: text(o.verdict ?? o.summary ?? o.comment ?? o.overall).slice(0, 200),
    sections,
    highlights: stringList(o.highlights ?? o.positives ?? o.good).slice(0, 6).map((s) => s.slice(0, 200)),
    advice: coerceAdvice(o.advice ?? o.suggestions ?? o.recommendations),
    tomorrowFocus: focusList(o.tomorrowFocus ?? o.tomorrow ?? o.nextDayFocus ?? o.focus).slice(0, 5).map((s) => s.slice(0, 200)),
    model: text(o.model),
    createdAt: new Date().toISOString(),
    updatedAt: "",
    id: "",
    date: "",
  });
  if (!parsed.success) throw new AiHttpError("模型返回的总结修不好，请再试一次");
  return parsed.data;
}
