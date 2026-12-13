// 每日推荐：每天第一次打开应用时，照着这个人自己的记录排一版今天的安排，放在“今天”页的最上面。
// 用的都是他自己的东西：常做的事多在周几、几点做；昨天总结给今天定的重点；一直没做完的待办；
// 每日目标还差多少；他自己说过的偏好、目标和固定安排；他以前对建议的取舍。
// 只是建议：逐项过目、确认之后才写进日程。没填 Key 时由规则排，填了之后交给模型在这份底稿上编排。
import { chat, AiHttpError } from "./ai/client";
import { buildDemoPlan, categoryWindow, classify } from "./ai/demo-plan";
import { resolveAiMode } from "./ai/engine";
import { dailyMessages, weekdaysLabel, type DailyHint } from "./ai/prompts";
import type { PlanContext } from "./ai/types";
import { readNumber } from "./agent/parse";
import { coercePlanDraft, dailyPlanSchema } from "../shared/schemas";
import type { Category, DailyPlanRecord, EventItem, MemoryItem, PlanBlock, PlanDraft, PlanTodo, Settings } from "../shared/schemas";
import type { AiMode } from "../shared/api";
import { addDays, fmtDateCN, fmtMinutes, fromMinutes, toMinutes } from "../shared/dates";
import { hasHealthData } from "../shared/health";
import { isDisliked, type PlanTaste } from "./feedback";
import { toEvent } from "./events";
import { HISTORY_DAYS, buildInsight, focusTitle, normTitle, slotOf, type Insight, type Slot } from "./insight";
import { ceilTo, windowFrom, type Range } from "./scheduling";
import type { Store } from "./store";

const KEY = "dailyPlan";
/** “日一二三四五六”里的字对应的 getDay() */
const WEEKDAY_CHAR = "日一二三四五六";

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

export async function loadDailyPlan(store: Store): Promise<DailyPlanRecord | null> {
  const raw = await store.kv.get(KEY);
  if (!raw || typeof raw !== "object") return null;
  const parsed = dailyPlanSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function saveDailyPlan(store: Store, record: DailyPlanRecord): Promise<void> {
  await store.kv.set(KEY, record);
}

/** 把存着的那一版建议清掉：重新打开这个功能时用，下次打开会照着现在的记录重新排 */
export async function clearDailyPlan(store: Store): Promise<void> {
  await store.kv.set(KEY, null);
}

// ───────────── 候选的事 ─────────────

type CandidateKind = "carry" | "focus" | "routine" | "routineMemory" | "target" | "goal";

/** 一件可以放进今天的事，和推荐它的理由 */
export interface DailyCandidate {
  kind: CandidateKind;
  title: string;
  category: Category;
  why: string;
  /** 越大越先考虑 */
  priority: number;
  /** 想放在什么时候；不给就是一条不限时间的建议 */
  range: Range | null;
  /** 时间能不能挪。固定安排（例会这类）挪了就不是那回事了 */
  flexible: boolean;
  /** 对应一条已有的行程：确认后是给它定时间或改到今天，不新建 */
  eventId?: string;
}

const PERIOD_SLOT: Record<string, Slot> = { 凌晨: "morning", 清早: "morning", 早上: "morning", 上午: "morning", 中午: "afternoon", 下午: "afternoon", 傍晚: "afternoon", 晚上: "evening", 夜间: "evening", 睡前: "evening" };
const PERIOD_RE = /(凌晨|清早|早上|上午|中午|下午|傍晚|晚上|夜间|睡前)/;

/** “晚上 10 点”“下午 3 点”换成 24 小时制的钟点 */
function to24(period: string | undefined, hour: number): number {
  if (/下午|傍晚|晚上|夜间|睡前/.test(period ?? "")) return hour < 12 ? hour + 12 : 24;
  // “凌晨 12 点”是半夜 0 点
  return /凌晨/.test(period ?? "") && hour === 12 ? 0 : hour;
}

/** 用户说过的“几点以后/之前不做什么”，换成今天要避开的时间段。只认得很明确的说法 */
function avoidFromMemories(memories: MemoryItem[]): Range[] {
  const out: Range[] = [];
  const re = /(\d{1,2}|[一二两三四五六七八九十]{1,3})\s*点(?:半|一刻)?\s*(以后|之后|过后|前|以前)[^，。；]{0,6}?(不|别|勿)/;
  for (const m of memories) {
    if (m.kind !== "preference") continue;
    const hit = m.text.match(re);
    if (!hit) continue;
    const hour = to24(m.text.slice(0, hit.index).match(PERIOD_RE)?.[1], readNumber(hit[1]) ?? -1);
    if (hour < 0 || hour > 24) continue;
    out.push(/以后|之后|过后/.test(hit[2]) ? { start: hour * 60, end: 24 * 60 } : { start: 0, end: hour * 60 });
  }
  return out;
}

/** 用户说过的“不喜欢早上开会”“晚上不学习”：某个时段的某一类事不排。说法先后不限，只要是否定句、里面有时段也有这类事。说了具体几点的归上一条管 */
function avoidSlotsFromMemories(memories: MemoryItem[]): Array<{ slot: Slot; category: Category }> {
  const out: Array<{ slot: Slot; category: Category }> = [];
  const activity = /(运动|跑步|健身|锻炼|散步|拉伸|学习|背单词|读书|工作|写代码|写报告|开会)/;
  for (const m of memories) {
    if (m.kind !== "preference" || !/不|别/.test(m.text)) continue;
    if (/\d{1,2}\s*点|[一二两三四五六七八九十]{1,3}\s*点/.test(m.text)) continue;
    const period = m.text.match(PERIOD_RE)?.[1];
    const done = m.text.match(activity)?.[1];
    if (!period || !done) continue;
    const category: Category = /运动|跑步|健身|锻炼|散步|拉伸/.test(done) ? "exercise" : /学习|背单词|读书/.test(done) ? "study" : "work";
    out.push({ slot: PERIOD_SLOT[period], category });
  }
  return out;
}

/** 一件常做的事对应的待办 habit：同一件事以前是怎么做的 */
const habitFor = (i: Insight, title: string) => i.patterns.habits.find((h) => h.title === normTitle(title));

/** 这类事平时什么时候做：同一件事的时间优先，其次同一类事的 */
function usualRange(i: Insight, title: string, category: Category, duration: number): Range | null {
  const habit = habitFor(i, title);
  const usual = habit?.usualStart ?? (category !== "other" ? (i.patterns.usualStartByCategory[category] ?? null) : null);
  return usual ? { start: toMinutes(usual), end: toMinutes(usual) + duration } : null;
}

interface RuleResult {
  plan: PlanDraft | null;
  basedOn: string[];
  hints: DailyHint[];
  capacity: number;
}

/** 助手替用户挑出来的几类事（不是用户自己留下的）：换一版时，上一版排过的先让位 */
const OPTIONAL_KINDS: ReadonlySet<CandidateKind> = new Set(["routine", "routineMemory", "target", "goal"]);
/** 用户点“换一版”时，能挪的事整体挪后或提前多少分钟：第 2 版 +45，之后 -90、+90、-135…… */
const shiftOf = (variant: number) => (variant % 2 === 0 ? 45 : -45) * Math.ceil(variant / 2);

export interface ComposeOptions {
  /** 第几版 */
  variant?: number;
  /** 用户主动要的一版（不是时间过去了自动重排）：换个样子，别给同一份 */
  fresh?: boolean;
  /** 上一版的建议：换一版时，上一版排过的可选项先让位 */
  previous?: PlanDraft;
}

/** 规则排出来的一版：先挑出可以参考的事，再按要紧程度一件件放进今天的空档 */
export function composeDay(i: Insight, all: EventItem[], settings: Settings, now: Date, taste: PlanTaste = i.taste, options: ComposeOptions = {}): RuleResult {
  const profile = settings.profile;
  const today = i.today;
  const weekday = now.getDay();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const p = i.patterns;
  const memories = i.memory;
  const scheduled = new Set(i.schedule.events.map((e) => normTitle(e.title)));
  const taken = new Set<string>();
  const candidates: DailyCandidate[] = [];
  const notes: string[] = [];
  const basedOn = new Set<string>();
  const checked = new Set(i.checkins.filter((h) => h.done).map((h) => normTitle(h.title)));
  const offer = (c: DailyCandidate) => {
    // 只过滤助手自动补的习惯，不动用户自己留下的待办和已排日程。
    if ((c.kind === "routine" || c.kind === "routineMemory") && checked.has(normTitle(c.title))) {
      basedOn.add("习惯打卡");
      return;
    }
    if (taken.has(normTitle(c.title))) return;
    taken.add(normTitle(c.title));
    candidates.push(c);
  };

  const sleepHours = i.health.today.sleepHours;
  const shortSleep = sleepHours !== null && sleepHours < profile.targets.sleepHours - 1;
  if (hasHealthData(i.health.today) || i.health.week.daysWithData) basedOn.add("近 7 天身体数据");

  // 1. 一直没做完的待办：给它在今天找个时间。由早到晚，最多三件
  const openTodos = all.filter((e) => e.untimed && e.status === "pending" && e.date <= today).sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt));
  if (openTodos.some((e) => e.date < today)) basedOn.add("之前没做完的待办");
  if (openTodos.some((e) => e.date === today)) basedOn.add("今天的待办");
  for (const [index, e] of openTodos.slice(0, 3).entries()) {
    const duration = habitFor(i, e.title)?.durationMin ?? 30;
    const fallback = Math.max(15 * 60, nowMin + 30);
    offer({
      kind: "carry",
      title: e.title,
      category: e.category,
      why: e.date < today ? `原定 ${fmtDateCN(e.date)}，一直没做完` : "今天的待办，找个时间做掉",
      priority: 90 - index * 4,
      range: usualRange(i, e.title, e.category, duration) ?? { start: fallback, end: fallback + duration },
      flexible: true,
      eventId: e.id,
    });
  }

  // 2. 昨天的总结给今天定的重点。对应的那件事还挂在以前的日子里的话，确认后把它改到今天
  if (i.reviews.yesterdayFocus.length) basedOn.add("昨天的总结");
  for (const focus of i.reviews.yesterdayFocus.slice(0, 2)) {
    const title = focusTitle(focus);
    if (!title || /保持.*节奏/.test(title) || scheduled.has(normTitle(title))) continue;
    const stale = all.find((e) => e.status === "pending" && !e.untimed && e.date < today && normTitle(e.title) === normTitle(title));
    const category = stale?.category ?? classify(title);
    offer({
      kind: "focus",
      title,
      category,
      why: "昨天总结里给今天定的重点",
      priority: 80,
      range: usualRange(i, title, category, stale ? toMinutes(stale.end) - toMinutes(stale.start) : 30) ?? (stale ? { start: toMinutes(stale.start), end: toMinutes(stale.end) } : category !== "other" ? categoryWindow(category, profile) : null),
      flexible: true,
      eventId: stale?.id,
    });
  }

  // 3. 固定在周几做的事：今天正好的话，放回平时的时间
  let routines = 0;
  for (const h of p.habits) {
    if (routines >= 3) break;
    if (!h.weekdays || !h.usualStart) continue;
    if (h.weekdays.length && !h.weekdays.includes(weekday)) continue;
    // 差不多天天做的，至少做过 6 次才算得上习惯
    if (!h.weekdays.length && h.count < 6) continue;
    if (scheduled.has(normTitle(h.title)) || taken.has(normTitle(h.title))) continue;
    routines += 1;
    if (h.rate !== null && h.rate < 0.4) {
      notes.push(`「${h.title}」最近只完成了 ${Math.round(h.rate * 100)}%，今天先不替你排；想做的话跟我说一声。`);
      continue;
    }
    const duration = h.durationMin ?? 45;
    offer({
      kind: "routine",
      title: h.title,
      category: h.category,
      why: `${h.weekdays.length ? `${weekdaysLabel(h.weekdays)}你通常会` : "这段时间你差不多每天都会"}在 ${h.usualStart} 做这件事`,
      priority: 70 - routines * 5,
      range: { start: toMinutes(h.usualStart), end: Math.min(toMinutes(h.usualStart) + duration, 24 * 60) },
      flexible: false,
    });
  }
  if (candidates.some((c) => c.kind === "routine")) basedOn.add(`过去 ${HISTORY_DAYS} 天的规律`);

  // 4. 用户自己说过的固定安排，正好是今天的
  const routineMemories = memories.filter((m) => m.kind === "routine");
  if (routineMemories.length) {
    const names = [`周${WEEKDAY_CHAR[weekday]}`, `星期${WEEKDAY_CHAR[weekday]}`, ...(weekday >= 1 && weekday <= 5 ? ["工作日", "周一到周五", "周一至周五"] : ["周末"])];
    const planCtx: PlanContext = {
      date: today,
      now,
      profile,
      existing: all.filter((e) => e.date === today && !e.untimed),
      health: i.health.today,
      trend: i.health.trend,
      patterns: p,
      backlog: i.backlog,
      lastReview: i.reviews.recent[0] ?? null,
    };
    for (const m of routineMemories) {
      if (!/每天|天天/.test(m.text) && !names.some((n) => m.text.includes(n))) continue;
      // 把“每周三晚上”换成“今天晚上”，交给排程的规则去认时段和类别。前面加“安排”：没说几点的话规则会把它记成待办，这里要的是一个时间块
      const line = m.text.replace(/每(?:个)?(?:周|星期)[一二三四五六日天]|每(?:个)?(?:工作日|周末)|周[一二三四五六日]到周[一二三四五六日]|每(?:天|隔天|周|月)|天天/g, "今天");
      const block = buildDemoPlan(`安排${line}`, planCtx).draft.blocks[0];
      // “要去健身房”留成“去健身房”：开头的“要、打算”是口头上的话
      const title = (block?.title ?? "").replace(/^(?:要|将要|会|准备|打算|需要|想去)/, "");
      if (!block || title.length < 2 || taken.has(normTitle(title))) continue;
      offer({ kind: "routineMemory", title, category: block.category, why: `你说过：${m.text}`, priority: 75, range: { start: toMinutes(block.start), end: toMinutes(block.end) }, flexible: true });
    }
  }

  // 5. 每日目标：这一周落下的运动或学习，补一小段
  const weekStart = addDays(today, -6);
  const doneMinutes = (category: Category) =>
    all.filter((e) => e.category === category && e.status === "done" && !e.untimed && e.date >= weekStart && e.date <= today).reduce((n, e) => n + toMinutes(e.end) - toMinutes(e.start), 0);
  /** 今天已经有这类事了：日程上排着，或者常做的事已经作为候选挑出来了（那就不用再为凑目标补一段） */
  const hasToday = (category: Category) => i.schedule.events.some((e) => e.category === category && e.status === "pending") || candidates.some((c) => (c.kind === "routine" || c.kind === "routineMemory") && c.category === category);
  const targets = profile.targets;
  const exerciseHistory = p.byCategory.find((c) => c.category === "exercise")!.total >= 3 || i.health.week.workoutMinutes > 0;
  if (!hasToday("exercise") && exerciseHistory && i.health.today.workoutMinutes < targets.workoutMinutesPerDay) {
    // 一次运动可能同时有日程和手表记录，不把两份时长直接相加。
    const weekAvg = Math.max(doneMinutes("exercise"), i.health.week.workoutMinutes) / 7;
    if (weekAvg < targets.workoutMinutesPerDay * 0.8) {
      const minutes = shortSleep ? 20 : Math.min(45, Math.max(20, targets.workoutMinutesPerDay - Math.round(weekAvg)));
      offer({
        kind: "target",
        title: shortSleep ? `轻松散步 ${minutes} 分钟` : `运动 ${minutes} 分钟`,
        category: "exercise",
        why: `这一周平均每天运动 ${Math.round(weekAvg)} 分钟，离每天 ${targets.workoutMinutesPerDay} 分钟的目标还差一些${shortSleep ? "；昨晚睡得少，换成轻松的" : ""}`,
        priority: 50,
        range: usualRange(i, "", "exercise", minutes) ?? categoryWindow("exercise", profile),
        flexible: true,
      });
      basedOn.add("每日目标");
    }
  }
  if (!hasToday("study") && p.byCategory.find((c) => c.category === "study")!.total >= 3 && targets.studyMinutesPerDay > 0) {
    const weekAvg = doneMinutes("study") / 7;
    if (weekAvg < targets.studyMinutesPerDay * 0.6) {
      const minutes = p.weak.includes("study") ? 20 : 30;
      offer({
        kind: "target",
        title: `学习 ${minutes} 分钟`,
        category: "study",
        why: `这一周平均每天学习 ${Math.round(weekAvg)} 分钟，比每天 ${targets.studyMinutesPerDay} 分钟的目标少不少${p.weak.includes("study") ? "；这类事你常往后拖，所以先排一小段" : ""}`,
        priority: 45,
        range: usualRange(i, "", "study", minutes) ?? categoryWindow("study", profile),
        flexible: true,
      });
      basedOn.add("每日目标");
    }
  }

  // 6. 用户说过的目标：这几天都没碰的话，推一小段
  const goal = memories.find((m) => m.kind === "goal");
  if (goal) {
    const key = normTitle(goal.text).slice(0, 4);
    const recent = key.length >= 2 && all.some((e) => e.date >= addDays(today, -2) && e.status !== "skipped" && normTitle(e.title).includes(key));
    if (!recent) {
      const category = classify(goal.text);
      offer({
        kind: "goal",
        title: `推进目标：${goal.text}`.slice(0, 28),
        category,
        why: `你说过你的目标：${goal.text}`,
        priority: 55,
        range: category !== "other" ? (usualRange(i, "", category, 30) ?? categoryWindow(category, profile)) : null,
        flexible: true,
      });
      basedOn.add("你让助手记住的事");
    }
  }
  if (candidates.some((c) => c.kind === "routineMemory")) basedOn.add("你让助手记住的事");

  // 总往后拖的那类事：不替用户排，只在提示里说一句
  const weakHabit = p.habits.find((h) => p.weak.includes(h.category) && h.rate !== null);
  if (weakHabit && !scheduled.has(normTitle(weakHabit.title))) notes.push(`「${weakHabit.title}」这类事过去只完成了 ${Math.round(weakHabit.rate! * 100)}%，今天想推进的话，先做 5 分钟就好。`);

  // ───────────── 一件件放进今天的空档 ─────────────

  const window = windowFrom(profile);
  const earliest = Math.max(window.wake, nowMin + 10);
  // 用户点了“换一版”：能挪的事换个时间；上一版排过的可选项先让位，这一版先看别的
  const shift = options.fresh ? shiftOf(options.variant ?? 1) : 0;
  const lastTime = new Set((options.previous?.blocks ?? []).map((b) => normTitle(b.title)));
  const rank = (c: DailyCandidate) => c.priority - (lastTime.has(normTitle(c.title)) && OPTIONAL_KINDS.has(c.kind) ? 100 : 0);
  const busy: Range[] = all.filter((e) => e.date === today && !e.untimed && e.status === "pending").map((e) => ({ start: toMinutes(e.start), end: toMinutes(e.end) }));
  const avoid = avoidFromMemories(memories);
  const avoidSlots = avoidSlotsFromMemories(memories);
  // 取舍和他说过的习惯真影响了某一项的位置时，才说参考了它们
  let tasteUsed = false;
  let memoryUsed = false;
  /**
   * 这类事放在这个时段，用户以前基本都不要，或者他说过这个时候不做这类事。
   * 他对建议的取舍只管助手替他挑出来的事（补目标、推目标）；固定在周几做的事是他自己的安排，不因为以前去掉过建议就不提
   */
  const unwanted = (c: DailyCandidate, r: Range) => {
    const slot = slotOf(fromMinutes(r.start));
    const byTaste = c.kind !== "routine" && isDisliked(taste, c.category, slot);
    const byMemory = avoidSlots.some((a) => a.category === c.category && a.slot === slot);
    if (byTaste) tasteUsed = true;
    if (byMemory) memoryUsed = true;
    return byTaste || byMemory;
  };
  const clash = (r: Range) => {
    if (busy.some((b) => r.start < b.end + 10 && r.end > b.start - 10)) return true;
    if (avoid.some((a) => r.start < a.end && r.end > a.start)) {
      memoryUsed = true;
      return true;
    }
    return false;
  };

  /** 放得下就给出位置；放不下时说明是哪一种原因 */
  const settle = (c: DailyCandidate): { range: Range } | { blocked: "unwanted" | "gone" | "busy" } => {
    if (!c.range) return { blocked: "busy" };
    const duration = c.range.end - c.range.start;
    // 固定在周几做的事不挪（挪了就不是那回事了），其余的按这一版的要求挪
    const want = c.range.start + (c.flexible ? shift : 0);
    // 想放的时间已经过了：能挪的从现在起算，不能挪的不排
    const passed = want < earliest;
    if (passed && !c.flexible) return { blocked: "gone" };
    const base = passed ? ceilTo(earliest, 15) : want;
    // 在想放的时间附近找：一刻钟一步，前后各两个小时
    const steps = c.flexible ? [0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120] : [0];
    let disliked = false;
    for (const step of passed ? steps.filter((s) => s >= 0) : steps) {
      const r = { start: base + step, end: base + step + duration };
      // 不早于起床，也不排在已经过去的时间里
      if (r.start < earliest || r.end > window.sleep) continue;
      if (unwanted(c, r)) {
        disliked = true;
        continue;
      }
      if (!clash(r)) return { range: r };
    }
    return { blocked: disliked ? "unwanted" : "busy" };
  };

  // 连待办在内排多少项：照他平时一天能完成多少。记录还不多时先排 3 项
  const capacity = p.avgDone !== null && p.days >= 3 ? Math.min(5, Math.max(2, Math.round(p.avgDone))) : 3;
  const placed: Array<{ c: DailyCandidate; range: Range }> = [];
  const loose: DailyCandidate[] = [];
  let skippedForCapacity = 0;
  for (const c of [...candidates].sort((a, b) => rank(b) - rank(a))) {
    const settled = settle(c);
    if ("range" in settled) {
      if (placed.length >= capacity) {
        skippedForCapacity += 1;
        continue;
      }
      busy.push(settled.range);
      placed.push({ c, range: settled.range });
      continue;
    }
    // 本来就是不限时间的建议（总结里的重点，又没有对应的事）：放进待办
    if (!c.range && !c.eventId) {
      if (loose.length < 2) loose.push(c);
      continue;
    }
    if (c.kind === "routine" || c.kind === "routineMemory") {
      notes.push(`「${c.title}」平时在 ${fromMinutes(c.range!.start)}${settled.blocked === "unwanted" ? "，但这个时段你基本不做这类事" : "，今天这个时间已经过了或已经有安排"}，需要的话跟我说一声。`);
    } else if (c.kind === "carry") notes.push(`「${c.title}」今天没找到合适的时间，先留在待办里。`);
    else if (c.eventId) notes.push(`「${c.title}」今天没找到合适的时间，还留在原来那一天。`);
    // 说过的目标找不到合适的时间：不定时间，也要让他今天看得到
    else if (c.kind === "goal") {
      if (loose.length < 2) loose.push(c);
    } else notes.push(settled.blocked === "unwanted" ? `「${c.title}」本来想放在 ${fromMinutes(c.range!.start)}，但你基本不要这个时段的这类事，今天先不排；想要的话跟我说一声。` : `「${c.title}」今天没找到合适的时间。`);
  }
  // 他平时一天能完成多少。记录太少、或者从来不标完成时，不提这个数
  const pace = p.avgDone !== null && p.avgDone >= 1 && p.days >= 3 ? `你最近平均每天完成 ${p.avgDone} 项，` : "";
  if (skippedForCapacity) notes.push(pace ? `还有 ${skippedForCapacity} 件可以做的事，但${pace}今天就不多排了。` : `还有 ${skippedForCapacity} 件可以做的事，今天先排这几件。`);
  if (tasteUsed) basedOn.add("你对建议的取舍");
  if (memoryUsed) basedOn.add("你让助手记住的事");

  if (!placed.length && !loose.length) return { plan: null, basedOn: [...basedOn], hints: [], capacity };

  const lead = settings.reminders.defaultLeadMinutes;
  const blocks: PlanBlock[] = placed
    .map(({ c, range }) => ({ start: fromMinutes(range.start), end: fromMinutes(range.end), category: c.category, title: c.title, note: c.why, remindBeforeMin: c.category === "exercise" ? Math.max(lead, 15) : lead, ...(c.eventId ? { eventId: c.eventId } : {}) }))
    .sort((a, b) => a.start.localeCompare(b.start));
  const todos: PlanTodo[] = loose.map((c) => ({ title: c.title, category: c.category, note: c.why }));

  // 对应着之前留下的事的那几项：确认后是给它们定上今天的时间，不是新建。
  // 说明里不再把清单重复一遍（下面一条条列着），只讲清单里看不出来的事
  const carried = placed.filter((x) => x.c.eventId).map((x) => x.c.title);
  const carriedLine = !carried.length ? "" : carried.length === blocks.length && carried.length > 1 ? "这几件都是之前留下的事，确认后给它们定上今天的时间。" : `「${carried.join("」「")}」是之前留下的事，确认后给它定上今天的时间。`;
  const analysis = [
    carriedLine,
    todos.length ? `${todos.map((t) => `「${t.title}」`).join("")}没有替你定时间，先放在待办里。` : "",
    skippedForCapacity && pace ? `${pace}今天就不多排了。` : "",
  ]
    .filter(Boolean)
    .join("");
  const first = blocks[0]?.title ?? todos[0]?.title;
  const tips = [
    ...notes,
    sleepHours !== null && sleepHours < profile.targets.sleepHours - 0.5 ? `昨晚睡了 ${sleepHours.toFixed(1)} 小时，没睡够，今天的事别排太满，晚上早点休息。` : "",
  ]
    .filter(Boolean)
    .slice(0, 4);

  const plan: PlanDraft = {
    date: today,
    analysis,
    dayFocus: first ? `先做掉「${first}」` : "",
    blocks,
    todos,
    tips,
    adjustments: sleepHours === null ? "还没有昨晚的睡眠记录，先按已有记录安排。" : shortSleep ? `昨晚只睡了 ${sleepHours.toFixed(1)} 小时，强度大的事往后放，运动换成轻松的。` : "昨晚睡得不错，按你平时的节奏排。",
  };
  const order = ["之前没做完的待办", "今天的待办", "昨天的总结", `过去 ${HISTORY_DAYS} 天的规律`, "每日目标", "你让助手记住的事", "习惯打卡", "近 7 天身体数据", "你对建议的取舍"];
  const hints: DailyHint[] = candidates.map((c) => ({
    title: c.title,
    category: c.category,
    when: c.range ? `${fromMinutes(c.range.start)}，大约 ${fmtMinutes(c.range.end - c.range.start)}` : null,
    why: c.why,
    ...(c.eventId ? { eventId: c.eventId } : {}),
  }));
  return { plan, basedOn: order.filter((o) => basedOn.has(o)), hints, capacity };
}

// ───────────── 交给模型编排 ─────────────

/** 模型在这份底稿上编排。只认底稿里给过的行程编号，别的一律丢掉：确认时会按编号去改已有的行程 */
async function composeWithModel(settings: Settings, insight: Insight, rule: RuleResult, now: Date, variant: number): Promise<PlanDraft> {
  const res = await chat(
    { baseUrl: settings.ai.baseUrl, apiKey: settings.ai.apiKey },
    { model: settings.ai.textModel, messages: dailyMessages({ now, date: insight.today, insight, hints: rule.hints, capacity: rule.capacity, variant }), jsonMode: true, temperature: 0.5 },
  );
  const plan = coercePlanDraft(res.content, insight.today);
  const allowed = new Set(rule.hints.map((h) => h.eventId).filter((id): id is string => Boolean(id)));
  const safe = (id?: string) => (id && allowed.has(id) ? id : undefined);
  const blocks = plan.blocks.map((b) => ({ ...b, eventId: safe(b.eventId) }));
  const todos = plan.todos.map((t) => ({ ...t, eventId: safe(t.eventId) }));
  if (!blocks.length && !todos.length) throw new AiHttpError("模型没有返回任何时间块");
  return { ...plan, date: insight.today, blocks, todos };
}

/**
 * 排一版今天的建议。没有可以参考的东西时返回 null（不硬凑）。
 * 填了 Key 时交给模型在规则的底稿上编排；模型出错就用底稿，原因放在 degraded 里。
 */
export async function recommendDay(store: Store, settings: Settings, now: Date = new Date(), variant = 1, options: ComposeOptions = {}): Promise<DailyRecommendation | null> {
  const insight = await buildInsight(store, settings, now);
  const all = (await store.events.all()).map(toEvent).sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  const rule = composeDay(insight, all, settings, now, insight.taste, { ...options, variant });
  if (!rule.plan) return null;
  if (resolveAiMode(settings.ai) !== "live") return { date: insight.today, plan: rule.plan, basedOn: rule.basedOn, aiMode: "demo", variant };
  try {
    return { date: insight.today, plan: await composeWithModel(settings, insight, rule, now, variant), basedOn: rule.basedOn, aiMode: "live", variant };
  } catch (err) {
    return { date: insight.today, plan: rule.plan, basedOn: rule.basedOn, aiMode: "live", degraded: err instanceof Error ? err.message : String(err), variant };
  }
}
