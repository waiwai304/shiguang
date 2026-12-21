// AI 助手里的结果卡片：一段回答、计划草案、待确认的账目与日程、截图识别结果、通知里提取的事项。
// 对话里照聊天软件的样子：回答是气泡；推荐和建议写在一张便签纸上；其余是会弹出来的圆角卡片。
// 标题说清楚功能的不加问号；说明只留在“怎么用不显然、有后果或者涉及隐私”的地方。
import { useEffect, useState, type ReactNode } from "react";
import { Check, RefreshCw, Sparkles, Undo2, Wallet } from "lucide-react";
import { api } from "../api";
import { useCommitActions, useConfirmPlan, useSaveRecords } from "../hooks";
import { LEDGER_COLORS, categoryLabel, categoryMeta, fmtDateCN, fmtMinutes, formatHealthRecord, relativeDateLabel, todayLocal, toMinutes, type AiMode, type CommitRecord, type EventItem, type InboxItem, type PlanDraft, type ProposedAction, type UploadRef, type VisionResult } from "../shared";
import { toast, Button, Card, CategoryTag, CheckCircle, noteVariant } from "./ui";
import { PendingItem } from "./InboxSheet";

/**
 * 把刚写进去的撤回来，并说清楚撤了几条、有没有因为改过而没动的。
 * 返回这一批是不是全收回了：还有改过没动的，卡片留在“已保存”，退回“待确认”的话又能确认一遍，把没收回的那几条记重
 */
async function undoWritten(record: CommitRecord): Promise<boolean> {
  try {
    const res = await api.undoCommit(record);
    if (res.kept) toast(`撤回了 ${res.undone} 项；有 ${res.kept} 项之后改过，没有动`);
    else toast(res.undone ? `已撤回 ${res.undone} 项` : "这几项已经不在了，没有可撤的", res.undone ? "success" : "info");
    return res.kept === 0;
  } catch (err) {
    toast(err instanceof Error ? err.message : "没能撤回", "error");
    return false;
  }
}

/** 写进去之后的“撤销”：收回原样没动的那几条 */
function UndoButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" aria-label="撤销" onClick={onClick} className="flex shrink-0 items-center gap-1 self-start rounded-full px-2 py-1 text-[12px] text-ink-soft transition hover:bg-paper active:scale-95">
      <Undo2 className="size-3.5" />
      撤销
    </button>
  );
}

/** 这条结果是本地规则给的还是真实模型给的。onNote：放在便签纸上时换成在黄纸上看得清的配色 */
export function ModeTag({ mode, onNote = false }: { mode?: AiMode; onNote?: boolean }) {
  if (!mode) return null;
  const tone = onNote ? "bg-white/70 text-note-soft" : mode === "demo" ? "bg-warn-soft text-warn-ink" : "bg-paper-deep text-ink-soft";
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${tone}`}>{mode === "demo" ? "本地规则" : mode === "device" ? "本机模型" : "真实模型"}</span>;
}

/** “正在想”的三个点；想了一会儿还没好，再显示它在做什么 */
function Working({ label }: { label: string }) {
  return (
    <>
      <span className="typing" role="status" aria-label={label}>
        <i />
        <i />
        <i />
      </span>
      <span className="typing-status">{label}</span>
    </>
  );
}

/** 模型的思考过程：折在一行小字里，想看再点开 */
function Reasoning({ text, onNote = false }: { text?: string; onNote?: boolean }) {
  if (!text) return null;
  return (
    <details className="shrink-0">
      <summary className={`inline-flex cursor-pointer list-none rounded-full px-2.5 py-0.5 text-[12px] select-none transition active:bg-black/5 [&::-webkit-details-marker]:hidden ${onNote ? "text-note-soft" : "text-ink-soft"}`}>思考过程</summary>
      <div className={`mt-1.5 rounded-[12px] px-3.5 py-2.5 text-[12px] leading-relaxed ${onNote ? "bg-white/60 text-note-soft" : "bg-paper text-ink-faint"}`}>
        <p className="line-clamp-[8] whitespace-pre-wrap">{text}</p>
      </div>
    </details>
  );
}

/** 办完了：一行带对勾的结果。action 是紧接着还能做的一件事（撤销） */
function DoneLine({ children, warn, action }: { children: ReactNode; warn?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-good text-white">
        <Check className="size-3.5" strokeWidth={3} />
      </span>
      <div className="min-w-0 flex-1 text-[14px] leading-relaxed">
        <div>{children}</div>
        {warn && <div className="mt-0.5 text-warn">{warn}</div>}
      </div>
      {action}
    </div>
  );
}

// ───────────── 一段回答 ─────────────

/**
 * 一段回答。current 是现在的回答方式：这一条当时用的和它不一样时才在下面标出来（换过设置、或翻回以前的对话）；
 * 一样就不重复了，标题旁已经写着现在是谁在回答。
 */
export function AnswerCard({ answer, mode, current, degraded, reasoning, context }: { answer: string; mode?: AiMode; current?: AiMode; degraded?: string; reasoning?: string; context?: string }) {
  return (
    <div>
      <div className="bubble bubble-other animate-rise">{answer}</div>
      {(degraded || mode || context || reasoning) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pl-0.5">
          {/* 没连上的原因照实写出来（接口的原话是写给用户看的，比如“今天的 200 次已经用完了”）：这是状态，不是说明，不收进问号 */}
          {degraded && <span className="basis-full text-[12px] leading-snug text-warn-ink">模型没连上，这条是本机规则答的：{degraded}</span>}
          {!degraded && mode && mode !== current && <ModeTag mode={mode} />}
          {/* 回答之前读了本机的哪些数据，照实告诉用户；具体是哪些不展开，标签本身已经说明白了 */}
          {context && <span className="rounded-full bg-paper-deep px-2.5 py-0.5 text-[11px] text-ink-soft">参考了本机记录</span>}
          <Reasoning text={reasoning} />
        </div>
      )}
    </div>
  );
}

// ───────────── 计划草案 ─────────────

export interface PlanCardProps {
  plan: PlanDraft;
  reasoning?: string;
  mode?: AiMode;
  degraded?: string;
  working: boolean;
  status?: string;
  /** 卡片的标题；对话里叫“计划草案”，计划页的每日推荐叫“今天的建议” */
  title?: string;
  /** 这份建议来自哪里、确认后由谁收尾：每日推荐确认后计划页的卡片要收起来 */
  source?: "plan" | "daily";
  onConfirmed?: (events: EventItem[]) => void;
  onRegenerate: () => void;
  onDiscard: () => void;
}

/** 推荐和建议写在一张便签纸上：顶上贴着胶带，右下角翘起，贴上来时带一点回弹 */
export function PlanCard({ plan, reasoning, mode, degraded, working, status, title = "计划草案", source = "plan", onConfirmed, onRegenerate, onDiscard }: PlanCardProps) {
  // 默认全部保留，确认前可以把不想做的去掉。有时间块的序号排在前面，不限时间的待办接在后面
  const [kept, setKept] = useState<boolean[]>([]);
  const [phase, setPhase] = useState<"ready" | "saving" | "confirmed">("ready");
  const confirmPlan = useConfirmPlan();
  const [events, setEvents] = useState<EventItem[]>([]);
  const [dropped, setDropped] = useState<string[]>([]);
  const [onlyTodos, setOnlyTodos] = useState(false);

  if (working || !plan) {
    return (
      <div className="bubble bubble-other animate-rise">
        <Working label={status ?? "正在安排"} />
      </div>
    );
  }

  const todos = plan.todos ?? [];
  const isKept = (i: number) => kept[i] ?? true;
  const chosenBlocks = plan.blocks.filter((_, i) => isKept(i));
  const chosenTodos = todos.filter((_, j) => isKept(plan.blocks.length + j));
  const chosenCount = chosenBlocks.length + chosenTodos.length;
  const toggleKept = (i: number) => setKept(Array.from({ length: plan.blocks.length + todos.length }, (_, j) => (j === i ? !isKept(j) : isKept(j))));
  /** 这份建议里每一项的去向：助手据此越用越贴合这个人的口味。记不下来也不影响用户 */
  const noteTaste = (keep: (i: number) => boolean) => {
    void api.recordPlanFeedback(
      source,
      [...plan.blocks.map((b, i) => ({ category: b.category, start: b.start, kept: keep(i) })), ...todos.map((t, j) => ({ category: t.category, kept: keep(plan.blocks.length + j) }))],
    );
  };
  const confirm = async () => {
    if (!chosenCount) return toast("至少保留一项", "error");
    setPhase("saving");
    try {
      const res = await confirmPlan.mutateAsync({ ...plan, blocks: chosenBlocks, todos: chosenTodos });
      setEvents(res.events);
      setDropped(res.dropped);
      setOnlyTodos(chosenBlocks.length === 0);
      setPhase("confirmed");
      noteTaste(isKept);
      toast(chosenBlocks.length ? "已加入日程，提醒也设好了" : "已加入待办，没做完会一直留着", "success");
      onConfirmed?.(res.events);
    } catch (err) {
      setPhase("ready");
      toast(err instanceof Error ? err.message : "没能加入日程", "error");
    }
  };
  // “重新生成”和“不要了”都等于这份建议他不要：一样记下来
  const regenerate = () => {
    noteTaste(() => false);
    onRegenerate();
  };
  const discard = () => {
    noteTaste(() => false);
    onDiscard();
  };
  const rescheduled = events.filter((e) => chosenBlocks.some((b) => b.eventId && b.eventId === e.id)).length;
  // 撤销只收回这次新建的；之前留下、只是定了时间的那些本来就在日程里
  const created = events.filter((e) => !chosenBlocks.some((b) => b.eventId && b.eventId === e.id));
  /** 这张便签用哪种浅色纸：按内容挑（浅黄 / 浅蓝 / 浅绿），同一份建议每次都是同一种 */
  const paper = noteVariant(`${plan.date}|${plan.blocks[0]?.title ?? ""}|${plan.todos[0]?.title ?? ""}`);

  if (phase === "confirmed") {
    return (
      <div className={`note-card animate-note-in px-4 pt-4 pb-5 ${paper}`} data-testid="plan-done">
        <DoneLine
          warn={dropped.length > 0 ? `「${dropped.join("」「")}」这一天放不下了，没有建出来。` : undefined}
          action={
            <UndoButton
              onClick={async () => {
                // 收回这次加进去的日程；之后改过或勾过完成的不会动
                if (await undoWritten({ eventIds: created.map((e) => e.id), transactionIds: [], entryIds: [], habits: [] })) setPhase("ready");
              }}
            />
          }
        >
          <span className="font-semibold">
            {events.length} 项已加入 {relativeDateLabel(plan.date, todayLocal())}
            {onlyTodos ? "的待办" : "的日程"}
          </span>
          {rescheduled > 0 && <span className="text-note-soft">（其中 {rescheduled} 项是之前留下的，已经定上时间）</span>}
          <span className="text-note-soft">：{events.map((e) => (e.untimed ? `${e.title}（不限时间）` : `${e.start} ${e.title}`)).join("；")}。</span>
        </DoneLine>
      </div>
    );
  }

  const listClass = "divide-y divide-note-line/70 rounded-[14px] bg-white/55 px-3";

  return (
    <div className={`note-card animate-note-in px-4 pt-4 pb-5 ${paper}`} data-testid="plan-card">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[17px] font-semibold leading-snug">{title}</div>
          <div className="mt-0.5 text-[12px] text-note-soft" data-testid="plan-day">{relativeDateLabel(plan.date, todayLocal())}</div>
        </div>
        <ModeTag mode={mode} onNote />
      </div>

      {plan.analysis && <p className="mt-3 text-[14px] leading-relaxed">{plan.analysis}</p>}
      {plan.dayFocus && (
        <div className="mt-2 flex items-baseline gap-2 text-[13px]">
          <span className="shrink-0 font-semibold">重点</span>
          <span className="text-note-soft">{plan.dayFocus}</span>
        </div>
      )}

      {plan.blocks.length > 0 && (
        <div className={`mt-3 ${listClass}`}>
          {plan.blocks.map((block, i) => {
            const meta = categoryMeta(block.category);
            const on = isKept(i);
            return (
              <div key={`${block.start}-${i}`} className={`flex items-stretch gap-2.5 py-2.5 transition-opacity ${on ? "" : "opacity-40"}`}>
                <CheckCircle checked={on} size={22} onToggle={() => toggleKept(i)} />
                <div className="w-[3px] shrink-0 rounded-full" style={{ background: meta.color }} />
                <div className="min-w-0 flex-1">
                  <div className="font-num text-[13px] leading-tight text-note-soft">
                    {block.start} – {block.end}
                    <span className="font-sans text-[11px]"> · {fmtMinutes(toMinutes(block.end) - toMinutes(block.start))}</span>
                  </div>
                  <div className="mt-0.5 text-[15px] leading-snug">{block.title}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-note-soft">
                    {categoryLabel(block.category)} · {block.remindBeforeMin === 0 ? "开始时提醒" : `提前 ${block.remindBeforeMin} 分钟提醒`}
                    {block.eventId && <span className="text-warn-ink"> · 之前留下的</span>}
                  </div>
                  {block.note && <div className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-note-soft">{block.note}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {todos.length > 0 && (
        <div className={`${plan.blocks.length > 0 ? "mt-2" : "mt-3"} ${listClass}`} data-testid="plan-todos">
          {todos.map((todo, j) => {
            const meta = categoryMeta(todo.category);
            const on = isKept(plan.blocks.length + j);
            return (
              <div key={`${todo.title}-${j}`} className={`flex items-stretch gap-2.5 py-2.5 transition-opacity ${on ? "" : "opacity-40"}`}>
                <CheckCircle checked={on} size={22} onToggle={() => toggleKept(plan.blocks.length + j)} />
                <div className="w-[3px] shrink-0 rounded-full" style={{ background: meta.color }} />
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] leading-tight text-note-soft">待办 · 不提醒</div>
                  <div className="mt-0.5 text-[15px] leading-snug">{todo.title}</div>
                  <div className="mt-0.5 text-[11px] leading-snug text-note-soft">{categoryLabel(todo.category)}</div>
                  {todo.note && <div className="mt-0.5 line-clamp-2 text-[12px] leading-relaxed text-note-soft">{todo.note}</div>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {plan.blocks.length === 0 && todos.length === 0 && (
        <p className="mt-3 rounded-[14px] border border-dashed border-note-line px-4 py-3 text-[13px] leading-relaxed text-note-soft">这次没排出具体的事。说了时间的会排进时间表，没说时间的记成待办，换个说法试试。</p>
      )}

      {plan.tips.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {plan.tips.map((tip) => (
            <li key={tip} className="flex gap-2 text-[13px] leading-relaxed">
              <span className="mt-[9px] size-1 shrink-0 rounded-full bg-accent" />
              {tip}
            </li>
          ))}
        </ul>
      )}
      {plan.adjustments && <p className="mt-2 text-[12px] leading-relaxed text-note-soft">身体数据：{plan.adjustments}</p>}

      {degraded && <p className="mt-3 text-[12px] leading-snug text-warn-ink">模型没连上，这一份是本机规则排的：{degraded}</p>}

      {reasoning && (
        <div className="mt-2">
          <Reasoning text={reasoning} onNote />
        </div>
      )}

      {/* 确认按钮单独一行；窄屏上才放得下，下面一行是两个次要操作 */}
      <Button variant="accent" block onClick={confirm} loading={phase === "saving"} disabled={!chosenCount} className="mt-4">
        确认，加入 {chosenCount} 项
      </Button>
      <div className="mt-1.5 flex items-center justify-center gap-1">
        <Button variant="noteGhost" size="sm" onClick={regenerate} aria-label="重新生成">
          <RefreshCw className="size-3.5" />
          重新生成
        </Button>
        <button type="button" onClick={discard} className="rounded-full px-3 py-1.5 text-[13px] font-medium text-note-soft transition active:bg-black/5">
          不要了
        </button>
      </div>
    </div>
  );
}

// ───────────── 待确认的账目与日程 ─────────────

type ActionRow =
  | { kind: "transaction"; amount: string; expense: boolean; title: string; sub: string; color: string }
  | { kind: "event" | "health" | "habit"; when: string; timed: boolean; title: string; sub: string; color: string };

function describeAction(action: ProposedAction, today: string): ActionRow {
  if (action.kind === "transaction") {
    const t = action.input;
    return {
      kind: "transaction",
      amount: t.amount.toFixed(2),
      expense: t.type === "expense",
      title: t.note && t.note !== t.category ? t.note : t.category,
      sub: [t.type === "expense" ? "支出" : "收入", t.category, t.account, relativeDateLabel(t.date ?? today, today)].filter(Boolean).join(" · "),
      color: LEDGER_COLORS[t.category] ?? LEDGER_COLORS.其他,
    };
  }
  if (action.kind === "health" || action.kind === "habit") {
    const when = relativeDateLabel(action.input.date, today);
    if (action.kind === "habit") {
      return { kind: "habit", when, timed: false, title: action.input.title, sub: "习惯打卡 · 同一天只算一次", color: "var(--color-good)" };
    }
    const { label, kind, value, unit, workoutType, detail } = action.input;
    const range = kind === "sleep_hours" && detail ? `${detail.start} – ${detail.end} · ` : "";
    return { kind: "health", when, timed: false, title: workoutType || label, sub: range + formatHealthRecord(kind, value, unit), color: "var(--color-study)" };
  }
  const e = action.input;
  const timed = !e.untimed;
  return {
    kind: "event",
    when: timed ? `${e.start} – ${e.end}` : "待办 · 不提醒",
    timed,
    title: e.title,
    sub: [relativeDateLabel(e.date, today), categoryLabel(e.category), e.note].filter(Boolean).join(" · "),
    color: categoryMeta(e.category).color,
  };
}

/** 写进去之后卡片上要报的数，加上写进去的是哪几条 */
export interface SavedCounts {
  events: number;
  transactions: number;
  entries: number;
  timed: boolean;
  record?: CommitRecord;
}

export function ActionsCard({ actions, mode, degraded, saved, onDiscard }: { actions: ProposedAction[]; mode?: AiMode; degraded?: string; /** 在对话里说“确认”之后，父组件告诉我们已经写进去了 */ saved?: SavedCounts; onDiscard: () => void }) {
  const commit = useCommitActions(actions);
  const [kept, setKept] = useState<boolean[]>([]);
  const [phase, setPhase] = useState<"ready" | "saving" | "done">(saved ? "done" : "ready");
  const [counts, setCounts] = useState<SavedCounts>(saved ?? { events: 0, transactions: 0, entries: 0, timed: false });
  /** 这一回写进去的是哪几条：卡片上的“撤销”靠它 */
  const [record, setRecord] = useState<CommitRecord | null>(saved?.record ?? null);

  // 用户在对话里说“确认”：这一批由对话那边写进去了，卡片跟着换成“已保存”
  useEffect(() => {
    if (!saved) return;
    setPhase("done");
    setCounts(saved);
    setRecord(saved.record ?? null);
  }, [saved]);

  const isKept = (i: number) => kept[i] ?? true;
  const chosen = actions.filter((_, i) => isKept(i));
  const hasTransaction = actions.some((a) => a.kind === "transaction");
  const hasEvent = actions.some((a) => a.kind === "event");
  const title = hasTransaction && hasEvent ? "待确认的操作" : hasTransaction ? "待确认的账目" : hasEvent ? "待确认的日程" : "待确认的生活记录";
  // 只有有钟点的行程才会设提醒；不限时间的待办不会
  const hasTimed = chosen.some((a) => a.kind === "event" && !a.input.untimed);

  const confirm = async () => {
    if (!chosen.length) return toast("至少保留一项", "error");
    setPhase("saving");
    try {
      const res = await commit.mutateAsync(chosen);
      setCounts({ events: res.events.length, transactions: res.transactions.length, entries: res.entries, timed: hasTimed });
      setRecord(res.record);
      setPhase("done");
      toast([res.entries ? `记录了 ${res.entries} 项生活数据` : "", res.transactions.length ? `记了 ${res.transactions.length} 笔账` : "", res.events.length ? `加了 ${res.events.length} 项日程` : ""].filter(Boolean).join("，"), "success");
    } catch (err) {
      setPhase("ready");
      toast(err instanceof Error ? err.message : "没能保存", "error");
    }
  };

  if (phase === "done") {
    return (
      <Card className="animate-card-in px-4 py-3.5" testId="actions-done">
        <DoneLine
          action={
            record ? (
              <UndoButton
                onClick={async () => {
                  if (await undoWritten(record)) setPhase("ready");
                }}
              />
            ) : undefined
          }
        >
          <span className="font-semibold">已保存：</span>
          {[counts.entries ? `${counts.entries} 项生活记录已保存` : "", counts.transactions ? `${counts.transactions} 笔账已写入账本` : "", counts.events ? `${counts.events} 项日程已加入` : "", counts.events && counts.timed ? "提醒也设好了" : ""].filter(Boolean).join("，")}。
        </DoneLine>
      </Card>
    );
  }

  return (
    <Card className="animate-card-in px-4 py-4" testId="actions-card">
      <div className="flex items-center gap-2.5">
        <span className="grid size-8 shrink-0 place-items-center rounded-[9px] bg-accent/10 text-accent">
          <Check className="size-4" strokeWidth={2.4} />
        </span>
        <div className="min-w-0 flex-1 text-balance text-[16px] font-semibold leading-snug">{title}</div>
        <ModeTag mode={mode} />
      </div>

      <div className="mt-3 divide-y divide-line/70 rounded-[14px] border border-line bg-paper/60 px-3">
        {actions.map((action, i) => {
          const row = describeAction(action, todayLocal());
          const on = isKept(i);
          return (
            <div key={`${row.kind}-${i}`} className={`flex items-center gap-3 py-2.5 transition-opacity ${on ? "" : "opacity-40"}`}>
              <CheckCircle checked={on} size={22} onToggle={() => setKept(actions.map((_, j) => (j === i ? !isKept(j) : isKept(j))))} />
              {row.kind === "health" || row.kind === "habit" ? (
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="break-all text-[15px] font-medium">{row.title}</span>
                    <span className="shrink-0 text-[12px] text-ink-soft">{row.when}</span>
                  </div>
                  <div className="mt-0.5 text-[14px] text-ink-soft">{row.sub}</div>
                </div>
              ) : row.kind === "transaction" ? (
                <>
                  <div className="flex w-[96px] shrink-0 items-center gap-1.5 font-num text-[17px] leading-tight" style={{ color: row.expense ? "var(--color-ink)" : "var(--color-good)" }}>
                    <span className="size-2 shrink-0 rounded-full" style={{ background: row.color }} />
                    {row.expense ? "−" : "+"}
                    {row.amount}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[15px]">{row.title}</div>
                    <div className="truncate text-[11px] text-ink-faint">{row.sub}</div>
                  </div>
                </>
              ) : (
                <>
                  {/* 日程和便签上的排法一样：时间（或者“待办 · 不提醒”）在上一行小字里，标题占满一行，日子和类别在下一行 */}
                  <div className="w-[3px] self-stretch rounded-full" style={{ background: row.color }} />
                  <div className="min-w-0 flex-1">
                    <div className={`leading-tight ${row.timed ? "font-num text-[13px] text-ink-soft" : "text-[11px] text-ink-faint"}`}>{row.when}</div>
                    <div className="mt-0.5 line-clamp-2 break-words text-[15px] leading-snug">{row.title}</div>
                    <div className="mt-0.5 line-clamp-2 break-words text-[11px] leading-snug text-ink-faint">{row.sub}</div>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {degraded && <p className="mt-2.5 text-[12px] leading-snug text-warn-ink">模型没连上，这些是本机规则理解出来的：{degraded}</p>}

      <div className="mt-4 flex gap-2">
        <Button variant="accent" className="flex-1 whitespace-nowrap px-3" onClick={confirm} loading={phase === "saving"} disabled={!chosen.length}>
          确认，保存 {chosen.length} 项
        </Button>
        <Button variant="ghost" className="shrink-0 whitespace-nowrap px-3" onClick={onDiscard}>
          不要了
        </Button>
      </div>
    </Card>
  );
}

// ───────────── 截图识别 ─────────────

export interface VisionCardProps {
  uploads: UploadRef[];
  result?: VisionResult;
  mode?: AiMode;
  degraded?: string;
  working: boolean;
  onDiscard: () => void;
}

export function VisionCard({ uploads, result, mode, degraded, working, onDiscard }: VisionCardProps) {
  const save = useSaveRecords();
  const commit = useCommitActions();
  const [phase, setPhase] = useState<"ready" | "saving" | "saved">("ready");
  const [savedText, setSavedText] = useState("");
  const [kept, setKept] = useState<boolean[]>([]);
  const date = result?.date ?? todayLocal();
  const demo = mode === "demo";
  const bills = result?.bills ?? [];
  const isBill = bills.length > 0;
  const chosenBills = bills.filter((_, i) => kept[i] ?? true);

  const saveAll = async () => {
    if (!result) return;
    setPhase("saving");
    try {
      // 账单截图：逐条写成账本里的流水，或者先勾掉不想记的
      if (isBill) {
        if (!chosenBills.length) {
          setPhase("ready");
          return toast("至少保留一笔", "error");
        }
        const actions = chosenBills.map((bill) => ({
          kind: "transaction" as const,
          input: { type: bill.type, amount: bill.amount, category: bill.category || "其他", account: bill.account, note: bill.merchant, ...(bill.date ? { date: bill.date } : {}) },
          summary: `${bill.type === "expense" ? "支出" : "收入"} ${bill.amount} 元 · ${bill.category || "其他"} · ${bill.merchant || "账单"}`,
        }));
        const res = await commit.mutateAsync(actions);
        setPhase("saved");
        setSavedText(`已记 ${res.transactions.length} 笔账`);
        toast(`已记 ${res.transactions.length} 笔账`, "success");
        return;
      }
      const records = [
        ...result.metrics.map((m) => ({ date, kind: m.kind, label: m.label, value: m.value, unit: m.unit, workoutType: "", detail: m.detail })),
        ...result.workouts.map((w) => ({
          date,
          kind: "workout",
          label: w.type,
          value: w.durationMin,
          unit: "分钟",
          workoutType: w.type,
          detail: { distanceKm: w.distanceKm, avgHr: w.avgHr, maxHr: w.maxHr, calories: w.calories, pace: w.pace, steps: w.steps },
        })),
      ];
      const res = await save.mutateAsync({ records, source: "vision" });
      setPhase("saved");
      setSavedText(`已保存 ${res.saved.length} 项身体数据`);
      toast(`已保存 ${res.saved.length} 项身体数据`, "success");
    } catch (err) {
      setPhase("ready");
      toast(err instanceof Error ? err.message : "保存失败", "error");
    }
  };

  const titleText = working ? "正在读图" : isBill ? "账单截图里读到的账目" : "截图里读到的数据";

  return (
    <Card className="animate-card-in px-4 py-4" testId="vision-card">
      <div className="flex items-center gap-2.5">
        <span className={`grid size-8 shrink-0 place-items-center rounded-[9px] ${isBill ? "bg-accent/10 text-accent" : "bg-study/10 text-study"}`}>
          {isBill ? <Wallet className="size-4" /> : <Sparkles className="size-4" />}
        </span>
        <div className="min-w-0 flex-1 text-balance text-[16px] font-semibold leading-snug">{titleText}</div>
        {/* 日期这一行字很短，可以和标题并排；账单卡不放说明，「记进账本（N 笔）」按钮自己说明 */}
        {!working && !isBill && <span className="shrink-0 text-[13px] text-ink-faint">{relativeDateLabel(date, todayLocal())}</span>}
        <ModeTag mode={mode} />
      </div>

      {uploads.length > 0 && (
        <div className="mt-3 flex gap-2 overflow-x-auto">
          {uploads.map((u) => (
            <img key={u.id} src={u.url} alt="上传的截图" className="h-28 shrink-0 rounded-[12px] border border-line object-cover" />
          ))}
        </div>
      )}

      {working || !result ? (
        <div className="mt-3">
          <Working label="正在读取截图里的数字" />
        </div>
      ) : (
        <>
          {demo && <p className="mt-3 rounded-[12px] bg-warn-soft px-3 py-2 text-[12px] leading-relaxed text-warn-ink">现在是本机规则，没有真的读这张图，下面是示例数据。</p>}
          {degraded && <p className="mt-2 rounded-[12px] bg-warn-soft px-3 py-2 text-[12px] leading-relaxed text-warn-ink">模型没连上：{degraded}</p>}
          {result.summary && <p className="mt-3 text-[14px] leading-relaxed">{result.summary}</p>}

          {bills.length > 0 && (
            <div className="mt-3 divide-y divide-line/70 rounded-[14px] border border-line bg-paper/60 px-3">
              {bills.map((bill, i) => {
                const on = kept[i] ?? true;
                const time = [bill.date ? fmtDateCN(bill.date) : "日期没读出来", bill.time].filter(Boolean).join(" ");
                return (
                  <div key={`${bill.merchant}-${i}`} className={`flex items-center gap-3 py-2.5 transition-opacity ${on ? "" : "opacity-40"}`}>
                    <CheckCircle checked={on} size={22} onToggle={() => setKept(bills.map((_, j) => (j === i ? !on : (kept[j] ?? true))))} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[15px]">{bill.merchant || "未写商户"}</div>
                      <div className="truncate text-[11px] text-ink-faint">{[time, bill.category || "其他", bill.account].filter(Boolean).join(" · ")}</div>
                    </div>
                    <div className={`shrink-0 font-num text-[17px] leading-tight ${bill.type === "expense" ? "" : "text-good"}`}>
                      {bill.type === "expense" ? "−" : "+"}
                      {bill.amount.toFixed(2)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {result.metrics.length > 0 && (
            <div className="mt-3 grid grid-cols-2 gap-2">
              {result.metrics.map((m, i) => (
                <div key={`${m.kind}-${i}`} className="rounded-[12px] bg-paper px-2.5 py-2.5">
                  <div className="truncate text-[11px] text-ink-faint">{m.label}</div>
                  <div className="font-num text-[18px] leading-tight">{formatHealthRecord(m.kind, m.value, m.unit)}</div>
                </div>
              ))}
            </div>
          )}

          {result.workouts.length > 0 && (
            <div className="mt-3 space-y-2">
              {result.workouts.map((w, i) => (
                <div key={`${w.type}-${i}`} className="flex items-center gap-3 rounded-[12px] bg-paper px-3.5 py-3">
                  <CategoryTag category="exercise" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-medium">{w.type}</div>
                    <div className="text-[12px] text-ink-soft">
                      {[w.distanceKm ? `${w.distanceKm} 公里` : "", `${w.durationMin} 分钟`, w.avgHr ? `平均心率 ${Math.round(w.avgHr)}` : "", w.calories ? `${Math.round(w.calories)} 千卡` : "", w.pace].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {result.notes.filter((n) => !demo).length > 0 && (
            <ul className="mt-3 space-y-1 text-[12px] leading-relaxed text-ink-faint">
              {result.notes.filter((n) => !demo).map((n) => (
                <li key={n}>· {n}</li>
              ))}
            </ul>
          )}

          {phase === "saved" ? (
            <div className="mt-3">
              <DoneLine>
                <span className="font-semibold">{savedText}</span>
                {demo && <span className="text-ink-soft">（示例数据，可在设置里一键清除）</span>}
              </DoneLine>
            </div>
          ) : (
            <div className="mt-4 flex gap-2">
              <Button variant="accent" className="flex-1" onClick={saveAll} loading={phase === "saving"} disabled={isBill ? chosenBills.length === 0 : !result.metrics.length && !result.workouts.length}>
                {isBill ? `记进账本（${chosenBills.length} 笔）` : `保存到 ${relativeDateLabel(date, todayLocal())}`}
              </Button>
              <Button variant="ghost" onClick={onDiscard}>
                不要了
              </Button>
            </div>
          )}
        </>
      )}
    </Card>
  );
}

// ───────────── 通知里提取的事项 ─────────────

export function NoticeCard({ item, mode }: { item: InboxItem; mode?: AiMode }) {
  return (
    <div>
      <div className="mb-2 flex items-center justify-between px-1">
        <span className="text-[12px] text-ink-faint">从通知里认出了这件事</span>
        <ModeTag mode={mode} />
      </div>
      <PendingItem item={item} />
    </div>
  );
}
