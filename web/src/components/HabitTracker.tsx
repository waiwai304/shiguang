import { useState } from "react";
import { Check, ChevronLeft, ChevronRight, Plus, Trash2 } from "lucide-react";
import { habitProgress, type HabitLog } from "../../../shared/habits";
import { api } from "../api";
import { useHabitLog } from "../hooks";
import { addDays, relativeDateLabel, weekdayLabel } from "../shared";
import { HabitAchievements, HabitHeatmap } from "./HabitInsights";
import { Button, Card, Field, Sheet, TextInput, toast, useConfirm } from "./ui";

function useToggleHabit() {
  const [saving, setSaving] = useState(false);
  const toggle = async (item: HabitLog, date: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await api.changeHabit({ type: "check", title: item.title, date, done: !item.dates.includes(date) });
    } catch (error) {
      toast(error instanceof Error ? error.message : "打卡没有保存，请再试一次", "error");
    } finally {
      setSaving(false);
    }
  };
  return { toggle, saving };
}

// 计划页上的打卡卡。还没有习惯时也留着这张卡：从它进到习惯那一页去添加
export function TodayHabits({ today, onOpen }: { today: string; onOpen: () => void }) {
  const log = useHabitLog();
  const items = log.data ?? [];
  const { toggle, saving } = useToggleHabit();
  const count = items.filter((item) => item.dates.includes(today)).length;
  return (
    <Card className="px-4 pb-4 pt-2" testId="today-habits">
      <button className="flex min-h-11 w-full items-center gap-2 text-left" onClick={onOpen}>
        <span className="flex-1 font-display text-[16px] font-semibold">习惯打卡</span>
        {items.length > 0 && <span className="font-num text-ink-soft">{count} / {items.length}</span>}
        <ChevronRight className="size-4 text-ink-faint" />
      </button>
      {items.length === 0 ? (
        !log.isPending && (
          <button onClick={onOpen} className="min-h-9 text-[13px] text-ink-soft">
            还没有习惯，点这里添加
          </button>
        )
      ) : (
        <div className="flex flex-wrap gap-2">
          {items.slice(0, 6).map((item) => {
            const done = item.dates.includes(today);
            return (
              <button key={item.title} aria-pressed={done} disabled={saving} onClick={() => void toggle(item, today)}
                className={`flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-3 text-sm ${done ? "border-good/20 bg-good/10 text-good" : "border-line bg-card/60"}`}>
                {done ? <Check size={16} /> : <Plus size={16} />}
                <span className="truncate">{item.title}</span>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}

export function HabitTracker({ today }: { today: string }) {
  const log = useHabitLog();
  const items = log.data ?? [];
  const [week, setWeek] = useState(0);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const confirm = useConfirm();
  const { toggle, saving } = useToggleHabit();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6 - week * 7));
  const completed = items.filter((item) => item.dates.includes(today)).length;
  const add = async () => {
    if (!title.trim() || adding) return;
    setAdding(true);
    try {
      await api.changeHabit({ type: "add", title });
      setOpen(false);
      setTitle("");
      setWeek(0);
    } catch (error) {
      toast(error instanceof Error ? error.message : "添加失败，请再试一次", "error");
    } finally {
      setAdding(false);
    }
  };
  const remove = async (name: string) => {
    if (!await confirm({ title: "删除这个习惯？", message: `「${name}」的所有打卡记录也会删除。`, confirmText: "删除", danger: true })) return;
    try {
      await api.changeHabit({ type: "delete", title: name });
    } catch (error) {
      toast(error instanceof Error ? error.message : "删除失败，请再试一次", "error");
    }
  };

  return (
    <section className="flex flex-col gap-3" data-testid="habit-tracker">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-[19px] font-semibold">{items.length ? `今天已打卡 ${completed} / ${items.length}` : "想坚持做什么？"}</h2>
        </div>
        <Button className="shrink-0" variant="accent" onClick={() => setOpen(true)}><Plus size={16} />添加习惯</Button>
      </div>
      {log.isError && <p className="text-warn-ink">习惯记录读取失败，请重新打开页面。</p>}
      {log.isSuccess && !items.length && (
        <Card className="p-5">
          <p className="text-[15px] leading-7">
            从一件小事开始，比如读书、拉伸或早睡。也可以直接对助手说「打卡阅读」，确认后这里会多一条记录。
          </p>
        </Card>
      )}
      {items.length > 0 && (
        <div className="flex items-center justify-between">
          <button className="grid size-11 place-items-center rounded-full bg-card/60" aria-label="前七天" onClick={() => setWeek(week + 1)}><ChevronLeft size={17} /></button>
          <button className="min-h-11 text-[14px] text-ink-soft" onClick={() => setWeek(0)}>
            {days[0].slice(5).replace("-", "/")} — {days[6].slice(5).replace("-", "/")}{week ? " · 回今天" : " · 近七天"}
          </button>
          <button className="grid size-11 place-items-center rounded-full bg-card/60 disabled:opacity-30" disabled={!week} aria-label="后七天" onClick={() => setWeek(week - 1)}><ChevronRight size={17} /></button>
        </div>
      )}
      {items.map((item) => {
        const progress = habitProgress(item, today);
        const dates = new Set(item.dates);
        return (
          <Card className="px-3 pb-4 pt-3" key={item.title}>
            <div className="mb-3 flex items-center gap-2 pl-1">
              <div className="min-w-0 flex-1">
                <h3 className="break-all text-[17px] font-semibold">{item.title}</h3>
                <p className="mt-1 text-[12px] text-ink-soft">连续 {progress.streak} 天 · 近七天 {progress.week} 天 · 累计 {dates.size} 天</p>
              </div>
              <button aria-label={`删除习惯${item.title}`} onClick={() => void remove(item.title)} className="grid size-10 place-items-center rounded-full text-ink-soft"><Trash2 size={16} /></button>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {days.map((date) => {
                const marked = dates.has(date);
                const current = date === today;
                return (
                  <button key={date} disabled={saving} aria-label={`${item.title} · ${relativeDateLabel(date, today)}`} aria-pressed={marked}
                    onClick={() => void toggle(item, date)}
                    className={`flex min-h-[72px] flex-col items-center justify-center gap-1 rounded-full border transition active:scale-95 ${marked ? "border-accent/20 bg-accent/10 text-accent-deep" : current ? "border-accent/50 text-accent-deep" : "border-transparent bg-paper/80 text-ink-soft"}`}>
                    <span className="text-[11px]">{current ? "今天" : weekdayLabel(date)}</span>
                    <span className="font-num text-base">{Number(date.slice(-2))}</span>
                    {marked ? <Check size={15} strokeWidth={3} /> : <span className="my-1 size-[7px] rounded-full border border-current opacity-60" />}
                  </button>
                );
              })}
            </div>
          </Card>
        );
      })}
      {/* 每个习惯的近七天在上面；这里往远了看：近 12 周的打卡情况，和一路攒下的成就 */}
      {items.length > 0 && (
        <>
          <HabitHeatmap items={items} today={today} />
          <HabitAchievements items={items} />
        </>
      )}
      <Sheet open={open} onClose={() => setOpen(false)} title="添加习惯">
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Field label="习惯名称"><TextInput aria-label="习惯名称" placeholder="例如 睡前阅读" maxLength={24} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
          <Button type="submit" variant="accent" block disabled={!title.trim()} loading={adding}>添加</Button>
        </form>
      </Sheet>
    </section>
  );
}
