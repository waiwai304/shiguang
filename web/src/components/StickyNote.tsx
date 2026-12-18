// 便利贴：点一下某件待办或提醒，眼前贴上来一张便签。上面写着这件事，下面是留给用户的备注，保存后跟着这件事走。
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, RotateCcw, Settings2, Trash2 } from "lucide-react";
import { categoryLabel, fmtDateCN, relativeDateLabel, todayLocal, type EventItem } from "../shared";
import { useToggleEvent, useUpdateEvent } from "../hooks";
import { noteVariant, toast } from "./ui";

/** 这件事原本记在哪一天；从更早的日子顺延过来的会写明 */
function whenLabel(event: EventItem): string {
  const today = todayLocal();
  const day = relativeDateLabel(event.date, today);
  if (!event.untimed) return `${day} ${event.start} – ${event.end}`;
  return event.date < today ? `原定 ${fmtDateCN(event.date)}，没做完顺延过来` : day;
}

function NoteBody({ event, onClose, onOpenSettings }: { event: EventItem; onClose: () => void; onOpenSettings: (event: EventItem) => void }) {
  const [note, setNote] = useState(event.note);
  const update = useUpdateEvent();
  const toggle = useToggleEvent();
  const done = event.status === "done";
  const field = useRef<HTMLTextAreaElement>(null);

  // 打开后光标直接落在备注的末尾，可以接着往下写
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);

  const save = async () => {
    const text = note.trim();
    if (text === event.note) return onClose();
    try {
      await update.mutateAsync({ id: event.id, note: text });
      toast(text ? "已写在便利贴上" : "便利贴已清空", "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
    }
  };

  const finish = async () => {
    try {
      await toggle.mutateAsync({ id: event.id, status: done ? "pending" : "done" });
      toast(done ? "已恢复为待办" : "做得好，已完成", "success");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能更新", "error");
    }
  };

  const linkClass = "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium transition active:scale-95 disabled:opacity-45";

  return (
    <div className={`sticky-note animate-note relative w-full max-w-[360px] px-5 pb-4 pt-6 ${noteVariant(event.id)}`} data-testid="sticky-note">
      <div className="flex items-center justify-between gap-2 text-[12px]" style={{ color: "var(--color-note-soft)" }}>
        <span>
          {categoryLabel(event.category)} · {whenLabel(event)}
          {event.untimed ? " · 不限时间，不提醒" : event.remindBeforeMin === 0 ? " · 开始时提醒" : ` · 提前 ${event.remindBeforeMin} 分钟提醒`}
        </span>
        <button onClick={onClose} aria-label="收起便利贴" className="-mr-2 grid size-8 shrink-0 place-items-center rounded-full transition hover:bg-black/5">
          <RotateCcw className="size-4" />
        </button>
      </div>

      <h3 className={`font-hand mt-1 text-[24px] font-semibold leading-snug ${done ? "done-strike opacity-60" : ""}`} style={{ color: "var(--color-note-ink)" }}>
        {event.title}
      </h3>

      <textarea
        ref={field}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        maxLength={500}
        rows={5}
        placeholder="写点什么：要带的东西、步骤、注意的事项……"
        aria-label="备注"
        className="note-lines font-hand mt-2 block w-full resize-none bg-transparent text-[18px] outline-none placeholder:opacity-50"
        style={{ color: "var(--color-note-ink)" }}
      />

      <div className="mt-1 flex items-center justify-between gap-2" style={{ color: "var(--color-note-ink)" }}>
        <button onClick={() => void finish()} disabled={toggle.isPending} className={linkClass} style={{ background: "rgba(0,0,0,0.07)" }}>
          <Check className="size-4" />
          {done ? "恢复待办" : "做完了"}
        </button>
        <div className="flex items-center gap-1">
          {note.trim() !== "" && (
            <button onClick={() => setNote("")} aria-label="清除备注" title="清除备注" className="grid size-8 place-items-center rounded-full transition hover:bg-black/5">
              <Trash2 className="size-4" />
            </button>
          )}
          <button onClick={() => onOpenSettings(event)} className={linkClass} style={{ background: "rgba(0,0,0,0.07)" }}>
            <Settings2 className="size-4" />
            更多设置
          </button>
          <button onClick={() => void save()} disabled={update.isPending} className={`${linkClass} font-semibold`} style={{ background: "var(--color-note-ink)", color: "var(--color-note)" }}>
            保存
          </button>
        </div>
      </div>
    </div>
  );
}

export function StickyNote({ event, onClose, onOpenSettings }: { event: EventItem | null; onClose: () => void; onOpenSettings: (event: EventItem) => void }) {
  // 和别的弹层一样：Escape 关闭；应用的返回键会借用这个 Escape
  useEffect(() => {
    if (!event) return;
    const onKey = (e: KeyboardEvent) => {
      // 已经被问号的说明用掉的 Esc（只收起说明）不再关便利贴
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [event, onClose]);

  if (!event) return null;
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center px-6" role="dialog" aria-modal="true" aria-label="便利贴">
      <div className="absolute inset-0 bg-backdrop backdrop-blur-[2px]" onClick={onClose} />
      <NoteBody key={event.id} event={event} onClose={onClose} onOpenSettings={onOpenSettings} />
    </div>,
    document.body,
  );
}
