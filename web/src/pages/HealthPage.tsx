// “计划”页里的二级页面：身体数据、习惯打卡、日记、每日回顾、周报、回忆、倒数日，各是一整页，点进去才是细节（安卓返回键退回计划页）。
// 身体数据、每日回顾、周报、回忆、倒数日从计划页右上角的菜单进；习惯打卡和日记从计划页上的两张卡进。
import { useState } from "react";
import { Camera, Dumbbell, Plus, Trash2 } from "lucide-react";
import { useNav, type PlanSection } from "../App";
import { useBootstrap, useDay, useDeleteRecord, useHealthRecords, useSaveRecords, useTrend } from "../hooks";
import { addDays, formatHealthRecord, hasHealthData, HEALTH_KIND_META, relativeDateLabel, todayLocal, type HealthKind } from "../shared";
import { toast, Button, Card, Empty, Field, SectionHead, SectionTitle, Select, Sheet, SubPageBack, TextInput, useConfirm } from "../components/ui";
import { SleepChart, StepsChart } from "../components/TrendChart";
import { HabitTracker } from "../components/HabitTracker";
import { DiarySection } from "../components/Diary";
import { RecallSection } from "../components/Recall";
import { CountdownSection } from "../components/Countdown";
import { ReportSection } from "./ReportPage";
import { ReviewSection } from "./ReviewPage";

const MANUAL_KINDS: HealthKind[] = ["steps", "sleep_hours", "resting_hr", "spo2", "weight", "workout", "calories", "water", "stress", "body_fat"];

function Segment({ value, onChange, options }: { value: number; onChange: (v: number) => void; options: Array<{ value: number; label: string }> }) {
  return (
    <div className="flex rounded-full border border-line bg-paper p-0.5">
      {options.map((o) => (
        <button key={o.value} onClick={() => onChange(o.value)} className={`rounded-full px-3 py-1 text-[12px] transition ${value === o.value ? "bg-card font-medium text-ink shadow-card" : "text-ink-soft"}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ManualEntrySheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const save = useSaveRecords();
  const [kind, setKind] = useState<HealthKind>("steps");
  const [value, setValue] = useState("");
  const [date, setDate] = useState(todayLocal());
  const [workoutType, setWorkoutType] = useState("");
  const meta = HEALTH_KIND_META[kind];

  const submit = async () => {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0) return toast("请填一个不小于 0 的数字", "error");
    try {
      await save.mutateAsync({
        records: [{ date, kind, label: kind === "workout" ? workoutType.trim() || "运动" : meta.label, value: number, unit: meta.unit, workoutType: kind === "workout" ? workoutType.trim() || "运动" : "" }],
      });
      toast("已记录", "success");
      setValue("");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="手动记一项">
      <div className="space-y-4">
        <Field label="指标">
          <Select value={kind} onChange={(v) => setKind(v as HealthKind)} options={MANUAL_KINDS.map((k) => ({ value: k, label: HEALTH_KIND_META[k].label }))} />
        </Field>
        {kind === "workout" && (
          <Field label="运动类型">
            <TextInput value={workoutType} onChange={(e) => setWorkoutType(e.target.value)} placeholder="例如：跑步、力量训练" />
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label={kind === "workout" ? "时长（分钟）" : `数值${meta.unit ? `（${meta.unit}）` : ""}`}>
            <TextInput type="number" inputMode="decimal" min={0} value={value} onChange={(e) => setValue(e.target.value)} autoFocus />
          </Field>
          <Field label="日期">
            <TextInput type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Button variant="accent" block onClick={submit} loading={save.isPending} disabled={!value}>
          保存
        </Button>
      </div>
    </Sheet>
  );
}

/** 大的一格：步数和睡眠，带着离目标还有多远 */
function MetricTile({ label, value, unit, sub, progress }: { label: string; value: string; unit?: string; sub?: string; progress?: number }) {
  return (
    <div className="rounded-[16px] border border-line bg-card p-4">
      <div className="text-[12px] text-ink-soft">{label}</div>
      <div className="mt-2 font-num text-[26px] leading-none tracking-tight">
        {value}
        {unit && <span className="ml-1 font-sans text-[12px] tracking-normal text-ink-faint">{unit}</span>}
      </div>
      {progress !== undefined && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-line">
          <div className="h-full rounded-full bg-ink transition-all duration-700" style={{ width: `${Math.min(100, Math.max(0, progress))}%` }} />
        </div>
      )}
      {sub && <div className="mt-1.5 text-[11px] text-ink-faint">{sub}</div>}
    </div>
  );
}

/** 小的一格：其余几项只报今天的数 */
function MiniTile({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="min-w-0 rounded-[16px] border border-line bg-card px-2.5 py-3">
      <div className="truncate text-[12px] text-ink-soft">{label}</div>
      <div className="mt-1.5 truncate font-num text-[20px] leading-none tracking-tight">
        {value}
        {unit && <span className="ml-1 font-sans text-[11px] tracking-normal text-ink-faint">{unit}</span>}
      </div>
    </div>
  );
}

/** 身体数据：今天有几项大的，其余几项小的；运动、趋势和逐条的记录在下面 */
function BodyData({ today, onManualEntry }: { today: string; onManualEntry: () => void }) {
  const { askAssistant } = useNav();
  const bootstrap = useBootstrap();
  const targets = bootstrap.data?.settings.profile.targets;
  const device = bootstrap.data?.aiMode === "device";
  const day = useDay(today);
  const [range, setRange] = useState(7);
  const trend = useTrend(range);
  const history = useHealthRecords(addDays(today, -13), today);
  const deleteRecord = useDeleteRecord();
  const confirm = useConfirm();

  const summary = day.data?.summary;
  const stepsGoal = targets?.stepsPerDay ?? 8000;
  const sleepGoal = targets?.sleepHours ?? 7.5;

  const points = trend.data ?? [];
  const avgSleep = points.length ? points.reduce((n, p) => n + (p.sleepHours ?? 0), 0) / Math.max(1, points.filter((p) => p.sleepHours !== null).length) : null;
  const totalMinutes = points.reduce((n, p) => n + p.workoutMinutes, 0);

  const groups = groupByDate(history.data ?? []);

  const remove = async (id: string, label: string) => {
    if (!(await confirm({ title: "删除这条记录？", message: `「${label}」会从身体数据里移除。`, confirmText: "删除", danger: true }))) return;
    await deleteRecord.mutateAsync(id);
    toast("已删除");
  };

  return (
    <div className="flex flex-col gap-4" data-testid="body-data">
      <SectionHead
        title="身体数据"
        action={
          <>
            <button onClick={onManualEntry} aria-label="手动录入" className="grid size-10 place-items-center rounded-full border border-line bg-card text-ink-soft">
              <Plus className="size-[18px]" />
            </button>
            {!device && (
              <button onClick={() => askAssistant({ kind: "vision" })} aria-label="上传截图识别" className="grid size-10 place-items-center rounded-full bg-ink text-card">
                <Camera className="size-[18px]" />
              </button>
            )}
          </>
        }
      />

      {summary && hasHealthData(summary) ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <MetricTile label="步数" value={summary.steps === null ? "—" : summary.steps.toLocaleString("zh-CN")} sub={`目标 ${stepsGoal.toLocaleString("zh-CN")}`} progress={summary.steps === null ? undefined : (summary.steps / stepsGoal) * 100} />
            <MetricTile label="昨晚睡眠" value={summary.sleepHours === null ? "—" : summary.sleepHours.toFixed(1)} unit="小时" sub={`目标 ${sleepGoal} 小时`} progress={summary.sleepHours === null ? undefined : (summary.sleepHours / sleepGoal) * 100} />
          </div>
          <div className="grid grid-cols-3 gap-3">
            <MiniTile label="静息心率" value={summary.restingHr === null ? "—" : String(Math.round(summary.restingHr))} unit="次/分" />
            <MiniTile label="血氧" value={summary.spo2 === null ? "—" : summary.spo2.toFixed(1)} unit="%" />
            <MiniTile label="总消耗" value={summary.calories === null ? "—" : String(summary.calories)} unit="千卡" />
            {summary.waterMl !== null && <MiniTile label="饮水" value={String(summary.waterMl)} unit="毫升" />}
            {summary.weight !== null && <MiniTile label="体重" value={String(summary.weight)} unit="公斤" />}
            <MiniTile label="运动" value={String(Math.round(summary.workoutMinutes))} unit="分钟" />
          </div>
        </>
      ) : (
        <Card>
          <Empty
            icon={device ? <Plus /> : <Camera />}
            title="今天还没有身体数据"
            hint={device ? "在手机上记录步数、睡眠时长或运动。当前使用的本机模型只支持文字。" : "把小米运动健康、Keep 这些 App 的截图发给我，我会读出里面的步数、睡眠、心率。"}
            action={device ? (
              <Button onClick={onManualEntry}>记一项数据</Button>
            ) : (
              <Button variant="ink" onClick={() => askAssistant({ kind: "vision" })}>
                上传截图
              </Button>
            )}
          />
        </Card>
      )}

      {summary && summary.workouts.length > 0 && (
        <section>
          <SectionTitle>今天的运动</SectionTitle>
          <div className="flex flex-col gap-2">
            {summary.workouts.map((w, i) => (
              <Card key={`${w.type}-${i}`} className="flex items-center gap-3 px-4 py-3">
                <span className="grid size-10 shrink-0 place-items-center rounded-full bg-exercise-soft text-exercise">
                  <Dumbbell className="size-5" />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="text-[15px] font-medium">{w.type}</div>
                  <div className="text-[12px] text-ink-soft">
                    {[`${w.durationMin} 分钟`, w.distanceKm ? `${w.distanceKm} 公里` : "", w.avgHr ? `平均心率 ${Math.round(w.avgHr)}` : "", w.calories ? `${Math.round(w.calories)} 千卡` : "", w.pace].filter(Boolean).join(" · ")}
                  </div>
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}

      <section>
        <SectionTitle extra={<Segment value={range} onChange={setRange} options={[{ value: 7, label: "7 天" }, { value: 14, label: "14 天" }]} />}>趋势</SectionTitle>
        <Card className="px-4 py-4">
          {points.some((p) => p.steps !== null) ? (
            <>
              <div className="mb-1 text-[13px] font-medium">步数</div>
              <StepsChart points={points} target={stepsGoal} />
            </>
          ) : (
            <p className="py-4 text-center text-[13px] text-ink-faint">还没有步数数据</p>
          )}
          <div className="mt-5 border-t border-line pt-4">
            {points.some((p) => p.sleepHours !== null) ? (
              <>
                <div className="mb-1 flex items-baseline justify-between text-[13px] font-medium">
                  <span>睡眠</span>
                  {avgSleep !== null && <span className="text-[12px] font-normal text-ink-faint">平均 {avgSleep.toFixed(1)} 小时</span>}
                </div>
                <SleepChart points={points} target={sleepGoal} />
              </>
            ) : (
              <p className="py-4 text-center text-[13px] text-ink-faint">还没有睡眠数据</p>
            )}
          </div>
          <p className="mt-3 text-[12px] text-ink-faint">这段时间一共运动 {Math.round(totalMinutes)} 分钟。</p>
        </Card>
      </section>

      <section>
        <SectionTitle>记录</SectionTitle>
        {groups.length === 0 ? (
          <Card>
            <Empty title="还没有记录" hint={device ? "手动录入后，会显示在这里。" : "上传截图或手动录入后，会显示在这里。"} />
          </Card>
        ) : (
          <Card className="px-4 py-1">
            {groups.map((group, index) => (
              <details key={group.date} open={index === 0} className="border-b border-line/70 py-2 last:border-b-0">
                <summary className="flex cursor-pointer list-none items-center justify-between py-1.5 text-[14px] font-medium [&::-webkit-details-marker]:hidden">
                  <span>{relativeDateLabel(group.date, today)}</span>
                  <span className="text-[12px] font-normal text-ink-faint">{group.records.length} 项</span>
                </summary>
                <div className="pb-1.5">
                  {group.records.map((r) => (
                    <div key={r.id} className="group flex items-center gap-2 py-1 text-[13px]">
                      <span className="w-[88px] shrink-0 truncate text-ink-soft">{r.label}</span>
                      <span className="min-w-0 flex-1 truncate">
                        {formatHealthRecord(r.kind, r.value, r.unit)}
                        {r.source === "sample" && <span className="ml-1.5 rounded bg-paper-deep px-1 py-px text-[10px] text-ink-faint">示例</span>}
                      </span>
                      <button onClick={() => void remove(r.id, r.label)} aria-label={`删除${r.label}`} className="grid size-7 place-items-center rounded-full text-ink-faint hover:bg-paper hover:text-accent-deep">
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </details>
            ))}
          </Card>
        )}
      </section>
    </div>
  );
}

/** “计划”页里点进去的一块：身体数据、习惯打卡、日记、每日回顾、周报、回忆、倒数日。进来后返回键退回计划页 */
export function PlanDetail({ section, today, onBack }: { section: PlanSection; today: string; onBack: () => void }) {
  const [entryOpen, setEntryOpen] = useState(false);
  const openEntry = () => setEntryOpen(true);
  return (
    <>
      <div className="flex flex-col gap-4 pb-4">
        <SubPageBack label="计划" onClick={onBack} />
        {section === "health" && <BodyData today={today} onManualEntry={openEntry} />}
        {section === "habits" && <HabitTracker today={today} />}
        {section === "diary" && <DiarySection today={today} />}
        {section === "review" && (
          <>
            <SectionHead title="每日回顾" />
            <ReviewSection />
          </>
        )}
        {section === "report" && (
          <>
            <SectionHead title="周报" />
            <ReportSection today={today} />
          </>
        )}
        {section === "recall" && <RecallSection today={today} />}
        {section === "countdown" && <CountdownSection today={today} />}
      </div>
      <ManualEntrySheet open={entryOpen} onClose={() => setEntryOpen(false)} />
    </>
  );
}

/** 历史记录按日期倒序分组 */
function groupByDate<T extends { date: string }>(records: T[]): Array<{ date: string; records: T[] }> {
  const byDate = new Map<string, T[]>();
  for (const record of records) {
    const list = byDate.get(record.date);
    if (list) list.push(record);
    else byDate.set(record.date, [record]);
  }
  return [...byDate.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([date, items]) => ({ date, records: items }));
}
