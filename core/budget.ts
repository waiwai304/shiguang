// 预算和周期账单：都存在本机的 kv 里。周期账单到了日子自动记一笔，每条每个月只记一次。
import { z } from "zod";
import { budgetSchema, dueDateOf, recurringBillInputSchema, recurringBillSchema, type Budget, type RecurringBill } from "../shared/budget";
import { LEDGER_EXPENSE_CATEGORIES, toCents, type Transaction } from "../shared/schemas";
import { todayLocal } from "../shared/dates";
import { insertTransaction } from "./ledger";
import { newId, nowIso } from "./ids";
import { AppError } from "./errors";
import type { Store } from "./store";

const BUDGET_KEY = "budget";
const BILLS_KEY = "recurringBills";
export const NO_BUDGET: Budget = { monthlyCents: 0 };

/** 自动记账时写在这一笔的备注里；界面和本机规则靠它认出周期账单 */
export const BILL_NOTE = "周期账单：";

const monthOf = (day: string) => day.slice(0, 7);

export async function loadBudget(store: Store): Promise<Budget> {
  const parsed = budgetSchema.safeParse(await store.kv.get(BUDGET_KEY));
  return parsed.success ? parsed.data : NO_BUDGET;
}

export async function loadBills(store: Store): Promise<RecurringBill[]> {
  const rows = await store.kv.get(BILLS_KEY);
  if (rows == null) return [];
  const parsed = z.array(recurringBillSchema).safeParse(rows);
  if (!parsed.success) throw new AppError("周期账单的记录读不出来，请先从备份恢复");
  return parsed.data;
}

export async function saveBudget(store: Store, monthlyCents: number): Promise<void> {
  const parsed = budgetSchema.safeParse({ monthlyCents });
  if (!parsed.success) throw new AppError("预算的金额不合法");
  await store.kv.set(BUDGET_KEY, parsed.data);
}

/** 加一条周期账单，或者改已有的那条 */
export async function saveBill(store: Store, input: unknown, id?: string): Promise<RecurringBill> {
  const parsed = recurringBillInputSchema.safeParse(input);
  if (!parsed.success) throw new AppError("周期账单要写清名称、金额和每月几号（1 到 28）");
  const { title, amount, day } = parsed.data;
  const category = (LEDGER_EXPENSE_CATEGORIES as readonly string[]).includes(parsed.data.category) ? parsed.data.category : "其他";
  const bills = await loadBills(store);
  const index = id ? bills.findIndex((bill) => bill.id === id) : -1;
  if (id && index < 0) throw new AppError("没有找到这条周期账单");
  const existing = bills[index];
  const today = todayLocal();
  const bill: RecurringBill = {
    id: existing?.id ?? newId("bill"),
    title,
    category,
    amountCents: toCents(amount),
    day,
    // 新加的这一条，这个月的付款日已经到了（或者过了）就不补记：这一天多半已经手动记过，从下个月开始自动记
    lastPosted: existing ? existing.lastPosted : dueDateOf(day, monthOf(today)) <= today ? monthOf(today) : null,
    createdAt: existing?.createdAt || nowIso(),
  };
  if (existing) bills[index] = bill;
  else bills.push(bill);
  await store.kv.set(BILLS_KEY, bills);
  return bill;
}

export async function deleteBill(store: Store, id: string): Promise<boolean> {
  const bills = await loadBills(store);
  const index = bills.findIndex((bill) => bill.id === id);
  if (index < 0) return false;
  bills.splice(index, 1);
  await store.kv.set(BILLS_KEY, bills);
  return true;
}

/** 这个月这一条该不该记：日子到了，而且这个月还没记过 */
export function billDueThisMonth(bill: Pick<RecurringBill, "day" | "lastPosted">, today: string): string | null {
  const month = monthOf(today);
  const due = dueDateOf(bill.day, month);
  return bill.lastPosted !== month && due <= today ? due : null;
}

/** 到了日子的周期账单自动记进账本。应用打开时调一次。返回这一次记了哪几笔 */
export async function applyRecurringBills(store: Store, today = todayLocal()): Promise<Array<{ bill: RecurringBill; transaction: Transaction }>> {
  const bills = await loadBills(store);
  const posted: Array<{ bill: RecurringBill; transaction: Transaction }> = [];
  for (const [index, bill] of bills.entries()) {
    const due = billDueThisMonth(bill, today);
    if (!due) continue;
    const transaction = await insertTransaction(store, { type: "expense", amount: bill.amountCents / 100, category: bill.category, note: `${BILL_NOTE}${bill.title}`, date: due }, "manual");
    bills[index] = { ...bill, lastPosted: today.slice(0, 7) };
    posted.push({ bill, transaction });
  }
  if (posted.length) await store.kv.set(BILLS_KEY, bills);
  return posted;
}

/** 备份里的预算和周期账单。replace 时以备份为准；合并时预算只在没设过的时候才带进来 */
export async function restoreBudget(store: Store, budget: Budget | undefined, bills: RecurringBill[] | undefined, replace: boolean): Promise<number> {
  let count = 0;
  if (budget && (replace || (await loadBudget(store)).monthlyCents === 0)) {
    await saveBudget(store, budget.monthlyCents);
    count += 1;
  }
  if (bills) {
    const mine = replace ? [] : await loadBills(store);
    const byId = new Map(mine.map((bill) => [bill.id, bill]));
    for (const bill of bills) {
      const existing = byId.get(bill.id);
      // 两边都有的：保留本机记着的“上一次记账在哪个月”，免得同一个月再记一遍
      byId.set(bill.id, existing ? { ...bill, lastPosted: existing.lastPosted } : bill);
      count += 1;
    }
    await store.kv.set(BILLS_KEY, [...byId.values()]);
  }
  return count;
}
