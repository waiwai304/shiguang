// 待确认的通知：识别出的事项先在这里过一眼，确认后才进入日程。
import { useState } from "react";
import { Check, MapPin, Sparkles } from "lucide-react";
import { relativeDateLabel, splitDateTime, toDateKey, todayLocal, type EventItem, type InboxItem } from "../shared";
import { useInbox, useInboxAction } from "../hooks";
import { toast, Button, CategoryTag, Empty, Note, Sheet, Toggle } from "./ui";

const originLabel = { paste: "手动粘贴", share: "别的应用分享", sample: "示例通知", legacy: "历史记录" };
const whenControl = "h-11 w-full rounded-[12px] border border-line bg-paper px-3 text-[15px] outline-none focus:border-ink/40 disabled:text-ink-soft";

export function InboxSheet({ open, onClose, onAccepted }: { open: boolean; onClose: () => void; onAccepted?: (event: EventItem) => void }) {
  const inbox = useInbox();
  const action = useInboxAction();
  const pending = (inbox.data ?? []).filter((item) => item.status === "pending");

  return (
    <Sheet open={open} onClose={onClose} title={`待确认的通知${pending.length ? `（${pending.length}）` : ""}`}>
      {inbox.isPending ? (
        <p className="py-6 text-center text-[13px] text-ink-faint">正在读取</p>
      ) : pending.length === 0 ? (
        <Empty
          icon={<Sparkles />}
          title="没有待确认的通知"
          hint="在 AI 助手里粘贴一条通知，识别出的事项会出现在这里。"
        />
      ) : (
        <div className="space-y-3">
          {pending.map((item) => (
            <PendingItem key={item.id} item={item} busy={action.isPending} onAccepted={onAccepted} />
          ))}
        </div>
      )}
    </Sheet>
  );
}

/**
 * 一条待确认通知：显示识别结果，确认后进入日程。
 * 识别结果里写了钟点的，按那个时间提醒；只说了日子、或者什么时间都没说的，默认记成不限时间的待办。两种都可以在这里改。
 */
export function PendingItem({ item, busy, onAccepted }: { item: InboxItem; busy?: boolean; onAccepted?: (event: EventItem) => void }) {
  const action = useInboxAction();
  const x = item.extraction;
  const [accepted, setAccepted] = useState<EventItem | null>(null);
  const fallbackDate = toDateKey(new Date(item.receivedAt));
  const found = x?.start ? splitDateTime(x.start, fallbackDate) : { date: fallbackDate, time: null };
  const [date, setDate] = useState(found.date);
  // 识别出钟点时输入框里先用那个时间；没有的话给一个今晚八点，改成“有时间”时不用从空白填起
  const [time, setTime] = useState(found.time ?? "20:00");
  const [untimed, setUntimed] = useState(!found.time);

  if (!x) return null;

  const accept = async () => {
    if (!date) return toast("请先选一个日期", "error");
    try {
      const event = await action.mutateAsync({
        id: item.id,
        action: "accept",
        overrides: untimed ? { date, untimed: true } : { date, start: time, untimed: false, remindBeforeMin: x.remindBeforeMin ?? 30 },
      });
      if (!event) return;
      setAccepted(event);
      toast(untimed ? `已加入待办：${event.title}` : `已加入日程：${event.title}`, "success");
      onAccepted?.(event);
    } catch (err) {
      toast(err instanceof Error ? err.message : "加入失败", "error");
    }
  };

  return (
    <div className="rounded-[16px] border border-line bg-paper p-4">
      <div className="mb-2 text-[12px] text-ink-faint">
        {originLabel[item.origin]} · {toDateKey(new Date(item.receivedAt)) === toDateKey(new Date()) ? "今天" : item.receivedAt.slice(0, 10)}
      </div>
      <div className="line-clamp-2 text-[13px] leading-relaxed text-ink-soft">
        {item.title ? `${item.title}：` : ""}
        {item.text}
      </div>

      <div className="mt-3 rounded-[12px] bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-display text-[16px] font-semibold">{x.title || item.title}</span>
          <CategoryTag category={x.category} />
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-ink-soft">
          {x.location && (
            <span className="inline-flex items-center gap-1">
              <MapPin className="size-3.5" /> {x.location}
            </span>
          )}
          <span>把握 {Math.round(x.confidence * 100)}%</span>
        </div>
        {x.reason && <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">{x.reason}</p>}

        <div className="mt-3 flex items-center justify-between gap-3">
          <div>
            <div className="text-[14px] font-medium">不限时间</div>
            <div className="mt-0.5 text-[12px] leading-snug text-ink-faint">{untimed ? "记成待办，不设时间也不提醒；没做完会一直留着" : "按下面的时间提醒你"}</div>
          </div>
          <Toggle checked={untimed} onChange={setUntimed} label="不限时间" />
        </div>

        <label className="mt-3 block">
          <span className="mb-1.5 block text-[12px] text-ink-soft">{untimed ? "放进哪一天的待办" : "放进日程的时间"}</span>
          {untimed ? (
            <input type="date" value={date} disabled={!!accepted || busy} onChange={(e) => setDate(e.target.value)} className={whenControl} />
          ) : (
            <input
              type="datetime-local"
              value={`${date}T${time}`}
              disabled={!!accepted || busy}
              onChange={(e) => {
                const [nextDate, nextTime] = e.target.value.split("T");
                setDate(nextDate);
                if (nextTime) setTime(nextTime);
              }}
              className={whenControl}
            />
          )}
        </label>
      </div>

      {accepted ? (
        <div className="mt-3">
          <Note tone="info" icon={<Check />}>
            <div className="font-medium text-ink">
              {accepted.untimed ? `已加入 ${relativeDateLabel(accepted.date, todayLocal())} 的待办` : `已加入 ${relativeDateLabel(accepted.date, todayLocal())} ${accepted.start} 的日程`}
            </div>
            <div>
              {accepted.untimed ? "不设时间，也不提醒；没做完会一直留到后面。" : accepted.remindBeforeMin === 0 ? "开始时会提醒你" : `开始前 ${accepted.remindBeforeMin} 分钟会提醒你`}
            </div>
          </Note>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          <Button size="sm" className="flex-1" onClick={accept} loading={busy} disabled={!date}>
            {untimed ? "加入待办" : "加入日程"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => action.mutate({ id: item.id, action: "dismiss" })} disabled={busy}>
            忽略
          </Button>
        </div>
      )}
    </div>
  );
}
