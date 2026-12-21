// 前后端共用的日期工具。全部使用本地时间，日期用 YYYY-MM-DD，时间用 HH:mm。

const pad = (n: number) => String(n).padStart(2, "0");

export const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"] as const;

/** 一天的毫秒数，用于按日比较 */
const DAY_MS = 86_400_000;

/** "周三" 里的汉字到 getDay() 的映射 */
const WEEKDAY_INDEX: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

export function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function parseDateKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function todayLocal(now: Date = new Date()): string {
  return toDateKey(now);
}

export function addDays(key: string, n: number): string {
  const d = parseDateKey(key);
  d.setDate(d.getDate() + n);
  return toDateKey(d);
}

/** b - a 的天数差 */
export function diffDays(a: string, b: string): number {
  return Math.round((parseDateKey(b).getTime() - parseDateKey(a).getTime()) / DAY_MS);
}

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function fromMinutes(total: number): string {
  const t = ((Math.round(total) % 1440) + 1440) % 1440;
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

/** 把日期和时间拼成一个本地 Date */
export function combine(date: string, hhmm: string): Date {
  const d = parseDateKey(date);
  d.setHours(Math.floor(toMinutes(hhmm) / 60), toMinutes(hhmm) % 60, 0, 0);
  return d;
}

export function weekdayLabel(date: string): string {
  return WEEKDAYS[parseDateKey(date).getDay()];
}

/** 套餐时间来自带时区的接口，按手机本地时间显示，避免截取 UTC 日期导致跨日。 */
export function fmtPlanExpiry(iso: string, withYear = false): string {
  const d = new Date(iso);
  return `${withYear ? d.getFullYear() + "年" : ""}${d.getMonth() + 1}月${d.getDate()}日 ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDateCN(date: string): string {
  const d = parseDateKey(date);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 今天 / 明天 / 后天 / 昨天，否则 "12月8日 周一" */
export function relativeDateLabel(date: string, today: string = todayLocal()): string {
  const diff = diffDays(today, date);
  if (diff === 0) return "今天";
  if (diff === 1) return "明天";
  if (diff === 2) return "后天";
  if (diff === -1) return "昨天";
  return `${fmtDateCN(date)} ${weekdayLabel(date)}`;
}

/** 把分钟数写成 "1 小时 25 分钟" 这类可读时长 */
export function fmtMinutes(total: number): string {
  const t = Math.max(0, Math.round(total));
  const h = Math.floor(t / 60);
  const m = t % 60;
  if (h === 0) return `${m} 分钟`;
  if (m === 0) return `${h} 小时`;
  return `${h} 小时 ${m} 分钟`;
}

/**
 * 把模型或用户给出的各种时间写法统一成 HH:mm。
 * 支持 "7:30"、"19：00"、"下午3点"、"晚上8"、"07点30分"、"下午三点"、"晚上十点半"、"3pm"、"10:30 AM" 以及 0-1439 的分钟数。
 */
export function normalizeTimeInput(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    if (Number.isInteger(v) && v >= 0 && v <= 2359) {
      const h = Math.floor(v / 100);
      const m = v % 100;
      if (m < 60) return `${pad(h)}:${pad(m)}`;
    }
    if (v >= 0 && v < 1440) return fromMinutes(v);
    return null;
  }
  if (typeof v !== "string") return null;

  // “下午三点”“晚上十点半”“3pm”“10:30 AM”这些写法先换成数字
  const CN_HOUR: Record<string, string> = { 一: "1", 两: "2", 二: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9" };
  const shift = (hour: number, meridiem: string) => (hour % 12) + (meridiem.toLowerCase().startsWith("a") ? 0 : 12);
  let s = v
    .trim()
    .replace(/(\d{1,2}):(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/gi, (_m, hour: string, minute: string, meridiem: string) => `${shift(Number(hour), meridiem)}:${minute}`)
    .replace(/(\d{1,2})\s*(am|pm|a\.m\.|p\.m\.)/gi, (_m, hour: string, meridiem: string) => `${shift(Number(hour), meridiem)}:00`)
    .replace(/十([一二])?(?=\s*(?:点|:|：))/g, (_m, ones: string | undefined) => `1${ones ? CN_HOUR[ones] : "0"}`)
    .replace(/[一两二三四五六七八九](?=\s*(?:点|:|：))/g, (d) => CN_HOUR[d])
    .replace(/(\d{1,2})\s*点\s*半/g, "$1:30")
    .replace(/：/g, ":")
    .replace(/点/g, ":")
    .replace(/分/g, "")
    // “下午3点”“8 点”没有分钟数：补上
    .replace(/:$/, ":00")
    .replace(/\s+/g, "");
  let add = 0;
  if (/(中午|下午|晚上|傍晚|晚间|夜间|今晚)/.test(s)) add = 12;
  s = s.replace(/(凌晨|清早|早上|早晨|上午|中午|下午|晚上|傍晚|晚间|夜间|今晚|睡前)/g, "");

  // 去掉可能带上的秒
  const m = s.match(/^(\d{1,2})(?::(\d{1,2}))?(?::\d{1,2})?$/);
  if (!m) return null;
  let h = Number(m[1]);
  const mm = m[2] ? Number(m[2]) : 0;
  if (add === 12 && h < 12) h += 12;
  if (h > 23 || mm > 59) return null;
  return `${pad(h)}:${pad(mm)}`;
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** “三”“十五”“二十”“三十五”：日子里的中文数字，认不出返回 null */
function readCnNumber(word: string): number | null {
  if (/^\d+$/.test(word)) return Number(word);
  if (!/^[零〇一二两三四五六七八九十]+$/.test(word)) return null;
  // 没有“十”的就是个位数：“三”是 3，不是 30
  if (!word.includes("十")) return CN_DIGIT[word] ?? null;
  const [tens, ones] = word.split("十");
  if (tens === "") return 10 + (CN_DIGIT[ones] ?? 0);
  const t = CN_DIGIT[tens];
  return t === undefined ? null : ones ? t * 10 + (CN_DIGIT[ones] ?? 0) : t * 10;
}

function addMonths(date: string, n: number): string {
  const d = parseDateKey(date);
  const day = d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  // 落在没有这一天的月份（1 月 31 日的一个月后）时，取那个月的最后一天
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  return toDateKey(d);
}

/**
 * 一句话里表示某一天的说法："明天""后天""三天后""10 天后""两周后""一个月后""下周三""周三""12月8日""2026-12-08"。
 * “三天后”排在最前面：它和“后天”有重叠的字。
 */
export const DATE_WORD_RE = new RegExp(
  [
    String.raw`(?:\d{1,3}|[零〇一二两三四五六七八九十]{1,4})\s*(?:个)?\s*(?:天|日|周|星期|礼拜|月)(?:以)?后`,
    String.raw`下{1,2}(?:周|星期|礼拜)[一二三四五六日天]`,
    "今天|今晚|今早|今晨|明天|明早|明晚|明晨|后天|大后天|昨天|前天|大前天|(?:周|星期|礼拜)[一二三四五六日天]",
    String.raw`\d{1,2}\s*月\s*\d{1,2}\s*[日号]?`,
    String.raw`\d{4}-\d{1,2}-\d{1,2}`,
  ].join("|"),
);

/** 一句话里提到的日子；没提返回 null。相对说法以 base 那天为准 */
export function mentionedDay(text: string, base: string): string | null {
  const m = text.match(DATE_WORD_RE);
  return m ? normalizeDateInput(m[0], base) : null;
}

/**
 * 把模型或用户给出的日期统一成 YYYY-MM-DD。
 * 支持 "今天/明天/后天/昨天"、"三天后/10 天后/两周后/一个月后"、"下周三"、"周X"、"12月8日"、"12/8"，以及 today/tomorrow。
 * 认不出来时返回 fallback。
 */
export function normalizeDateInput(v: unknown, fallback: string): string {
  const valid = (y: number, mo: number, d: number): string | null => {
    const dt = new Date(y, mo - 1, d);
    if (Number.isNaN(dt.getTime()) || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    return toDateKey(dt);
  };

  if (typeof v === "string" && /^\d{4}-\d{1,2}-\d{1,2}$/.test(v.trim())) {
    const [y, mo, d] = v.trim().split("-").map(Number);
    return valid(y, mo, d) ?? fallback;
  }
  if (typeof v !== "string") return fallback;

  const s = v.trim();
  const base = parseDateKey(fallback);
  if (/今天|今早|今晨|今晚|today/i.test(s)) return fallback;
  if (/明天|明早|明晚|明晨|次日|tomorrow/i.test(s)) return addDays(fallback, 1);
  if (/大后天/.test(s)) return addDays(fallback, 3);
  if (/后天/.test(s)) return addDays(fallback, 2);
  if (/大前天/.test(s)) return addDays(fallback, -3);
  if (/昨天|yesterday/i.test(s)) return addDays(fallback, -1);

  // “三天后”“两周后”“一个月后”
  const later = s.match(/^(\d{1,3}|[零〇一二两三四五六七八九十]{1,4})\s*(?:个)?\s*(天|日|周|星期|礼拜|月)(?:以)?后$/);
  if (later) {
    const n = readCnNumber(later[1]);
    if (n !== null && n > 0) {
      if (later[2] === "月") return addMonths(fallback, Math.min(n, 60));
      if (later[2] === "天" || later[2] === "日") return addDays(fallback, Math.min(n, 3650));
      return addDays(fallback, Math.min(n, 520) * 7);
    }
  }

  const wk = s.match(/(下下|下)?(?:周|星期|礼拜)([一二三四五六日天])/);
  if (wk) {
    const target = WEEKDAY_INDEX[wk[2]];
    if (target !== undefined) {
      let delta = (target - base.getDay() + 7) % 7;
      if (delta === 0) delta = 7;
      // “下周三”：这一周还没过完时，最近的一个周三是本周的，要再往后推一周
      const leftInWeek = 7 - ((base.getDay() + 6) % 7);
      const extraWeeks = wk[1] === "下下" ? 2 : wk[1] === "下" && delta < leftInWeek ? 1 : 0;
      return addDays(fallback, delta + extraWeeks * 7);
    }
  }

  const md = s.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?/) ?? s.match(/^(\d{1,2})[/-](\d{1,2})$/);
  if (md) {
    const mo = Number(md[1]);
    const d = Number(md[2]);
    let key = valid(base.getFullYear(), mo, d);
    // 已经过去很久的日期视为明年
    if (key && diffDays(key, fallback) > 180) key = valid(base.getFullYear() + 1, mo, d);
    if (key) return key;
  }
  return fallback;
}
