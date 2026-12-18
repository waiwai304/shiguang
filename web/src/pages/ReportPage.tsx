// 周报和月报：一周或一个月里完成了多少、习惯打卡、账目、身体数据和目标进展，加上几句要点。
// 全部由本机的记录算出来。住在“数据”页的“周报”分页里，可以按周或按月来回翻。
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { periodOf } from "../../../core/report";
import type { ReportKind } from "../shared";
import { addDays, categoryLabel, parseDateKey, todayLocal } from "../shared";
import { useReport } from "../hooks";
import { Button, Card, Empty, HintText, ProgressRing, SectionTitle, Segmented } from "../components/ui";

/** 月翻一格：十五号在中间，往前往后翻都不会跳月 */
const shiftMonth = (anchor: string, step: number) => {
  const d = parseDateKey(anchor);
  return todayLocal(new Date(d.getFullYear(), d.getMonth() + step, 15));
};

/** 一条横着的进度条 */
function Bar({ percent }: { percent: number }) {
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-line">
      <div className="h-full rounded-full bg-ink transition-all duration-700" style={{ width: `${Math.min(100, Math.max(0, Math.round(percent)))}%` }} />
    </div>
  );
}

const yuan = (cents: number) => (cents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function ReportSection({ today }: { today: string }) {
  const [kind, setKind] = useState<ReportKind>("week");
  // 翻到的那一期里的任意一天
  const [anchor, setAnchor] = useState(today);
  const report = useReport(kind, anchor);
  const period = periodOf(kind, anchor);
  const here = period.from <= today && today <= period.to;
  const unit = kind === "week" ? "周" : "月";
  const turn = (step: number) => setAnchor((current) => (kind === "week" ? addDays(current, 7 * step) : shiftMonth(current, step)));

  const data = report.data;

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="report">
      <Segmented label="按周还是按月" value={kind} onChange={setKind} options={[{ value: "week", label: "按周" }, { value: "month", label: "按月" }]} />

      <div className="flex items-center gap-1">
        <button onClick={() => turn(-1)} aria-label="上一期" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card">
          <ChevronLeft className="size-4" />
        </button>
        <div className="min-w-0 flex-1 text-center">
          <div className="font-display text-[17px] font-semibold">{data?.label ?? (here ? `本${unit}` : `${period.from} – ${period.to}`)}</div>
          {!here && (
            <button onClick={() => setAnchor(today)} className="text-[13px] text-ink-soft">
              回到本{unit}
            </button>
          )}
        </div>
        <button onClick={() => turn(1)} disabled={here} aria-label="下一期" className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card disabled:opacity-35">
          <ChevronRight className="size-4" />
        </button>
      </div>

      {report.isPending ? (
        <Card className="py-10 text-center text-[13px] text-ink-faint">正在汇总</Card>
      ) : !data ? (
        <Card>
          <Empty title="这一期还没开始" />
        </Card>
      ) : !data.activeDays ? (
        <Card>
          <Empty title="这段时间还没有记录" hint="记下的日程、账目、打卡和身体数据，会在这里汇总成一份。" action={!here ? <Button onClick={() => setAnchor(today)}>回到本{unit}</Button> : undefined} />
        </Card>
      ) : (
        <Card className="p-5" testId="report-card">
          <div className="flex items-center gap-5">
            <ProgressRing percent={data.events.percent ?? 0} size={96} stroke={8} color={(data.events.percent ?? 100) >= 60 ? "var(--color-good)" : "var(--color-accent)"}>
              <div className="text-center leading-none">
                <div className="font-num text-[26px]">{data.events.percent === null ? "—" : `${data.events.percent}%`}</div>
                <div className="mt-1 text-[10px] text-ink-faint">完成率</div>
              </div>
            </ProgressRing>
            <div className="min-w-0 flex-1 text-[14px] leading-relaxed">
              {data.events.total ? (
                <>
                  <div>
                    排了 {data.events.total} 项，完成了 {data.events.done} 项
                  </div>
                  <div className="text-[13px] text-ink-soft">
                    {data.events.previousPercent === null ? "上一期没有排过事" : `上一期完成率 ${data.events.previousPercent}%`}
                  </div>
                </>
              ) : (
                <div className="text-ink-soft">这段时间没有排事</div>
              )}
            </div>
          </div>

          {data.events.byCategory.length > 0 && (
            <div className="mt-4 space-y-2.5">
              {data.events.byCategory.map((c) => (
                <div key={c.category}>
                  <div className="mb-1 flex justify-between text-[13px]">
                      <span>{categoryLabel(c.category)}</span>
                    <span className="text-ink-soft">
                      {c.done}/{c.total}
                    </span>
                  </div>
                  <Bar percent={(c.done / c.total) * 100} />
                </div>
              ))}
            </div>
          )}

          {data.habits.length > 0 && (
            <>
              <SectionTitle>习惯打卡</SectionTitle>
              <div className="space-y-2.5">
                {data.habits.map((h) => (
                  <div key={h.title}>
                    <div className="mb-1 flex justify-between text-[13px]">
                      <span className="min-w-0 truncate">{h.title}</span>
                      <span className="shrink-0 text-ink-soft">
                        {h.done}/{h.days} 天
                      </span>
                    </div>
                    <Bar percent={(h.done / h.days) * 100} />
                  </div>
                ))}
              </div>
            </>
          )}

          {data.ledger.count > 0 && (
            <>
              <SectionTitle>账目</SectionTitle>
              <div className="text-[14px] leading-relaxed">
                支出 {yuan(data.ledger.expenseCents)} 元
                {data.ledger.incomeCents ? `，收入 ${yuan(data.ledger.incomeCents)} 元` : ""}
                <span className="text-[13px] text-ink-soft"> · {data.ledger.recordDays} 天有账目</span>
              </div>
              {data.ledger.byCategory.length > 1 && (
                <div className="mt-2.5 space-y-2">
                  {data.ledger.byCategory.slice(0, 5).map((c) => (
                    <div key={c.category} className="flex items-center gap-3 text-[13px]">
                      <span className="w-[52px] shrink-0 text-ink-soft">{c.category}</span>
                      <span className="min-w-0 flex-1">
                        <Bar percent={c.percent} />
                      </span>
                      <span className="shrink-0 tabular-nums">
                        {yuan(c.amountCents)} · {c.percent}%
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          {(data.health.days > 0 || data.health.workoutMinutes > 0) && (
            <>
              <SectionTitle>身体</SectionTitle>
              <p className="text-[14px] leading-relaxed">
                {data.health.avgSteps !== null ? `平均每天 ${Math.round(data.health.avgSteps).toLocaleString("zh-CN")} 步` : ""}
                {data.health.avgSleepHours !== null ? `，平均睡 ${data.health.avgSleepHours.toFixed(1)} 小时` : ""}
                {data.health.workoutMinutes ? `，运动 ${Math.round(data.health.workoutMinutes)} 分钟` : ""}
              </p>
            </>
          )}

          {(data.reviews.count > 0 || data.diaryCount > 0) && (
            <p className="mt-4 text-[13px] leading-relaxed text-ink-soft">
              {[data.reviews.count ? `写过 ${data.reviews.count} 天的总结${data.reviews.avgScore !== null ? `，平均 ${data.reviews.avgScore} 分` : ""}` : "", data.diaryCount ? `写了 ${data.diaryCount} 篇日记` : ""].filter(Boolean).join("；")}
            </p>
          )}

          {data.goals.length > 0 && (
            <>
              <SectionTitle>目标进展</SectionTitle>
              <div className="space-y-2.5">
                {data.goals.map((goal) => (
                  <div key={goal.title}>
                    <div className="mb-1 flex justify-between gap-3 text-[13px]">
                      <span className="min-w-0 break-words">{goal.title}</span>
                      <span className="shrink-0 text-ink-soft">{goal.total ? `${goal.done}/${goal.total} 步` : "还没拆步骤"}</span>
                    </div>
                    {goal.total > 0 && <Bar percent={(goal.done / goal.total) * 100} />}
                    {goal.next && (
                      <div className="mt-1 text-[12px] text-ink-faint">
                        下一步：{goal.next.date.slice(5).replace("-", "/")} {goal.next.title}
                        {goal.next.overdue ? "（日子已经过了）" : ""}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          <SectionTitle>这一期的要点</SectionTitle>
          <ul className="space-y-1.5">
            {data.notes.map((note) => (
              <li key={note} className="flex gap-2 text-[14px] leading-relaxed">
                <span className="mt-[10px] size-1 shrink-0 rounded-full bg-accent" />
                {note}
              </li>
            ))}
          </ul>

          <div className="mt-5 border-t border-line pt-3 text-[12px] leading-relaxed text-ink-faint">由本机规则根据这段时间的记录写成 · 上一期：{data.previous.label}</div>
        </Card>
      )}

      <HintText className="px-1 text-[12.5px] text-ink-soft" label="也能直接问助手" text="对它说「这周总结」「上个月表现怎么样」，它会把这段时间的情况答出来。" />
    </div>
  );
}
