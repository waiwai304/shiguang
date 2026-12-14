import { useState } from "react";
import { Check } from "lucide-react";
import { diaryTarget, inDiaryRange, type DiaryScope } from "../../../shared/diary";
import { addDays, type BootstrapResponse } from "../shared";
import { Button, Field, Sheet, TextInput } from "./ui";
import { useDiaryIndex } from "./Diary";

interface Props {
  bootstrap: BootstrapResponse;
  selection?: DiaryScope;
  onClose: () => void;
  onChange: (scope?: DiaryScope) => void;
  onWrite: () => void;
}

export function DiaryPicker({ bootstrap, selection, onChange, onClose, onWrite }: Props) {
  const { data: items = [], isPending, isError, refetch } = useDiaryIndex();
  const { today, aiMode, settings } = bootstrap;
  const [from, setFrom] = useState(selection?.from ?? addDays(today, -6));
  const [to, setTo] = useState(selection?.to ?? today);
  const [groups, setGroups] = useState(selection?.groups ?? []);
  // 逐篇取消的选择不随日期、分组切换而重置。重新打开时也只选中已授权的版本。
  const [overrides, setOverrides] = useState(new Map<string, boolean>());
  const previous = new Set(selection?.entries.map((item) => item.revision));
  const names = [...new Set(items.map((item) => item.group))];
  const valid = !!from && !!to && from <= to;
  const matches = valid ? items.filter((item) => inDiaryRange(item, { from, to, groups })) : [];
  const entries = matches.filter((item) => overrides.get(item.revision)
    ?? (!selection || !inDiaryRange(item, selection) || previous.has(item.revision)));
  const checkedIds = new Set(entries.map((item) => item.id));
  const total = entries.reduce((sum, e) => sum + e.length, 0);
  const select = () => onChange({
    from, to, groups, entries: entries.map(({ id, revision }) => ({ id, revision })),
    target: diaryTarget(aiMode, settings.ai),
  });
  const [preset, setPreset] = useState(selection ? "" : "近 7 天");
  const changeRange = (start: string, end: string, label = "") => {
    setPreset(label);
    setFrom(start);
    setTo(end);
  };
  const presets = [
    ["今天", today, today], ["近 7 天", addDays(today, -6), today], ["近 30 天", addDays(today, -29), today],
    ["全部日期", items.at(-1)?.date ?? today, items[0]?.date ?? today],
  ];
  return (
    <Sheet open title="参考日记" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-[13px] leading-relaxed text-ink-soft">只用于下一条文字或语音提问。这轮问答不存入对话历史和记忆，离开助手页后消失。</p>
        {isPending ? <p>正在读取目录…</p> : isError ? (
          <Button variant="outline" onClick={() => void refetch()}>重新加载目录</Button>
        ) : !items.length ? (
          <Button variant="outline" block onClick={onWrite}>还没有日记，去写一篇</Button>
        ) : (
          <>
            <fieldset className="min-w-0 space-y-2">
              <legend className="mb-2 text-sm font-medium">日期范围</legend>
              <div className="flex flex-wrap gap-1.5">
                {presets.map(([label, a, b]) => (
                  <button key={label} aria-pressed={label === preset && a === from && b === to} className="min-h-9 rounded-full border border-line px-2.5 text-[13px] aria-pressed:border-ink aria-pressed:bg-ink aria-pressed:text-card"
                    onClick={() => changeRange(a, b, label)}>{label}</button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 [&>label]:min-w-0">
                <Field label="开始日期"><TextInput type="date" className="min-w-0 px-2! text-[13px]!" value={from} onChange={(e) => changeRange(e.target.value, to)} /></Field>
                <Field label="结束日期"><TextInput type="date" className="min-w-0 px-2! text-[13px]!" value={to} onChange={(e) => changeRange(from, e.target.value)} /></Field>
              </div>
              {!valid && <p role="alert" className="text-sm text-accent-deep">请填写日期，开始日期不能晚于结束日期。</p>}
            </fieldset>
            <fieldset className="min-w-0">
              <legend className="mb-2 text-sm font-medium">日记分组 <span className="text-xs font-normal text-ink-soft">可多选</span></legend>
              <div className="flex flex-wrap gap-2">
                {names.map((name) => {
                  const checked = groups.includes(name);
                  return <button key={name} aria-pressed={checked}
                    onClick={() => {
                      setGroups(checked ? groups.filter((g) => g !== name) : [...groups, name]);
                    }}
                    className="inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border border-line bg-card/80 px-3 text-sm aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent-deep">
                    {checked && <Check className="shrink-0" size={14} />}<span className="break-all">{name}</span>
                  </button>;
                })}
              </div>
            </fieldset>
            {valid && !!groups.length && (!matches.length ? <p className="text-sm text-ink-soft">所选日期和分组下没有日记。</p> :
              <div role="group" aria-label="选择篇目" className="max-h-40 divide-y divide-line/70 overflow-auto rounded-2xl border border-line bg-card/70 px-3">
                {matches.map((item) => (
                  <label className="flex min-h-12 items-center gap-3 py-2 text-[14px]" key={item.id}>
                    <input type="checkbox" className="size-4 shrink-0 accent-accent" checked={checkedIds.has(item.id)}
                      onChange={(e) => setOverrides(new Map(overrides).set(item.revision, e.target.checked))} />
                    <span className="min-w-0">
                      <span className="block break-all">{item.title || "无标题日记"}</span>
                      <span className="block truncate text-xs text-ink-soft">{item.date} · {item.group} · {item.length} 字</span>
                    </span>
                  </label>
                ))}
              </div>)}
            <p role="status" className="break-words text-[13px] leading-relaxed text-ink-soft">
              {entries.length > 0 && <span>已选 {entries.length} 篇，共 {total} 字。</span>}
              {aiMode === "live" ? <span className="text-warn-ink">提问时，所选日记全文、标题、分组和日期会发给 {settings.ai.baseUrl} 的 {bootstrap.aiModel}。</span>
                : aiMode === "device" ? "在本机模型上处理。请优先选短篇，超长时会提示缩小范围。" : "当前为本机规则，只能显示所选日记的摘录。"}
            </p>
          </>
        )}
        <div className="flex gap-2">
          <Button className="shrink-0 px-3! text-sm!" variant="outline" onClick={() => onChange(undefined)}>不读取日记</Button>
          {!!items.length && <Button className="flex-1 px-2! text-sm!" variant="accent" disabled={!entries.length || isError} onClick={select}>
            {!groups.length ? "请先选择分组" : `仅本次参考 ${entries.length} 篇`}
          </Button>}
        </div>
      </div>
    </Sheet>
  );
}
