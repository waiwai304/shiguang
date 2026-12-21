// 倒数日和纪念日：考试、生日、还款日。每年重复的过了会自动算到下一年；临近的那几天在计划页上提出来。
// 都只存在本机；“加到日程”是在那一天建一条不限时间的待办。
import { useState } from "react";
import { CalendarPlus, Cake, Hourglass, PenLine, Plus, Trash2 } from "lucide-react";
import { useCountdowns, useCreateEvent, useDeleteCountdown, useSaveCountdown } from "../hooks";
import { countdownLabel, fmtDateCN, relativeDateLabel, weekdayLabel, type Countdown, type CountdownView } from "../shared";
import { toast, Button, Card, Field, Sheet, TextInput, Toggle, useConfirm } from "./ui";

const control = "h-11 w-full rounded-[12px] border border-line bg-paper px-3.5 text-[15px] text-ink outline-none focus:border-ink/40";

/** 这个日子下一次是哪天：不是今年的带上年份 */
function nextLabel(date: string, today: string): string {
  return `${date.startsWith(today.slice(0, 4)) ? "" : `${date.slice(0, 4)}年`}${fmtDateCN(date)} ${weekdayLabel(date)}`;
}

export function CountdownSection({ today }: { today: string }) {
  const list = useCountdowns();
  const createEvent = useCreateEvent();
  const [editing, setEditing] = useState<Countdown | "new" | null>(null);
  const items = list.data ?? [];

  const addToSchedule = async (item: CountdownView) => {
    try {
      await createEvent.mutateAsync({ date: item.next, start: "", end: "", untimed: true, title: item.title, category: "other", remindBeforeMin: 0 });
      toast(`加到${relativeDateLabel(item.next, today)}的待办了`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能加到日程", "error");
    }
  };

  return (
    <section className="flex flex-col gap-3" data-testid="countdown-list">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-display text-[19px] font-semibold">{items.length ? `记着 ${items.length} 个日子` : "记着的日子"}</h2>
        <Button className="shrink-0" variant="accent" onClick={() => setEditing("new")}>
          <Plus size={16} />
          添加
        </Button>
      </div>
      {list.isError && <p className="text-warn-ink">倒数日没有读出来，请重新打开页面。</p>}
      {list.isSuccess && !items.length && (
        <Card className="p-5">
          <p className="text-[15px] leading-7">考试、生日、还款日、纪念日。记下来之后，临近的那几天会出现在计划页上；每年都过的，过了会自己算到下一年。</p>
        </Card>
      )}
      {items.map((item) => (
        <Card key={item.id} className="px-4 py-3.5" testId="countdown-item">
          <div className="flex items-start gap-3">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent/10 text-accent-deep">{item.yearly ? <Cake className="size-5" /> : <Hourglass className="size-5" />}</span>
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline justify-between gap-3">
                <div className="min-w-0 truncate text-[17px] font-semibold">{item.title}</div>
                <span className={`shrink-0 font-num text-[15px] ${item.days >= 0 ? "font-medium text-accent-deep" : "text-ink-faint"}`} data-testid="countdown-days">
                  {countdownLabel(item, today)}
                </span>
              </div>
              <div className="mt-0.5 text-[12px] text-ink-faint">
                {nextLabel(item.next, today)}
                {item.yearly && <span> · 每年</span>}
              </div>
              {item.note && <div className="mt-1 text-[13px] leading-relaxed text-ink-soft">{item.note}</div>}
            </div>
          </div>
          <div className="mt-2.5 flex justify-end gap-2">
            {item.days >= 0 && (
              <Button size="sm" variant="outline" onClick={() => void addToSchedule(item)}>
                <CalendarPlus className="size-4" />
                加到日程
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => setEditing(item)}>
              <PenLine className="size-4" />
              修改
            </Button>
          </div>
        </Card>
      ))}
      <Sheet open={editing !== null} onClose={() => setEditing(null)} title={editing === "new" ? "添加倒数日" : "修改这个日子"}>
        {editing && <CountdownForm key={editing === "new" ? "new" : editing.id} item={editing} onClose={() => setEditing(null)} />}
      </Sheet>
    </section>
  );
}

function CountdownForm({ item, onClose }: { item: Countdown | "new"; onClose: () => void }) {
  const existing = item === "new" ? null : item;
  const save = useSaveCountdown();
  const remove = useDeleteCountdown();
  const confirm = useConfirm();
  const [title, setTitle] = useState(existing?.title ?? "");
  const [date, setDate] = useState(existing?.date ?? "");
  const [yearly, setYearly] = useState(existing?.yearly ?? false);
  const [note, setNote] = useState(existing?.note ?? "");

  const submit = async () => {
    if (!title.trim()) return toast("写一下是什么日子", "error");
    if (!date) return toast("选一下日期", "error");
    try {
      await save.mutateAsync({ input: { title: title.trim(), date, yearly, note: note.trim() }, id: existing?.id });
      toast(existing ? "已保存" : "记好了", "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能保存", "error");
    }
  };

  const del = async () => {
    if (!existing) return;
    if (!(await confirm({ title: "删除这个日子？", message: `「${existing.title}」以后不再提醒。已经加到日程里的待办不会动。`, confirmText: "删除", danger: true }))) return;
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
      <Field label="名称">
        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：考试、妈妈生日、还款日" maxLength={30} />
      </Field>
      <Field label="日期">
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={control} />
      </Field>
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-[15px] font-medium">每年这一天都过</div>
          <div className="mt-0.5 text-[13px] text-ink-soft">生日、纪念日；过了自动算到下一年</div>
        </div>
        <Toggle checked={yearly} onChange={setYearly} label="每年这一天都过" />
      </div>
      <Field label="备注">
        <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="可写可不写" maxLength={80} />
      </Field>
      <Button variant="accent" block onClick={submit} loading={save.isPending} disabled={!title.trim() || !date}>
        {existing ? "保存" : "记下来"}
      </Button>
      {existing && (
        <Button variant="ghost" block onClick={del}>
          <Trash2 className="size-4" />
          删除这个日子
        </Button>
      )}
    </div>
  );
}
