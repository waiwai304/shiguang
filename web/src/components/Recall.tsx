// “回忆”：在本机搜过去的日程、账目和总结，或者按日期翻某一天的记录。住在“数据”页里。
// 日记默认不搜：要用户自己打开“也搜日记”，而且只在这台手机上找，结果不交给任何模型。
import { useDeferredValue, useState } from "react";
import { BookOpen, CalendarDays, ChevronLeft, ChevronRight, CircleCheck, Search as SearchIcon, StickyNote, Wallet } from "lucide-react";
import type { SearchHit, SearchKind, TimelineEntry } from "../shared";
import { addDays, fmtDateCN, relativeDateLabel, weekdayLabel } from "../shared";
import { api } from "../api";
import { useSearch, useTimeline } from "../hooks";
import { DiaryEditor, useDiaryIndex, type Draft } from "./Diary";
import { Card, Empty, toast, Toggle } from "./ui";

const KIND_LABEL: Record<SearchKind, string> = { event: "日程", transaction: "账目", review: "总结", diary: "日记" };
const KINDS = Object.keys(KIND_LABEL) as SearchKind[];

const ROW = "flex w-full items-start gap-3 rounded-[16px] border border-line bg-card px-4 py-3 text-left";

/** 把一段文字里命中的词标出来 */
function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const words = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).filter(Boolean);
  if (!words.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(${words.join("|")})`, "gi"));
  return (
    <>
      {parts.map((part, index) => (index % 2 ? <mark key={index}>{part}</mark> : <span key={index}>{part}</span>))}
    </>
  );
}

/** 左边的日子：几号，下面是几月和周几 */
function DayMark({ date, today }: { date: string; today: string }) {
  return (
    <span className={`w-[58px] shrink-0 text-center ${date === today ? "text-accent-deep" : "text-ink-soft"}`}>
      <span className="block font-num text-[22px] leading-none">{Number(date.slice(8))}</span>
      {/* “12月 周一”五个字要排在一行里，折行了“一”看着像一道横线 */}
      <span className="whitespace-nowrap text-[11px]">
        {Number(date.slice(5, 7))}月 {weekdayLabel(date)}
      </span>
    </span>
  );
}

/** 日期的说法；不是今年的时候带上年份 */
function dayLabel(date: string, today: string): string {
  return `${date.slice(0, 4) !== today.slice(0, 4) ? `${date.slice(0, 4)} 年 ` : ""}${relativeDateLabel(date, today)}`;
}

const ENTRY_ICON = {
  event: (entry: TimelineEntry) => (entry.status === "done" ? <CircleCheck className="size-[18px] text-good" /> : <CalendarDays className="size-[18px] text-study" />),
  transaction: () => <Wallet className="size-[18px] text-other" />,
  diary: () => <BookOpen className="size-[18px] text-accent-deep" />,
  habit: () => <StickyNote className="size-[18px] text-warn" />,
} as const;

/** 时间线里的一件事。日记点得开 */
function TimelineRow({ entry, onOpen }: { entry: TimelineEntry; onOpen?: () => void }) {
  const body = (
    <>
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-paper">{ENTRY_ICON[entry.kind](entry)}</span>
      <span className="min-w-0 flex-1 border-l border-line pl-3">
        <span className="block break-words font-medium leading-snug">{entry.title}</span>
        {entry.detail && <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-soft">{entry.detail}</span>}
      </span>
    </>
  );
  // 点得开的做成按钮；别的只是一行，点了没有反应，就不装成可以点的样子
  return onOpen ? (
    <button onClick={onOpen} className={`${ROW} transition active:scale-[.99]`}>
      {body}
    </button>
  ) : (
    <div className={ROW}>{body}</div>
  );
}

export function RecallSection({ today }: { today: string }) {
  const [query, setQuery] = useState("");
  // 每次回到这一页都从“不搜日记”开始：要看日记得自己再打开一次
  const [withDiary, setWithDiary] = useState(false);
  const [kind, setKind] = useState<"all" | SearchKind>("all");
  const [date, setDate] = useState(today);
  const [draft, setDraft] = useState<Draft | null>(null);
  const term = useDeferredValue(query.trim());
  const search = useSearch(term, withDiary);
  const timeline = useTimeline(date);
  const diary = useDiaryIndex();
  const groups = [...new Set((diary.data ?? []).map((item) => item.group))];

  const counts = search.data?.counts;
  const total = counts ? KINDS.reduce((sum, k) => sum + counts[k], 0) : 0;
  const hits = (search.data?.hits ?? []).filter((hit) => kind === "all" || hit.kind === kind);

  const openDiary = async (ref: { id: string; revision: string }) => {
    try {
      const { date: day, title, group, text } = await api.readDiary(ref);
      setDraft({ original: ref, input: { date: day, title, group, text } });
    } catch (err) {
      toast(err instanceof Error ? err.message : "无法打开日记", "error");
    }
  };

  return (
    <section className="min-w-0 space-y-4" data-testid="recall">
      <div>
        <h2 className="font-display text-xl font-semibold">回忆</h2>
        <p className="mt-1 text-[13px] text-ink-soft">搜一搜记下的事，或者翻翻某一天</p>
      </div>

      <div className="relative">
        <SearchIcon className="pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2 text-ink-faint" />
        <input
          type="search"
          aria-label="搜索记录"
          autoComplete="off"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜日程、账目、总结，比如“牙医”"
          className="h-12 w-full rounded-full border border-line bg-card pl-10 pr-4 text-[15px] text-ink outline-none transition placeholder:text-ink-faint focus:border-ink/40"
        />
      </div>
      <div className="flex items-center justify-between gap-3 rounded-[16px] border border-line bg-card px-4 py-3">
        <div>
          <div className="text-[14px] font-medium">也搜日记</div>
          <div className="mt-0.5 text-[12px] leading-snug text-ink-faint">只在这台手机上找，不经过助手，也不发给任何模型</div>
        </div>
        <Toggle checked={withDiary} onChange={setWithDiary} label="也搜日记" />
      </div>

      {term ? (
        <div className="space-y-3 [&_mark]:rounded [&_mark]:bg-accent/20 [&_mark]:px-0.5 [&_mark]:text-accent-deep">
          {search.isPending ? (
            <Card className="py-8 text-center text-[13px] text-ink-faint">正在找</Card>
          ) : !total ? (
            <Card>
              <Empty icon={<SearchIcon />} title={`没找到和「${term}」有关的记录`} hint="换个词，或者少打几个字再试试。日程、账目和总结里都找过了。" />
            </Card>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="按类别筛选">
                <FilterChip active={kind === "all"} onClick={() => setKind("all")} label={`全部 ${total}`} />
                {KINDS.filter((k) => counts?.[k]).map((k) => (
                  <FilterChip key={k} active={kind === k} onClick={() => setKind(k)} label={`${KIND_LABEL[k]} ${counts?.[k]}`} />
                ))}
              </div>
              {hits.map((hit) => (
                <SearchRow key={`${hit.kind}-${hit.id}`} hit={hit} terms={search.data?.terms ?? []} today={today} onOpen={hit.kind === "diary" ? () => void openDiary({ id: hit.id, revision: hit.revision ?? "" }) : undefined} />
              ))}
              {counts && total > (search.data?.hits.length ?? 0) && <p className="px-1 text-[12px] text-ink-faint">每类最多列出 20 条，最近的在前。</p>}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <button onClick={() => setDate(addDays(date, -1))} aria-label="往前一天" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card">
              <ChevronLeft className="size-4" />
            </button>
            <input
              type="date"
              aria-label="翻到哪一天"
              value={date}
              max={today}
              onChange={(e) => e.target.value && setDate(e.target.value)}
              className="h-11 min-w-0 flex-1 rounded-[12px] border border-line bg-card px-3 text-center text-[14px] text-ink outline-none focus:border-ink/40"
            />
            <button onClick={() => setDate(addDays(date, 1))} disabled={date >= today} aria-label="往后一天" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card disabled:opacity-35">
              <ChevronRight className="size-4" />
            </button>
          </div>
          {date !== today && (
            <button onClick={() => setDate(today)} className="self-start text-[13px] text-ink-soft">
              回到今天
            </button>
          )}

          {timeline.isPending ? (
            <Card className="py-8 text-center text-[13px] text-ink-faint">正在读取</Card>
          ) : timeline.data?.entries.length ? (
            <div className="flex flex-col gap-2">
              {timeline.data.entries.map((entry) => (
                <TimelineRow key={`${entry.kind}-${entry.id}`} entry={entry} onOpen={entry.kind === "diary" ? () => void openDiary({ id: entry.id, revision: entry.revision ?? "" }) : undefined} />
              ))}
            </div>
          ) : (
            <Card>
              <Empty icon={<CalendarDays />} title="这一天没有记下什么" hint="在助手里说的话、记的账、写的日记，以后都会出现在这里。" />
            </Card>
          )}

          {timeline.data?.score !== null && timeline.data?.score !== undefined && (
            <p className="px-1 text-[13px] text-ink-soft">
              这一天的总结：综合 {timeline.data.score} 分，全文在「每日回顾」里。
            </p>
          )}

          {timeline.data?.yearsAgo.map((day) => (
            <section key={day.date} className="space-y-2">
              <h3 className="px-1 font-display text-[15px] font-semibold">
                {day.date.slice(0, 4)} 年 {fmtDateCN(day.date)} · {Number(today.slice(0, 4)) - Number(day.date.slice(0, 4))} 年前的今天
              </h3>
              <div className="flex flex-col gap-2">
                {day.entries.map((entry) => (
                  <TimelineRow key={`${entry.kind}-${entry.id}`} entry={entry} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <p className="px-1 text-[13px] leading-relaxed text-ink-soft">助手也能帮你找：对它说「找一下看牙的记录」「上次体检是什么时候」。日记不在这范围内。</p>

      {draft && <DiaryEditor draft={draft} groups={groups} close={() => setDraft(null)} />}
    </section>
  );
}

function FilterChip({ active, onClick, label }: { active: boolean; onClick: () => void; label: string }) {
  return (
    <button onClick={onClick} aria-pressed={active} className={`min-h-9 rounded-full px-3.5 text-[13px] transition ${active ? "bg-ink text-card" : "border border-line bg-card/60 text-ink-soft"}`}>
      {label}
    </button>
  );
}

/** 搜索结果里的一条 */
function SearchRow({ hit, terms, today, onOpen }: { hit: SearchHit; terms: string[]; today: string; onOpen?: () => void }) {
  const status = hit.kind === "event" ? (hit.status === "done" ? "已完成" : hit.status === "skipped" ? "跳过了" : "还没做") : "";
  const body = (
    <>
      <DayMark date={hit.date} today={today} />
      <span className="min-w-0 flex-1 border-l border-line pl-3">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="min-w-0 break-words font-medium leading-snug">{hit.title}</span>
          <span className="rounded-full bg-paper-deep px-2 py-px text-[11px] text-ink-soft">{KIND_LABEL[hit.kind]}</span>
          {hit.kind === "diary" && <span className="text-[12px] text-ink-faint">{hit.group}</span>}
        </span>
        <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-soft">
          {dayLabel(hit.date, today)}
          {status ? ` · ${status}` : ""}
          {hit.snippet && hit.snippet !== hit.title ? "：" : ""}
          <Highlight text={hit.snippet === hit.title ? "" : hit.snippet} terms={terms} />
        </span>
      </span>
    </>
  );
  return onOpen ? (
    <button onClick={onOpen} className={`${ROW} transition active:scale-[.99]`}>
      {body}
    </button>
  ) : (
    <div className={ROW}>{body}</div>
  );
}
