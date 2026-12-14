// 周报和月报：把一段时间里的完成情况、习惯打卡、账目、身体数据和目标进展汇总起来，再由规则挑出几句要点。
// 全部从这台手机上的记录里算，没有的数据不提；不交给模型，断网也能看。
import { addDays, diffDays, fmtDateCN, fmtMinutes, parseDateKey, todayLocal } from "../shared/dates";
import { hasHealthData, summarize } from "../shared/health";
import { categoryLabel } from "../shared/schemas";
import type { Settings } from "../shared/schemas";
import type { PeriodReport, ReportCategory, ReportHabit, ReportKind } from "../shared/api";
import { toEvent } from "./events";
import { goalProgress } from "./goal";
import { loadHabitLog } from "./habit-log";
import { normTitle } from "./insight";
import { listTransactions, summarizeLedger } from "./ledger";
import { diaryIndex } from "./diary";
import { listReviews } from "./review";
import { progressOf } from "./stats";
import type { Store } from "./store";

const yuan = (cents: number) => (cents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const round1 = (n: number) => Math.round(n * 10) / 10;

/** anchor 所在的那一周（周一到周日）或那一个自然月 */
export function periodOf(kind: ReportKind, anchor: string): { from: string; to: string } {
  const day = parseDateKey(anchor);
  if (kind === "week") {
    const monday = new Date(day.getFullYear(), day.getMonth(), day.getDate() - ((day.getDay() + 6) % 7));
    const from = todayLocal(monday);
    return { from, to: addDays(from, 6) };
  }
  return { from: `${anchor.slice(0, 7)}-01`, to: todayLocal(new Date(day.getFullYear(), day.getMonth() + 1, 0)) };
}

/** 上一期：完整的七天或一个自然月 */
function previousPeriod(kind: ReportKind, from: string, to: string): { from: string; to: string } {
  return kind === "week" ? { from: addDays(from, -7), to: addDays(to, -7) } : { from: addDays(from, -1).replace(/-\d{2}$/, "-01"), to: addDays(from, -1) };
}

const monthLabel = (date: string) => `${parseDateKey(date).getFullYear()} 年 ${parseDateKey(date).getMonth() + 1} 月`;
/** 不带年份的月份名：上一期往往是上个月，带上年份反而啰嗦 */
const shortMonth = (date: string) => monthLabel(date).replace(/^\d{4} 年 /, "");

/** 一段时间的名字：还在进行中的写“至今”，过完了写起止 */
function labelOf(kind: ReportKind, from: string, to: string, today: string): string {
  if (to >= today && from <= today) return kind === "week" ? `本周（${fmtDateCN(from)}至今）` : `${shortMonth(from)}（${fmtDateCN(from)}至今）`;
  return kind === "week" ? `${fmtDateCN(from)} – ${fmtDateCN(to)}` : shortMonth(from);
}

const between = (date: string, from: string, to: string) => date >= from && date <= to;

/** 生成一份周报或月报。这一期还没开始时返回 null */
export async function buildReport(store: Store, settings: Settings, kind: ReportKind, anchor: string, now: Date = new Date()): Promise<PeriodReport | null> {
  const today = todayLocal(now);
  const whole = periodOf(kind, anchor);
  if (whole.from > today) return null;
  const from = whole.from;
  const to = whole.to < today ? whole.to : today;
  const prev = previousPeriod(kind, whole.from, whole.to);
  const days = diffDays(from, to) + 1;
  const prevDays = diffDays(prev.from, prev.to) + 1;

  const [rows, transactions, earlierTransactions, records, habits, reviews, diary, goals] = await Promise.all([
    store.events.all(),
    listTransactions(store, from, to),
    listTransactions(store, prev.from, prev.to),
    store.healthRecords.all(),
    loadHabitLog(store),
    listReviews(store, from, to),
    diaryIndex(store),
    goalProgress(store, today),
  ]);
  const events = rows.filter((e) => between(e.date, from, to)).map(toEvent);
  const progress = progressOf(events);
  // 上一期一件事都没排时不和它比：是“没有”，不是 0%
  const previous = progressOf(rows.filter((e) => between(e.date, prev.from, prev.to)).map(toEvent));
  const previousPercent = previous.totalCount ? previous.percent : null;

  const doneEvents = events.filter((e) => e.status === "done");
  const counted = new Map<string, number>();
  for (const e of doneEvents) {
    const title = normTitle(e.title);
    if (title) counted.set(title, (counted.get(title) ?? 0) + 1);
  }
  const topDone = [...counted.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([title, count]) => ({ title, count }));

  const byDay = new Map<string, typeof records>();
  for (const r of records) {
    if (!between(r.date, from, to)) continue;
    byDay.set(r.date, [...(byDay.get(r.date) ?? []), r]);
  }
  const summaries = [...byDay.values()].map(summarize);
  const average = (pick: (s: (typeof summaries)[number]) => number | null) => {
    const values = summaries.map(pick).filter((v): v is number => v !== null);
    return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
  };
  const previousRecords = records.filter((r) => between(r.date, prev.from, prev.to));
  const previousSleepValues = [...new Set(previousRecords.map((r) => r.date))]
    .map((date) => summarize(previousRecords.filter((r) => r.date === date)).sleepHours)
    .filter((v): v is number => v !== null);
  const scores = reviews.map((r) => r.score).filter((s) => Number.isFinite(s));
  const best = reviews.reduce<(typeof reviews)[number] | null>((top, r) => (!top || r.score > top.score ? r : top), null);
  const summary = summarizeLedger(transactions);
  const previousExpense = earlierTransactions.filter((t) => t.type === "expense").reduce((n, t) => n + t.amountCents, 0);

  const report: PeriodReport = {
    kind,
    from,
    to,
    label: labelOf(kind, from, to, today),
    previous: { ...prev, label: labelOf(kind, prev.from, prev.to, today) },
    activeDays: new Set([...events.map((e) => e.date), ...transactions.map((t) => t.date), ...byDay.keys(), ...habits.flatMap((h) => h.dates.filter((d) => between(d, from, to))), ...reviews.map((r) => r.date), ...diary.filter((d) => between(d.date, from, to)).map((d) => d.date)]).size,
    events: {
      total: progress.totalCount,
      done: progress.doneCount,
      percent: progress.totalCount ? progress.percent : null,
      minutes: progress.doneMin,
      previousPercent,
      byCategory: progress.byCategory.map((c): ReportCategory => ({ category: c.category, total: c.totalCount, done: c.doneCount, minutes: c.doneMin })),
    },
    habits: habits.map((h): ReportHabit => ({ title: h.title, done: h.dates.filter((d) => between(d, from, to)).length, days, previous: h.dates.filter((d) => between(d, prev.from, prev.to)).length })),
    ledger: {
      expenseCents: summary.expenseCents,
      incomeCents: summary.incomeCents,
      count: summary.count,
      recordDays: new Set(transactions.map((t) => t.date)).size,
      byCategory: summary.byCategory,
      previousDailyCents: previousExpense ? Math.round(previousExpense / prevDays) : null,
    },
    health: {
      days: summaries.filter((s) => hasHealthData(s)).length,
      avgSteps: average((s) => s.steps),
      avgSleepHours: average((s) => s.sleepHours),
      workoutMinutes: Math.round(summaries.reduce((n, s) => n + s.workoutMinutes, 0)),
      previousAvgSleepHours: previousSleepValues.length ? round1(previousSleepValues.reduce((a, b) => a + b, 0) / previousSleepValues.length) : null,
    },
    reviews: { count: reviews.length, avgScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : null, best: best ? { date: best.date, score: best.score } : null },
    diaryCount: diary.filter((d) => between(d.date, from, to)).length,
    topDone,
    goals,
    notes: [],
  };
  report.notes = notesOf(report, settings, { days, prevDays });
  return report;
}

/** 由规则挑出几句要点。每句都对应上面算出来的数字；没有的数据不写 */
function notesOf(r: PeriodReport, settings: Settings, sizes: { days: number; prevDays: number }): string[] {
  if (!r.activeDays) return ["这段时间还没有任何记录。"];
  const notes: string[] = [];
  const { events } = r;
  if (events.total) {
    let line = `排了 ${events.total} 项，完成了 ${events.done} 项（${events.percent}%）`;
    if (events.previousPercent !== null) {
      const diff = (events.percent ?? 0) - events.previousPercent;
      if (Math.abs(diff) < 5) line += `，和上一期的 ${events.previousPercent}% 差不多`;
      else line += `，比上一期的 ${events.previousPercent}% ${diff > 0 ? "高" : "低"}了 ${Math.abs(diff)} 个百分点`;
    }
    notes.push(`${line}。`);
    const rated = events.byCategory.filter((c) => c.total >= 2).sort((a, b) => b.done / b.total - a.done / a.total);
    if (rated.length >= 2) notes.push(`完成得最好的是${categoryLabel(rated[0].category)}（${rated[0].done}/${rated[0].total}），最拖后腿的是${categoryLabel(rated[rated.length - 1].category)}（${rated[rated.length - 1].done}/${rated[rated.length - 1].total}）。`);
    if (r.topDone.length) notes.push(`做得最多的是${r.topDone.map((t) => `「${t.title}」${t.count} 次`).join("、")}。`);
    // 完成率不到六成才提这一句；样本太少时不算
    if (events.percent !== null && events.percent < 60 && events.total >= 5) notes.push("排下的比做得到的多。下一期每天少排一项，把最要紧的放在前面。");
  }

  const habits = r.habits.filter((h) => h.done > 0 || h.previous > 0);
  if (habits.length) notes.push(`习惯打卡：${habits.map((h) => `「${h.title}」${h.done}/${h.days} 天`).join("，")}。`);

  const { ledger } = r;
  if (ledger.count) {
    const parts = [`支出 ${yuan(ledger.expenseCents)} 元`];
    if (ledger.incomeCents) parts.push(`收入 ${yuan(ledger.incomeCents)} 元`);
    parts.push(`${ledger.recordDays} 天有账目`);
    if (ledger.expenseCents) {
      parts.push(`日均 ${yuan(Math.round(ledger.expenseCents / sizes.days))} 元`);
      if (ledger.previousDailyCents && ledger.recordDays >= 3) {
        const ratio = ledger.expenseCents / sizes.days / ledger.previousDailyCents;
        if (ratio >= 1.15) parts.push(`比上一期日均多了 ${Math.round((ratio - 1) * 100)}%`);
        else if (ratio <= 0.85) parts.push(`比上一期日均少了 ${Math.round((1 - ratio) * 100)}%`);
      }
      const top = ledger.byCategory[0];
      if (top) parts.push(ledger.byCategory.length > 1 ? `花得最多的是${top.category}（${yuan(top.amountCents)} 元，占 ${top.percent}%）` : `都花在${top.category}上`);
    }
    notes.push(`${parts.join("，")}。`);
  }

  const { health } = r;
  if (health.days || health.workoutMinutes) {
    const parts: string[] = [];
    if (health.avgSteps !== null) parts.push(`平均每天 ${Math.round(health.avgSteps).toLocaleString("zh-CN")} 步`);
    if (health.avgSleepHours !== null) parts.push(`平均睡 ${round1(health.avgSleepHours)} 小时${health.avgSleepHours < settings.profile.targets.sleepHours - 0.5 ? `，比 ${settings.profile.targets.sleepHours} 小时的目标少` : ""}`);
    if (health.workoutMinutes) parts.push(`运动共 ${fmtMinutes(health.workoutMinutes)}`);
    notes.push(`${health.days} 天有身体数据：${parts.join("，")}。`);
  }

  if (r.reviews.count) notes.push(`写过 ${r.reviews.count} 天的总结，平均 ${r.reviews.avgScore} 分${r.reviews.best ? `，最好是 ${fmtDateCN(r.reviews.best.date)}（${r.reviews.best.score} 分）` : ""}。`);
  if (r.diaryCount) notes.push(`写了 ${r.diaryCount} 篇日记。`);
  for (const goal of r.goals) {
    if (goal.total) notes.push(`目标「${goal.title}」走完了 ${goal.done}/${goal.total} 步${goal.next ? `，下一步是 ${fmtDateCN(goal.next.date)} 的「${goal.next.title}」${goal.next.overdue ? "（日子已经过了）" : ""}` : ""}。`);
    else notes.push(`目标「${goal.title}」还没有拆出步骤，可以在助手里说「帮我把它拆成几步」。`);
  }
  return notes;
}
