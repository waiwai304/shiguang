// 行程或待办的编辑弹层：改标题、日期、时间（或者改成不限时间）、类别、提醒、备注，以及完成、跳过、删除和演示提醒。
import { useState } from "react";
import { BellRing } from "lucide-react";
import { CATEGORY_META, toMinutes, type Category, type EventItem } from "../shared";
import { useDeleteEvent, useToggleEvent, useUpdateEvent } from "../hooks";
import { toast, Button, Field, Sheet, TextArea, TextInput, Toggle, useConfirm } from "./ui";
import { demoReminder } from "../reminders";

const timeControl = "h-11 w-full rounded-[12px] border border-line bg-paper px-3 text-[15px] text-ink outline-none focus:border-ink/40";

export function EventEditor({ event, onClose }: { event: EventItem | null; onClose: () => void }) {
  return (
    <Sheet open={event !== null} onClose={onClose} title={event ? (event.untimed ? "编辑待办" : "编辑行程") : ""}>
      {event && <EditorBody key={event.id} event={event} onClose={onClose} />}
    </Sheet>
  );
}

function EditorBody({ event, onClose }: { event: EventItem; onClose: () => void }) {
  const [title, setTitle] = useState(event.title);
  const [date, setDate] = useState(event.date);
  const [untimed, setUntimed] = useState(event.untimed);
  // 不限时间的待办没有钟点；这里还是放着两个默认值，改回有时间时输入框里不会是空的
  const [start, setStart] = useState(event.start || "09:00");
  const [end, setEnd] = useState(event.end || "10:00");
  const [category, setCategory] = useState<Category>(event.category);
  const [remind, setRemind] = useState(String(event.remindBeforeMin));
  const [note, setNote] = useState(event.note);

  const update = useUpdateEvent();
  const toggle = useToggleEvent();
  const remove = useDeleteEvent();
  const confirm = useConfirm();

  // 不限时间的时候，钟点和提前多少分钟都不算数
  const dirty =
    title !== event.title ||
    date !== event.date ||
    untimed !== event.untimed ||
    category !== event.category ||
    note !== event.note ||
    (!untimed && (start !== event.start || end !== event.end || remind !== String(event.remindBeforeMin)));
  const timeValid = toMinutes(end) > toMinutes(start);

  const save = async () => {
    if (!title.trim()) return toast("标题不能为空", "error");
    if (!date) return toast("需要选一个日期", "error");
    if (!untimed && !timeValid) return toast("结束时间要晚于开始时间", "error");
    try {
      await update.mutateAsync({
        id: event.id,
        title: title.trim(),
        date,
        untimed,
        start: untimed ? "" : start,
        end: untimed ? "" : end,
        category,
        remindBeforeMin: untimed ? 0 : Number(remind) || 0,
        note,
      });
      toast("已保存", "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
    }
  };

  const setStatus = async (status: EventItem["status"]) => {
    await toggle.mutateAsync({ id: event.id, status });
    onClose();
  };

  const remindMe = async () => {
    try {
      const { at, systemNotification } = await demoReminder(event.title, `${event.start} 开始 · ${CATEGORY_META[event.category].label}`);
      const hm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
      toast(systemNotification ? `好的，${hm} 会通过系统通知提醒你` : `好的，${hm} 会在应用内提醒你（浏览器没有授予通知权限）`, "success");
      onClose();
    } catch {
      toast("没能安排提醒", "error");
    }
  };

  const del = async () => {
    if (!(await confirm({ title: event.untimed ? "删除这件待办？" : "删除这项行程？", message: event.untimed ? `「${event.title}」和它便利贴上的备注会一起移除。` : `「${event.title}」会从日程里移除，提醒也会一起取消。`, confirmText: "删除", danger: true }))) return;
    await remove.mutateAsync(event.id);
    toast("已删除");
    onClose();
  };

  return (
    <div className="space-y-4">
      <Field label="标题">
        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="日期">
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={timeControl} />
        </Field>
        <Field label="类别">
          <div className="flex h-11 items-center gap-1.5">
            {(Object.keys(CATEGORY_META) as Category[]).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                aria-label={CATEGORY_META[c].label}
                aria-pressed={category === c}
                className="size-7 rounded-full transition"
                style={{ background: CATEGORY_META[c].color, opacity: category === c ? 1 : 0.22, boxShadow: category === c ? `0 0 0 3px ${CATEGORY_META[c].soft}` : "none" }}
              />
            ))}
          </div>
        </Field>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-[15px] font-medium">不限时间</div>
          <div className="mt-0.5 text-[12px] leading-snug text-ink-faint">{untimed ? "不设钟点，也不提醒；没做完会一直留到后面的日子" : "按下面的时间和提前量提醒"}</div>
        </div>
        <Toggle checked={untimed} onChange={setUntimed} label="不限时间" />
      </div>

      {untimed || (
        <>
          <div className="grid grid-cols-3 gap-3">
            <Field label="开始">
              <input type="time" value={start} onChange={(e) => setStart(e.target.value)} className={timeControl} />
            </Field>
            <Field label="结束">
              <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} className={timeControl} />
            </Field>
            <Field label="提前提醒">
              <div className="flex h-11 items-center gap-1.5 rounded-[12px] border border-line bg-paper px-3">
                <input type="number" min={0} max={240} value={remind} onChange={(e) => setRemind(e.target.value)} className="w-full bg-transparent text-[15px] outline-none" />
                <span className="shrink-0 text-[12px] text-ink-faint">分钟</span>
              </div>
            </Field>
          </div>
          {!timeValid && <p className="text-[13px] text-accent-deep">结束时间需要晚于开始时间。</p>}
        </>
      )}
      <Field label="备注" hint={remind === "0" && !untimed ? "填 0 表示到开始时间才提醒" : "写在便利贴上的内容也会显示在这里"}>
        <TextArea value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选：地点、要带的东西、执行要点" />
      </Field>

      <div className="flex gap-3 pt-1">
        {event.status === "done" ? (
          <Button variant="outline" className="flex-1" onClick={() => setStatus("pending")} loading={toggle.isPending}>
            恢复为待办
          </Button>
        ) : (
          <Button className="flex-1" onClick={() => setStatus("done")} loading={toggle.isPending}>
            标记为完成
          </Button>
        )}
        <Button variant="outline" className="flex-1" onClick={() => setStatus(event.status === "skipped" ? "pending" : "skipped")} loading={toggle.isPending}>
          {event.status === "skipped" ? "取消跳过" : "跳过这一项"}
        </Button>
      </div>

      {!untimed && (
        <Button variant="ghost" block onClick={remindMe}>
          <BellRing className="size-4" />
          1 分钟后提醒我
        </Button>
      )}

      <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
        <button onClick={del} className="inline-flex items-center gap-1.5 text-[14px] text-accent-deep">
          删除
        </button>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="accent" onClick={save} disabled={!dirty} loading={update.isPending}>
            保存
          </Button>
        </div>
      </div>
    </div>
  );
}
