// 别的应用“分享到拾光”的文字：先给用户看一眼，由他决定挑出事项和时间、存成日记，还是不要。
// 只收纯文字。没有挑出事项、也没有存成日记的，关掉就什么都不留。
import { useState } from "react";
import { BookOpen, Sparkles } from "lucide-react";
import { todayLocal, type InboxItem } from "../shared";
import { api } from "../api";
import { useBootstrap } from "../hooks";
import { DiaryEditor, useDiaryIndex } from "./Diary";
import { PendingItem } from "./InboxSheet";
import { toast, Button, HintText, Note, Sheet } from "./ui";

/** 挑事项时最多看多少字：收件箱的单条上限就是 2000 字 */
const INBOX_LIMIT = 2000;

export function ShareSheet({ text, onClose }: { text: string; onClose: () => void }) {
  const [item, setItem] = useState<InboxItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState(false);
  const bootstrap = useBootstrap();
  const diary = useDiaryIndex();
  const groups = [...new Set((diary.data ?? []).map((entry) => entry.group))];
  const aiMode = bootstrap.data?.aiMode ?? "demo";

  /** 和“粘贴通知”走同一条路：认出的事项留在收件箱里，等用户在这里过目 */
  const extract = async () => {
    setBusy(true);
    try {
      const res = await api.ingestNotification({ title: "", text: text.slice(0, INBOX_LIMIT), origin: "share" });
      // 没认出事项的，不留在收件箱里：说好了关掉就什么都不留
      if (res.item.status !== "pending") await api.dropInbox(res.item.id);
      setItem(res.item);
    } catch (err) {
      toast(err instanceof Error ? err.message : "没认出来，请再试一次", "error");
    } finally {
      setBusy(false);
    }
  };

  const pending = item?.status === "pending" && item.extraction ? item : null;
  // 接了云端模型时，挑事项要把这段文字发给它：先说清楚，由用户决定。没接云端时只在本机处理，收进问号里
  const footer = pending
    ? <p className="text-[12px] leading-relaxed text-ink-faint">认出的事项留在「计划」页的待确认里，去过目才会进日程。</p>
    : aiMode === "live" && bootstrap.data
      ? <p className="text-[12px] leading-relaxed text-ink-faint">挑出事项时，这段文字会发给你接入的模型（{bootstrap.data.settings.ai.baseUrl} 的 {bootstrap.data.aiModel}）。存成日记和直接关掉都不会。</p>
      : <HintText className="text-[12px] text-ink-faint" label="只在这台手机上处理" text="这段文字只在这台手机上处理，关掉就丢掉。" />;

  return (
    <Sheet open onClose={onClose} title="分享到拾光">
      <div className="space-y-3">
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-[14px] bg-paper px-3.5 py-3 text-[14px] leading-relaxed">{text}</p>
        {text.length > INBOX_LIMIT && <p className="text-[12px] text-ink-faint">文字超过 {INBOX_LIMIT} 字，挑事项时只看前面这些；存成日记不受影响。</p>}

        {pending ? (
          <PendingItem item={pending} />
        ) : item ? (
          <Note tone="info" icon={<Sparkles />}>这段文字里没认出带时间的事项。可以存成日记，或者关掉不要。</Note>
        ) : (
          <Button variant="accent" block onClick={() => void extract()} loading={busy}>
            <Sparkles className="size-4" />
            挑出事项和时间
          </Button>
        )}

        {!pending && !draft && (
          <Button variant="outline" block onClick={() => setDraft(true)}>
            <BookOpen className="size-4" />
            存成日记
          </Button>
        )}
        {footer}
      </div>

      {draft && (
        <DiaryEditor
          draft={{ input: { date: todayLocal(), group: "", title: "", text } }}
          groups={groups}
          close={(savedGroup) => {
            setDraft(false);
            // 存好了就连分享这张卡一起关掉；只是关掉编辑器时，分享卡还留着
            if (savedGroup !== undefined) onClose();
          }}
        />
      )}
    </Sheet>
  );
}
