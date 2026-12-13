// 演示模式的本地排程引擎：没有 AI Key 时，靠词法规则把几句口语排成时间块。
// 它只认常见说法，能力有限，但足以把"输入几句话、得到计划、设置提醒"的流程完整跑通。
import type { Category, PlanBlock, PlanDraft, PlanTodo, Profile } from "../../shared/schemas";
import { categoryLabel } from "../../shared/schemas";
import { DATE_WORD_RE, addDays, fmtMinutes, fromMinutes, mentionedDay, normalizeTimeInput, toDateKey, toMinutes } from "../../shared/dates";
import { readNumber } from "../agent/parse";
import { hasHealthData } from "../../shared/health";
import { HISTORY_DAYS, SLOT_LABELS, focusTitle, normTitle, slotOf, type Slot } from "../insight";
import { firstFit, freeSlots, resolveDayBlocks, windowFrom, type BlockSpec, type Range } from "../scheduling";
import type { PlanContext } from "./types";

const PERIOD = "凌晨|清早|早上|早晨|上午|中午|下午|傍晚|晚上|夜间|睡前|今晚";

/** "午休后""下班后"这类词既切开两件事，又暗示了后一件的大致时段 */
const AFTER_PERIOD: Record<string, string> = { 午休: "中午", 午饭: "中午", 下班: "傍晚", 放学: "下午", 下课: "下午", 晚饭: "晚上", 起床: "清早" };

function afterPeriod(word: string): string {
  if (word.endsWith("前")) return word.startsWith("上班") ? "清早" : "下午";
  return AFTER_PERIOD[word.replace(/(?:之)?[后过前]$/, "")] ?? "下午";
}

const TOKEN_RE = new RegExp(
  [
    // 钟点：可选时段词 + 数字（阿拉伯或汉字）+（:分 或 点[半|分]）
    `(?:(?<period>${PERIOD})\\s*)?(?<hour>\\d{1,2}|[两一二三四五六七八九十]{1,3})(?::(?<colonMin>\\d{1,2})|\\s*点\\s*(?<dotTail>半|(?<dotMin>\\d{1,2})\\s*分?)?)`,
    // "午休后""上班前"：切分的依据，同时给出大致时段
    `(?<afterWord>(?:午休|午饭|下班|放学|下课|晚饭|上班|起床)(?:之)?[后过前])`,
    // "之后""然后"：只表示先后，时段沿用前面提到的
    `(?<thenWord>之后|然后|接着|随后|而后|最后)`,
    // 单独出现的时段词
    `(?<lonePeriod>${PERIOD})`,
    // 数字 + 单位：时长、距离或数量
    `(?<amount>\\d+(?:\\.\\d+)?)\\s*(?<unit>个小时|小时|公里|千米|分钟|刻钟|km|个|页|组|次|集|章|节|课|道|套|遍|轮|局|场|条|篇)`,
  ].join("|"),
  "gi",
);

const CN_DIGIT: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 钟点里的小时数："9"、"七"、"十"、"十一"、"二十" */
function cnHour(word: string): number {
  if (/^\d+$/.test(word)) return Number(word);
  if (word[0] === "十") return 10 + (CN_DIGIT[word[1]] ?? 0);
  if (word.includes("十")) return (CN_DIGIT[word[0]] ?? 1) * 10 + (CN_DIGIT[word[2]] ?? 0);
  return CN_DIGIT[word[0]] ?? 0;
}

const KEYWORDS: Array<[Category, string]> = [
  [
    "exercise",
    "跑步 慢跑 健走 散步 健身 撸铁 力量 游泳 瑜伽 骑行 骑车 羽毛球 乒乓球 篮球 足球 网球 拉伸 冥想 跳绳 爬山 登山 徒步 核心 卧推 深蹲 引体 平板支撑 有氧 无氧 训练 运动 减脂 增肌 晨练 夜跑 快走 划船机 跳操 拉练 跑步机 动感单车 普拉提 太极 滑雪 攀岩 跳舞",
  ],
  [
    "study",
    "学习 英语 单词 听力 口语 阅读 看书 读书 复习 预习 刷题 考试 考证 编程 代码 算法 笔记 背诵 网课 教程 论文 数学 日语 法语 钢琴 吉他 练字 自习 课程 讲座 作业 写作 驾照 科目 练车 公开课 背书 练习册 上课 考研 考公 考编 备考 四级 六级 雅思 托福",
  ],
  [
    "work",
    "周报 日报 周会 月报 汇报 开会 会议 面试 文档 需求 项目 上线 发版 加班 客户 邮件 评审 述职 报告 方案 设计 合同 报价 答辩 值班 出差 排班 站会 沟通 对接 排期 招聘 简历 电话会 复盘 交接 值守 调研 标书 报销 审批 工单 运维 部署 联调",
  ],
];

const DEFAULT_TITLE: Record<Category, string> = { study: "学习时间", work: "工作事项", exercise: "运动", other: "待办事项" };
const DEFAULT_MINUTES: Record<Category, number> = { study: 60, work: 90, exercise: 45, other: 30 };
const PACE_MIN_PER_KM: Record<Profile["fitnessLevel"], number> = { beginner: 7.5, intermediate: 6.5, advanced: 5.5 };

/** 各时段默认覆盖的分钟区间，之后会和作息窗口求交 */
const PERIOD_RANGE: Record<string, [number, number]> = {
  凌晨: [0, 6 * 60],
  清早: [7 * 60, 9 * 60],
  早上: [8 * 60, 10 * 60],
  早晨: [8 * 60, 10 * 60],
  上午: [9 * 60, 12 * 60],
  中午: [12 * 60, 14 * 60],
  下午: [14 * 60, 18 * 60],
  傍晚: [17 * 60 + 30, 19 * 60 + 30],
  晚上: [19 * 60, 22 * 60],
  夜间: [19 * 60, 23 * 60],
  今晚: [19 * 60, 22 * 60],
  睡前: [21 * 60, 23 * 60],
};

interface Token {
  kind: "time" | "period" | "duration" | "distance" | "count";
  index: number;
  end: number;
  hour?: number;
  minute?: number;
  period?: string;
  /** 只是先后顺序的切分词（"之后""然后"），本身没有时段 */
  soft?: boolean;
  value?: number;
  unit?: string;
}

interface Segment {
  raw: string;
  startMin?: number;
  endMin?: number;
  period?: string;
  durationMin?: number;
  distanceKm?: number;
  /** 不早于这个时间开始（"看书，之后散步"里的散步） */
  notBefore?: number;
}

function normalizeNumbers(text: string): string {
  const unitLookahead = "小时|公里|千米|分钟|刻钟|km|页|组|次|集|章|节|课|道|套|遍|轮|局|场|条|篇";
  const amount = "[零一二两三四五六七八九十百千万]+";
  return text
    .replace(new RegExp(`(\\d+|${amount})\\s*个半\\s*小时`, "g"), (raw, n) => {
      const hours = readNumber(n);
      return hours === null ? raw : `${hours + 0.5}小时`;
    })
    .replace(new RegExp(`(${amount}|半)\\s*个?\\s*(?=${unitLookahead})`, "gi"), (raw, n) =>
      n === "半" ? "0.5" : String(readNumber(n) ?? raw));
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  for (const m of text.matchAll(TOKEN_RE)) {
    const g = m.groups ?? {};
    const base = { index: m.index ?? 0, end: (m.index ?? 0) + m[0].length };
    if (g.hour !== undefined) {
      const minute = g.colonMin !== undefined ? Number(g.colonMin) : g.dotTail === "半" ? 30 : g.dotMin !== undefined ? Number(g.dotMin) : 0;
      tokens.push({ kind: "time", ...base, hour: cnHour(g.hour), minute, period: g.period });
    } else if (g.lonePeriod) {
      tokens.push({ kind: "period", ...base, period: g.lonePeriod });
    } else if (g.afterWord || g.thenWord) {
      tokens.push({ kind: "period", ...base, period: g.afterWord ? afterPeriod(g.afterWord) : undefined, soft: true });
    } else {
      const unit = g.unit.toLowerCase();
      const kind = unit === "公里" || unit === "千米" || unit === "km" ? "distance" : unit === "刻钟" || unit === "个小时" || unit === "小时" || unit === "分钟" ? "duration" : "count";
      // "一刻钟"是 15 分钟
      tokens.push({ kind, ...base, value: unit === "刻钟" ? Number(g.amount) * 15 : Number(g.amount), unit });
    }
  }
  return tokens;
}

/** 把钟点换算成一天里的分钟数，顺带处理"3 点开会"一般指下午这种情况 */
function clockMinutes(hour: number, minute: number, period: string | undefined, planningToday: boolean, nowMin: number): number {
  const normalized = normalizeTimeInput(`${period ?? ""}${hour}:${String(minute).padStart(2, "0")}`) ?? "00:00";
  let total = toMinutes(normalized);
  if (!period && hour < 8 && (hour < 6 || (planningToday && total <= nowMin))) total += 12 * 60;
  return total;
}

/**
 * 按时间词把一句话切成若干件事：每个时间词开启新的一段，
 * "到 9 点" 这种前面带"到/至"的时间词则是上一段的结束时间。
 * 时间词本身会从片段里抹掉，这样标题里不会残留"到 9 点"这类字样。
 */
function splitSegments(text: string, tokens: Token[], planningToday: boolean, nowMin: number): Segment[] {
  const chars = text.split("");
  const erase = (from: number, to: number) => {
    for (let i = Math.max(0, from); i < to; i += 1) chars[i] = " ";
  };

  type Draft = Omit<Segment, "raw"> & { from: number; to: number };
  const drafts: Draft[] = [];
  let current: Omit<Segment, "raw"> = {};
  let textStart = 0;
  let prevEnd = 0;
  // 最近一次提到的时段，"之后""然后"开头的事沿用它的时段
  let lastPeriod: string | undefined;

  for (const t of tokens) {
    if (t.kind === "time" || t.kind === "period") {
      erase(t.index, t.end);
      const link = text.slice(prevEnd, t.index).match(/(到|至|~|～|-|—|–)\s*$/);
      const connector = link?.[1];
      if (t.kind === "time" && current.startMin !== undefined && connector) {
        // 起连接作用的"到/至"也抹掉；它和时间之间可能隔着空格，所以按实际位置抹
        erase(prevEnd + link!.index!, t.index);
        const from = current.startMin;
        let endMin = clockMinutes(t.hour!, t.minute!, t.period, planningToday, nowMin);
        // "晚上 8 点到 9 点"：结束时间没带时段词且早于开始，说明是同一晚
        if (endMin <= from && t.hour! < 12) endMin += 12 * 60;
        current.endMin = endMin;
      } else {
        const prev = current;
        drafts.push({ ...current, from: textStart, to: t.index });
        current = {};
        textStart = t.end;
        if (t.kind === "time") {
          current.startMin = clockMinutes(t.hour!, t.minute!, t.period, planningToday, nowMin);
          if (t.period) current.period = t.period;
        } else {
          current.period = t.period ?? lastPeriod;
        }
        if (current.period) lastPeriod = current.period;
        // "之后""然后"开头的事，要排在前面那件之后
        if (t.soft && !t.period) current.notBefore = prev?.endMin ?? prev?.startMin;
      }
    } else if (t.kind === "duration") {
      current.durationMin = (current.durationMin ?? 0) + (t.unit === "刻钟" || t.unit === "分钟" ? t.value! : Math.round(t.value! * 60));
    } else if (t.kind === "distance") {
      current.distanceKm = (current.distanceKm ?? 0) + t.value!;
    }
    prevEnd = t.end;
  }
  drafts.push({ ...current, from: textStart, to: text.length });

  const masked = chars.join("");
  return drafts.map((d) => ({ raw: masked.slice(d.from, d.to), startMin: d.startMin, endMin: d.endMin, period: d.period, durationMin: d.durationMin, distanceKm: d.distanceKm, notBefore: d.notBefore }));
}

/** 后半句只是对前一件事的叮嘱时，并回前一件，不另算一件事 */
const CONTINUATION_RE = /^(?:别忘了|别忘|记得|记得带|带上|要带|随身带|拿着|顺便|顺路|路上|到时候)/;

/** 这半句去掉时长、距离和数量之后还剩不剩内容：只剩“要”“大约”的，是在给上一件事补充时长 */
function residueOf(raw: string): string {
  return stripFillers(
    raw
      .replace(/\d+(?:\.\d+)?\s*(?:公里|千米|[kK][mM]|个小时|小时|分钟|刻钟|页|组|次|集|章|节|课|道|套|遍|轮|局|场|条|篇|个)/g, " ")
      .replace(/[，。,.；;！!？?、:：]/g, " "),
  ).trim();
}

/**
 * 逗号、顿号、分号隔开的几句各算一件事：“晨间快走，背英语单词”是两件，才好逐件对照用户过去的记录。
 * 只补充了时长、距离或钟点的半句（“写周报，两个小时”“开会，下午 3 点”）并回上一件事；
 * 后半句没再说时段的，沿用前半句的时段。
 */
function splitClauses(body: string, planningToday: boolean, nowMin: number): Segment[] {
  const out: Segment[] = [];
  let lastPeriod: string | undefined;
  for (const clause of body.split(/[，；;、]/)) {
    for (const part of splitSegments(clause, tokenize(clause), planningToday, nowMin)) {
      if (part.period) lastPeriod = part.period;
      else if (lastPeriod) part.period = lastPeriod;
      // 时间词前面那一截是空的，没有任何信息
      if (!part.raw.trim() && part.startMin === undefined && !part.durationMin && !part.distanceKm) continue;
      const prev = out[out.length - 1];
      const bare = residueOf(part.raw).length < 2;
      // “写周报，两个小时”：只补充了时长或距离；“去取快递，记得带身份证”：只是对前一件事的叮嘱
      const addsDetail = part.startMin === undefined && (bare ? Boolean(part.durationMin || part.distanceKm) : CONTINUATION_RE.test(part.raw.trim()));
      if (prev && addsDetail) {
        prev.durationMin = (prev.durationMin ?? 0) + (part.durationMin ?? 0);
        prev.distanceKm = (prev.distanceKm ?? 0) + (part.distanceKm ?? 0);
        prev.raw = bare ? prev.raw : `${prev.raw} ${part.raw}`;
        continue;
      }
      // “开会，下午 3 点”：钟点属于上一件事
      if (prev && bare && part.startMin !== undefined && prev.startMin === undefined) {
        prev.startMin = part.startMin;
        prev.endMin = part.endMin;
        prev.period = part.period ?? prev.period;
        continue;
      }
      out.push(part);
    }
  }
  return out;
}

export function classify(text: string): Category {
  let best: Category = "other";
  let bestScore = 0;
  const lower = text.toLowerCase();
  for (const [category, words] of KEYWORDS) {
    const score = words.split(" ").reduce((n, w) => n + (lower.includes(w) ? 1 : 0), 0);
    if (score > bestScore) {
      best = category;
      bestScore = score;
    }
  }
  return best;
}

const LEADING_FILLERS =
  /^(?:我想|我打算|我准备|我需要|我得|我要|我会|我想要|提醒我|帮我记得|记得|加个待办|新建待办|添加待办|记个待办|记一个待办|记(?:[0-9]+|[一二两三四五六七八九十]+)个待办|待办[:：]?|帮我安排|安排(?:一下|好)?|规划(?:一下)?|排一?下|排个时间|排时间|想|打算|准备|想要|需要|帮我|给我|然后|接着|还有|另外|顺便|还得|还要|也要|先|把|也)/;

/** 反复去掉开头的口头填充词，直到开头不再是填充词 */
function stripFillers(text: string): string {
  let s = text;
  for (let i = 0; i < 5; i += 1) {
    const next = s.trimStart().replace(LEADING_FILLERS, "");
    if (next === s.trimStart()) break;
    s = next;
  }
  return s;
}

/** 去掉时长、距离表达和口头填充词，留下能当标题用的短语 */
export function cleanTitle(raw: string): string {
  let s = raw
    .replace(/\d+(?:\.\d+)?\s*(?:公里|千米|km)\s*/gi, "")
    .replace(/\d+(?:\.\d+)?\s*(?:个小时|小时|分钟|刻钟)\s*/g, "")
    .replace(/[，。,.；;！!？?、:：]/g, " ");
  s = stripFillers(s);
  return s
    .replace(/[的了吗呢啊吧]+$/g, "")
    .replace(/(?:一下午|一上午|一整天|一下|一会儿|一会|一段时间)$/g, "")
    .replace(/\s+/g, " ")
    .replace(/(?<=[\u4e00-\u9fa5])\s+(?=[\u4e00-\u9fa5])/g, "")
    .trim();
}

function intersect(range: Range, profile: Profile): Range {
  const { wake, sleep } = windowFrom(profile);
  const r = { start: Math.max(range.start, wake), end: Math.min(range.end, sleep) };
  return r.end - r.start >= 15 ? r : { start: wake, end: sleep };
}

/** 严格的交集：不重叠或者太短就返回 null。intersect 遇到太短的范围会退回全天，挑“做得成的时段”时不要那种兜底 */
function strictIntersect(a: Range, b: Range): Range | null {
  const r = { start: Math.max(a.start, b.start), end: Math.min(a.end, b.end) };
  return r.end - r.start >= 15 ? r : null;
}

function periodWindow(word: string | undefined, profile: Profile): Range {
  const { wake, sleep } = windowFrom(profile);
  const [s, e] = word && PERIOD_RANGE[word] ? PERIOD_RANGE[word] : [wake, sleep];
  return intersect({ start: s, end: e }, profile);
}

/** 每一类事可以放的几个时段，按优先顺序 */
function categoryWindows(category: Category, profile: Profile): Range[] {
  const { wake, sleep } = windowFrom(profile);
  const ws = toMinutes(profile.workStart);
  const we = toMinutes(profile.workEnd);
  const candidates: Record<Category, Array<[number, number]>> = {
    work: [[ws, we]],
    study: [[Math.max(19 * 60, we + 30), sleep - 45], [12 * 60 + 30, 14 * 60], [wake, ws - 30]],
    exercise: [[17 * 60 + 30, 20 * 60], [wake + 20, ws - 40], [we + 20, sleep - 120]],
    other: [[wake, sleep]],
  };
  const viable = candidates[category].map(([s, e]) => intersect({ start: s, end: e }, profile)).filter((r) => r.end - r.start >= 30);
  return viable.length ? viable : [{ start: wake, end: sleep }];
}

export function categoryWindow(category: Category, profile: Profile): Range {
  return categoryWindows(category, profile)[0];
}

/** 上午、下午、晚上各自覆盖的分钟区间，之后会和作息窗口求交 */
const SLOT_RANGE: Record<Slot, [number, number]> = { morning: [7 * 60, 12 * 60], afternoon: [12 * 60, 18 * 60], evening: [18 * 60, 23 * 60] };

function segmentDuration(seg: Segment, category: Category, profile: Profile): number {
  if (seg.durationMin) return Math.min(240, Math.max(10, seg.durationMin));
  if (seg.distanceKm && category === "exercise") {
    return Math.min(180, Math.max(20, Math.round(seg.distanceKm * PACE_MIN_PER_KM[profile.fitnessLevel] + 5)));
  }
  if (category === "exercise") return Math.max(15, profile.targets.workoutMinutesPerDay || DEFAULT_MINUTES.exercise);
  return DEFAULT_MINUTES[category];
}

function dayPartOf(minutes: number): string {
  if (minutes < 9 * 60) return "早上";
  if (minutes < 12 * 60) return "上午";
  if (minutes < 14 * 60) return "中午";
  if (minutes < 17 * 60 + 30) return "下午";
  if (minutes < 19 * 60 + 30) return "傍晚";
  return "晚上";
}

const clampDuration = (min: number) => Math.min(240, Math.max(15, min));

export interface DemoPlanOutcome {
  draft: PlanDraft;
  /** 认出来了但当天放不下的事 */
  droppedTitles: string[];
}

/**
 * 用户是不是明确要“替我把时间安排好”。是的话，没说时间的事也替它定个时间；
 * 否则不替用户编时间，没说时间的事记成不限时间的待办。
 */
export function wantsArrangement(text: string): boolean {
  return /安排|排一?下|排进|排满|规划|排个|时间表|计划表|帮我排|怎么排|如何排|[做定列起]个?计划/.test(text);
}

/**
 * 按规则把一句话排开。返回草案，和这一天放不下、没能排进去的事。
 * 说了时间的排成时间块；没说时间、又没有明确要“帮我安排”的，记成不限时间的待办（todos）。
 */
export function buildDemoPlan(text: string, ctx: PlanContext): DemoPlanOutcome {
  const dateMatch = text.match(DATE_WORD_RE);
  // 日期说法一律按"今天"推算，和 generatePlan 认定的那天保持一致
  const date = dateMatch ? (mentionedDay(dateMatch[0], toDateKey(ctx.now)) ?? ctx.date) : ctx.date;
  const planningToday = date === toDateKey(ctx.now);
  const nowMin = ctx.now.getHours() * 60 + ctx.now.getMinutes();
  const autoTime = wantsArrangement(text);

  const body = normalizeNumbers(dateMatch ? text.replace(dateMatch[0], " ") : text);
  const segments = splitClauses(body, planningToday, nowMin);

  const { wake, sleep } = windowFrom(ctx.profile);
  const occupied: Range[] = ctx.existing.filter((e) => e.status !== "skipped").map((e) => ({ start: toMinutes(e.start), end: toMinutes(e.end) }));
  const busy: Range[] = [...occupied];
  const specs: BlockSpec[] = [];
  const droppedTitles: string[] = [];
  const seen = new Set<string>();

  const push = (title: string, category: Category, range: Range, distanceKm?: number, fixed = false) => {
    const key = `${category}:${title}`;
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({
      ...range,
      category,
      title,
      note: category === "exercise" && distanceKm ? `${distanceKm} 公里，跑前动态热身 5 分钟` : "",
      remindBeforeMin: category === "exercise" ? 15 : 10,
      fixed,
    });
    busy.push(range);
  };

  /** 被迫压缩了时长的安排，要在说明里向用户交代 */
  const squeezed: string[] = [];
  /** 因为这类事最近总完不成，主动缩短了时长的安排 */
  const shortened: Array<{ title: string; category: Category }> = [];

  const patterns = ctx.patterns;
  /** 这件事以前常在什么时候做：先找同一件事，再找同一类事 */
  const usualStartFor = (title: string, category: Category): string | null => {
    const key = normTitle(title);
    const habit = key.length >= 2 ? patterns.habits.find((h) => h.title === key) : undefined;
    if (habit?.usualStart) return habit.usualStart;
    return category === "other" ? null : (patterns.usualStartByCategory[category] ?? null);
  };
  /** 这类事总完不成，而某个时段明显做得更好：就把事放到那个时段 */
  const bestSlotFor = (category: Category): Slot | null => {
    if (!patterns.weak.includes(category)) return null;
    const rated = patterns.bySlot.filter((s) => s.total >= 3 && s.rate !== null).sort((a, b) => a.rate! - b.rate!);
    const worst = rated[0];
    const best = rated[rated.length - 1];
    return best && worst && best.rate! - worst.rate! >= 0.25 ? best.slot : null;
  };

  /** 依次尝试各个窗口：先按原时长放，放不下就压缩到窗口里最长的空闲段 */
  const tryPlace = (title: string, category: Category, duration: number, windows: Range[], distanceKm?: number): boolean => {
    for (const w of windows) {
      const slots = freeSlots(busy, w);
      const exact = firstFit(slots, duration);
      if (exact) {
        push(title, category, exact, distanceKm);
        return true;
      }
      const longest = slots.reduce<Range | null>((a, s) => (a && a.end - a.start >= s.end - s.start ? a : s), null);
      if (longest && longest.end - longest.start >= 20) {
        push(title, category, longest, distanceKm);
        squeezed.push(`「${title}」只能排 ${fmtMinutes(longest.end - longest.start)}，原本要 ${fmtMinutes(duration)}`);
        return true;
      }
    }
    return false;
  };

  const items = segments
    .map((seg) => {
      const content = seg.raw.trim();
      // 说了一段距离却没认出类别的，多半是去运动："散步三公里"
      const category: Category = classify(content) !== "other" ? classify(content) : seg.distanceKm ? "exercise" : "other";
      const cleaned = cleanTitle(seg.raw);
      // 清完只剩一个字的标题没有信息量，比如"眯一会"只剩"眯"，改用类别名；
      // 整段只剩"提醒我""我想"这类口头引导的（"提醒我明天下午 3 点取快递"里时间词前面的那一截），不是一件事，丢掉
      const meaningful = stripFillers(content.replace(/[，。,.；;！!？?、:：]/g, " ")).trim().length >= 2;
      const title = cleaned.length >= 2 ? cleaned : meaningful ? DEFAULT_TITLE[category] : "";
      const full = seg.startMin !== undefined && seg.endMin !== undefined && seg.endMin > seg.startMin ? seg.endMin - seg.startMin : segmentDuration(seg, category, ctx.profile);
      // 这类事最近总完不成、又没说做多久：先排 30 分钟的版本，开了头再说
      const shorten = !seg.durationMin && !seg.distanceKm && seg.startMin === undefined && patterns.weak.includes(category) && category !== "other" && full > 30;
      if (shorten) shortened.push({ title, category });
      const duration = clampDuration(shorten ? 30 : full);
      return { seg, category, title, duration };
    })
    .filter((item) => item.title);

  /** 依据历史做的安排，拼进说明里，让用户知道为什么这样放 */
  const habitPlaced: string[] = [];
  const slotPlaced: string[] = [];
  /** 没说时间的事：不限时间的待办 */
  const todos: PlanTodo[] = [];

  // 先放写明了具体时间的事，再用剩下的空闲安排只说了时段、或没说时间的事
  for (const item of items) {
    const start = item.seg.startMin;
    if (start === undefined) continue;
    push(item.title, item.category, { start, end: start + item.duration }, item.seg.distanceKm, true);
  }
  for (const item of items) {
    if (item.seg.startMin !== undefined) continue;
    // 既没有钟点、也没有时段和先后关系：用户没说时间。不替他定时间，记成不限时间的待办
    if (!autoTime && !item.seg.period && item.seg.notBefore === undefined) {
      if (!todos.some((t) => t.title === item.title && t.category === item.category)) todos.push({ title: item.title, category: item.category, note: "" });
      continue;
    }
    let windows: Range[];
    let preferred: "usual" | "slot" | null = null;
    if (item.seg.period) {
      windows = [periodWindow(item.seg.period, ctx.profile)];
    } else {
      // 没说时间的：先看这件事（或这类事）平时什么时候做、哪个时段做得成，再退到按类别定的默认时段
      const usual = usualStartFor(item.title, item.category);
      const slot = bestSlotFor(item.category);
      // 平时做它的时间恰好就在做得成的时段里，照旧放回那个时间；否则总完不成的事优先换时段
      const preferSlot = slot !== null && (usual === null || slotOf(usual) !== slot);
      const usualWindows: Range[] = usual
        ? [{ start: toMinutes(usual), end: Math.min(toMinutes(usual) + item.duration, sleep) }, intersect({ start: toMinutes(usual) - 45, end: toMinutes(usual) + 180 }, ctx.profile)]
        : [];
      // 换到的时段从起床半小时后算起，不让事情贴着起床时间；先放这类事惯常的时段和它的重叠部分，都不行再放宽到整个时段
      const slotWindows: Range[] = slot
        ? [
            ...categoryWindows(item.category, ctx.profile)
              .map((w) => strictIntersect(w, { start: Math.max(SLOT_RANGE[slot][0], wake + 30), end: SLOT_RANGE[slot][1] }))
              .filter((w): w is Range => w !== null),
            intersect({ start: Math.max(SLOT_RANGE[slot][0], wake + 30), end: SLOT_RANGE[slot][1] }, ctx.profile),
          ]
        : [];
      windows = [...(preferSlot ? [] : usualWindows), ...slotWindows, ...(preferSlot ? usualWindows : []), categoryWindow(item.category, ctx.profile)];
      if (preferSlot) preferred = "slot";
      else if (usual) preferred = "usual";
    }
    // 这类事放在某个时段，用户以前基本都去掉了（比如晚上给过 4 次学习建议，只留下 1 次）：先去别的时段找，实在不行再回来
    const lowSlots = new Set((ctx.taste?.lowCombos ?? []).filter((c) => c.category === item.category).map((c) => c.slot));
    if (lowSlots.size) {
      const isLow = (w: Range) => lowSlots.has(slotOf(fromMinutes(w.start)));
      // 这类事默认的其它时段也拿来试：光把原来的窗口挪到后面，可能剩下的还是同一个时段
      windows = [...windows.filter((w) => !isLow(w)), ...categoryWindows(item.category, ctx.profile).filter((w) => !isLow(w)), ...windows.filter(isLow)];
    }
    // "之后"开头的事从前面那件结束之后开始找位置
    windows = windows.map((w) => (item.seg.notBefore === undefined ? w : { start: Math.max(w.start, item.seg.notBefore), end: w.end }));
    // 排今天时，已经过去的时间不用再找
    if (planningToday) windows = windows.map((w) => ({ start: Math.max(w.start, nowMin), end: w.end }));
    windows = windows.filter((w) => w.end - w.start >= 15);
    const before = specs.length;
    const anytime: Range[] = [{ start: wake, end: sleep }];
    const ok = tryPlace(item.title, item.category, item.duration, windows, item.seg.distanceKm) || tryPlace(item.title, item.category, item.duration, anytime, item.seg.distanceKm);
    if (!ok) {
      droppedTitles.push(item.title);
      continue;
    }
    const block = specs.length > before ? specs[specs.length - 1] : undefined;
    const usual = usualStartFor(item.title, item.category);
    const slot = bestSlotFor(item.category);
    const inSlot = (w: Range) => block !== undefined && block.start >= w.start && block.start < w.end;
    const usualAt = usual ? toMinutes(usual) : null;
    if (preferred === "usual" && block && block.start === usualAt) {
      habitPlaced.push(`「${item.title}」放在了你平时做它的 ${usual}`);
    } else if (preferred === "slot" && slot && inSlot({ start: Math.max(SLOT_RANGE[slot][0], wake + 30), end: SLOT_RANGE[slot][1] })) {
      const stat = patterns.bySlot.find((s) => s.slot === slot);
      slotPlaced.push(`「${item.title}」放在了${SLOT_LABELS[slot]}：你在这个时段的完成率最高${stat && stat.rate !== null ? `（${Math.round(stat.rate * 100)}%）` : ""}`);
    }
  }

  const { placed, dropped } = resolveDayBlocks(specs, { window: { wake, sleep }, occupied, nowMin: planningToday ? nowMin : undefined, gapMin: 10 });
  droppedTitles.push(...dropped.map((b) => b.title));
  // 最后没能排进去的事，前面"压缩了时长"的说明就不成立了，去掉
  const squeezedFinal = squeezed.filter((line) => !dropped.some((b) => line.startsWith(`「${b.title}」`)));
  const shortenedFinal = shortened.filter((s) => placed.some((b) => b.title === s.title));

  // 睡眠不足时把运动缩短，并在备注里说明
  const sleepHours = ctx.health.sleepHours;
  const shortOnSleep = sleepHours !== null && sleepHours < 6.5;
  const blocks: PlanBlock[] = placed.map((b) => {
    const block: PlanBlock = { start: fromMinutes(b.start), end: fromMinutes(b.end), category: b.category, title: b.title, note: b.note, remindBeforeMin: b.remindBeforeMin };
    if (shortOnSleep && b.category === "exercise") {
      const length = Math.max(15, Math.round((b.end - b.start) * 0.7));
      block.end = fromMinutes(Math.min(sleep, b.start + length));
      block.note = [b.note, "昨晚睡得少，今天用能轻松说话的强度"].filter(Boolean).join("；");
    }
    return block;
  });

  const titles = placed.map((b) => b.title);
  const pendingCount = ctx.existing.filter((e) => e.status === "pending").length;
  const placement = placed.map((b) => `「${b.title}」放在${dayPartOf(b.start)} ${fromMinutes(b.start)}`).join("，");
  const analysis = [
    titles.length || todos.length ? `你提到了 ${titles.length + todos.length} 件事：${[...titles, ...todos.map((t) => t.title)].join("、")}。` : "",
    placement ? `我的安排：${placement}。` : "",
    todos.length ? `「${todos.map((t) => t.title).join("」「")}」没有说时间，记成不限时间的待办：不设钟点、不提醒，做完打个勾，没做完会一直留到后面。` : "",
    pendingCount ? `已经避开你原来排好的 ${pendingCount} 项。` : "",
    [...habitPlaced, ...slotPlaced].join("；") + ([...habitPlaced, ...slotPlaced].length ? "。" : ""),
    squeezedFinal.length ? `这天剩下的时间不够，有几件事压缩了时长：${squeezedFinal.join("；")}。` : "",
    droppedTitles.length ? `「${[...new Set(droppedTitles)].join("」「")}」这天放不下了，建议挪到别的日子。` : "",
  ]
    .filter(Boolean)
    .join("");

  const focusBlock = placed.find((b) => b.category === "work") ?? placed[0];
  const dayFocus = focusBlock ? `先完成「${focusBlock.title}」` : "";

  const tips: string[] = [];
  const targets = ctx.profile.targets;
  const hasData = hasHealthData(ctx.health);
  if (sleepHours !== null && sleepHours < 7) {
    tips.push(`昨晚睡了 ${sleepHours.toFixed(1)} 小时，比目标少 ${(targets.sleepHours - sleepHours).toFixed(1)} 小时，中午可以补个 20 分钟午觉。`);
  } else if (sleepHours !== null && blocks.some((b) => b.category === "exercise")) {
    tips.push(`昨晚睡了 ${sleepHours.toFixed(1)} 小时，恢复得不错，今天的运动可以按计划进行。`);
  }
  if (ctx.health.steps !== null && ctx.health.steps < targets.stepsPerDay) {
    tips.push(`目前走了 ${ctx.health.steps} 步，离 ${targets.stepsPerDay} 步还差 ${targets.stepsPerDay - ctx.health.steps} 步，运动或通勤时多走一段就能补上。`);
  }
  // 下面几条来自用户自己的记录
  if (shortenedFinal.length) {
    // 缩短的事可能属于几个类别：按类别各说一句，百分比对得上
    const parts = [...new Set(shortenedFinal.map((s) => s.category))].map((category) => {
      const titles = shortenedFinal.filter((s) => s.category === category).map((s) => `「${s.title}」`);
      const rate = patterns.byCategory.find((c) => c.category === category)?.rate;
      return `${titles.join("")}这类${categoryLabel(category)}的事，过去 ${HISTORY_DAYS} 天你只完成了 ${Math.round((rate ?? 0) * 100)}%`;
    });
    tips.push(`${parts.join("；")}。这次先排 30 分钟，开了头就算赢。`);
  }
  if (placed.length > 1 && patterns.avgDone !== null && patterns.days >= 5 && placed.length > patterns.avgDone + 2) {
    tips.push(`你最近平均每天完成 ${patterns.avgDone} 项，这次排了 ${placed.length} 项，偏多。先保证最要紧的 ${Math.max(1, Math.floor(patterns.avgDone))} 件，其余可以挪到明天。`);
  }
  if (ctx.backlog.length) {
    // 同名的事拖了好几天时只提一次
    const stale = [...new Set(ctx.backlog.slice(-3).map((b) => b.title))].slice(0, 2);
    tips.push(`之前还有 ${ctx.backlog.length} 件没做完：${stale.map((title) => `「${title}」`).join("")}。要顺延到这天的话，跟我说一声。`);
  }
  const focus = ctx.lastReview?.date === addDays(date, -1) ? ctx.lastReview.tomorrowFocus.map(focusTitle).filter((f) => !/保持.*节奏/.test(f)) : [];
  if (focus.length && placed.length && !focus.some((f) => placed.some((b) => normTitle(b.title) === normTitle(f)))) {
    tips.push(`上次总结给这天定的重点是「${focus[0]}」，这次的安排里没有和它相关的事，留意一下。`);
  }
  const longest = placed.reduce((a, b) => Math.max(a, b.end - b.start), 0);
  if (longest > 90) tips.push(`最长的安排有 ${fmtMinutes(longest)}，每 45 分钟起身活动 5 分钟效率更高。`);
  if (!hasData) tips.push(`${date === toDateKey(ctx.now) ? "今天" : "这天"}还没有手表数据，同步小米运动健康后，我可以按身体状态再帮你调整。`);
  if (blocks.some((b) => b.category === "exercise")) tips.push("运动前后各补 300 毫升左右的水。");
  if (!tips.length) tips.push("完成一项就打个勾，晚上我会据此给你写每日总结。");

  const adjustments = shortOnSleep
    ? `昨晚只睡了 ${sleepHours!.toFixed(1)} 小时，运动已经缩短并调低强度，其余安排保持不变。`
    : hasData
      ? "和平时差不多，按你的每日目标正常安排。"
      : "这天还没有手表数据，先按你的日常目标安排；同步数据后可以重新生成。";

  return { draft: { date, analysis, dayFocus, blocks, todos, tips: tips.slice(0, 4), adjustments }, droppedTitles: [...new Set(droppedTitles)] };
}

/** 一件事都没认出来时给用户的说明 */
export function emptyPlanDraft(date: string): PlanDraft {
  return {
    date,
    analysis: "这句话里我没有认出具体要做的事。演示引擎按规则理解句子，可以试试“上午写周报，下午跑步 5 公里，晚上学英语”这种写法；填入 AI Key 后就能理解更随意的说法。",
    dayFocus: "",
    blocks: [],
    todos: [],
    tips: [],
    adjustments: "",
  };
}
