// 本机规则的“提醒”和早晚两条简报：只看这台手机上自己的记录，找出今天值得留意的事。不读通知，不联网。
import type { Notice } from "../shared/api";
import { budgetView, dueDateOf, type BudgetView } from "../shared/budget";
import { countdownDays } from "../shared/countdown";
import { diffDays, todayLocal } from "../shared/dates";
import { habitProgress } from "../shared/habits";
import { yuan } from "../shared/plan";
import { BILL_NOTE, loadBills, loadBudget } from "./budget";
import { loadCountdowns } from "./countdown";
import { dayEvents } from "./events";
import { loadHabitLog } from "./habit-log";
import { listTransactions } from "./ledger";
import type { Store } from "./store";

/** 自动记进去的那一笔，多久之内还算“刚记的” */
export const JUST_POSTED_MS = 30 * 60 * 1000;
/** 预算用掉到这个比例就提醒 */
export const BUDGET_WARN_PERCENT = 80;
/** 一天里有这么多件有钟点的安排还没做，就算排得满了 */
export const BUSY_DAY = 6;
/** 周期账单提前几天提醒 */
export const BILL_SOON_DAYS = 3;

interface Facts {
  budget: BudgetView;
  month: string;
  /** 刚自动记进去的周期账单（这一会儿之内创建的） */
  justPosted: string[];
  /** 这几天就要付、这个月还没记的周期账单 */
  bills: Array<{ title: string; amountCents: number; days: number }>;
  countdownToday: string[];
  countdownTomorrow: string[];
  /** 今天还没打卡的习惯里，已经连着打了三天以上的 */
  habitsAtRisk: string[];
  habitCount: number;
  habitPending: number;
  pending: number;
  timedPending: number;
  done: number;
  total: number;
}

async function gather(store: Store, today: string, now: number): Promise<Facts> {
  const month = today.slice(0, 7);
  const [budget, bills, countdowns, habits, events, transactions] = await Promise.all([
    loadBudget(store),
    loadBills(store),
    loadCountdowns(store),
    loadHabitLog(store),
    dayEvents(store, today),
    listTransactions(store, `${month}-01`, `${month}-31`),
  ]);
  const spent = transactions.filter((t) => t.type === "expense").reduce((n, t) => n + t.amountCents, 0);
  const near = (days: number) => countdowns.filter((item) => countdownDays(item, today) === days).map((item) => item.title);
  return {
    budget: budgetView(month, budget.monthlyCents, spent, today),
    month,
    justPosted: [
      ...new Set(transactions.filter((t) => t.note.startsWith(BILL_NOTE) && now - Date.parse(t.createdAt) < JUST_POSTED_MS).map((t) => t.note.slice(BILL_NOTE.length))),
    ],
    bills: bills
      .filter((bill) => bill.lastPosted !== month)
      .map((bill) => ({ title: bill.title, amountCents: bill.amountCents, days: diffDays(today, dueDateOf(bill.day, month)) }))
      .filter((bill) => bill.days >= 0 && bill.days <= BILL_SOON_DAYS),
    countdownToday: near(0),
    countdownTomorrow: near(1),
    habitsAtRisk: habits.filter((habit) => {
      const progress = habitProgress(habit, today);
      return !progress.done && progress.streak >= 3;
    }).map((habit) => habit.title),
    habitCount: habits.length,
    habitPending: habits.filter((habit) => !habit.dates.includes(today)).length,
    pending: events.filter((e) => e.status === "pending").length,
    timedPending: events.filter((e) => e.status === "pending" && !e.untimed).length,
    done: events.filter((e) => e.status === "done").length,
    total: events.length,
  };
}

/** 今天值得留意的事，要紧的排在前面 */
export async function buildNotices(store: Store, today = todayLocal(), now = Date.now()): Promise<Notice[]> {
  const f = await gather(store, today, now);
  const out: Notice[] = [];
  for (const [index, title] of f.justPosted.entries()) {
    out.push({ id: `posted:${index}`, kind: "posted", text: `周期账单自动记了一笔：${title}。记错了就到记账页改掉`, where: "ledger" });
  }
  if (f.budget.monthlyCents > 0) {
    if (f.budget.leftCents < 0) out.push({ id: "budget", kind: "budget", text: `这个月的预算已经超了 ${yuan(-f.budget.leftCents)} 元`, where: "ledger" });
    else if ((f.budget.usedPercent ?? 0) >= BUDGET_WARN_PERCENT) {
      out.push({ id: "budget", kind: "budget", text: `这个月的预算用掉了 ${f.budget.usedPercent}%，还能花 ${yuan(f.budget.leftCents)} 元，过 ${f.budget.daysLeft} 天`, where: "ledger" });
    }
  }
  for (const title of f.habitsAtRisk.slice(0, 2)) {
    out.push({ id: `habit:${title}`, kind: "habit", text: `「${title}」连着打了好几天卡了，今天还没打`, where: "habits" });
  }
  for (const bill of f.bills) {
    const amount = `${yuan(bill.amountCents)} 元`;
    out.push({
      id: `bill:${bill.title}`,
      kind: "bill",
      text: bill.days === 0 ? `${bill.title}今天要付，${amount}` : `${bill.title}还有 ${bill.days} 天到期，${amount}`,
      where: "ledger",
    });
  }
  for (const title of f.countdownToday) out.push({ id: `countdown:${title}`, kind: "countdown", text: `今天是${title}`, where: "countdown" });
  for (const title of f.countdownTomorrow) out.push({ id: `countdown:${title}`, kind: "countdown", text: `明天是${title}`, where: "countdown" });
  if (f.timedPending >= BUSY_DAY) out.push({ id: "schedule", kind: "schedule", text: `今天还有 ${f.timedPending} 项有钟点的安排，比平时满，忙不过来可以挪一挪`, where: "events" });
  return out;
}

/** 早晚两条简报的全文：先说本机记录里看得到的事实（最多三句），最后一句是接下来能做的一件事 */
export async function briefLines(store: Store, today = todayLocal(), now = Date.now()): Promise<{ morning: string; evening: string }> {
  const f = await gather(store, today, now);
  // 先说是今天的事（安排、倒数日、要付的账），再说习惯和预算
  const morning: string[] = [f.pending ? `今天有 ${f.pending} 项安排` : "今天还没有安排"];
  for (const title of f.countdownToday.slice(0, 1)) morning.push(`今天是${title}`);
  for (const title of f.countdownTomorrow.slice(0, 1)) morning.push(`明天是${title}`);
  for (const title of f.justPosted.slice(0, 1)) morning.push(`${title}已经自动记账`);
  for (const bill of f.bills.filter((item) => item.days === 0).slice(0, 1)) morning.push(`${bill.title}今天要付`);
  if (f.habitCount) morning.push(f.habitPending ? `${f.habitPending} 个习惯还没打卡` : "习惯都打过卡了");
  if (f.budget.monthlyCents > 0) morning.push(f.budget.leftCents < 0 ? `预算超了 ${yuan(-f.budget.leftCents)} 元` : `本月还能花 ${yuan(f.budget.leftCents)} 元`);

  const evening: string[] = [];
  if (f.total) evening.push(f.pending ? `今天的安排做完了 ${f.done} 项，还有 ${f.pending} 项` : "今天的安排都做完了");
  if (f.habitCount) evening.push(f.habitPending ? `${f.habitPending} 个习惯还没打卡` : "习惯都打了卡");
  const tail = "花一分钟写写今天的总结";
  return {
    morning: `${morning.slice(0, 3).join("，")}，${f.pending ? "打开看看先做哪一件" : "想说点什么可以直接告诉我"}`,
    evening: evening.length ? `${evening.join("，")}。${tail}` : tail,
  };
}
