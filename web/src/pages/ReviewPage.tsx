// 每日回顾：某一天的总结（综合分、五个领域、亮点、建议、明日重点）和日期切换。从“计划”页右上角的菜单进。
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, PenLine, Sparkles } from "lucide-react";
import { useBootstrap, useCreateReview, useDay, useReviews } from "../hooks";
import { addDays, fmtDateCN, relativeDateLabel, todayLocal, weekdayLabel, type Review } from "../shared";
import { toast, Button, Card, Empty, ProgressRing, StatusDot } from "../components/ui";

const scoreWord = (score: number) => (score >= 80 ? "很好" : score >= 65 ? "平稳" : score >= 45 ? "有点吃力" : "需要缓一缓");

function ReviewCard({ review, onRegenerate, busy }: { review: Review; onRegenerate: () => void; busy: boolean }) {
  return (
    <Card className="p-5">
      <div className="flex items-center gap-5">
        <ProgressRing percent={review.score} size={104} stroke={9} color={review.score >= 65 ? "var(--color-good)" : "var(--color-accent)"}>
          <div className="text-center leading-none">
            <div className="font-num text-[30px]">{review.score}</div>
            <div className="mt-1 text-[10px] text-ink-faint">{scoreWord(review.score)}</div>
          </div>
        </ProgressRing>
        <p className="min-w-0 flex-1 font-display text-[17px] font-semibold leading-relaxed">{review.verdict}</p>
      </div>

      <div className="mt-5 space-y-3">
        {review.sections.map((section) => (
          <div key={section.area} className="flex gap-3">
            <div className="w-[46px] shrink-0 pt-[3px] text-[13px] font-medium text-ink-soft">{section.area}</div>
            <div className="min-w-0 flex-1">
              <p className="text-[14px] leading-relaxed">{section.summary}</p>
              <div className="mt-0.5">
                <StatusDot status={section.status} />
              </div>
            </div>
          </div>
        ))}
      </div>

      {review.highlights.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <div className="mb-2 text-[13px] font-medium text-ink-soft">今天做得好的</div>
          <ul className="space-y-1.5">
            {review.highlights.map((line) => (
              <li key={line} className="flex gap-2 text-[14px] leading-relaxed">
                <span className="mt-[10px] size-1 shrink-0 rounded-full bg-good" />
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}

      {review.advice.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <div className="mb-2.5 text-[13px] font-medium text-ink-soft">给你的建议</div>
          <div className="space-y-3">
            {review.advice.map((item) => (
              <div key={item.title} className="rounded-[14px] bg-paper px-3.5 py-3">
                <div className="text-[14px] font-semibold">{item.title}</div>
                <p className="mt-0.5 text-[13px] leading-relaxed text-ink-soft">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {review.tomorrowFocus.length > 0 && (
        <div className="mt-5 border-t border-line pt-4">
          <div className="mb-1.5 text-[13px] font-medium text-ink-soft">明天最值得做的</div>
          <p className="text-[14px] leading-relaxed">{review.tomorrowFocus.join("；")}</p>
        </div>
      )}

      <div className="mt-5 flex items-center justify-between border-t border-line pt-4">
        <span className="text-[12px] text-ink-faint">{review.model === "demo" ? "由本机规则根据当天数据写成" : `由 ${review.model} 写成`}</span>
        <Button size="sm" variant="ghost" onClick={onRegenerate} loading={busy}>
          <PenLine className="size-4" />
          重新写
        </Button>
      </div>
    </Card>
  );
}

/** 每日回顾：某一天的总结（综合分、五个领域、亮点、建议、明日重点）和日期切换。从“计划”页右上角的菜单进 */
export function ReviewSection() {
  const bootstrap = useBootstrap();
  const today = bootstrap.data?.today ?? todayLocal();
  const [offset, setOffset] = useState(0);
  const date = addDays(today, offset);
  const day = useDay(date);
  const reviews = useReviews(14);
  const create = useCreateReview();

  // 最近 14 天的日期条，写过总结的日子带一个小点
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i - 13));
  const reviewed = new Set((reviews.data ?? []).map((r) => r.date));

  const write = async () => {
    try {
      await create.mutateAsync(date);
    } catch (err) {
      toast(err instanceof Error ? err.message : "生成失败", "error");
    }
  };

  const review = day.data?.review;

  // 日期条比屏幕长，把选中的那天滚到中间
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = stripRef.current;
    const activeEl = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !activeEl) return;
    const left = activeEl.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    strip.scrollLeft += left - (strip.clientWidth - activeEl.offsetWidth) / 2;
  }, [date]);

  return (
    <div className="flex flex-col gap-4">
      {offset !== 0 && (
        <button onClick={() => setOffset(0)} className="self-start text-[13px] text-ink-soft">
          回到今天
        </button>
      )}

      <div className="flex items-center gap-1">
        <button onClick={() => setOffset(offset - 1)} aria-label="前一天" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card">
          <ChevronLeft className="size-4" />
        </button>
        <div ref={stripRef} className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:none]">
          {days.map((d) => {
            const active = d === date;
            const future = d > today;
            return (
              <button
                key={d}
                disabled={future}
                onClick={() => setOffset(days.indexOf(d) - 13)}
                aria-label={fmtDateCN(d)}
                aria-pressed={active}
                className={`flex h-[52px] w-[42px] shrink-0 flex-col items-center justify-center gap-1 rounded-[12px] border text-[11px] transition ${
                  active ? "border-ink bg-ink text-card" : "border-line bg-card text-ink-soft"
                } ${future ? "opacity-35" : ""}`}
              >
                <span className="text-[14px] font-semibold leading-none">{Number(d.slice(8))}</span>
                <span className={active ? "text-card/70" : "text-ink-faint"}>{weekdayLabel(d)}</span>
                <span className={`size-1 rounded-full ${active ? "bg-card" : reviewed.has(d) ? "bg-accent" : "bg-transparent"}`} />
              </button>
            );
          })}
        </div>
        <button onClick={() => setOffset(offset + 1)} disabled={offset >= 0} aria-label="后一天" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card disabled:opacity-35">
          <ChevronRight className="size-4" />
        </button>
      </div>

      <div>
        <div className="mb-1.5 px-1 text-[13px] text-ink-soft">
          {relativeDateLabel(date, today)} · {weekdayLabel(date)}
        </div>
        {day.isPending ? (
          <Card className="py-10 text-center text-[13px] text-ink-faint">正在读取</Card>
        ) : review ? (
          <ReviewCard review={review} onRegenerate={write} busy={create.isPending} />
        ) : (
          <Card>
            <Empty
              icon={<Sparkles />}
              title={date === today ? "今天的总结还没写" : "这一天没有写总结"}
              hint="我会结合当天的完成情况、运动、睡眠和消费，写一份简短的总结，并给出明天怎么安排的建议。"
              action={
                <Button variant="ink" onClick={write} loading={create.isPending}>
                  {date === today ? "写今日总结" : "为这一天写总结"}
                </Button>
              }
            />
          </Card>
        )}
      </div>
    </div>
  );
}
