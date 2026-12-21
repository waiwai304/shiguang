// "记账"页。这一页的主角是当月的支出和每一笔流水；近几个月的对比、分类排行是看完流水才会想看的，收在「分析」那一段里。
// 可以在这里手动记，也可以直接跟助手说"午饭 32"，由它记好、等你确认。
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { Award, Briefcase, Bus, ChevronLeft, ChevronRight, Dumbbell, Film, Gift, GraduationCap, Home, Laptop, Plane, Plus, RotateCcw, ShoppingBag, Smartphone, Sparkles, Stethoscope, Tag, Trash2, TrendingUp, Utensils } from "lucide-react";
import { useNav } from "../App";
import { useCreateTransaction, useDeleteTransaction, useLedger, useUpdateTransaction } from "../hooks";
import { LEDGER_ACCOUNTS, LEDGER_COLORS, LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, relativeDateLabel, todayLocal, weekdayLabel, type Transaction, type TransactionType } from "../shared";
import { toast, Button, Card, Empty, Field, SectionTitle, Segmented, Sheet, TextInput, useConfirm } from "../components/ui";
import { BudgetCard } from "../components/Budget";

const CATEGORY_ICONS: Record<string, typeof Plus> = {
  餐饮: Utensils,
  交通: Bus,
  购物: ShoppingBag,
  居家: Home,
  娱乐: Film,
  医疗: Stethoscope,
  教育: GraduationCap,
  人情: Gift,
  旅行: Plane,
  运动: Dumbbell,
  通讯: Smartphone,
  其他: Tag,
  工资: Briefcase,
  奖金: Award,
  红包: Gift,
  兼职: Laptop,
  理财: TrendingUp,
  退款: RotateCcw,
};

const monthLabel = (month: string) => `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;

function shiftMonth(month: string, delta: number): string {
  const [year, index] = month.split("-").map(Number);
  const first = new Date(year, index - 1 + delta, 1);
  return `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}`;
}

/** 千分位、两位小数的金额，不带符号 */
const yuan = (cents: number) => (cents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 记一笔悬浮按钮的位置（CSS 像素，屏幕左上角原点）。存在本机，下一次打开还在那里 */
const FAB_POS_KEY = "shiguang-ledger-fab";

function readFabPos(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(FAB_POS_KEY);
    if (!raw) return null;
    const pos = JSON.parse(raw) as { x?: unknown; y?: unknown };
    return typeof pos.x === "number" && typeof pos.y === "number" ? { x: pos.x, y: pos.y } : null;
  } catch {
    return null;
  }
}

function CategoryIcon({ category, selected = false }: { category: string; selected?: boolean }) {
  const Icon = CATEGORY_ICONS[category] ?? Tag;
  const color = LEDGER_COLORS[category] ?? LEDGER_COLORS.其他;
  // 选中时底色是墨色，图标圆片改成实色，否则深色叠深色看不清
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-full" style={selected ? { background: color, color: "#ffffff" } : { background: `${color}24`, color }}>
      <Icon className="size-5" strokeWidth={1.8} />
    </span>
  );
}

function Segment({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: Array<{ value: string; label: string }> }) {
  return (
    <div className="flex rounded-full border border-line bg-paper p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={value === o.value}
          className={`rounded-full px-3 py-1 text-[12px] transition ${value === o.value ? "bg-card font-medium text-ink shadow-card" : "text-ink-soft"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function LedgerPage() {
  const { askAssistant } = useNav();
  const today = todayLocal();
  const currentMonth = today.slice(0, 7);
  const [month, setMonth] = useState(currentMonth);
  const [filter, setFilter] = useState<"all" | TransactionType>("all");
  // 这一段看什么：明细（流水）是主角，分析（近几个月、分类排行）要看的时候再切过去
  const [view, setView] = useState<"list" | "analysis">("list");
  const [editing, setEditing] = useState<Transaction | "new" | null>(null);
  // 记一笔的悬浮按钮：按住可以拖到屏幕上顺手的位置，松手记住，下一次打开还在那里
  const [fabPos, setFabPos] = useState(readFabPos);
  const [fabDragging, setFabDragging] = useState(false);
  const fabRef = useRef<HTMLButtonElement>(null);
  const fabDrag = useRef<{ pointerId: number; startX: number; startY: number; baseX: number; baseY: number } | null>(null);
  const fabMoved = useRef(false);

  /** 把按钮按在屏幕里：左右贴边留 8px，上从内容顶开始，下到导航栏上面 */
  const clampFab = (x: number, y: number, w: number, h: number) => {
    const topEdge = (parseFloat(getComputedStyle(document.querySelector(".app-shell") ?? document.documentElement).paddingTop) || 0) + 8;
    return {
      x: Math.min(Math.max(8, x), Math.max(8, window.innerWidth - w - 8)),
      y: Math.min(Math.max(topEdge, y), Math.max(topEdge, window.innerHeight - h - 8)),
    };
  };

  const onFabPointerDown = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const button = fabRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    fabDrag.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, baseX: rect.left, baseY: rect.top };
    button.setPointerCapture(e.pointerId);
  };

  const onFabPointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = fabDrag.current;
    const button = fabRef.current;
    if (!drag || !button || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!fabDragging && Math.hypot(dx, dy) < 6) return;
    if (!fabDragging) setFabDragging(true);
    setFabPos(clampFab(drag.baseX + dx, drag.baseY + dy, button.offsetWidth, button.offsetHeight));
  };

  const onFabPointerUp = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = fabDrag.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    fabDrag.current = null;
    if (!fabDragging) return;
    setFabDragging(false);
    fabMoved.current = true;
    setFabPos((pos) => {
      if (pos) {
        try {
          localStorage.setItem(FAB_POS_KEY, JSON.stringify(pos));
        } catch {
          // 私下模式写不进 localStorage：只是位置不记住，别的都不影响
        }
      }
      return pos;
    });
  };

  // 转屏幕或换窗口大小之后，把记住的位置拉回屏幕里
  useEffect(() => {
    const onResize = () => {
      const button = fabRef.current;
      setFabPos((pos) => (pos && button ? clampFab(pos.x, pos.y, button.offsetWidth, button.offsetHeight) : pos));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const ledger = useLedger(`${month}-01`, `${month}-31`, 6);
  const data = ledger.data;
  const rows = useMemo(() => (data?.transactions ?? []).filter((t) => filter === "all" || t.type === filter), [data, filter]);
  const groups = groupByDate(rows);
  const maxMonthSpend = Math.max(1, ...(data?.months ?? []).map((m) => m.expenseCents));

  const spend = data?.summary.expenseCents ?? 0;
  const income = data?.summary.incomeCents ?? 0;
  const balance = income - spend;

  const emptyTitle = filter === "expense" ? "这个月还没有支出" : filter === "income" ? "这个月还没有收入" : "这个月还没有记账";

  return (
    <div className="flex flex-col gap-4 pb-24">
      <header className="page-head">
        <h1 className="font-display text-[26px] font-semibold leading-tight">记账</h1>
      </header>

      <div className="grid grid-cols-[auto_1fr_auto] items-center gap-2">
        <div className="flex gap-2">
          <button onClick={() => setMonth(shiftMonth(month, -1))} aria-label="上个月" className="grid size-9 place-items-center rounded-full border border-line bg-card text-ink-soft">
            <ChevronLeft className="size-4" />
          </button>
          <button onClick={() => setMonth(shiftMonth(month, 1))} disabled={month >= currentMonth} aria-label="下个月" className="grid size-9 place-items-center rounded-full border border-line bg-card text-ink-soft disabled:opacity-35">
            <ChevronRight className="size-4" />
          </button>
        </div>
        <div className="text-center font-display text-[18px] font-semibold">{monthLabel(month)}</div>
        <div className="w-[58px] text-right">
          {month !== currentMonth && (
            <button onClick={() => setMonth(currentMonth)} className="text-[13px] text-ink-soft">
              回本月
            </button>
          )}
        </div>
      </div>

      {/* 同一页里相关的两块内容用分段切换：明细在前（默认），分析在后 */}
      <Segmented label="记账页的内容" value={view} onChange={setView} options={[{ value: "list", label: "明细" }, { value: "analysis", label: "分析" }]} />

      {/* 这个月的收支：支出是主角（字最大），收入和结余陪在右边 */}
      <Card className="flex items-end justify-between gap-4 px-5 py-4" testId="ledger-totals">
        <div className="min-w-0">
          <div className="text-[12px] text-ink-soft">这个月的支出</div>
          <div className="mt-1.5 truncate font-num text-[34px] leading-none tracking-tight">{data ? yuan(spend) : "—"}</div>
        </div>
        <div className="flex shrink-0 flex-col gap-1.5 text-right">
          <div>
            <span className="text-[12px] text-ink-soft">收入 </span>
            <span className="font-num text-[15px] text-good">{data ? `+${yuan(income)}` : "—"}</span>
          </div>
          <div>
            <span className="text-[12px] text-ink-soft">结余 </span>
            <span className={`font-num text-[15px] ${balance < 0 ? "text-accent-deep" : "text-ink-soft"}`}>{data ? `${balance < 0 ? "−" : ""}${yuan(Math.abs(balance))}` : "—"}</span>
          </div>
        </div>
      </Card>

      {/* 这个月的预算还剩多少；没设过预算时是一行入口，点进去设预算、管周期账单 */}
      <BudgetCard month={month} spentCents={spend} />

      {view === "analysis" && (
        <>
      <section>
        <SectionTitle extra={<span className="text-[12px] text-ink-faint">每月支出，点一下可以跳过去</span>}>近几个月</SectionTitle>
        <Card className="px-4 pb-3 pt-4">
          <div className="flex h-[112px] items-end gap-2">
            {(data?.months ?? []).map((m) => {
              const height = Math.max(3, (m.expenseCents / maxMonthSpend) * 100);
              const current = m.month === month;
              return (
                <button key={m.month} onClick={() => setMonth(m.month)} aria-label={`${monthLabel(m.month)}支出 ${yuan(m.expenseCents)} 元`} className="flex h-full flex-1 flex-col items-center justify-end gap-1.5">
                  <div className="font-num text-[10px] text-ink-faint">{m.expenseCents >= 100_000_00 ? `${(m.expenseCents / 100_000_00).toFixed(1)} 万` : Math.round(m.expenseCents / 100).toLocaleString("zh-CN")}</div>
                  <div className="w-full rounded-[6px] transition-all duration-700" style={{ height: `${height}%`, background: current ? "var(--color-accent)" : "var(--color-ink)", opacity: current ? 1 : 0.26 }} />
                  <div className="text-[11px] text-ink-faint">{Number(m.month.slice(5))} 月</div>
                </button>
              );
            })}
          </div>
        </Card>
      </section>

      <section>
        <SectionTitle>支出都花在哪</SectionTitle>
        <Card className="px-4 py-3.5">
          {!data || data.summary.byCategory.length === 0 ? (
            <p className="py-3 text-center text-[13px] text-ink-faint">这个月还没有支出。</p>
          ) : (
            <div className="flex flex-col gap-3">
              {data.summary.byCategory.slice(0, 8).map((c) => {
                const color = LEDGER_COLORS[c.category] ?? LEDGER_COLORS.其他;
                return (
                  <div key={c.category}>
                    <div className="flex items-baseline justify-between gap-3 text-[13px]">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="size-2 rounded-full" style={{ background: color }} />
                        {c.category}
                        <span className="text-[11px] text-ink-faint">{c.count} 笔</span>
                      </span>
                      <span className="font-num text-[14px]">
                        {yuan(c.amountCents)}
                        <span className="ml-1.5 font-sans text-[11px] text-ink-faint">{c.percent}%</span>
                      </span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-line">
                      <div className="h-full rounded-full transition-all duration-700" style={{ width: `${c.percent}%`, background: color }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </section>

      {/* 原来是页头右上角一个没有字的图标按钮，现在写成一行带字的话，放在分析的最后 */}
      <Card onClick={() => askAssistant({ kind: "plan", text: "这个月哪类花得最多？" })} label="问问 AI 这个月的账" className="flex items-center gap-3 px-4 py-3.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-full bg-paper-deep text-ink-soft">
          <Sparkles className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1 text-[15px] font-medium">问问助手这个月的账</div>
        <ChevronRight className="size-4 shrink-0 text-ink-faint" />
      </Card>
        </>
      )}

      {view === "list" && (
      <section>
        <SectionTitle extra={<Segment value={filter} onChange={(v) => setFilter(v as "all" | TransactionType)} options={[{ value: "all", label: "全部" }, { value: "expense", label: "支出" }, { value: "income", label: "收入" }]} />}>流水</SectionTitle>
        {ledger.isSuccess && rows.length === 0 ? (
          <Card>
            <Empty
              icon={<Plus />}
              title={emptyTitle}
              hint="点悬浮的「记一笔」（按住可以拖到顺手的位置），或者直接跟助手说“午饭 32”，它会记好等你确认。"
              action={
                <Button variant="ink" onClick={() => setEditing("new")}>
                  记一笔
                </Button>
              }
            />
          </Card>
        ) : (
          <div className="flex flex-col gap-3">
            {groups.map((group) => (
              <Card key={group.date} className="px-4 py-1">
                <div className="flex items-center justify-between border-b border-line/70 py-2 text-[12px]">
                  <span className="font-medium text-ink-soft">
                    {relativeDateLabel(group.date, today)} · {weekdayLabel(group.date)}
                  </span>
                  {group.expense > 0 && <span className="font-num text-ink-faint">−{yuan(group.expense)}</span>}
                </div>
                {group.items.map((t) => (
                  <button key={t.id} onClick={() => setEditing(t)} aria-label={`编辑：${t.note || t.category}`} className="flex w-full items-center gap-3 border-b border-line/50 py-2.5 text-left last:border-b-0 active:bg-paper">
                    <CategoryIcon category={t.category} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px]">
                        {t.note || t.category}
                        {t.source === "sample" && <span className="ml-1.5 rounded bg-paper-deep px-1 py-px text-[10px] text-ink-faint">示例</span>}
                      </div>
                      <div className="truncate text-[12px] text-ink-faint">{[t.category, t.account].filter(Boolean).join(" · ")}</div>
                    </div>
                    <div className={`shrink-0 font-num text-[16px] ${t.type === "expense" ? "text-ink" : "text-good"}`}>
                      {t.type === "expense" ? "−" : "+"}
                      {yuan(t.amountCents)}
                    </div>
                  </button>
                ))}
              </Card>
            ))}
          </div>
        )}
      </section>
      )}

      {/* 记一笔的悬浮按钮：按住拖到顺手的位置，松手记住；轻轻点一下打开记一笔的弹层。
          portal 到 body 上：页面根节点带着入场动画，动画没停时里面元素的 fixed 会退化成按页面定位，拖出来的位置就对不上屏幕 */}
      {createPortal(
        <button
          ref={fabRef}
          onPointerDown={onFabPointerDown}
          onPointerMove={onFabPointerMove}
          onPointerUp={onFabPointerUp}
          onPointerCancel={() => {
            fabDrag.current = null;
            setFabDragging(false);
          }}
          onClick={() => {
            // 拖完松手浏览器也会补一个 click：拖过就只记位置，不打开弹层
            if (fabMoved.current) {
              fabMoved.current = false;
              return;
            }
            setEditing("new");
          }}
          aria-label="记一笔"
          title="按住可以拖动"
          style={fabPos ? { left: `${fabPos.x}px`, top: `${fabPos.y}px` } : { right: "max(20px, calc(50vw - 210px))", bottom: "calc(var(--tabbar-h) + 16px)" }}
          className={`fixed z-30 flex h-12 touch-none items-center gap-1.5 rounded-full bg-accent px-5 text-[15px] font-medium text-accent-ink shadow-lift ${fabDragging ? "" : "transition active:scale-95"}`}
        >
          <Plus className="size-5" />
          记一笔
        </button>,
        document.body,
      )}

      <TransactionSheet transaction={editing} defaultDate={month === currentMonth ? today : `${month}-01`} onClose={() => setEditing(null)} />
    </div>
  );
}

// ───────────── 记一笔 / 编辑 ─────────────

const typeControl = "h-11 w-[150px] rounded-[12px] border border-line bg-paper px-3 text-[15px] text-ink outline-none focus:border-ink/40";

function TransactionSheet({ transaction, defaultDate, onClose }: { transaction: Transaction | "new" | null; defaultDate: string; onClose: () => void }) {
  return (
    <Sheet open={transaction !== null} onClose={onClose} title={transaction === "new" ? "记一笔" : "编辑这一笔"}>
      {transaction !== null && <TransactionForm key={transaction === "new" ? "new" : transaction.id} existing={transaction === "new" ? null : transaction} defaultDate={defaultDate} onClose={onClose} />}
    </Sheet>
  );
}

function TransactionForm({ existing, defaultDate, onClose }: { existing: Transaction | null; defaultDate: string; onClose: () => void }) {
  const create = useCreateTransaction();
  const update = useUpdateTransaction();
  const remove = useDeleteTransaction();
  const confirm = useConfirm();
  const [type, setType] = useState<TransactionType>(existing?.type ?? "expense");
  const [amount, setAmount] = useState(existing ? (existing.amountCents / 100).toFixed(2).replace(/\.?0+$/, "") : "");
  const [category, setCategory] = useState(existing?.category ?? "餐饮");
  const [account, setAccount] = useState(existing?.account ?? "微信");
  const [note, setNote] = useState(existing?.note ?? "");
  const [date, setDate] = useState(existing?.date ?? defaultDate);
  const categories = type === "expense" ? LEDGER_EXPENSE_CATEGORIES : LEDGER_INCOME_CATEGORIES;
  const amountRef = useRef<HTMLInputElement>(null);

  // 弹层是滑上来的：等它停稳再把光标放进金额框。刚开始就聚焦的话，浏览器会为了露出输入框把内容顶上去一截
  useEffect(() => {
    const timer = window.setTimeout(() => amountRef.current?.focus(), 380);
    return () => window.clearTimeout(timer);
  }, []);

  const switchType = (next: TransactionType) => {
    setType(next);
    const list: readonly string[] = next === "expense" ? LEDGER_EXPENSE_CATEGORIES : LEDGER_INCOME_CATEGORIES;
    if (!list.includes(category)) setCategory(list[0]);
  };

  const saving = create.isPending || update.isPending;
  const submit = async () => {
    const value = Math.round(Number(amount) * 100) / 100;
    if (!amount.trim() || !Number.isFinite(value) || value <= 0) return toast("金额要大于 0", "error");
    if (value > 10_000_000) return toast("金额太大了，核对一下", "error");
    const input = { type, amount: value, category, account, note: note.trim(), date };
    try {
      if (existing) await update.mutateAsync({ id: existing.id, patch: input });
      else await create.mutateAsync(input);
      toast(existing ? "已保存" : "记好了", "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能保存", "error");
    }
  };

  const del = async () => {
    if (!existing) return;
    if (!(await confirm({ title: "删除这一笔？", message: `「${existing.note || existing.category}」${yuan(existing.amountCents)} 元会从账本里移除。`, confirmText: "删除", danger: true }))) return;
    try {
      await remove.mutateAsync(existing.id);
      toast("已删除");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex rounded-full border border-line bg-paper p-0.5">
        {(["expense", "income"] as const).map((t) => (
          <button key={t} type="button" onClick={() => switchType(t)} aria-pressed={type === t} className={`flex-1 rounded-full py-1.5 text-[14px] transition ${type === t ? "bg-card font-medium text-ink shadow-card" : "text-ink-soft"}`}>
            {t === "expense" ? "支出" : "收入"}
          </button>
        ))}
      </div>

      <div className="flex items-center gap-2 rounded-[16px] bg-paper px-4 focus-within:ring-2 focus-within:ring-ink/10">
        <span className="font-num text-[26px] text-ink-soft">¥</span>
        <input
          ref={amountRef}
          type="number"
          inputMode="decimal"
          step="0.01"
          min="0"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.00"
          aria-label="金额"
          className="h-[68px] w-full bg-transparent font-num text-[38px] leading-none outline-none placeholder:text-ink-faint/60"
        />
      </div>

      <div>
        <div className="mb-2 text-[13px] font-medium text-ink-soft">分类</div>
        <div className="grid grid-cols-4 gap-2">
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCategory(c)}
              aria-pressed={category === c}
              className={`flex flex-col items-center gap-1.5 rounded-[14px] border py-2.5 text-[12px] transition active:scale-95 ${category === c ? "border-ink bg-ink text-card" : "border-line bg-paper text-ink-soft"}`}
            >
              <CategoryIcon category={c} selected={category === c} />
              {c}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="mb-2 text-[13px] font-medium text-ink-soft">{type === "expense" ? "用什么付的" : "收到了哪里"}</div>
        <div className="flex flex-wrap gap-2">
          {["", ...LEDGER_ACCOUNTS].map((a) => (
            <button
              key={a || "none"}
              type="button"
              onClick={() => setAccount(a)}
              aria-pressed={account === a}
              className={`rounded-full border px-3.5 py-1.5 text-[13px] transition ${account === a ? "border-line bg-paper-deep font-medium text-ink" : "border-line bg-card text-ink-soft"}`}
            >
              {a || "不记"}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-[1fr_150px] gap-3">
        <Field label="备注">
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder={type === "expense" ? "例如：午饭、打车、日用品" : "例如：本月工资、稿费"} maxLength={200} />
        </Field>
        <Field label="日期">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={typeControl} />
        </Field>
      </div>

      <Button variant="accent" block onClick={submit} loading={saving} disabled={!amount.trim()}>
        {existing ? "保存" : "记下来"}
      </Button>
      {existing && (
        <Button variant="ghost" block onClick={del}>
          <Trash2 className="size-4" />
          删除这一笔
        </Button>
      )}
    </div>
  );
}

/** 流水按日期倒序分组，顺带算出每天花了多少 */
function groupByDate(transactions: Transaction[]): Array<{ date: string; items: Transaction[]; expense: number }> {
  const byDate = new Map<string, Transaction[]>();
  for (const t of transactions) {
    const list = byDate.get(t.date);
    if (list) list.push(t);
    else byDate.set(t.date, [t]);
  }
  return [...byDate.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, items]) => ({ date, items, expense: items.reduce((n, t) => n + (t.type === "expense" ? t.amountCents : 0), 0) }));
}
