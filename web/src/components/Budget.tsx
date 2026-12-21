// 记账页上的预算卡，和“预算与周期账单”弹层：每月能花多少、每月固定要付的那几笔。
// 预算和周期账单都只存在本机；自动记账是打开拾光时在本机完成的。
import { useState } from "react";
import { ChevronRight, Plus, Trash2, Wallet } from "lucide-react";
import { useBudget, useDeleteBill, useSaveBill, useSetBudget } from "../hooks";
import { budgetView, diffDays, dueDateOf, LEDGER_COLORS, LEDGER_EXPENSE_CATEGORIES, todayLocal, type RecurringBill } from "../shared";
import { Button, Card, Field, Select, Sheet, TextInput, toast, useConfirm } from "./ui";

/** 千分位、两位小数的金额，不带符号 */
const yuan = (cents: number) => (cents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 用掉到这个比例就开始提醒 */
const TIGHT_PERCENT = 80;
/** 每月几号：1 到 28，避开大小月和二月 */
const DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

/** 这一条周期账单在本月是什么情况，接在副标题后面。这个月记过的（或者加进来时付款日已经过了、不补记的）写下一次是哪天 */
function billStatus(bill: RecurringBill, today: string): string {
  const [year, month] = today.slice(0, 7).split("-").map(Number);
  if (bill.lastPosted !== null && today.startsWith(bill.lastPosted)) return `下次 ${month === 12 ? `${year + 1} 年 1` : month + 1} 月 ${bill.day} 号`;
  const days = diffDays(today, dueDateOf(bill.day, today.slice(0, 7)));
  if (days === 0) return "今天记上";
  return days > 0 ? `${days} 天后记上` : "";
}

/** 记账页合计下面那张卡：这个月的预算还剩多少；没设过预算时是一行入口 */
export function BudgetCard({ month, spentCents }: { month: string; spentCents: number }) {
  const budget = useBudget();
  const [open, setOpen] = useState(false);
  const monthlyCents = budget.data?.monthlyCents ?? 0;
  const bills = budget.data?.bills ?? [];
  const view = budgetView(month, monthlyCents, spentCents, todayLocal());
  const over = view.leftCents < 0;
  const tight = !over && (view.usedPercent ?? 0) >= TIGHT_PERCENT;
  const used = Math.min(100, view.usedPercent ?? 0);

  return (
    <>
      <Card
        onClick={() => {
          if (budget.data) setOpen(true);
        }}
        label="预算与周期账单"
        className="px-5 py-4"
        testId="ledger-budget"
      >
        {monthlyCents > 0 ? (
          <>
            <div className="flex items-baseline justify-between gap-3">
              <span className="flex items-center gap-2 text-[13px] font-medium text-ink-soft">
                <Wallet className="size-4" />
                每月预算 {yuan(monthlyCents)}
              </span>
              <span className={`shrink-0 font-num text-[17px] ${over || tight ? "text-accent-deep" : "text-ink"}`}>{over ? `超了 ${yuan(-view.leftCents)}` : `还能花 ${yuan(view.leftCents)}`}</span>
            </div>
            <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="预算已经用掉的部分" aria-valuemin={0} aria-valuemax={100} aria-valuenow={used}>
              <div className="h-full rounded-full transition-all duration-700" style={{ width: `${used}%`, background: over || tight ? "var(--color-accent-deep)" : "var(--color-accent)" }} />
            </div>
            <div className="mt-2 flex items-center justify-between gap-3 text-[12px] text-ink-faint">
              <span>
                已经用了 {view.usedPercent}%
                {!over && view.perDayCents !== null && <span> · 每天还能花 {yuan(view.perDayCents)}</span>}
              </span>
              <span className="flex shrink-0 items-center gap-1">
                {bills.length > 0 ? `${bills.length} 笔周期账单` : "周期账单"}
                <ChevronRight className="size-3.5" />
              </span>
            </div>
          </>
        ) : (
          <div className="flex items-center gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-paper-deep text-ink-soft">
              <Wallet className="size-[18px]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-[15px] font-medium">每月预算</div>
              <div className="text-[12px] text-ink-faint">设一个数，记着记着就知道这个月还剩多少</div>
            </div>
            <ChevronRight className="size-4 shrink-0 text-ink-faint" />
          </div>
        )}
      </Card>
      <BudgetSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function BudgetSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  /** 正在添加或修改的那一条周期账单；null 是在看预算和列表 */
  const [editing, setEditing] = useState<RecurringBill | "new" | null>(null);
  const close = () => {
    setEditing(null);
    onClose();
  };
  return (
    <Sheet open={open} onClose={close} title={editing === "new" ? "添加周期账单" : editing ? "修改周期账单" : "预算与周期账单"} hint={editing ? undefined : "预算只算支出。周期账单到了那一天，打开拾光时会自动记进账本。"}>
      {open && <BudgetSheetBody editing={editing} onEdit={setEditing} />}
    </Sheet>
  );
}

function BudgetSheetBody({ editing, onEdit }: { editing: RecurringBill | "new" | null; onEdit: (next: RecurringBill | "new" | null) => void }) {
  const budget = useBudget();
  const setBudget = useSetBudget();
  const today = todayLocal();
  const monthlyCents = budget.data?.monthlyCents ?? 0;
  const bills = [...(budget.data?.bills ?? [])].sort((a, b) => a.day - b.day);
  const [amount, setAmount] = useState(monthlyCents ? String(monthlyCents / 100) : "");

  const save = async () => {
    const text = amount.trim();
    const value = Math.round(Number(text) * 100) / 100;
    if (!text || !Number.isFinite(value) || value <= 0) return toast("预算要大于 0", "error");
    if (value > 1_000_000) return toast("预算太大了，核对一下", "error");
    try {
      await setBudget.mutateAsync(Math.round(value * 100));
      toast("预算保存好了", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能保存", "error");
    }
  };

  const clear = async () => {
    try {
      await setBudget.mutateAsync(0);
      setAmount("");
      toast("已经不设预算了");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能保存", "error");
    }
  };

  if (editing) return <BillForm bill={editing} onDone={() => onEdit(null)} />;

  return (
    <div>
      <div className="mb-2 text-[13px] font-medium text-ink-soft">每月预算</div>
      <div className="flex items-center gap-2">
        <div className="flex h-12 flex-1 items-center gap-2 rounded-[12px] border border-line bg-paper px-3.5 focus-within:border-ink/40">
          <span className="font-num text-[16px] text-ink-soft">¥</span>
          <input
            type="number"
            inputMode="decimal"
            min="0"
            step="100"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0"
            aria-label="每月预算"
            className="h-full w-full bg-transparent font-num text-[20px] text-ink outline-none placeholder:text-ink-faint/60"
          />
        </div>
        <Button variant="ink" onClick={save} loading={setBudget.isPending} disabled={!amount.trim()}>
          保存
        </Button>
      </div>
      <div className="mt-2 flex min-h-6 items-center justify-between gap-3 text-[12px] text-ink-faint">
        <span>{monthlyCents > 0 ? `现在是每月 ${yuan(monthlyCents)}` : "还没有设预算"}</span>
        {monthlyCents > 0 && (
          <button type="button" onClick={clear} className="shrink-0 text-ink-soft underline-offset-2 hover:text-ink">
            不设预算
          </button>
        )}
      </div>

      <div className="mt-6">
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="text-[13px] font-medium text-ink-soft">周期账单</span>
          <Button variant="outline" size="sm" onClick={() => onEdit("new")}>
            <Plus className="size-4" />
            添加
          </Button>
        </div>
        {bills.length === 0 ? (
          <p className="text-[13px] leading-relaxed text-ink-faint">还没有周期账单。房租、会员、还款这类每月固定要付的，加进来之后到了日子会自动记上。</p>
        ) : (
          <div className="divide-y divide-line/70 rounded-[14px] border border-line bg-paper/60 px-3" data-testid="budget-bills">
            {bills.map((bill) => {
              const status = billStatus(bill, today);
              return (
                <button key={bill.id} type="button" onClick={() => onEdit(bill)} aria-label={`周期账单：${bill.title}`} className="flex w-full items-center gap-3 py-3 text-left transition active:bg-paper">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px] font-medium">{bill.title}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-ink-faint">
                      <span>每月 {bill.day} 号</span>
                      {status && <span className="text-ink-soft">{status}</span>}
                    </div>
                  </div>
                  {/* 记账的分类（餐饮、居家……）照流水那样写成“色点 + 名字”，不用日程那套标签 */}
                  <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-ink-soft">
                    <span className="size-2 rounded-full" style={{ background: LEDGER_COLORS[bill.category] ?? LEDGER_COLORS.其他 }} />
                    {bill.category}
                  </span>
                  <span className="shrink-0 font-num text-[15px] text-ink">{yuan(bill.amountCents)}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function BillForm({ bill, onDone }: { bill: RecurringBill | "new"; onDone: () => void }) {
  const saveBill = useSaveBill();
  const removeBill = useDeleteBill();
  const confirm = useConfirm();
  const existing = bill === "new" ? null : bill;
  const [title, setTitle] = useState(existing?.title ?? "");
  const [amount, setAmount] = useState(existing ? String(existing.amountCents / 100) : "");
  const [day, setDay] = useState(existing?.day ?? 1);
  const [category, setCategory] = useState(existing?.category ?? "居家");
  const saving = saveBill.isPending || removeBill.isPending;

  const submit = async () => {
    const value = Math.round(Number(amount) * 100) / 100;
    if (!title.trim()) return toast("写一下这笔叫什么", "error");
    if (!amount.trim() || !Number.isFinite(value) || value <= 0) return toast("金额要大于 0", "error");
    if (value > 10_000_000) return toast("金额太大了，核对一下", "error");
    try {
      await saveBill.mutateAsync({ input: { title: title.trim(), amount: value, day, category }, id: existing?.id });
      toast(existing ? "已保存" : "加好了，到了日子会自动记上", "success");
      onDone();
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能保存", "error");
    }
  };

  const del = async () => {
    if (!existing) return;
    if (!(await confirm({ title: "删除这条周期账单？", message: `「${existing.title}」以后不再自动记账。已经记进账本的账目不会动。`, confirmText: "删除", danger: true }))) return;
    try {
      await removeBill.mutateAsync(existing.id);
      toast("已删除");
      onDone();
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  // 新加的这一条，这个月的付款日已经到了（或者过了）：不补记，从下个月开始
  const passedThisMonth = !existing && day <= Number(todayLocal().slice(8, 10));

  return (
    <div className="space-y-5">
      {/* 名称和金额同一行、分类用下拉：整张表单一屏放得下，不用滚到底才看到按钮 */}
      <div className="grid grid-cols-[1fr_150px] gap-3">
        <Field label="名称">
          <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：房租、视频会员" maxLength={24} />
        </Field>
        <Field label="每月多少钱">
          <div className="flex h-11 items-center gap-1.5 rounded-[12px] border border-line bg-paper px-3.5 focus-within:border-ink/40">
            <span className="font-num text-[14px] text-ink-soft">¥</span>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              aria-label="每月多少钱"
              className="h-full w-full min-w-0 bg-transparent font-num text-[18px] text-ink outline-none placeholder:text-ink-faint/60"
            />
          </div>
        </Field>
      </div>

      <div>
        <div className="mb-2 text-[13px] font-medium text-ink-soft">每月几号付</div>
        <div className="grid grid-cols-7 gap-1.5">
          {DAYS.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDay(d)}
              aria-pressed={day === d}
              aria-label={`每月 ${d} 号`}
              className={`grid h-10 place-items-center rounded-[10px] border font-num text-[14px] transition active:scale-95 ${day === d ? "border-ink bg-ink font-medium text-card" : "border-line bg-paper text-ink-soft"}`}
            >
              {d}
            </button>
          ))}
        </div>
        {passedThisMonth && <span className="mt-2 block text-[12px] leading-relaxed text-ink-faint">这个月的这一天已经到了，不补记，从下个月开始自动记。</span>}
      </div>

      <Field label="记在哪个分类">
        <Select value={category} onChange={setCategory} options={LEDGER_EXPENSE_CATEGORIES.map((c) => ({ value: c, label: c }))} />
      </Field>

      <Button variant="ink" block onClick={submit} loading={saving} disabled={!title.trim() || !amount.trim()}>
        {existing ? "保存" : "加进来"}
      </Button>
      {existing && (
        <Button variant="ghost" block onClick={del}>
          <Trash2 className="size-4" />
          删除这条账单
        </Button>
      )}
    </div>
  );
}
