// 进度统计与多日趋势，供"今天"页、回顾页、每日总结和智能助手共用。
import type { CategoryProgress, ProgressSummary, TrendPoint } from "../shared/api";
import { addDays } from "../shared/dates";
import { summarize } from "../shared/health";
import type { EventItem, HealthRecord, Review } from "../shared/schemas";
import type { EventRow, Store } from "./store";
import { toEvent } from "./events";

const minutesOf = (e: { start: string; end: string }) => Number(e.end.slice(0, 2)) * 60 + Number(e.end.slice(3)) - (Number(e.start.slice(0, 2)) * 60 + Number(e.start.slice(3)));

/** 只统计还要做和已完成的；主动跳过的不算进计划量 */
export function progressOf(events: EventItem[]): ProgressSummary {
  const counted = events.filter((e) => e.status !== "skipped");
  const byCategory: CategoryProgress[] = [];
  for (const category of ["study", "work", "exercise", "other"]) {
    const items = counted.filter((e) => e.category === category);
    if (!items.length) continue;
    byCategory.push({
      category,
      plannedMin: items.reduce((n, e) => n + minutesOf(e), 0),
      doneMin: items.filter((e) => e.status === "done").reduce((n, e) => n + minutesOf(e), 0),
      doneCount: items.filter((e) => e.status === "done").length,
      totalCount: items.length,
    });
  }
  const totalCount = counted.length;
  const doneCount = counted.filter((e) => e.status === "done").length;
  return {
    doneCount,
    totalCount,
    doneMin: counted.filter((e) => e.status === "done").reduce((n, e) => n + minutesOf(e), 0),
    plannedMin: counted.reduce((n, e) => n + minutesOf(e), 0),
    percent: totalCount ? Math.round((doneCount / totalCount) * 100) : 0,
    byCategory,
  };
}

/** 截止 endDate 的最近 days 天，含 endDate 当天 */
export async function buildTrend(store: Store, endDate: string, days: number): Promise<TrendPoint[]> {
  const [records, eventRows, reviews] = await Promise.all([store.healthRecords.all(), store.events.all(), store.reviews.all()]);
  return trendPoints({ records, eventRows, reviews }, endDate, days);
}

/** 几张表已经读进内存时用它算趋势，省得为了同一个目的再读一遍 */
export function trendPoints(data: { records: HealthRecord[]; eventRows: EventRow[]; reviews: Review[] }, endDate: string, days: number): TrendPoint[] {
  const start = addDays(endDate, -(days - 1));
  const { records, eventRows, reviews } = data;
  const inRange = (date: string) => date >= start && date <= endDate;
  const events = eventRows.filter((e) => inRange(e.date)).map(toEvent);
  const scores = new Map(reviews.filter((r) => inRange(r.date)).map((r) => [r.date, typeof r.score === "number" ? r.score : null]));

  const points: TrendPoint[] = [];
  for (let i = 0; i < days; i += 1) {
    const date = addDays(start, i);
    const summary = summarize(records.filter((r) => r.date === date));
    const dayEvents = events.filter((e) => e.date === date);
    const progress = progressOf(dayEvents);
    const doneMinutes = (category: string) => dayEvents.filter((e) => e.category === category && e.status === "done").reduce((n, e) => n + minutesOf(e), 0);
    points.push({
      date,
      steps: summary.steps,
      sleepHours: summary.sleepHours,
      workoutMinutes: summary.workoutMinutes,
      studyMinutes: doneMinutes("study"),
      workMinutes: doneMinutes("work"),
      doneCount: progress.doneCount,
      totalCount: progress.totalCount,
      score: scores.get(date) ?? null,
    });
  }
  return points;
}
