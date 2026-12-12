// 账目的存取与汇总。金额一律以"分"的整数保存。
import { AppError } from "./errors";
import { newId, nowIso } from "./ids";
import type { Store } from "./store";
import { normalizeDateInput, parseDateKey, toDateKey, todayLocal } from "../shared/dates";
import type { LedgerMonthTotal, LedgerSummary } from "../shared/api";
import { LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, toCents, transactionInputSchema } from "../shared/schemas";
import type { Transaction, TransactionType } from "../shared/schemas";

const newestFirst = (a: Transaction, b: Transaction) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

/** 已有分类之外的名字归到"其他" */
export function normalizeCategory(type: TransactionType, category: string): string {
  const known = type === "expense" ? LEDGER_EXPENSE_CATEGORIES : LEDGER_INCOME_CATEGORIES;
  return (known as readonly string[]).includes(category) ? category : "其他";
}

export async function listTransactions(store: Store, from: string, to: string): Promise<Transaction[]> {
  return (await store.ledger.all()).filter((t) => t.date >= from && t.date <= to).sort(newestFirst);
}

export async function getTransaction(store: Store, id: string): Promise<Transaction | null> {
  return (await store.ledger.get(id)) ?? null;
}

export async function insertTransaction(store: Store, input: unknown, source: Transaction["source"] = "manual"): Promise<Transaction> {
  const parsed = transactionInputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new AppError(issue ? `${issue.path[issue.path.length - 1] === "amount" ? "金额" : "内容"}不合法` : "这笔账的内容不合法");
  }
  const clean = parsed.data;
  const now = nowIso();
  const row: Transaction = {
    id: newId("tx"),
    type: clean.type,
    amountCents: toCents(clean.amount),
    category: normalizeCategory(clean.type, clean.category),
    account: clean.account,
    note: clean.note,
    date: normalizeDateInput(clean.date ?? "", todayLocal()),
    source,
    createdAt: now,
    updatedAt: now,
  };
  await store.ledger.put(row);
  return row;
}

export async function updateTransaction(store: Store, id: string, rawPatch: unknown): Promise<Transaction | null> {
  const row = await store.ledger.get(id);
  if (!row) return null;
  const parsed = transactionInputSchema.safeParse({ ...row, amount: row.amountCents / 100, ...((rawPatch ?? {}) as Record<string, unknown>) });
  if (!parsed.success) throw new AppError("这笔账的内容不合法");
  const clean = parsed.data;
  const next: Transaction = {
    ...row,
    type: clean.type,
    amountCents: toCents(clean.amount),
    category: normalizeCategory(clean.type, clean.category),
    account: clean.account,
    note: clean.note,
    date: normalizeDateInput(clean.date ?? row.date, todayLocal()),
    updatedAt: nowIso(),
  };
  await store.ledger.put(next);
  return next;
}

export async function deleteTransaction(store: Store, id: string): Promise<boolean> {
  return store.ledger.delete(id);
}

/** 一段时间内的收支合计，以及支出按分类的排行 */
export function summarizeLedger(transactions: Transaction[]): LedgerSummary {
  let expense = 0;
  let income = 0;
  const byCategory = new Map<string, { amountCents: number; count: number }>();
  for (const t of transactions) {
    if (t.type === "expense") {
      expense += t.amountCents;
      const slot = byCategory.get(t.category) ?? { amountCents: 0, count: 0 };
      slot.amountCents += t.amountCents;
      slot.count += 1;
      byCategory.set(t.category, slot);
    } else {
      income += t.amountCents;
    }
  }
  return {
    expenseCents: expense,
    incomeCents: income,
    balanceCents: income - expense,
    count: transactions.length,
    byCategory: [...byCategory.entries()]
      .map(([category, slot]) => ({ category, ...slot, percent: expense ? Math.round((slot.amountCents / expense) * 100) : 0 }))
      .sort((a, b) => b.amountCents - a.amountCents),
  };
}

/** 截止 endDate 的最近 months 个自然月的月度收支，按月份从早到晚 */
export async function monthlyTotals(store: Store, months: number, endDate = todayLocal()): Promise<LedgerMonthTotal[]> {
  const all = await store.ledger.all();
  const out: LedgerMonthTotal[] = [];
  // 按自然月往回数；每个月的天数不一样，不能用"30 天一步"
  const last = parseDateKey(endDate);
  for (let i = months - 1; i >= 0; i--) {
    const month = toDateKey(new Date(last.getFullYear(), last.getMonth() - i, 1)).slice(0, 7);
    const mine = all.filter((t) => t.date.startsWith(month));
    out.push({
      month,
      expenseCents: mine.filter((t) => t.type === "expense").reduce((n, t) => n + t.amountCents, 0),
      incomeCents: mine.filter((t) => t.type === "income").reduce((n, t) => n + t.amountCents, 0),
    });
  }
  return out;
}
