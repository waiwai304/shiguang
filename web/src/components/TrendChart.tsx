// 趋势图：步数用柱，睡眠用折线，都带一条目标线。手写 SVG，不引入图表库。
import { useMemo } from "react";
import { fmtDateCN, type TrendPoint } from "../shared";

const W = 320;
const H = 120;
const PAD_TOP = 10;
const PAD_BOTTOM = 22;

const niceMax = (value: number) => {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  return Math.ceil(value / magnitude) * magnitude;
};

/** x 轴只标少数几个日期，避免挤在一起；两端的刻度朝内对齐，不会被画布边缘切掉 */
function dateTicks(points: TrendPoint[]): Array<{ x: number; label: string; anchor: "start" | "middle" | "end" }> {
  if (!points.length) return [];
  const every = Math.max(1, Math.ceil(points.length / 4));
  return points
    .map((p, i) => ({ x: (i / Math.max(1, points.length - 1)) * W, label: fmtDateCN(p.date).replace("月", "/").replace("日", ""), show: i % every === 0 || i === points.length - 1 }))
    .filter((t) => t.show)
    .map((t, i, all) => ({ ...t, anchor: i === 0 ? "start" : i === all.length - 1 ? "end" : "middle" }));
}

export function StepsChart({ points, target }: { points: TrendPoint[]; target: number }) {
  const geometry = useMemo(() => {
    const values = points.map((p) => p.steps ?? 0);
    const max = niceMax(Math.max(target, ...values) * 1.1);
    const band = W / Math.max(1, points.length);
    const barWidth = Math.max(6, band * 0.56);
    const plotHeight = H - PAD_TOP - PAD_BOTTOM;
    return {
      max,
      plotHeight,
      barWidth,
      bars: points.map((p, i) => {
        const value = p.steps;
        const height = value === null ? 0 : (value / max) * plotHeight;
        return { key: p.date, x: i * band + (band - barWidth) / 2, y: PAD_TOP + plotHeight - height, height, hasData: value !== null, done: value !== null && value >= target };
      }),
      targetY: PAD_TOP + plotHeight - (target / max) * plotHeight,
      ticks: dateTicks(points),
    };
  }, [points, target]);

  if (!points.length) return null;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="每天的步数">
      <line x1={0} x2={W} y1={geometry.targetY} y2={geometry.targetY} stroke="var(--color-accent)" strokeWidth={1} strokeDasharray="4 4" opacity={0.6} />
      <text x={W} y={geometry.targetY - 4} textAnchor="end" fontSize={9} fill="var(--color-accent)">
        目标 {target.toLocaleString("zh-CN")}
      </text>
      {geometry.bars.map((bar) => (
        <rect key={bar.key} x={bar.x} y={bar.hasData ? bar.y : H - PAD_BOTTOM - 2} width={geometry.barWidth} height={Math.max(2, bar.height)} rx={3} fill={bar.done ? "var(--color-ink)" : bar.hasData ? "var(--color-ink-faint)" : "var(--color-line)"} />
      ))}
      {geometry.ticks.map((tick) => (
        <text key={tick.label + tick.x} x={tick.x} y={H - 6} textAnchor={tick.anchor} fontSize={9} fill="var(--color-ink-faint)">
          {tick.label}
        </text>
      ))}
    </svg>
  );
}

export function SleepChart({ points, target }: { points: TrendPoint[]; target: number }) {
  const geometry = useMemo(() => {
    const values = points.map((p) => p.sleepHours ?? 0);
    const max = niceMax(Math.max(target, ...values) + 1);
    const plotHeight = H - PAD_TOP - PAD_BOTTOM;
    const step = W / Math.max(1, points.length - 1);
    const dots = points.map((p, i) => ({ key: p.date, x: i * step, y: PAD_TOP + plotHeight - ((p.sleepHours ?? 0) / max) * plotHeight, value: p.sleepHours }));
    const segments: Array<typeof dots> = [];
    let run: typeof dots = [];
    for (const dot of dots) {
      if (dot.value === null) {
        if (run.length > 1) segments.push(run);
        run = [];
      } else {
        run.push(dot);
      }
    }
    if (run.length > 1) segments.push(run);
    return { max, targetY: PAD_TOP + plotHeight - (target / max) * plotHeight, dots, segments, ticks: dateTicks(points) };
  }, [points, target]);

  if (!points.length) return null;
  const path = (run: Array<{ x: number; y: number }>) => run.map((d, i) => `${i === 0 ? "M" : "L"}${d.x},${d.y}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="每晚的睡眠时长">
      <line x1={0} x2={W} y1={geometry.targetY} y2={geometry.targetY} stroke="var(--color-accent)" strokeWidth={1} strokeDasharray="4 4" opacity={0.6} />
      <text x={W} y={geometry.targetY - 4} textAnchor="end" fontSize={9} fill="var(--color-accent)">
        目标 {target} 小时
      </text>
      {geometry.segments.map((run, i) => (
        <path key={i} d={path(run)} fill="none" stroke="var(--color-study)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      ))}
      {geometry.dots.map((dot) => (dot.value === null ? null : <circle key={dot.key} cx={dot.x} cy={dot.y} r={3} fill="var(--color-card)" stroke="var(--color-study)" strokeWidth={1.8} />))}
      {geometry.ticks.map((tick) => (
        <text key={tick.label + tick.x} x={tick.x} y={H - 6} textAnchor={tick.anchor} fontSize={9} fill="var(--color-ink-faint)">
          {tick.label}
        </text>
      ))}
    </svg>
  );
}
