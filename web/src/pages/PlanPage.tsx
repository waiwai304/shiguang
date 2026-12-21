// “计划”页：今天要做的事都在这一页。从上到下按要紧程度排，一页只有一个主角：
//   页头（日期、翻日子、提醒设置、右上角的菜单）→ 这一天的安排（主角：下一件高亮，完成度在标题旁）
//   → 要留意的、要拍板的事（本机规则找出来的“留意”、通知待确认、今天的建议）→ 最近的倒数日 → 习惯打卡 → 日记。
// 身体数据、每日回顾、周报、回忆、倒数日不占页面，收在右上角的菜单里；习惯打卡和日记各有一个完整的二级页面。
// 点一下某件事，会贴出一张便利贴，上面可以写备注。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { AlarmClock, Bell, BellOff, ChartColumn, ChevronLeft, ChevronRight, ClipboardList, EllipsisVertical, HeartPulse, Hourglass, NotebookPen, PenLine, Plus, Search, Sparkles, StickyNote as NoteIcon, X } from "lucide-react";
import { TodayHabits } from "../components/HabitTracker";
import { CountdownStrip, NoticeCard } from "../components/Notices";
import { useNav, type PlanSection } from "../App";
import { useBootstrap, useCountdowns, useCreateEvent, useDailyRecommendation, useDailyRecommendationActions, useDay, useReport, useSaveSettings, useToggleEvent } from "../hooks";
import {
  addDays,
  CATEGORY_META,
  categoryLabel,
  categoryMeta,
  countdownLabel,
  fmtDateCN,
  fmtMinutes,
  fromMinutes,
  hasHealthData,
  relativeDateLabel,
  toMinutes,
  todayLocal,
  weekdayLabel,
  type EventItem,
} from "../shared";
import { notificationPermission, requestNotificationPermission, demoReminder, type PermissionState } from "../reminders";
import { isIOS, isNativeApp, openNotificationSettings } from "../native";
import { EventEditor } from "../components/EventEditor";
import { InboxSheet } from "../components/InboxSheet";
import { StickyNote } from "../components/StickyNote";
import { DiaryEditor, useDiaryIndex, type Draft } from "../components/Diary";
import { PlanCard } from "../components/AssistantCards";
import { Hint, toast, Button, Card, CheckCircle, GroupList, Note, noteVariant, ProgressRing, Sheet, Toggle } from "../components/ui";
import { PlanDetail } from "./HealthPage";

/** 每半分钟刷新一次的"现在"，用来判断哪件事是下一件 */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function greeting(now: Date, name: string): string {
  const word = now.getHours() < 6 ? "夜深了" : now.getHours() < 11 ? "早上好" : now.getHours() < 13 ? "中午好" : now.getHours() < 18 ? "下午好" : "晚上好";
  return name ? `${word}，${name}` : word;
}

/** 这一件怎么提醒（下一件的那一行用） */
function remindTextOf(event: EventItem, isToday: boolean, now: Date): string {
  const remindAt = event.remindAt ? new Date(event.remindAt) : null;
  if (event.untimed) return "不限时间，不提醒";
  if (event.remindBeforeMin === 0) return "开始时提醒";
  if (remindAt && isToday && remindAt.getTime() < now.getTime()) return "提醒时间已过";
  return remindAt ? `提前 ${event.remindBeforeMin} 分钟提醒` : "不提醒";
}

/** 一行右边的“›” */
function Caret() {
  return <ChevronRight className="size-4 shrink-0 text-ink-faint" />;
}

/** 图标 + 一句话 + › 的那一行（通知待确认、写总结）。整行点得动，label 是给读屏和走查用的名字 */
function RowCard({ icon, title, sub, label, onClick, testId }: { icon: ReactNode; title: string; sub?: string; label?: string; onClick: () => void; testId?: string }) {
  return (
    <Card onClick={onClick} label={label} testId={testId} className="flex items-center gap-3 px-4 py-3.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-paper-deep text-ink-soft">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="text-[15px] font-medium leading-snug">{title}</div>
        {sub && <div className="mt-0.5 line-clamp-1 text-[12px] leading-relaxed text-ink-soft">{sub}</div>}
      </div>
      <Caret />
    </Card>
  );
}

/** 手动加一件事的两个按钮：一个有钟点（提醒），一个不限时间（待办） */
function AddButtons({ onAdd, onAddTodo, disabled }: { onAdd: () => void; onAddTodo: () => void; disabled: boolean }) {
  const cls = "flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line py-2 text-[13px] text-ink-soft transition active:bg-paper-deep disabled:opacity-45";
  return (
    <div className="flex gap-2">
      <button onClick={onAdd} disabled={disabled} className={cls}>
        <AlarmClock className="size-4" />
        添加提醒
      </button>
      <button onClick={onAddTodo} disabled={disabled} className={cls}>
        <Plus className="size-4" />
        添加待办
      </button>
    </div>
  );
}

/** 一天的安排：这一页的主角。标题旁是完成度，下一件的那一行用底色衬出来；不限时间的待办接在后面 */
function ScheduleCard({ title, date, isToday, now, timed, todos, nextId, progress, onOpen, onAsk, children }: {
  title: string;
  date: string;
  isToday: boolean;
  now: Date;
  timed: EventItem[];
  todos: EventItem[];
  nextId: string | null;
  progress: { percent: number; doneCount: number; totalCount: number; byCategory: Array<{ category: string; doneCount: number; totalCount: number }> } | undefined;
  onOpen: (e: EventItem) => void;
  onAsk: () => void;
  children: ReactNode;
}) {
  const count = timed.length + todos.length;
  const allDone = isToday && nextId === null && count > 0;
  return (
    <Card testId="day-schedule">
      <div className="flex items-center gap-3 border-b border-line/70 px-4 py-3">
        {progress && progress.totalCount > 0 && (
          <ProgressRing percent={progress.percent} size={44} stroke={4.5}>
            <span className="font-num text-[12px] leading-none">
              {progress.doneCount}/{progress.totalCount}
            </span>
          </ProgressRing>
        )}
        <h2 className="font-display text-[17px] font-semibold tracking-wide">{title}</h2>
        <span className="ml-auto text-[12px] text-ink-faint">{count} 项</span>
      </div>
      {progress && progress.byCategory.length > 1 && (
        <div className="flex flex-wrap gap-x-3 gap-y-1 border-b border-line/70 px-4 py-2">
          {progress.byCategory.map((c) => (
            <span key={c.category} className="inline-flex items-center gap-1.5 text-[12px]" style={{ color: categoryMeta(c.category).color }}>
              <span className="size-1.5 rounded-full" style={{ background: categoryMeta(c.category).color }} />
              {categoryLabel(c.category)} {c.doneCount}/{c.totalCount}
            </span>
          ))}
        </div>
      )}

      {timed.length > 0 && (
        <div className="divide-y divide-line/70">
          {timed.map((event) => (
            <EventLine key={event.id} event={event} next={event.id === nextId ? (isToday ? "接下来" : "下一件") : undefined} remind={remindTextOf(event, isToday, now)} onOpen={onOpen} />
          ))}
        </div>
      )}

      {todos.length > 0 && (
        <>
          <div className={`flex items-center justify-between gap-3 border-b border-line/70 px-4 py-2.5 ${timed.length > 0 ? "border-t" : ""}`}>
            <span className="font-display text-[15px] font-semibold tracking-wide">待办</span>
            <span className="text-[12px] text-ink-faint">{todos.length} 项</span>
          </div>
          <div className="divide-y divide-line/70">
            {todos.map((event) => (
              <TodoLine key={event.id} event={event} date={date} next={event.id === nextId ? (isToday ? "接下来" : "下一件") : undefined} onOpen={onOpen} />
            ))}
          </div>
        </>
      )}

      <div className="px-4 py-3">
        {allDone && (
          <div className="mb-3 flex items-center justify-between gap-3">
            <span className="text-[13px] text-ink-soft">今天的都做完了</span>
            <Button size="sm" variant="ghost" onClick={onAsk}>
              再加点安排
            </Button>
          </div>
        )}
        {children}
      </div>
    </Card>
  );
}

/** 空着的一天：上面还没有安排卡，让助手来排是主按钮，手动添加的两个在下面 */
function EmptyDayCard({ isToday, onAsk, onAdd, onAddTodo, adding }: { isToday: boolean; onAsk: () => void; onAdd: () => void; onAddTodo: () => void; adding: boolean }) {
  return (
    <Card className="p-5" testId="day-schedule">
      <div className="flex items-center gap-3">
        <Sparkles className="size-6 shrink-0 text-accent" />
        <div className="min-w-0 flex-1">
          <div className="font-display text-[18px] font-semibold">{isToday ? "今天还是一张白纸" : "这一天还没有安排"}</div>
          <p className="mt-0.5 text-[13px] text-ink-soft">说几句话，我来帮你排时间、设好提醒。</p>
        </div>
      </div>
      <Button variant="accent" className="mt-4" onClick={onAsk}>
        让 AI 安排
      </Button>
      <div className="mt-2">
        <AddButtons onAdd={onAdd} onAddTodo={onAddTodo} disabled={adding} />
      </div>
    </Card>
  );
}

/**
 * 每天第一次打开时的那版建议：照着这个人自己的记录排的。
 * 这里只给概览（排了哪几件）；点“看看安排”逐项过目，确认之后才写进日程。
 */
function DailyPlanCard({ date, modelName }: { date: string; modelName: string }) {
  const daily = useDailyRecommendation(date, true);
  const actions = useDailyRecommendationActions(date);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rec = daily.data;
  if (!rec) return null;
  const plan = rec.plan;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能重新排", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {/* 推荐写在一张便签纸上：顶上贴着胶带，右下角翘起，贴上来时带一点回弹。纸的颜色按日期挑（浅黄 / 浅蓝 / 浅绿） */}
      <div className={`note-card animate-note-in px-4 pt-4 pb-4 ${noteVariant(`daily-${date}`)}`} data-testid="daily-plan">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <div className="text-[17px] font-semibold leading-snug">今天的建议</div>
            <div className="mt-0.5 text-[12px] text-note-soft">
              {rec.variant > 1 ? `第 ${rec.variant} 版 · ` : ""}
              {rec.aiMode === "demo" ? "按你最近的记录排的" : `${modelName} 按你最近的记录排的`}
            </div>
          </div>
          <button onClick={() => void actions.setStatus("dismissed")} aria-label="今天不用" className="-mr-1.5 -mt-1 grid size-8 place-items-center rounded-full text-note-soft">
            <X className="size-4" />
          </button>
        </div>
        <ul className="mt-3 flex flex-col gap-2 rounded-[14px] bg-white/55 px-3 py-2.5">
          {plan.blocks.map((b) => (
            <li key={`${b.start}-${b.title}`} className="flex items-baseline gap-2.5 text-[14px]">
              <span className="w-[42px] shrink-0 font-num text-[13px] text-note-soft">{b.start}</span>
              <span className="size-1.5 shrink-0 rounded-full" style={{ background: categoryMeta(b.category).color }} />
              <span className="min-w-0 flex-1 truncate">{b.title}</span>
              <span className="shrink-0 text-[11px] text-note-soft">{categoryLabel(b.category)}</span>
            </li>
          ))}
          {plan.todos.map((t) => (
            <li key={t.title} className="flex items-baseline gap-2.5 text-[14px]">
              <span className="w-[42px] shrink-0 text-[12px] text-note-soft">待办</span>
              <span className="size-1.5 shrink-0 rounded-full" style={{ background: categoryMeta(t.category).color }} />
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              <span className="shrink-0 text-[11px] text-note-soft">{categoryLabel(t.category)}</span>
            </li>
          ))}
        </ul>
        {rec.degraded && <div className="mt-2.5 text-[12px] text-warn-ink">模型没连上，这一版是本机规则排的</div>}
        <div className="mt-3.5 flex gap-2">
          <Button variant="accent" size="sm" onClick={() => setOpen(true)}>
            看看安排
          </Button>
          <Button variant="note" size="sm" onClick={() => void run(actions.regenerate)} loading={busy}>
            换一版
          </Button>
        </div>
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title="今天的建议" bare>
        {/* 便签顶上的胶带伸在外面，留出一点余量才不会被弹层裁掉 */}
        {open && (
          <div className="pt-3">
            <PlanCard
            plan={plan}
            mode={rec.aiMode}
            degraded={rec.degraded}
            working={false}
            title="今天的建议"
            source="daily"
            onConfirmed={() => {
              void actions.setStatus("accepted");
              setOpen(false);
            }}
            onRegenerate={() => void run(actions.regenerate)}
            onDiscard={() => {
              void actions.setStatus("dismissed");
              setOpen(false);
            }}
          />
          </div>
        )}
      </Sheet>
    </>
  );
}

/** 提醒开关与现场演示 */
function ReminderSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const bootstrap = useBootstrap();
  const save = useSaveSettings();
  const enabled = bootstrap.data?.settings.reminders.enabled ?? false;
  const lead = bootstrap.data?.settings.reminders.defaultLeadMinutes ?? 10;
  const [permission, setPermission] = useState<PermissionState>("unsupported");

  // 应用里的通知权限要问系统，是异步的
  useEffect(() => {
    void notificationPermission().then(setPermission);
  }, []);

  const setEnabled = async (next: boolean) => {
    if (next) setPermission(await requestNotificationPermission());
    await save.mutateAsync({ reminders: { enabled: next } });
  };

  const sendTest = async () => {
    const { at, systemNotification } = await demoReminder("这是一条测试提醒", "到点时，提醒会像这样出现。");
    const hm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    toast(systemNotification ? `已安排，${hm} 看通知栏` : `已安排，${hm} 会在应用内提示`, "success");
    onClose();
  };

  return (
    <Sheet open={open} onClose={onClose} title="提醒">
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-1.5 text-[15px] font-medium">
              到点提醒我
              <Hint
                about="提醒"
                text={
                  isNativeApp
                    ? isIOS
                      ? "提醒由 iPhone 的系统通知发出，不用打开应用也会准时响。到点没响的话，到 设置 → 通知 → 拾光 里确认允许通知，并关掉“专注模式”对它的拦截。"
                      : "提醒由手机系统通知栏发出，不用打开应用，关屏也会准时响。到点没响的话，确认系统允许拾光发通知，并且电池设置里没有限制它。"
                    : "网页只有开着的时候才能提醒。装成安卓应用后，提醒由手机系统接管，关屏、关掉应用也会准时响。"
                }
              />
            </div>
            <div className="mt-0.5 text-[13px] text-ink-soft">每项开始前 {lead} 分钟提醒</div>
          </div>
          <Toggle checked={enabled} onChange={setEnabled} label="到点提醒" />
        </div>

        <div className="flex items-center justify-between gap-4 rounded-[14px] bg-paper px-4 py-3">
          <div className="flex items-center gap-3">
            {permission === "granted" ? <Bell className="size-5 text-ink-soft" /> : <BellOff className="size-5 text-ink-faint" />}
            <div className="text-[13px] leading-snug">
              {permission === "granted"
                ? isNativeApp
                  ? "系统通知已开启"
                  : "浏览器通知已开启"
                : permission === "unsupported"
                  ? "这个浏览器不支持系统通知"
                  : permission === "denied"
                    ? isNativeApp
                      ? "系统通知被关掉了，只能在应用内提示"
                      : "系统通知被浏览器拦下了，只能在应用内提示"
                    : "系统通知还没有授权"}
            </div>
          </div>
          {permission === "default" && (
            <Button size="sm" variant="outline" onClick={() => void requestNotificationPermission().then(setPermission)}>
              授权
            </Button>
          )}
          {permission === "denied" && isNativeApp && !isIOS && (
            <Button size="sm" variant="outline" onClick={() => void openNotificationSettings()}>
              去开启
            </Button>
          )}
        </div>

        <Button variant="accent" block onClick={sendTest} className="mt-5">
          1 分钟后发一条测试提醒
        </Button>
      </div>
    </Sheet>
  );
}

/** 右上角的菜单：身体数据、每日回顾、周报、回忆、倒数日不占计划页，收在这里。每一行写着那一块现在的情况 */
function PlanMenu({ open, onClose, today, onOpen }: { open: boolean; onClose: () => void; today: string; onOpen: (next: PlanSection) => void }) {
  const day = useDay(today);
  const week = useReport("week", today).data;
  const summary = day.data?.summary;
  const hasData = Boolean(summary && hasHealthData(summary));
  const recordCount = day.data?.records.length ?? 0;
  const hasReview = Boolean(day.data?.review);
  // 菜单里“倒数日”那一行写着最近的一个
  const nearest = (useCountdowns().data ?? [])[0];
  const icon = { size: 19, strokeWidth: 1.7 } as const;
  const pick = (next: PlanSection) => {
    onClose();
    onOpen(next);
  };
  return (
    <Sheet open={open} onClose={onClose} title="更多">
      <div className="pb-2">
        <GroupList
          title="记录与回顾"
          testId="plan-menu"
          items={[
            { label: "身体数据", icon: <HeartPulse {...icon} />, detail: hasData ? `今天 ${recordCount} 项` : "今天还没有数据", onClick: () => pick("health") },
            { label: "每日回顾", icon: <PenLine {...icon} />, detail: hasReview ? "今天的总结已经写好" : "今天的总结还没写", onClick: () => pick("review") },
            { label: "周报", icon: <ChartColumn {...icon} />, detail: week && week.events.percent !== null ? `本周完成 ${week.events.percent}%` : "按周、按月看", onClick: () => pick("report") },
            { label: "回忆", icon: <Search {...icon} />, detail: "搜一搜过去的事", onClick: () => pick("recall") },
            { label: "倒数日", icon: <Hourglass {...icon} />, detail: nearest ? `${nearest.title} · ${countdownLabel(nearest, today)}` : "还没有添加", onClick: () => pick("countdown") },
          ]}
        />
      </div>
    </Sheet>
  );
}

/** 日记：这一天写了没有。标题那一行进到全部日记，下面的按钮直接开始写这一天的 */
function DiaryCard({ date, isToday, onOpen }: { date: string; isToday: boolean; onOpen: () => void }) {
  const { data: items = [], isPending } = useDiaryIndex();
  const [draft, setDraft] = useState<Draft | null>(null);
  const groups = [...new Set(items.map((item) => item.group))];
  const mine = items.filter((item) => item.date === date);
  const sub = mine.length ? `${mine.length} 篇 · ${mine[0].title || "无标题日记"}` : isPending ? "正在打开…" : isToday ? "今天还没写" : "这一天没有日记";
  const write = () => setDraft({ input: { date, group: "", title: "", text: "" } });
  return (
    <>
      <Card className="px-4 pb-4 pt-2" testId="plan-diary">
        <button className="flex min-h-11 w-full items-center gap-2 text-left" onClick={onOpen}>
          <span className="shrink-0 font-display text-[16px] font-semibold">日记</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-ink-soft">{sub}</span>
          <ChevronRight className="size-4 shrink-0 text-ink-faint" />
        </button>
        <div>
          <Button size="sm" variant="outline" onClick={write}>
            <NotebookPen className="size-4" />
            {mine.length ? "再写一篇" : isToday ? "写日记" : "补一篇"}
          </Button>
        </div>
      </Card>
      {draft && <DiaryEditor draft={draft} groups={groups} close={() => setDraft(null)} />}
    </>
  );
}

function PlanHome() {
  const { setSection, askAssistant } = useNav();
  const bootstrap = useBootstrap();
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<EventItem | null>(null);
  const [noting, setNoting] = useState<EventItem | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const createEvent = useCreateEvent();
  const now = useNow();

  const today = bootstrap.data?.today ?? todayLocal();
  const date = addDays(today, offset);
  const isToday = offset === 0;
  const day = useDay(date);
  const name = bootstrap.data?.settings.profile.name ?? "";

  // 这一天要面对的事：有钟点的按时间排；不限时间的待办排在后面，里面可能有从更早的日子顺延过来的
  const all = useMemo(() => (day.data?.events ?? []).filter((e) => e.status !== "skipped"), [day.data]);
  const timed = useMemo(() => all.filter((e) => !e.untimed).sort((a, b) => a.start.localeCompare(b.start)), [all]);
  const todos = useMemo(() => all.filter((e) => e.untimed), [all]);
  const progress = day.data?.progress;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  // 下一件先看有钟点的；没有还没做的，再看第一件还没做的待办
  const nextTimed = isToday ? (timed.find((e) => e.status === "pending" && toMinutes(e.end) > nowMin) ?? null) : (timed.find((e) => e.status === "pending") ?? null);
  const nextUp = nextTimed ?? (todos.find((e) => e.status === "pending") ?? null);
  const inboxPending = bootstrap.data?.inboxPending ?? 0;

  const addManual = async () => {
    // 新事项默认落在下一个半点，打开编辑后可以直接改
    const base = isToday ? nowMin : toMinutes("09:00");
    const start = fromMinutes(Math.ceil((base + 5) / 30) * 30);
    const end = fromMinutes(toMinutes(start) + 30);
    try {
      const event = await createEvent.mutateAsync({ date, start, end, title: "新事项", category: "other", remindBeforeMin: 10 });
      setEditing(event);
    } catch (err) {
      toast(err instanceof Error ? err.message : "添加失败", "error");
    }
  };

  const addTodo = async () => {
    // 不限时间的待办：没有钟点，也不提醒
    try {
      const event = await createEvent.mutateAsync({ date, start: "", end: "", untimed: true, title: "新待办", category: "other", remindBeforeMin: 0 });
      setEditing(event);
    } catch (err) {
      toast(err instanceof Error ? err.message : "添加失败", "error");
    }
  };

  const askToPlan = () => askAssistant({ kind: "plan", date });

  // 从便利贴进到完整的编辑：一次只开一个弹层
  const openEditor = (event: EventItem) => {
    setNoting(null);
    setEditing(event);
  };

  // 标题写"今天 / 明天 / 昨天"，再远的日子直接写日期
  const label = relativeDateLabel(date, today);
  const titled = ["今天", "明天", "昨天", "后天"].includes(label);
  const kicker = isToday ? `${greeting(now, name)} · ${weekdayLabel(date)}` : `${titled ? `${fmtDateCN(date)} · ` : ""}${weekdayLabel(date)}`;

  return (
    <div className="flex flex-col gap-4 pb-3">
      {/* 页头吸顶：标题、翻日、提醒设置和菜单一直看得见，滚上去的内容从页头下面过去。
          助手现在用哪种方式回答，不在这里标：助手页的标题旁和便签上都写着 */}
      <header className="page-head">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[13px] text-ink-soft">{kicker}</div>
            <h1 className="mt-0.5 font-display text-[32px] font-semibold leading-tight tracking-tight">
              {titled ? label : fmtDateCN(date)}
              {isToday && <span className="ml-2 font-num text-[18px] font-normal text-ink-faint">{date.slice(5).replace("-", " / ")}</span>}
            </h1>
          </div>
          <div className="mt-4 flex shrink-0 gap-2">
            <button onClick={() => setReminderOpen(true)} aria-label="提醒设置" className="grid size-10 place-items-center rounded-full border border-line bg-card text-ink-soft">
              <Bell className="size-[18px]" />
            </button>
            <button onClick={() => setMenuOpen(true)} aria-label="更多" className="grid size-10 place-items-center rounded-full border border-line bg-card text-ink-soft">
              <EllipsisVertical className="size-[18px]" />
            </button>
          </div>
        </div>

        {/* 前后翻日子，离开今天后右侧出现"回到今天" */}
        <div className="mt-2 flex items-center justify-between">
          <div className="flex gap-2">
            <button onClick={() => setOffset(offset - 1)} aria-label="前一天" className="grid size-9 place-items-center rounded-full border border-line bg-card text-ink-soft">
              <ChevronLeft className="size-4" />
            </button>
            <button onClick={() => setOffset(offset + 1)} aria-label="后一天" className="grid size-9 place-items-center rounded-full border border-line bg-card text-ink-soft">
              <ChevronRight className="size-4" />
            </button>
          </div>
          {!isToday && (
            <button onClick={() => setOffset(0)} className="text-[13px] text-ink-soft">
              回到今天
            </button>
          )}
        </div>
      </header>

      {day.isError ? (
        <Note tone="warn">这一天的情况没有读出来：{day.error.message}</Note>
      ) : (
        <>
          {all.length === 0 ? (
            <EmptyDayCard isToday={isToday} onAsk={askToPlan} onAdd={() => void addManual()} onAddTodo={() => void addTodo()} adding={createEvent.isPending} />
          ) : (
            <ScheduleCard
              title={isToday ? "今日安排" : "当天的安排"}
              date={date}
              isToday={isToday}
              now={now}
              timed={timed}
              todos={todos}
              nextId={nextUp?.id ?? null}
              progress={progress}
              onOpen={setNoting}
              onAsk={askToPlan}
            >
              <AddButtons onAdd={() => void addManual()} onAddTodo={() => void addTodo()} disabled={createEvent.isPending} />
            </ScheduleCard>
          )}

          {/* 要拍板、要留意的事：本机规则找出来的、自己粘贴进来的通知、每天那一版建议 */}
          {isToday && <NoticeCard />}
          {inboxPending > 0 && (
            <RowCard
              icon={<ClipboardList className="size-[18px] text-accent-deep" />}
              title={`${inboxPending} 条通知待确认`}
              onClick={() => setInboxOpen(true)}
              testId="today-inbox"
            />
          )}
          {isToday && (bootstrap.data?.settings.assistant.dailyPlan ?? true) && <DailyPlanCard date={date} modelName={bootstrap.data?.aiModel ?? ""} />}

          {/* 这一天之前最近的倒数日；点进去是全部 */}
          <CountdownStrip date={date} />

          {/* 打卡和日记是每天的事：翻到别的日子，只看那一天的安排和日记 */}
          {isToday && <TodayHabits today={today} onOpen={() => setSection("habits")} />}
          {date <= today && <DiaryCard date={date} isToday={isToday} onOpen={() => setSection("diary")} />}
        </>
      )}

      <PlanMenu open={menuOpen} onClose={() => setMenuOpen(false)} today={today} onOpen={setSection} />
      <StickyNote event={noting} onClose={() => setNoting(null)} onOpenSettings={openEditor} />
      <EventEditor event={editing} onClose={() => setEditing(null)} />
      <InboxSheet open={inboxOpen} onClose={() => setInboxOpen(false)} />
      <ReminderSheet open={reminderOpen} onClose={() => setReminderOpen(false)} />
    </div>
  );
}

/** “计划”页：section 为空是计划页本身，否则是菜单或页面上点进去的一块 */
export function PlanPage({ section, onSectionChange }: { section: PlanSection | null; onSectionChange: (next: PlanSection | null) => void }) {
  const bootstrap = useBootstrap();
  const today = bootstrap.data?.today ?? todayLocal();
  if (section !== null) return <PlanDetail section={section} today={today} onBack={() => onSectionChange(null)} />;
  return <PlanHome />;
}

/** 有钟点的一项：左边是开始时间和长短。next：这一件是接下来要做的，整行用底色衬出来，并写明怎么提醒 */
function EventLine({ event, next, remind, onOpen }: { event: EventItem; next?: string; remind: string; onOpen: (e: EventItem) => void }) {
  const toggle = useToggleEvent();
  const meta = CATEGORY_META[event.category];
  const done = event.status === "done";
  return (
    <div className={`flex items-stretch gap-3 px-4 py-3 ${next ? "bg-paper" : ""}`}>
      <div className="w-[64px] shrink-0 pt-[3px] text-right">
        <div className={`font-num text-[17px] leading-none ${done ? "text-ink-faint" : ""}`}>{event.start}</div>
        <div className="mt-1 whitespace-nowrap text-[11px] text-ink-faint">{fmtMinutes(toMinutes(event.end) - toMinutes(event.start))}</div>
      </div>
      <div className="w-[3px] shrink-0 rounded-full" style={{ background: meta.color, opacity: done ? 0.25 : 0.9 }} />
      <button onClick={() => onOpen(event)} className="min-w-0 flex-1 text-left">
        <div className={`text-[15px] leading-snug ${done ? "done-strike text-ink-faint" : next ? "font-medium text-ink" : "text-ink"}`}>{event.title}</div>
        {next && (
          <div className="mt-0.5 text-[12px] leading-relaxed">
            <span className="font-medium text-accent-deep">{next}</span>
            <span className="text-ink-soft"> · {remind}</span>
          </div>
        )}
        {event.note && (
          <div className="mt-0.5 flex items-start gap-1.5 text-[12px] leading-relaxed text-ink-soft">
            <NoteIcon className="mt-[3px] size-3.5 shrink-0 text-warn" />
            <span className="line-clamp-1">{event.note}</span>
          </div>
        )}
      </button>
      <div className="pt-[1px]">
        <CheckCircle checked={done} onToggle={() => toggle.mutate({ id: event.id, status: done ? "pending" : "done" })} />
      </div>
    </div>
  );
}

/** 不限时间的待办：没有钟点。从更早的日子顺延过来的，会写明原定哪一天 */
function TodoLine({ event, date, next, onOpen }: { event: EventItem; date: string; next?: string; onOpen: (e: EventItem) => void }) {
  const toggle = useToggleEvent();
  const meta = CATEGORY_META[event.category];
  const done = event.status === "done";
  const carried = event.date < date;
  return (
    <div className={`flex items-stretch gap-3 px-4 py-3 ${next ? "bg-paper" : ""}`}>
      <div className="w-[3px] shrink-0 rounded-full" style={{ background: meta.color, opacity: done ? 0.25 : 0.9 }} />
      <button onClick={() => onOpen(event)} className="min-w-0 flex-1 text-left">
        <div className={`text-[15px] leading-snug ${done ? "done-strike text-ink-faint" : next ? "font-medium text-ink" : "text-ink"}`}>{event.title}</div>
        {next && (
          <div className="mt-0.5 text-[12px] leading-relaxed">
            <span className="font-medium text-accent-deep">{next}</span>
            <span className="text-ink-soft"> · 不限时间，不提醒</span>
          </div>
        )}
        {carried && <div className="mt-0.5 text-[11px] text-warn-ink">原定 {fmtDateCN(event.date)}，没做完顺延过来</div>}
        {event.note && (
          <div className="mt-0.5 flex items-start gap-1.5 text-[13px] leading-relaxed text-ink-soft">
            <NoteIcon className="mt-[3px] size-3.5 shrink-0 text-warn" />
            <span className="font-hand line-clamp-1">{event.note}</span>
          </div>
        )}
      </button>
      <div className="pt-[1px]">
        <CheckCircle checked={done} onToggle={() => toggle.mutate({ id: event.id, status: done ? "pending" : "done" })} />
      </div>
    </div>
  );
}
