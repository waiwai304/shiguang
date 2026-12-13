import { z } from "zod";
import { addDays } from "./dates";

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
