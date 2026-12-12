// 每日总结：汇总这一天的计划完成情况、身体数据、消费和近期趋势，交给引擎写成分领域的总结和建议。
import { AppError } from "./errors";
import { newId, nowIso } from "./ids";
import { createEngine } from "./ai/engine";
import type { Engine, ReviewContext, SpendingSummary } from "./ai/types";
import { addDays, normalizeDateInput, todayLocal } from "../shared/dates";
import { summarize } from "../shared/health";
import type { Review, Settings } from "../shared/schemas";
import { reviewSchema } from "../shared/schemas";
import { progressOf, trendPoints } from "./stats";
import { toEvent } from "./events";
import { buildPatterns } from "./insight";
import { listTransactions } from "./ledger";
import { loadMemories, MEMORY_PROMPT } from "./memory";
import type { Store } from "./store";

export async function getReview(store: Store, date: string): Promise<Review | null> {
  return (await store.reviews.all()).find((r) => r.date === date) ?? null;
}

export async function listReviews(store: Store, from: string, to: string): Promise<Review[]> {
  return (await store.reviews.all()).filter((r) => r.date >= from && r.date <= to).sort((a, b) => b.date.localeCompare(a.date));
}

/** 一天只留一份总结：同一天的旧总结会被替换 */
export async function saveReview(store: Store, review: Review): Promise<Review> {
  for (const old of await store.reviews.all()) {
    if (old.date === review.date && old.id !== review.id) await store.reviews.delete(old.id);
  }
  const saved = { ...review, id: review.id || newId("rv"), updatedAt: nowIso() };
  await store.reviews.put(saved);
  return saved;
}

/** 当天的消费情况：合计、花得最多的分类，以及和本月日均的比较基准 */
export async function spendingFor(store: Store, date: string): Promise<SpendingSummary> {
  const day = await listTransactions(store, date, date);
  const summary = (items: typeof day) => items.reduce((n, t) => n + (t.type === "expense" ? t.amountCents : 0), 0);
  const byCategory = new Map<string, number>();
  for (const t of day) if (t.type === "expense") byCategory.set(t.category, (byCategory.get(t.category) ?? 0) + t.amountCents);
  // 本月到前一天为止的日均支出，作为"今天花得多不多"的参照
  const monthStart = `${date.slice(0, 7)}-01`;
  const earlier = date > monthStart ? await listTransactions(store, monthStart, addDays(date, -1)) : [];
  const elapsed = Math.max(1, Math.round((new Date(date).getTime() - new Date(monthStart).getTime()) / 86_400_000));
  return {
    expenseCents: summary(day),
    incomeCents: day.filter((t) => t.type === "income").reduce((n, t) => n + t.amountCents, 0),
    topCategories: [...byCategory.entries()].map(([category, amountCents]) => ({ category, amountCents })).sort((a, b) => b.amountCents - a.amountCents).slice(0, 3),
    monthDailyAverageCents: earlier.length ? Math.round(summary(earlier) / elapsed) : null,
  };
}

/** 写某一天的总结并覆盖旧的。engine 出错时会退回演示引擎，原因放在 degraded 里 */
export async function createReview(store: Store, settings: Settings, rawDate: unknown, engine: Engine = createEngine(settings)): Promise<{ review: Review; degraded?: string }> {
  const date = normalizeDateInput(String(rawDate ?? ""), todayLocal());
  if (date > todayLocal()) throw new AppError("这一天还没过完，等晚上再来写总结吧");

  const [rows, records, reviews] = await Promise.all([store.events.all(), store.healthRecords.all(), store.reviews.all()]);
  const all = rows.map(toEvent);
  // 不限时间、还没做完的待办从更早的日子顺延过来，这一天也要面对
  const events = [...all.filter((e) => e.date === date), ...all.filter((e) => e.untimed && e.date < date && e.status === "pending")].sort((a, b) => a.start.localeCompare(b.start));
  const progress = progressOf(events);
  const brief = (r: Review) => ({ date: r.date, score: r.score, advice: r.advice.map((a) => a.title), tomorrowFocus: r.tomorrowFocus });
  const ctx: ReviewContext = {
    date,
    profile: settings.profile,
    percent: progress.percent,
    doneCount: progress.doneCount,
    totalCount: progress.totalCount,
    byCategory: progress.byCategory,
    events: events.map((e) => ({ title: e.title, category: e.category, status: e.status, start: e.start, end: e.end })),
    health: summarize(records.filter((r) => r.date === date)),
    trend: trendPoints({ records, eventRows: rows, reviews }, addDays(date, -1), 7),
    yesterdayFocus: reviews.find((r) => r.date === addDays(date, -1))?.tomorrowFocus ?? [],
    spending: await spendingFor(store, date),
    // 规律只用这一天之前的事
    patterns: buildPatterns(all, { date }),
    recentReviews: reviews.filter((r) => r.date < date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5).map(brief),
    backlog: all.filter((e) => e.date < date && e.status === "pending" && !e.untimed).slice(-5).map((e) => ({ date: e.date, title: e.title })),
    memory: await loadMemories(store, MEMORY_PROMPT),
  };
  const { degraded, ...review } = await engine.review(ctx);
  const parsed = reviewSchema.parse({ ...review, date, createdAt: review.createdAt ?? nowIso() });
  return { review: await saveReview(store, parsed), degraded };
}
