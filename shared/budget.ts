// 预算和周期账单。金额以“分”的整数保存，和账目一致。
import { z } from "zod";

/** 每个月的支出预算。monthlyCents 为 0 表示没有设 */
export const budgetSchema = z.object({
  monthlyCents: z.number().int().min(0).max(100_000_000),
});
export type Budget = z.output<typeof budgetSchema>;

/** 每个月固定要付的一笔：房租、订阅、还款。到了那一天自动记进账本，每条每个月只记一次 */
export const recurringBillSchema = z.object({
  id: z.string(),
  title: z.string().trim().min(1).max(24),
  category: z.string().trim().max(20).default("其他"),
  amountCents: z.number().int().positive(),
  /** 每月几号付（1 到 28，避开大小月和二月） */
  day: z.number().int().min(1).max(28),
  /** 最近一次自动记账是在哪个月（YYYY-MM） */
  lastPosted: z.string().nullable().default(null),
  createdAt: z.string().default(""),
});
export type RecurringBill = z.output<typeof recurringBillSchema>;

/** 用户填写的一条周期账单：金额写的是元 */
export const recurringBillInputSchema = z.object({
  title: z.string().trim().min(1).max(24),
  category: z.string().trim().max(20).default("其他"),
  amount: z.number().positive(),
  day: z.number().int().min(1).max(28),
});
export type RecurringBillInput = z.input<typeof recurringBillInputSchema>;

export interface BudgetView {
  month: string;
  monthlyCents: number;
  spentCents: number;
  leftCents: number;
  /** 已经用掉的百分比；没有设预算时是 null */
  usedPercent: number | null;
  /** 这个月还剩几天（含今天）；看的是已经过去的月份时是 0 */
  daysLeft: number;
  /** 按剩下的日子算，一天还能花多少；没有预算或不是这个月时是 null */
  perDayCents: number | null;
}

/** 某个月的预算用得怎么样。today 是“此刻”，用来看这个月还剩几天 */
export function budgetView(month: string, monthlyCents: number, spentCents: number, today: string): BudgetView {
  const [year, index] = month.split("-").map(Number);
  const daysInMonth = new Date(year, index, 0).getDate();
  const sameMonth = today.startsWith(month);
  const dayOfMonth = sameMonth ? Number(today.slice(8, 10)) : month < today.slice(0, 7) ? daysInMonth + 1 : 1;
  const daysLeft = Math.max(0, daysInMonth - dayOfMonth + 1);
  const leftCents = monthlyCents - spentCents;
  return {
    month,
    monthlyCents,
    spentCents,
    leftCents,
    usedPercent: monthlyCents > 0 ? Math.round((spentCents / monthlyCents) * 100) : null,
    daysLeft,
    perDayCents: monthlyCents > 0 && sameMonth && daysLeft > 0 ? Math.max(0, Math.floor(leftCents / daysLeft)) : null,
  };
}

/** 某个月的第几号，写成这一天的日期 */
export function dueDateOf(day: number, month: string): string {
  return `${month}-${String(day).padStart(2, "0")}`;
}
