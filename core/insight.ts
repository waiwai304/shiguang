// 对话上下文：每次和助手说话之前，先把这台手机上的数据读一遍，整理成“用户此刻的情况”和“过往的规律”。
// 真实模型把它写进提示词，本机规则也用它来排程、写总结。两边看的是同一份事实，给同一个人的建议才对得上。
import { addDays, parseDateKey, toMinutes, toDateKey } from "../shared/dates";
import { hasHealthData, summarize } from "../shared/health";
import { habitProgress } from "../shared/habits";
import { loadHabitLog } from "./habit-log";
import { loadPlanTaste } from "./feedback";
import type { PlanTaste } from "./feedback";
import { toEvent } from "./events";
import { summarizeLedger } from "./ledger";
import { loadMemories, MEMORY_PROMPT } from "./memory";
import { loadSummary } from "./chat";
import { trendPoints } from "./stats";
import type { TrendLite } from "./ai/types";
import type { Store } from "./store";
import { CATEGORIES } from "../shared/schemas";
import type { Category, EventItem, HealthSummary, MemoryItem, Settings } from "../shared/schemas";

/** 规律统计回看多少天。太短看不出规律，太长的话很久以前的旧习惯也会算进来 */
export const HISTORY_DAYS = 28;

// ───────────── 规律 ─────────────

/** 一类事或一个时段的完成情况；一样本都没有时 rate 为 null */
export interface CompletionStat {
  total: number;
  done: number;
  rate: number | null;
}

export type Slot = "morning" | "afternoon" | "evening";
export const SLOT_LABELS: Record<Slot, string> = { morning: "上午", afternoon: "下午", evening: "晚上" };
export const SLOTS: Array<{ id: Slot; label: string }> = (Object.keys(SLOT_LABELS) as Slot[]).map((id) => ({ id, label: SLOT_LABELS[id] }));

/** 一件常做的事 */
export interface HabitItem {
  /** 去掉数字和单位后的名字，例如“晨间快走” */
  title: string;
  category: Category;
  count: number;
  rate: number | null;
  /** 最常开始的时间；开始时间很分散时为 null */
  usualStart: string | null;
  /** 通常做多久；没有钟点的待办不算 */
  durationMin: number | null;
  /**
   * 多在周几做（0 是周日）：[1, 3] 就是周一、周三，[] 是差不多天天做，null 是看不出规律。
   * 每日推荐照着它决定“今天该不该有这件事”
   */
  weekdays: number[] | null;
}

export interface Patterns {
  /** 统计到哪一天 */
  to: string;
  /** 其中有安排的天数 */
  days: number;
  completion: CompletionStat;
  byCategory: Array<{ category: Category } & CompletionStat>;
  bySlot: Array<{ slot: Slot } & CompletionStat>;
  /** 完成率不到六成、至少排过 3 次的类别 */
  weak: Category[];
  /** 完成率不低于八成、至少排过 3 次的类别 */
  strong: Category[];
  /** 平均每天排几项、完成几项；一天记录都没有时为 null */
  avgPlanned: number | null;
  avgDone: number | null;
  /** 出现过至少两次的事，按次数从多到少 */
  habits: HabitItem[];
  /** 每一类事最常开始的时间（至少 3 次才看得出来） */
  usualStartByCategory: Partial<Record<Category, string>>;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

function stat(done: number, total: number): CompletionStat {
  return { total, done, rate: total ? round2(done / total) : null };
}

/** 去掉数字、单位和冒号后面的细节，留下能用来认出“同一件事”的名字 */
export function normTitle(title: string): string {
  return title
    .split(/[：:－—]/)[0]
    .replace(/[\d.．]+/g, "")
    .replace(/\s*(?:公里|千米|分钟|小时|个|页|组|次|集|章|节|课|道|套|遍|轮|局|场|条|篇|米|[kK][mM])\s*/g, "")
    .replace(/[，。,.；;！!？?、（）()《》]/g, "")
    .replace(/\s+/g, "")
    .trim();
}

/** 上午、下午还是晚上：12 点前算上午，18 点后算晚上 */
export const slotOf = (start: string): Slot => {
  const minutes = toMinutes(start);
  return minutes < 12 * 60 ? "morning" : minutes < 18 * 60 ? "afternoon" : "evening";
};

/** 一组开始时间里最常出现的那个：至少出现两次，并且占到四成以上，否则当作没有规律 */
function dominantStart(starts: string[]): string | null {
  if (starts.length < 2) return null;
  const count = new Map<string, number>();
  for (const s of starts) count.set(s, (count.get(s) ?? 0) + 1);
  const [time, n] = [...count.entries()].sort((a, b) => b[1] - a[1] || toMinutes(a[0]) - toMinutes(b[0]))[0];
  return n >= 2 && n / starts.length >= 0.4 ? time : null;
}

/** 先按小时归堆，看最常落在哪一个钟点里，再取那个钟点里最常开始的时间 */
function dominantHourStart(starts: string[]): string | null {
  if (starts.length < 3) return null;
  const byHour = new Map<number, string[]>();
  for (const s of starts) {
    const hour = Math.floor(toMinutes(s) / 60);
    byHour.set(hour, [...(byHour.get(hour) ?? []), s]);
  }
  const [, times] = [...byHour.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0])[0];
  if (times.length < 3 || times.length / starts.length < 0.4) return null;
  return dominantStart(times) ?? [...times].sort((a, b) => toMinutes(a) - toMinutes(b))[0];
}

/** 一组时长里居中的那个，取整到 5 分钟 */
function typicalDuration(lengths: number[]): number | null {
  if (!lengths.length) return null;
  const sorted = [...lengths].sort((a, b) => a - b);
  const middle = sorted[Math.floor(sorted.length / 2)];
  return Math.max(15, Math.round(middle / 5) * 5);
}

/** 这件事多在周几做：只在一两天做的才算固定安排；零零散散落在好几天的看不出规律 */
function usualWeekdays(counts: number[]): number[] | null {
  const total = counts.reduce((n, c) => n + c, 0);
  if (total < 3) return null;
  // 差不多天天做的：哪一天都适用
  if (total >= 6 && counts.filter((n) => n > 0).length >= 5) return [];
  const days = counts.map((n, i) => (n >= 2 ? i : -1)).filter((i) => i >= 0);
  const covered = days.reduce((n, i) => n + counts[i], 0);
  return days.length >= 1 && days.length <= 4 && covered / total >= 0.6 ? days : null;
}

/**
 * 算规律时只用“已经见分晓”的事：截止日期之前的全部，加上截止那天已经过了结束时间的。
 * 今天还没到点的事没做完很正常，算进去会把完成率拉低。
 */
export function settledEvents(events: EventItem[], until: { date: string; nowMin?: number }): EventItem[] {
  // 不限时间的待办没有“到点”一说，没做完就一直顺延：只有做完了才算见分晓
  return events.filter(
    (e) =>
      e.status !== "skipped" &&
      (e.untimed ? e.status === "done" : e.date < until.date || (e.date === until.date && until.nowMin !== undefined && toMinutes(e.end) <= until.nowMin)),
  );
}

export function buildPatterns(events: EventItem[], until: { date: string; nowMin?: number }, days = HISTORY_DAYS): Patterns {
  const rows = settledEvents(events, until).filter((e) => e.date >= addDays(until.date, -(days - 1)));
  const done = (list: EventItem[]) => list.filter((e) => e.status === "done").length;
  const categories = CATEGORIES as readonly Category[];

  const byCategory = categories.map((category) => {
    const list = rows.filter((e) => e.category === category);
    return { category, ...stat(done(list), list.length) };
  });
  const bySlot = SLOTS.map(({ id }) => {
    // 不限时间的待办不在任何时段里
    const list = rows.filter((e) => !e.untimed && slotOf(e.start) === id);
    return { slot: id, ...stat(done(list), list.length) };
  });

  const habits = new Map<string, { title: string; category: Category; total: number; done: number; starts: string[]; lengths: number[]; weekdays: number[] }>();
  for (const e of rows) {
    const title = normTitle(e.title);
    if (title.length < 2) continue;
    const key = `${e.category}:${title}`;
    const slot = habits.get(key) ?? { title, category: e.category, total: 0, done: 0, starts: [], lengths: [], weekdays: [0, 0, 0, 0, 0, 0, 0] };
    slot.total += 1;
    if (e.status === "done") slot.done += 1;
    if (!e.untimed) {
      slot.starts.push(e.start);
      slot.lengths.push(toMinutes(e.end) - toMinutes(e.start));
    }
    slot.weekdays[parseDateKey(e.date).getDay()] += 1;
    habits.set(key, slot);
  }

  const usualStartByCategory: Partial<Record<Category, string>> = {};
  for (const category of categories) {
    const usual = dominantHourStart(
      rows.filter((e) => e.category === category && !e.untimed).map((e) => e.start),
    );
    if (usual) usualStartByCategory[category] = usual;
  }

  const daysWithEvents = new Set(rows.map((e) => e.date)).size;
  return {
    to: until.date,
    days: daysWithEvents,
    completion: stat(done(rows), rows.length),
    byCategory,
    bySlot,
    weak: byCategory.filter((c) => c.total >= 3 && c.rate !== null && c.rate < 0.6).map((c) => c.category),
    strong: byCategory.filter((c) => c.total >= 3 && c.rate !== null && c.rate >= 0.8).map((c) => c.category),
    avgPlanned: daysWithEvents ? round1(rows.length / daysWithEvents) : null,
    avgDone: daysWithEvents ? round1(done(rows) / daysWithEvents) : null,
    habits: [...habits.values()]
      .filter((h) => h.total >= 2)
      .sort((a, b) => b.total - a.total)
      .slice(0, 12)
      .map((h) => ({ title: h.title, category: h.category, count: h.total, rate: round2(h.done / h.total), usualStart: dominantStart(h.starts), durationMin: typicalDuration(h.lengths), weekdays: usualWeekdays(h.weekdays) })),
    usualStartByCategory,
  };
}

// ───────────── 此刻的情况 ─────────────

export interface Insight {
  now: Date;
  today: string;
  schedule: {
    events: Array<{ title: string; category: Category; start: string; end: string; status: string }>;
    done: number;
    total: number;
    percent: number;
    /** 正在进行的 */
    current: string | null;
    /** 接下来的一项 */
    next: { title: string; start: string } | null;
    /** 时间已经过了还没做的 */
    overdue: string[];
  };
  /** 之前的日子没做完的，由早到晚 */
  backlog: Array<{ date: string; title: string; category: Category }>;
  /** 明天起三天里已经排好的 */
  upcoming: Array<{ date: string; title: string; start: string }>;
  checkins: ReturnType<typeof habitProgress>[];
  health: {
    today: HealthSummary;
    week: {
      daysWithData: number;
      avgSteps: number | null;
      avgSleep: number | null;
      workoutMinutes: number;
      targetSteps: number;
      targetSleep: number;
      targetWorkoutMinutes: number;
      targetStudyMinutes: number;
    };
    trend: TrendLite[];
  };
  spending: {
    month: string;
    expenseCents: number;
    incomeCents: number;
    count: number;
    /** 本月到今天为止的日均支出 */
    dailyAvgCents: number | null;
    lastMonthDailyAvgCents: number | null;
    /** 近 30 天的日均支出 */
    recentDailyAvgCents: number | null;
    topCategories: Array<{ category: string; amountCents: number; percent: number }>;
  };
  reviews: {
    /** 今天之前的几篇，由近到远 */
    recent: Array<{ date: string; score: number; verdict: string; advice: string[]; tomorrowFocus: string[] }>;
    /** 最近 7 篇的平均分 */
    avgScore: number | null;
    /** 昨天的总结给今天定的重点 */
    yesterdayFocus: string[];
    /** 这些重点里今天已经完成了几件；昨天没定重点时为 null */
    yesterdayFocusDone: number | null;
  };
  patterns: Patterns;
  inboxPending: number;
  /** 助手记下的关于用户的事：偏好、情况、目标、固定安排。最近提到过的在前 */
  memory: MemoryItem[];
  /** 用户对助手给过的计划做过什么取舍；反馈太少时看不出什么 */
  taste: PlanTaste;
  /** 更早的对话压成的摘要；没有压过时是空字符串 */
  chatSummary: string;
}

/** 总结里“明天重点”一项写的事：优先取引号里的，没有引号就取冒号后面的 */
export function focusTitle(focus: string): string {
  return (focus.match(/「([^」]+)」/) ?? focus.match(/[：:]\s*(.+)$/) ?? [])[1] ?? focus;
}

const byDay = (a: EventItem, b: EventItem) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start);

/** 每次对话之前调用：把这台手机上的数据读一遍，整理成此刻的情况和过往的规律 */
export async function buildInsight(store: Store, settings: Settings, now: Date = new Date()): Promise<Insight> {
  const today = toDateKey(now);
  const targets = settings.profile.targets;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const [eventRows, records, transactions, reviews, inbox, memory, taste, chatSummary, logs] = await Promise.all([
    store.events.all(),
    store.healthRecords.all(),
    store.ledger.all(),
    store.reviews.all(),
    store.inbox.all(),
    loadMemories(store),
    loadPlanTaste(store),
    loadSummary(store),
    loadHabitLog(store),
  ]);
  const events = eventRows.map(toEvent).sort(byDay);
  // 不限时间、还没做完的待办从更早的日子顺延过来，今天也要面对，所以算进今天的清单，不算“之前没做完的”
  const carried = events.filter((e) => e.untimed && e.date < today && e.status === "pending");
  const todays = [...events.filter((e) => e.date === today && e.status !== "skipped"), ...carried];
  const pending = todays.filter((e) => e.status === "pending");
  // “正在进行”“下一件”“过了时间没做”只对有钟点的事有意义
  const timed = pending.filter((e) => !e.untimed);
  const current = timed.find((e) => toMinutes(e.start) <= nowMin && toMinutes(e.end) > nowMin);
  const nextItem = timed.find((e) => toMinutes(e.start) > nowMin);

  // 近 7 天的身体数据
  const weekStart = addDays(today, -6);
  const weekRecords = records.filter((r) => r.date >= weekStart && r.date <= today);
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const summaries = days.map((date) => summarize(weekRecords.filter((r) => r.date === date)));
  const withSteps = summaries.filter((s) => s.steps !== null);
  const withSleep = summaries.filter((s) => s.sleepHours !== null);
  const avg = (values: number[]) => (values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100 : null);

  // 账目：本月、上个月、近 30 天
  const month = today.slice(0, 7);
  const expenseOf = (list: typeof transactions) => list.filter((t) => t.type === "expense").reduce((n, t) => n + t.amountCents, 0);
  const monthRows = transactions.filter((t) => t.date >= `${month}-01` && t.date <= today);
  const lastMonth = addDays(`${month}-01`, -1).slice(0, 7);
  const lastMonthRows = transactions.filter((t) => t.date.startsWith(lastMonth));
  const lastMonthDays = new Date(Number(lastMonth.slice(0, 4)), Number(lastMonth.slice(5, 7)), 0).getDate();
  const recentRows = transactions.filter((t) => t.date >= addDays(today, -29) && t.date <= today);
  const monthExpense = expenseOf(monthRows);

  // 总结
  const past = reviews.filter((r) => r.date < today).sort((a, b) => b.date.localeCompare(a.date));
  const scores = past.slice(0, 7).map((r) => r.score).filter((n) => typeof n === "number");
  const yesterday = reviews.find((r) => r.date === addDays(today, -1));
  const yesterdayFocus = yesterday?.tomorrowFocus ?? [];
  const doneTitles = new Set(todays.filter((e) => e.status === "done").map((e) => normTitle(e.title)));

  return {
    now,
    today,
    schedule: {
      events: todays.map((e) => ({ title: e.title, category: e.category, start: e.start, end: e.end, status: e.status })),
      done: todays.filter((e) => e.status === "done").length,
      total: todays.length,
      percent: todays.length ? Math.round((todays.filter((e) => e.status === "done").length / todays.length) * 100) : 0,
      current: current?.title ?? null,
      next: nextItem ? { title: nextItem.title, start: nextItem.start } : null,
      overdue: timed.filter((e) => toMinutes(e.end) < nowMin).map((e) => e.title),
    },
    backlog: events.filter((e) => e.date < today && e.status === "pending" && !e.untimed).slice(-8).map((e) => ({ date: e.date, title: e.title, category: e.category })),
    upcoming: events.filter((e) => e.date > today && e.date <= addDays(today, 3) && e.status === "pending").slice(0, 12).map((e) => ({ date: e.date, title: e.title, start: e.start })),
    checkins: logs.map((row) => habitProgress(row, today)),
    health: {
      today: summarize(records.filter((r) => r.date === today)),
      week: {
        daysWithData: summaries.filter((s) => hasHealthData(s)).length,
        avgSteps: avg(withSteps.map((s) => s.steps as number)),
        avgSleep: avg(withSleep.map((s) => s.sleepHours as number)),
        workoutMinutes: Math.round(summaries.reduce((n, s) => n + s.workoutMinutes, 0)),
        targetSteps: targets.stepsPerDay,
        targetSleep: targets.sleepHours,
        targetWorkoutMinutes: targets.workoutMinutesPerDay,
        targetStudyMinutes: targets.studyMinutesPerDay,
      },
      trend: trendPoints({ records, eventRows, reviews }, today, 7),
    },
    spending: {
      month,
      expenseCents: monthExpense,
      incomeCents: monthRows.filter((t) => t.type === "income").reduce((n, t) => n + t.amountCents, 0),
      count: monthRows.length,
      dailyAvgCents: monthRows.length ? Math.round(monthExpense / Number(today.slice(8))) : null,
      lastMonthDailyAvgCents: lastMonthRows.length ? Math.round(expenseOf(lastMonthRows) / lastMonthDays) : null,
      recentDailyAvgCents: recentRows.length ? Math.round(expenseOf(recentRows) / 30) : null,
      topCategories: summarizeLedger(monthRows).byCategory.slice(0, 3).map((c) => ({ category: c.category, amountCents: c.amountCents, percent: c.percent })),
    },
    reviews: {
      recent: past.slice(0, 3).map((r) => ({ date: r.date, score: r.score, verdict: r.verdict, advice: r.advice.map((a) => a.title), tomorrowFocus: r.tomorrowFocus })),
      avgScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
      yesterdayFocus,
      yesterdayFocusDone: yesterdayFocus.length ? yesterdayFocus.filter((f) => doneTitles.has(normTitle(focusTitle(f)))).length : null,
    },
    patterns: buildPatterns(events, { date: today, nowMin }),
    inboxPending: inbox.filter((i) => i.status === "pending").length,
    memory: memory.slice(0, MEMORY_PROMPT),
    taste,
    chatSummary: chatSummary.text,
  };
}

/** 这次对话读到了哪些数据。没有数据的部分不列，免得说得像是看了其实没有 */
export function contextParts(i: Insight): string[] {
  const parts: string[] = [];
  if (i.schedule.events.length) parts.push("今天的安排");
  if (i.backlog.length) parts.push("之前没做完的事");
  if (i.upcoming.length) parts.push("接下来几天的安排");
  if (hasHealthData(i.health.today) || i.health.week.daysWithData) parts.push("近 7 天身体数据");
  if (i.checkins.length) parts.push("习惯打卡");
  if (i.spending.count) parts.push("本月账目");
  if (i.reviews.recent.length) parts.push(`最近 ${i.reviews.recent.length} 篇总结`);
  if (i.patterns.completion.total) parts.push(`过去 ${HISTORY_DAYS} 天的完成规律`);
  if (i.inboxPending) parts.push("待确认的通知");
  if (i.memory.length) parts.push("你让助手记住的事");
  if (i.chatSummary) parts.push("更早的对话");
  if (i.taste.samples >= 3) parts.push("你对建议的取舍");
  return parts;
}

/** 给回答卡片看的一句说明，例如“今天的安排、近 7 天身体数据” */
export function describeContext(i: Insight): string {
  return contextParts(i).join("、");
}
