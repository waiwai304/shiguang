import { z } from "zod";
import { addDays, diffDays } from "./dates";

export const habitTitleSchema = z.string().trim().min(1).max(24).regex(/^[^\r\n]+$/);
export const habitLogSchema = z.object({
  title: habitTitleSchema,
  dates: z.array(z.iso.date()).transform((dates) => [...new Set(dates)].sort()),
});
export type HabitLog = z.output<typeof habitLogSchema>;

export function habitKey(title: string): string {
  return title.replace(/\s+/g, "").toLowerCase();
}

/** 今天还没打卡时，连续天数算到昨天，今天结束后才会断。 */
export function habitProgress(habit: HabitLog, today: string) {
  const dates = new Set(habit.dates);
  const done = dates.has(today);
  let streak = 0;
  for (let day = done ? today : addDays(today, -1); dates.has(day); day = addDays(day, -1)) streak += 1;
  const start = addDays(today, -6);
  const week = habit.dates.filter((date) => date >= start && date <= today).length;
  return { title: habit.title, done, week, streak };
}

/** 一串日期里最长的一段连着的天数 */
export function bestStreak(dates: readonly string[]): number {
  let best = 0;
  let run = 0;
  let previous = "";
  for (const day of [...dates].sort()) {
    run = previous && diffDays(previous, day) === 1 ? run + 1 : 1;
    best = Math.max(best, run);
    previous = day;
  }
  return best;
}

export interface HabitStats {
  /** 一共有几个习惯 */
  habits: number;
  /** 累计打卡多少次 */
  total: number;
  /** 任何一个习惯最长连着打过多少天 */
  best: number;
}

/** 成就卡片看的就是这三个数 */
export function habitStats(log: readonly HabitLog[]): HabitStats {
  let total = 0;
  let best = 0;
  for (const habit of log) {
    total += habit.dates.length;
    best = Math.max(best, bestStreak(habit.dates));
  }
  return { habits: log.length, total, best };
}

export interface HabitMilestone {
  id: "first" | "three" | `streak${number}` | `total${number}`;
  title: string;
  /** 做到的那一天；还没做到是 null */
  at: string | null;
  /** 还没做到时差多少 */
  hint: string;
}

/**
 * 成就卡片上的那几枚：第一次打卡、有一个习惯连着打了 3 / 7 / 30 / 100 天、累计打了 100 / 500 次、同时坚持三个习惯。
 * 只看这台手机上的打卡记录，不联网、不比较别人。
 */
export function habitMilestones(log: readonly HabitLog[]): HabitMilestone[] {
  // 每个习惯第一次连到 n 天是哪一天；几个习惯里取最早的那一天
  const streakDate = (n: number): string | null => {
    let found: string | null = null;
    for (const habit of log) {
      let run = 0;
      let previous = "";
      for (const day of habit.dates) {
        run = previous && diffDays(previous, day) === 1 ? run + 1 : 1;
        if (run >= n && (found === null || day < found)) found = day;
        previous = day;
      }
    }
    return found;
  };
  const stats = habitStats(log);
  const checked = log.filter((habit) => habit.dates.length > 0);
  const checks = log.flatMap((habit) => habit.dates.map((date) => ({ date, title: habit.title }))).sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title, "zh-CN"));
  const nth = (n: number): string | null => (checks.length >= n ? checks[n - 1].date : null);
  const streak = (n: number): HabitMilestone => {
    const at = streakDate(n);
    return { id: `streak${n}`, title: `连着打卡 ${n} 天`, at, hint: stats.best ? `最长连过 ${stats.best} 天` : "还没连过" };
  };
  const total = (n: number): HabitMilestone => ({ id: `total${n}`, title: `累计打卡 ${n} 次`, at: nth(n), hint: `还差 ${n - stats.total} 次` });
  const firsts = checked.map((habit) => habit.dates[0]).sort();
  return [
    { id: "first", title: "第一次打卡", at: firsts[0] ?? null, hint: "打过一次卡就有" },
    streak(3),
    streak(7),
    streak(30),
    streak(100),
    total(100),
    total(500),
    { id: "three", title: "同时坚持三个习惯", at: firsts[2] ?? null, hint: firsts.length ? `现在有 ${firsts.length} 个打过卡的` : "先加一个习惯" },
  ];
}
