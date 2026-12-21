// 倒数日和纪念日：生日、考试、还款日。每年重复的，过了就自动算到下一年。
import { z } from "zod";
import { diffDays, toDateKey } from "./dates";

export const countdownSchema = z.object({
  id: z.string(),
  title: z.string().trim().min(1).max(30),
  date: z.iso.date(),
  /** 每年到这一天都会再来的：生日、纪念日 */
  yearly: z.boolean().default(false),
  note: z.string().trim().max(80).default(""),
  createdAt: z.string().default(""),
});
export type Countdown = z.output<typeof countdownSchema>;

export const countdownInputSchema = countdownSchema.pick({ title: true, date: true, yearly: true, note: true });
export type CountdownInput = z.input<typeof countdownInputSchema>;

export interface CountdownView extends Countdown {
  /** 接下来的一次是哪一天 */
  next: string;
  /** 离接下来那一次还有几天：0 是今天，负数是已经过去了（只在不每年重复的上面出现） */
  days: number;
}

const isLeap = (year: number) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/** 接下来的一次是哪一天。不是每年都过的，过了就停在原来那一天。2 月 29 日的纪念日，平年过 2 月 28 日 */
export function nextOccurrence(item: Pick<Countdown, "date" | "yearly">, today: string): string {
  if (!item.yearly) return item.date;
  const [first, month, day] = item.date.split("-").map(Number);
  for (let year = Math.max(first, Number(today.slice(0, 4))); ; year += 1) {
    const candidate = toDateKey(new Date(year, month - 1, month === 2 && day === 29 && !isLeap(year) ? 28 : day));
    if (candidate >= today) return candidate;
  }
}

export function countdownDays(item: Pick<Countdown, "date" | "yearly">, today: string): number {
  return diffDays(today, nextOccurrence(item, today));
}

/** “还有 5 天”“明天”“就是今天”“已经过去 3 天” */
export function countdownLabel(item: Pick<Countdown, "date" | "yearly">, today: string): string {
  const days = countdownDays(item, today);
  if (days === 0) return "就是今天";
  if (days === 1) return "明天";
  if (days > 0) return `还有 ${days} 天`;
  return `已经过去 ${-days} 天`;
}
