// "今天"页：日期与问候、下一件事、完成进度、身体数据、今日收支、通知待确认、时间轴、不限时间的待办、每日总结。
// 点一下某件事，会贴出一张便利贴，上面可以写备注。
import { useEffect, useMemo, useState } from "react";
import { AlarmClock, Bell, BellOff, BookOpen, ChevronLeft, ChevronRight, ClipboardList, Footprints, HeartPulse, Moon, Plus, Sparkles, StickyNote as NoteIcon, Wallet, X } from "lucide-react";
import { TodayHabits } from "../components/HabitTracker";
import { useNav } from "../App";
import { useBootstrap, useCreateEvent, useCreateReview, useDailyRecommendation, useDailyRecommendationActions, useDay, useLedger, useSaveSettings, useToggleEvent } from "../hooks";
import {
  addDays,
  CATEGORY_META,
  categoryLabel,
  categoryMeta,
  emptySummary,
  fmtDateCN,
  fmtMinutes,
  formatYuan,
  fromMinutes,
  relativeDateLabel,
  toMinutes,
  todayLocal,
  weekdayLabel,
  type EventItem,
  type HealthSummary,
} from "../shared";
import { notificationPermission, requestNotificationPermission, demoReminder, type PermissionState } from "../reminders";
import { isIOS, isNativeApp, openNotificationSettings } from "../native";
import { EventEditor } from "../components/EventEditor";
import { InboxSheet } from "../components/InboxSheet";
import { StickyNote } from "../components/StickyNote";
import { PlanCard } from "../components/AssistantCards";
import { toast, Button, Card, CategoryTag, CheckCircle, Empty, Note, ProgressRing, SectionTitle, Sheet, Toggle } from "../components/ui";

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

/** 没有下一件事时的卡片。空着和做完了是两种心情，话说得不一样 */
function NextUpCard({ event, hasEvents, isToday, now, onOpen, onAsk }: { event: EventItem | null; hasEvents: boolean; isToday: boolean; now: Date; onOpen: (e: EventItem) => void; onAsk: () => void }) {
  const toggle = useToggleEvent();
  if (!event) {
    const fresh = !hasEvents;
    return (
      <Card className="p-5">
        <div className="flex items-center gap-3">
          <Sparkles className="size-6 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <div className="font-display text-[18px] font-semibold">{isToday ? (fresh ? "今天还是一张白纸" : "今天的安排都做完了") : "这一天还没有安排"}</div>
            <p className="mt-0.5 text-[13px] text-ink-soft">{isToday && !fresh ? "留点空白也很好。想加点什么，跟我说一句。" : "说几句话，我来帮你排时间、设好提醒。"}</p>
          </div>
        </div>
        <Button variant="accent" className="mt-4" onClick={onAsk}>
          {isToday && !fresh ? "再加点安排" : "让 AI 安排"}
        </Button>
      </Card>
    );
  }

  const remindAt = event.remindAt ? new Date(event.remindAt) : null;
  const remindText = event.untimed
    ? "不限时间，不提醒；没做完会一直留着"
    : event.remindBeforeMin === 0
      ? "开始时提醒"
      : remindAt && isToday && remindAt.getTime() < now.getTime()
        ? "提醒时间已过"
        : remindAt
          ? `提前 ${event.remindBeforeMin} 分钟提醒`
          : "不提醒";

  return (
    <Card className="p-5">
      <div className="flex items-start gap-4">
        <div className="shrink-0">
          {/* 不限时间的待办没有钟点，这一格写它是什么 */}
          <div className="font-display text-[40px] font-semibold leading-none tracking-tight">{event.untimed ? "待办" : <span className="font-num font-normal">{event.start}</span>}</div>
          <div className="mt-1 whitespace-nowrap text-[12px] text-ink-faint">{event.untimed ? "不限时间" : fmtMinutes(toMinutes(event.end) - toMinutes(event.start))}</div>
        </div>
        <div className="min-w-0 flex-1 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-medium tracking-wide text-accent">{isToday ? "接下来" : "下一件"}</span>
            <CategoryTag category={event.category} />
          </div>
          <button onClick={() => onOpen(event)} className="mt-1.5 block text-left font-display text-[19px] font-semibold leading-snug text-ink">
            {event.title}
          </button>
          {event.note && <p className="mt-1 line-clamp-2 text-[13px] leading-relaxed text-ink-soft">{event.note}</p>}
        </div>
      </div>
      <div className="mt-4 flex items-center justify-between gap-3">
        <span className="text-[12px] text-ink-faint">{remindText}</span>
        <Button size="sm" onClick={() => toggle.mutate({ id: event.id, status: "done" })} loading={toggle.isPending}>
          做完了
        </Button>
      </div>
    </Card>
  );
}

function HealthStrip({ summary, onOpen }: { summary: HealthSummary; onOpen: () => void }) {
  const cells = [
    { icon: Footprints, label: "步数", value: summary.steps === null ? "—" : summary.steps.toLocaleString("zh-CN") },
    { icon: Moon, label: "睡眠", value: summary.sleepHours === null ? "—" : summary.sleepHours.toFixed(1) },
    { icon: HeartPulse, label: "静息心率", value: summary.restingHr === null ? "—" : String(Math.round(summary.restingHr)) },
  ];
  return (
    <Card onClick={onOpen} label="今日身体数据" className="grid grid-cols-3 divide-x divide-line py-3">
      {cells.map((cell) => (
        <div key={cell.label} className="flex flex-col items-center gap-1 px-2 text-center">
          <cell.icon className="size-4 text-ink-faint" />
          <div className="font-num text-[22px] leading-none">{cell.value}</div>
          <div className="text-[11px] text-ink-faint">{cell.label}</div>
        </div>
      ))}
    </Card>
  );
}

/** 当天收支一览：有账才出现，点进去是记账页 */
function SpendingStrip({ date, onOpen }: { date: string; onOpen: () => void }) {
  const ledger = useLedger(date, date, 1);
  const summary = ledger.data?.summary;
  if (!summary || summary.count === 0) return null;
  return (
    <Card onClick={onOpen} label="当日收支" className="flex items-center gap-3 px-4 py-3.5">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-paper-deep text-ink-soft">
        <Wallet className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-num text-[16px] leading-tight">
          支出 {formatYuan(summary.expenseCents)}
          {summary.incomeCents > 0 && <span className="text-good"> · 收入 {formatYuan(summary.incomeCents)}</span>}
        </div>
        <div className="mt-0.5 text-[12px] text-ink-soft">
          记了 {summary.count} 笔{summary.byCategory[0] ? `，${summary.byCategory[0].category}最多` : ""}
        </div>
      </div>
      <ChevronRight className="size-4 shrink-0 text-ink-faint" />
    </Card>
  );
}

/**
 * 每天第一次打开时的那版建议：照着这个人自己的记录排的。
 * 这里只给概览；点“看看安排”逐项过目，确认之后才写进日程。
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
      <Card className="p-5" testId="daily-plan">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent/10 text-accent">
            <Sparkles className="size-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-display text-[17px] font-semibold">今天的建议</div>
            <div className="mt-0.5 text-[12px] text-ink-faint">{rec.variant > 1 ? `第 ${rec.variant} 版 · ` : ""}{rec.aiMode === "demo" ? "按你最近的记录排的" : `${modelName} 按你最近的记录排的`}</div>
          </div>
          <button onClick={() => void actions.setStatus("dismissed")} aria-label="今天不用" className="-mr-1 grid size-8 place-items-center rounded-full text-ink-faint">
            <X className="size-4" />
          </button>
        </div>
        {plan.analysis && <p className="mt-3 text-[14px] leading-relaxed text-ink">{plan.analysis}</p>}
        <ul className="mt-2.5 flex flex-col gap-2">
          {plan.blocks.map((b) => (
            <li key={`${b.start}-${b.title}`} className="flex items-baseline gap-2.5 text-[14px]">
              <span className="w-[42px] shrink-0 font-num text-[13px] text-ink-soft">{b.start}</span>
              <span className="size-1.5 shrink-0 rounded-full" style={{ background: categoryMeta(b.category).color }} />
              <span className="min-w-0 flex-1 truncate">{b.title}</span>
              <span className="shrink-0 text-[11px] text-ink-faint">{categoryLabel(b.category)}</span>
            </li>
          ))}
          {plan.todos.map((t) => (
            <li key={t.title} className="flex items-baseline gap-2.5 text-[14px]">
              <span className="w-[42px] shrink-0 text-[12px] text-ink-soft">待办</span>
              <span className="size-1.5 shrink-0 rounded-full" style={{ background: categoryMeta(t.category).color }} />
              <span className="min-w-0 flex-1 truncate">{t.title}</span>
              <span className="shrink-0 text-[11px] text-ink-faint">{categoryLabel(t.category)}</span>
            </li>
          ))}
        </ul>
        {rec.basedOn.length > 0 && <p className="mt-2.5 text-[11px] leading-relaxed text-ink-faint">参考了：{rec.basedOn.join("、")}。确认后才会写进日程。</p>}
        {rec.degraded && <p className="mt-1.5 text-[11px] leading-relaxed text-warn-ink">模型这次没连上，这一版是本机规则排的。</p>}
        <div className="mt-3.5 flex gap-2">
          <Button variant="accent" size="sm" onClick={() => setOpen(true)}>
            看看安排
          </Button>
          <Button variant="outline" size="sm" onClick={() => void run(actions.regenerate)} loading={busy}>
            换一版
          </Button>
        </div>
      </Card>
      <Sheet open={open} onClose={() => setOpen(false)} title="今天的建议" bare>
        {open && (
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
            <div className="text-[15px] font-medium">到点提醒我</div>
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

        <Note>
          {isNativeApp
            ? isIOS
              ? "提醒由 iPhone 的系统通知发出，不用打开应用也会准时响。如果到点没响，到 设置 → 通知 → 拾光 里确认允许通知，并关掉“专注模式”对它的拦截。"
              : "提醒由手机系统通知栏发出，不用打开应用，关屏也会准时响。如果到点没响，请确认系统允许拾光发通知，并在电池设置里不要限制它。"
            : "网页只有开着的时候才能提醒。装成安卓应用后，提醒由手机系统接管，关屏、杀掉应用也会准时响。"}
        </Note>

        <Button variant="accent" block onClick={sendTest}>
          1 分钟后发一条测试提醒
        </Button>
      </div>
    </Sheet>
  );
}

export function TodayPage() {
  const { setTab, setSection, askAssistant, openReview } = useNav();
  const bootstrap = useBootstrap();
  const [offset, setOffset] = useState(0);
  const [editing, setEditing] = useState<EventItem | null>(null);
  const [noting, setNoting] = useState<EventItem | null>(null);
  const [inboxOpen, setInboxOpen] = useState(false);
  const [reminderOpen, setReminderOpen] = useState(false);
  const createEvent = useCreateEvent();
  const createReview = useCreateReview();
  const now = useNow();

  const today = bootstrap.data?.today ?? todayLocal();
  const date = addDays(today, offset);
  const isToday = offset === 0;
  const day = useDay(date);
  const aiMode = bootstrap.data?.aiMode ?? "demo";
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

  // 从便利贴进到完整的编辑：一次只开一个弹层
  const openEditor = (event: EventItem) => {
    setNoting(null);
    setEditing(event);
  };

  // 身体数据那一块在“数据”页里；从今天页进去时切回那一块
  const openHealth = () => {
    setSection("health");
    setTab("health");
  };

  const writeReview = async () => {
    try {
      await createReview.mutateAsync(date);
      openReview();
    } catch (err) {
      toast(err instanceof Error ? err.message : "生成失败", "error");
    }
  };

  // 标题写"今天 / 明天 / 昨天"，再远的日子直接写日期
  const label = relativeDateLabel(date, today);
  const titled = ["今天", "明天", "昨天", "后天"].includes(label);
  const kicker = isToday ? `${greeting(now, name)} · ${weekdayLabel(date)}` : `${titled ? `${fmtDateCN(date)} · ` : ""}${weekdayLabel(date)}`;

  return (
    <div className="flex flex-col gap-5 pb-3">
      <header className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[13px] text-ink-soft">{kicker}</div>
          <h1 className="mt-0.5 font-display text-[32px] font-semibold leading-tight tracking-tight">
            {titled ? label : fmtDateCN(date)}
            {isToday && <span className="ml-2 font-num text-[18px] font-normal text-ink-faint">{date.slice(5).replace("-", " / ")}</span>}
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-2 pt-1">
          {aiMode === "demo" && (
            <button onClick={() => setTab("settings", "ai")} className="rounded-full border border-warn-line bg-warn-soft px-2.5 py-1 text-[12px] font-medium text-warn-ink">
              演示模式
            </button>
          )}
          <button onClick={() => setReminderOpen(true)} aria-label="提醒设置" className="grid size-10 place-items-center rounded-full border border-line bg-card text-ink-soft">
            <Bell className="size-[18px]" />
          </button>
        </div>
      </header>

      {/* 前后翻日子，离开今天后右侧出现"回到今天" */}
      <div className="flex items-center justify-between">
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

      {day.isError ? (
        <Note tone="warn">这一天的情况没有读出来：{day.error.message}</Note>
      ) : (
        <>
          <NextUpCard event={nextUp} hasEvents={all.length > 0} isToday={isToday} now={now} onOpen={setNoting} onAsk={() => askAssistant({ kind: "plan", date })} />

          {/* 每天打开时给的那版建议：只对今天，用了或先不用了就不再出现 */}
          {isToday && (bootstrap.data?.settings.assistant.dailyPlan ?? true) && <DailyPlanCard date={date} modelName={bootstrap.data?.aiModel ?? ""} />}

          {progress && progress.totalCount > 0 && (
            <Card className="flex items-center gap-5 px-5 py-4">
              <ProgressRing percent={progress.percent} size={84} stroke={7}>
                <div className="text-center leading-none">
                  <div className="font-num text-[20px]">{progress.percent}</div>
                  <div className="text-[10px] text-ink-faint">%</div>
                </div>
              </ProgressRing>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium">
                  已完成 {progress.doneCount} / {progress.totalCount} 项
                </div>
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                  {progress.byCategory.map((c) => (
                    <span key={c.category} className="inline-flex items-center gap-1.5 text-[12px]" style={{ color: categoryMeta(c.category).color }}>
                      <span className="size-1.5 rounded-full" style={{ background: categoryMeta(c.category).color }} />
                      {categoryLabel(c.category)} {c.doneCount}/{c.totalCount}
                    </span>
                  ))}
                </div>
              </div>
            </Card>
          )}

          {isToday && <TodayHabits today={today} onOpen={() => { setSection("habits"); setTab("health"); }} />}
          {date <= today && <HealthStrip summary={day.data?.summary ?? emptySummary()} onOpen={openHealth} />}
          {date <= today && <SpendingStrip date={date} onOpen={() => setTab("ledger")} />}

          {inboxPending > 0 && (
            <Card onClick={() => setInboxOpen(true)} className="flex items-center gap-3 px-4 py-3.5">
              <ClipboardList className="size-5 shrink-0 text-accent" />
              <div className="min-w-0 flex-1">
                <div className="text-[14px] font-medium">{inboxPending} 条通知待确认</div>
                <div className="text-[12px] text-ink-soft">里面可能有要放进日程的事</div>
              </div>
              <ChevronRight className="size-4 text-ink-faint" />
            </Card>
          )}

          <section>
            <SectionTitle extra={<span className="text-[12px] text-ink-faint">{all.length} 项</span>}>{isToday ? "今日安排" : "当天的安排"}</SectionTitle>
            {day.data && all.length === 0 ? (
              <Card>
                <Empty
                  icon={<Sparkles />}
                  title="这一天还是空白的"
                  hint="跟我说说想学什么、练什么、做哪些工作，我来排时间并设好提醒；没说时间的，记成不限时间的待办。"
                  action={
                    <Button variant="ink" onClick={() => askAssistant({ kind: "plan", date })}>
                      用几句话安排
                    </Button>
                  }
                />
                <div className="grid grid-cols-2 gap-2 px-5 pb-5">
                  <Button variant="outline" onClick={addManual} disabled={createEvent.isPending}>
                    <AlarmClock className="size-4" />
                    添加提醒
                  </Button>
                  <Button variant="outline" onClick={addTodo} disabled={createEvent.isPending}>
                    <Plus className="size-4" />
                    添加待办
                  </Button>
                </div>
              </Card>
            ) : (
              <div className="flex flex-col gap-3">
                {timed.length > 0 && (
                  <Card className="px-4">
                    <div className="divide-y divide-line/70">
                      {timed.map((event) => (
                        <EventLine key={event.id} event={event} onOpen={setNoting} />
                      ))}
                    </div>
                  </Card>
                )}

                <Card className="px-4">
                  {todos.length > 0 && (
                    <>
                      <div className="flex items-baseline justify-between gap-3 border-b border-line/70 py-3">
                        <div>
                          <span className="font-display text-[16px] font-semibold tracking-wide">待办</span>
                          <span className="ml-2 text-[12px] text-ink-faint">不限时间 · 不提醒</span>
                        </div>
                        <span className="shrink-0 text-[12px] text-ink-faint">点一下写备注</span>
                      </div>
                      <div className="divide-y divide-line/70">
                        {todos.map((event) => (
                          <TodoLine key={event.id} event={event} date={date} onOpen={setNoting} />
                        ))}
                      </div>
                    </>
                  )}
                  <div className={`flex gap-2 py-3 ${todos.length > 0 ? "border-t border-line/70" : ""}`}>
                    <button onClick={addManual} disabled={createEvent.isPending} className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line py-2 text-[13px] text-ink-soft transition active:bg-paper-deep disabled:opacity-45">
                      <AlarmClock className="size-4" />
                      添加提醒
                    </button>
                    <button onClick={addTodo} disabled={createEvent.isPending} className="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line py-2 text-[13px] text-ink-soft transition active:bg-paper-deep disabled:opacity-45">
                      <Plus className="size-4" />
                      添加待办
                    </button>
                  </div>
                </Card>
              </div>
            )}
          </section>

          {date <= today && (
            <Card onClick={() => (day.data?.review ? openReview() : writeReview())} label="每日总结" className="flex items-center gap-4 px-5 py-4">
              <BookOpen className="size-6 shrink-0 text-ink-soft" />
              <div className="min-w-0 flex-1">
                <div className="font-display text-[16px] font-semibold">{day.data?.review ? "今天的总结已经写好" : "今晚给自己写一份总结"}</div>
                <div className="mt-0.5 line-clamp-1 text-[13px] text-ink-soft">{day.data?.review ? day.data.review.verdict : "结合完成情况、运动、睡眠和消费，给出明天怎么安排的建议"}</div>
              </div>
              <Button size="sm" variant={day.data?.review ? "outline" : "ink"} onClick={() => (day.data?.review ? openReview() : writeReview())} loading={createReview.isPending}>
                {day.data?.review ? "查看" : "写总结"}
              </Button>
            </Card>
          )}
        </>
      )}

      <StickyNote event={noting} onClose={() => setNoting(null)} onOpenSettings={openEditor} />
      <EventEditor event={editing} onClose={() => setEditing(null)} />
      <InboxSheet open={inboxOpen} onClose={() => setInboxOpen(false)} />
      <ReminderSheet open={reminderOpen} onClose={() => setReminderOpen(false)} />
    </div>
  );
}

/** 有钟点的一项：左边是开始时间和长短 */
function EventLine({ event, onOpen }: { event: EventItem; onOpen: (e: EventItem) => void }) {
  const toggle = useToggleEvent();
  const meta = CATEGORY_META[event.category];
  const done = event.status === "done";
  return (
    <div className="flex items-stretch gap-3 py-3">
      <div className="w-[64px] shrink-0 pt-[3px] text-right">
        <div className={`font-num text-[17px] leading-none ${done ? "text-ink-faint" : ""}`}>{event.start}</div>
        <div className="mt-1 whitespace-nowrap text-[11px] text-ink-faint">{fmtMinutes(toMinutes(event.end) - toMinutes(event.start))}</div>
      </div>
      <div className="w-[3px] shrink-0 rounded-full" style={{ background: meta.color, opacity: done ? 0.25 : 0.9 }} />
      <button onClick={() => onOpen(event)} className="min-w-0 flex-1 text-left">
        <div className={`text-[15px] leading-snug ${done ? "done-strike text-ink-faint" : "text-ink"}`}>{event.title}</div>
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
function TodoLine({ event, date, onOpen }: { event: EventItem; date: string; onOpen: (e: EventItem) => void }) {
  const toggle = useToggleEvent();
  const meta = CATEGORY_META[event.category];
  const done = event.status === "done";
  const carried = event.date < date;
  return (
    <div className="flex items-stretch gap-3 py-3">
      <div className="w-[3px] shrink-0 rounded-full" style={{ background: meta.color, opacity: done ? 0.25 : 0.9 }} />
      <button onClick={() => onOpen(event)} className="min-w-0 flex-1 text-left">
        <div className={`text-[15px] leading-snug ${done ? "done-strike text-ink-faint" : "text-ink"}`}>{event.title}</div>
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
