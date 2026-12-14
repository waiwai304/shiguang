import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, ChevronRight, Feather, LockKeyhole, Trash2 } from "lucide-react";
import { DEFAULT_GROUP, DIARY_LIMIT, type DiaryInput, type DiaryItem } from "../../../shared/diary";
import { api } from "../api";
import { parseDateKey } from "../shared";
import { Button, Field, Sheet, TextArea, TextInput, toast, useConfirm } from "./ui";

export function useDiaryIndex() {
  return useQuery({ queryKey: ["diary-index"], queryFn: () => api.diaryIndex(), gcTime: 0 });
}

/** 要打开的编辑器：original 是正在修改的那一篇（只要编号和版本号）；新建时没有 */
export type Draft = { original?: Pick<DiaryItem, "id" | "revision">; input: DiaryInput };
const dayName = (date: string) => "周" + "日一二三四五六"[parseDateKey(date).getDay()];

export function DiarySection({ today }: { today: string }) {
  const { data: items = [], isPending, isError, refetch } = useDiaryIndex();
  const [filter, setFilter] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [opening, setOpening] = useState(false);
  const groups = [...new Set(items.map((item) => item.group))];
  const active = groups.includes(filter) ? filter : "";
  const visible = items.filter((item) => !active || item.group === active);
  const write = () => setDraft({ input: { date: today, group: active, title: "", text: "" } });
  async function open(original: DiaryItem) {
    setOpening(true);
    try {
      const { date, title, group, text } = await api.readDiary(original);
      setDraft({ original, input: { date, title, group, text } });
    } catch (err) {
      toast(err instanceof Error ? err.message : "无法打开日记", "error");
      void refetch();
    } finally {
      setOpening(false);
    }
  }
  return (
    <section className="min-w-0 space-y-4" data-testid="diary">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="font-display text-xl font-semibold">我的日记</h2>
          <p className="mt-1 text-[13px] text-ink-soft">{isPending ? "正在打开…" : isError ? "目录加载失败" : `${visible.length} 篇 · 纯文本`}</p>
        </div>
        <Button variant="accent" onClick={write} disabled={opening || isPending || isError}><Feather size={17} />写日记</Button>
      </div>
      {isError && <Button variant="outline" onClick={() => void refetch()}>重新加载</Button>}
      {!!items.length && (
        <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label="筛选分组">
          {["", ...groups].map((name) => (
            <button key={name} aria-pressed={name === active} onClick={() => setFilter(name)}
              className={`min-h-10 max-w-[75%] shrink-0 truncate rounded-full px-4 text-sm transition ${name === active ? "bg-ink text-card" : "border border-line bg-card/60 text-ink-soft"}`}>
              {name || "全部"}
            </button>
          ))}
        </div>
      )}
      {!items.length && !isPending && !isError && (
        <div className="glass-surface rounded-[22px] border px-6 py-9">
          <BookOpen size={27} strokeWidth={1.5} className="mb-5 text-accent-deep" />
          <p className="font-display text-lg font-semibold">今天，想记住哪一刻？</p>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">点「写日记」开始。每天可以写多篇，也可以选以前的日期补写。</p>
        </div>
      )}
      {visible.map((item, i) => (
        <div key={item.id}>
          {visible[i - 1]?.date.slice(0, 7) !== item.date.slice(0, 7) && (
            <h3 className="mb-2 pl-1 text-[13px] font-medium text-ink-soft">{item.date.slice(0, 4)} 年 {Number(item.date.slice(5, 7))} 月</h3>
          )}
          <button onClick={() => void open(item)} disabled={opening}
            className="glass-surface flex w-full items-center gap-3 rounded-[18px] border px-4 py-4 text-left transition active:scale-[.99]">
            <span className={`w-9 shrink-0 text-center ${item.date === today ? "text-accent-deep" : "text-ink-soft"}`}>
              <span className="block font-num text-2xl leading-none">{item.date.slice(8)}</span>
              <span className="text-xs">{item.date === today ? "今天" : dayName(item.date)}</span>
            </span>
            <span className="min-w-0 flex-1 border-l border-line pl-3">
              <span className="block truncate font-display text-[17px] font-semibold">{item.title || "无标题日记"}</span>
              <span className="mt-1 block truncate text-[13px] text-ink-soft">{item.group} · {item.length} 字</span>
            </span>
            <ChevronRight className="shrink-0 text-ink-faint" size={16} />
          </button>
        </div>
      ))}
      <p className="flex items-start gap-2 px-1 text-[13px] leading-relaxed text-ink-soft">
        <LockKeyhole className="mt-0.5 shrink-0" size={15} />日记保存在本机。助手默认不读取日记。
      </p>
      {draft && <DiaryEditor draft={draft} groups={groups} close={(group) => {
        setDraft(null);
        if (group && active && group !== active) setFilter("");
      }} />}
    </section>
  );
}

/** 日记编辑器。“回忆”里点开一篇、或者把分享来的文字存成日记时也用它 */
export function DiaryEditor({ draft, groups, close }: { draft: Draft; groups: string[]; close: (savedGroup?: string) => void }) {
  const { original, input } = draft;
  const [value, setValue] = useState(input);
  const [saving, setSaving] = useState(false);
  const confirm = useConfirm();
  const dirty = value.text !== input.text || value.title !== input.title || value.date !== input.date || value.group !== input.group;
  const change = (key: keyof DiaryInput, text: string) => setValue((v) => ({ ...v, [key]: text }));

  async function dismiss() {
    if (saving) return;
    if (!dirty || await confirm({ title: "放弃未保存的修改？", message: "关闭后，这次写下的内容会丢失。", confirmText: "放弃修改", danger: true })) close();
  }
  async function commit(remove: boolean) {
    if (saving) return;
    if (remove && !(await confirm({ title: "删除这篇日记？", message: "删除后无法在应用内撤销。", danger: true, confirmText: "删除" }))) return;
    setSaving(true);
    try {
      if (remove && original) {
        await api.deleteDiary(original);
        toast("日记已删除");
        close();
      } else {
        const item = await api.saveDiary({ ...value, group: value.group.trim() || DEFAULT_GROUP }, original);
        toast("日记已保存", "success");
        close(item.group);
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "日记没有保存，请重试", "error");
      setSaving(false);
    }
  }

  return (
    <Sheet open title={original ? "编辑日记" : "写日记"} onClose={() => void dismiss()}>
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2 [&>label]:min-w-0">
          <Field label="日期"><TextInput type="date" className="min-w-0 px-2! text-[13px]!" value={value.date} onChange={(e) => change("date", e.target.value)} /></Field>
          <Field label="分组"><TextInput value={value.group} placeholder={DEFAULT_GROUP} maxLength={24} onChange={(e) => change("group", e.target.value)} /></Field>
        </div>
        {!!groups.length && <div className="flex gap-2 overflow-x-auto" role="group" aria-label="已有分组">
          {groups.map((g) => <button key={g} onClick={() => change("group", g)} aria-pressed={value.group === g}
            className="min-h-9 max-w-[80%] shrink-0 truncate rounded-full border border-line bg-card/60 px-3 text-[13px] text-ink-soft aria-pressed:border-accent aria-pressed:text-accent-deep">{g}</button>)}
        </div>}
        <div className="rounded-[18px] border border-line bg-card px-4 py-1">
          <TextInput aria-label="日记标题" className="border-0! bg-transparent! px-0! font-display text-lg! font-semibold" maxLength={80} placeholder="标题（选填）" value={value.title} onChange={(e) => change("title", e.target.value)} />
          <TextArea aria-label="日记正文" autoComplete="off" spellCheck={false} placeholder="写下此刻的想法…" rows={8}
            className="diary-paper resize-none! rounded-none! border-0! border-t! bg-transparent! px-0! py-0! text-[16px]! leading-8!"
            value={value.text} onChange={(e) => change("text", e.target.value)} />
          <div className="pb-1 text-right text-xs text-ink-soft">纯文本 · {value.text.length} / {DIARY_LIMIT}</div>
        </div>
        <div className="flex items-center gap-2">
          {original && <Button variant="ghost" disabled={saving} aria-label="删除日记" onClick={() => void commit(true)}><Trash2 size={18} /></Button>}
          <Button className="flex-1" variant="accent" disabled={(!!original && !dirty) || !value.date || !value.text.trim() || value.text.length > DIARY_LIMIT} loading={saving} onClick={() => void commit(false)}>保存日记</Button>
        </div>
      </div>
    </Sheet>
  );
}
