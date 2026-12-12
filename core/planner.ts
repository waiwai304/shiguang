// AI 排程：把一句话变成计划草案（生成），以及把草案变成行程（确认）。
import { AppError } from "./errors";
import { newId } from "./ids";
import { createEngine } from "./ai/engine";
import type { Engine, PlanContext } from "./ai/types";
import { addDays, fromMinutes, mentionedDay, normalizeDateInput, toDateKey, todayLocal, toMinutes } from "../shared/dates";
import type { AiMode, PlanStreamEvent } from "../shared/api";
import type { EventItem, PlanDraft, Settings } from "../shared/schemas";
import { describeZodError, planInputSchema } from "../shared/schemas";
import { summarize } from "../shared/health";
import { resolveDayBlocks, windowFrom, type BlockSpec } from "./scheduling";
import { getEvent, insertEvent, listEvents, toEvent, updateEvent } from "./events";
import { buildPatterns } from "./insight";
import { loadPlanTaste } from "./feedback";
import { loadMemories, MEMORY_PROMPT } from "./memory";
import { trendPoints } from "./stats";
import type { Store } from "./store";

/** 排程需要的全部上下文：画像、这天已有的行程和身体数据、近期趋势，以及用户过去的完成规律、没做完的事、上一篇总结和他自己说过的话 */
export async function planContext(store: Store, settings: Settings, date: string, now: Date = new Date()): Promise<PlanContext> {
  const day = normalizeDateInput(date, todayLocal(now));
  const [rows, records, reviews, memory, taste] = await Promise.all([store.events.all(), store.healthRecords.all(), store.reviews.all(), loadMemories(store, MEMORY_PROMPT), loadPlanTaste(store)]);
  const events = rows.map(toEvent);
  const last = reviews.filter((r) => r.date < day).sort((a, b) => b.date.localeCompare(a.date))[0];
  return {
    date: day,
    now,
    profile: settings.profile,
    // 不限时间的待办不占时间段，排时间块时不用避开它们
    existing: events.filter((e) => e.date === day && !e.untimed).sort((a, b) => a.start.localeCompare(b.start)),
    health: summarize(records.filter((r) => r.date === day)),
    // 趋势截至前一天，这天的数据单独放在 health 里
    trend: trendPoints({ records, eventRows: rows, reviews }, addDays(day, -1), 7),
    // 规律只用已经见分晓的事：排今天时，今天还没到点的不算
    patterns: buildPatterns(events, { date: day, nowMin: day === toDateKey(now) ? now.getHours() * 60 + now.getMinutes() : undefined }),
    // 不限时间的待办会自己顺延，不用在这里再提醒一遍
    backlog: events.filter((e) => e.date < day && e.status === "pending" && !e.untimed).slice(-8).map((e) => ({ date: e.date, title: e.title, category: e.category })),
    lastReview: last ? { date: last.date, score: last.score, advice: last.advice.map((a) => a.title), tomorrowFocus: last.tomorrowFocus } : null,
    memory,
    taste,
  };
}

export interface GeneratedPlan {
  plan: PlanDraft;
  aiMode: AiMode;
  degraded?: string;
}

/** 要排的是哪一天：句子里写了"明天"就按今天推算；没写就看有没有指定，都没有是今天 */
function targetDay(rawInput: { text: string; date?: string }): string {
  const base = todayLocal();
  return mentionedDay(rawInput.text, base) ?? (rawInput.date ? normalizeDateInput(rawInput.date, base) : base);
}

/** 句子里写了"明天"的话，最终日期由引擎决定；这里只是没写日期时的默认值 */
export async function generatePlan(store: Store, settings: Settings, rawInput: unknown, emit: (e: PlanStreamEvent) => void, engine: Engine = createEngine(settings)): Promise<GeneratedPlan> {
  const parsed = planInputSchema.safeParse(rawInput);
  if (!parsed.success) throw new AppError(describeZodError(parsed.error));
  const requested = targetDay(parsed.data);
  const ctx = await planContext(store, settings, requested);
  const { degraded, ...plan } = await engine.plan({ text: parsed.data.text, ctx }, emit);
  return { plan, aiMode: engine.mode, degraded };
}

export interface ConfirmResult {
  planId: string;
  events: EventItem[];
  /** 这一天放不下、没能建出来的块 */
  dropped: string[];
}

/** 用户确认草案后写入行程。写入前再过一遍冲突校验，模型给的块也不直接信。now 只在测试里指定 */
export async function confirmPlan(store: Store, settings: Settings, draft: PlanDraft, model: string, now: Date = new Date()): Promise<ConfirmResult> {
  const date = normalizeDateInput(draft.date, todayLocal());
  // 不限时间的待办：没有钟点、不提醒，没做完会自己顺延
  const todos = (draft.todos ?? []).filter((t) => typeof t?.title === "string" && t.title.trim());
  if (!draft.blocks?.length && !todos.length) throw new AppError("这份计划里没有内容");
  const existing = (await listEvents(store, date, date)).filter((e) => e.status !== "skipped" && !e.untimed);
  const specs: BlockSpec[] = (draft.blocks ?? []).map((b) => ({
    start: toMinutes(b.start),
    end: toMinutes(b.end),
    category: b.category,
    title: b.title,
    note: b.note,
    remindBeforeMin: b.remindBeforeMin ?? settings.reminders.defaultLeadMinutes,
    eventId: b.eventId,
  }));
  const { placed, dropped } = resolveDayBlocks(specs, {
    window: windowFrom(settings.profile),
    occupied: existing.map((e) => ({ start: toMinutes(e.start), end: toMinutes(e.end) })),
    nowMin: date === toDateKey(now) ? now.getHours() * 60 + now.getMinutes() : undefined,
    gapMin: 5,
  });
  if (specs.length && !placed.length) throw new AppError("这份计划在这一天已经排不进去了，可以换一天，或缩短时长后再试");

  const planId = newId("pl");
  const events: EventItem[] = [];
  for (const b of placed) {
    const remindBeforeMin = b.remindBeforeMin;
    // 对应一条已有行程的（顺延过来的待办、之前没做完的事）：是给它定上时间、改到这天，不是新建一条
    const moved = b.eventId ? await updateEvent(store, b.eventId, { date, start: fromMinutes(b.start), end: fromMinutes(b.end), untimed: false, status: "pending", remindBeforeMin }).catch(() => null) : null;
    events.push(moved ?? (await insertEvent(store, { date, start: fromMinutes(b.start), end: fromMinutes(b.end), title: b.title, note: b.note, category: b.category, remindBeforeMin, status: "pending" }, "ai", planId)));
  }
  for (const t of todos) {
    // 本来就是待办的：它一直留在清单里，不用再建一条
    const already = t.eventId ? await getEvent(store, t.eventId) : null;
    if (already) {
      events.push(already);
      continue;
    }
    events.push(await insertEvent(store, { date, start: "", end: "", untimed: true, title: t.title.trim(), note: t.note ?? "", category: t.category ?? "other", remindBeforeMin: 0, status: "pending" }, "ai", planId));
  }
  return { planId, events, dropped: dropped.map((b) => b.title) };
}
