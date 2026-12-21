// 习惯页最下面那两块：近 12 周的打卡热力图，和成就卡片。
// 都只看这台手机上的打卡记录：热力图看每天打了几个，成就看第一次打卡、连着多少天、累计多少次。
import { Award, CheckCheck, Flame, Layers, Medal, Sprout, Trophy, type LucideIcon } from "lucide-react";
import { habitMilestones, type HabitLog, type HabitMilestone } from "../../../shared/habits";
import { addDays, diffDays, fmtDateCN, todayLocal } from "../shared";
import { Card } from "./ui";

/** 热力图看几周 */
export const HEAT_WEEKS = 12;

const MILESTONE_ICONS: Record<HabitMilestone["id"], LucideIcon> = {
  first: Sprout,
  streak3: Flame,
  streak7: Flame,
  streak30: Medal,
  streak100: Trophy,
  total100: CheckCheck,
  total500: Award,
  three: Layers,
};

/** 周一是一周的第一天：返回 0（周一）到 6（周日） */
function weekdayIndex(date: string): number {
  return (new Date(`${date}T00:00:00`).getDay() + 6) % 7;
}

/**
 * 热力图从哪一天画起：这么多个星期之前、那一周的周一。最后一列是这一周，画到今天为止。
 * 返回“从这天到今天”的格子，按日期排。
 */
export function heatStart(today: string, weeks = HEAT_WEEKS): string {
  return addDays(today, -((weeks - 1) * 7 + weekdayIndex(today)));
}

/**
 * 从 start 到 today 每一天打了几个习惯、算几格。分母是现在有的习惯数：那天还没有的习惯也算在“没打”里，
 * 所以刚加的习惯多的时候颜色会浅一点。
 */
export function heatOf(items: readonly HabitLog[], today: string, weeks = HEAT_WEEKS): { date: string; count: number; level: number; col: number; row: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) for (const date of item.dates) counts.set(date, (counts.get(date) ?? 0) + 1);
  const total = items.length;
  const start = heatStart(today, weeks);
  const span = diffDays(start, today) + 1;
  const out: { date: string; count: number; level: number; col: number; row: number }[] = [];
  for (let offset = 0; offset < span; offset += 1) {
    const date = addDays(start, offset);
    const count = counts.get(date) ?? 0;
    const ratio = total > 0 ? count / total : 0;
    out.push({ date, count, level: ratio <= 0 ? 0 : ratio <= 1 / 3 ? 1 : ratio <= 2 / 3 ? 2 : 3, col: Math.floor(offset / 7), row: offset % 7 });
  }
  return out;
}

/** 做到的那一天：不是今年做到的带上年份 */
function dayLabel(date: string): string {
  const today = todayLocal();
  return date.startsWith(today.slice(0, 4)) ? fmtDateCN(date) : `${date.slice(0, 4)}年${fmtDateCN(date)}`;
}

/** 近 12 周：一格是一天，颜色深的是那天打的习惯多。只看，不能点 */
export function HabitHeatmap({ items, today }: { items: readonly HabitLog[]; today: string }) {
  const cells = heatOf(items, today);
  const days = cells.filter((cell) => cell.count > 0).length;
  const shades = ["bg-paper-deep", "bg-accent/25", "bg-accent/55", "bg-accent"];
  return (
    <Card className="px-4 py-4" testId="habit-heatmap">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-display text-[17px] font-semibold tracking-wide">近 12 周</h3>
        <span className="text-[12px] text-ink-soft">{days ? `有 ${days} 天打过卡` : "还没有打卡"}</span>
      </div>
      <div className="mt-3 grid grid-cols-[auto_repeat(12,minmax(0,1fr))] grid-rows-7 gap-1" role="img" aria-label={`近 12 周的打卡情况，有 ${days} 天打过卡`}>
        {["一", "", "", "四", "", "", "日"].map((label, row) => (
          <span key={row} className="pr-1.5 text-[10px] leading-5 text-ink-faint" style={{ gridColumn: 1, gridRow: row + 1 }} aria-hidden>
            {label}
          </span>
        ))}
        {cells.map((cell) => (
          <span
            key={cell.date}
            title={`${fmtDateCN(cell.date)}：${cell.count ? `打了 ${cell.count} 个` : "没打卡"}`}
            className={`aspect-square w-full rounded-[6px] ${shades[cell.level]}`}
            style={{ gridColumn: cell.col + 2, gridRow: cell.row + 1 }}
            data-level={cell.count > 0 ? cell.level : 0}
            data-date={cell.date}
          />
        ))}
      </div>
      <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-ink-faint">
        少
        {shades.map((shade) => (
          <span key={shade} className={`size-2.5 rounded-[3px] ${shade}`} />
        ))}
        多
      </div>
    </Card>
  );
}

/** 成就卡片：做到的那几枚亮着，写着是哪一天；还没做到的写还差多少 */
export function HabitAchievements({ items }: { items: readonly HabitLog[] }) {
  const milestones = habitMilestones(items);
  const reached = milestones.filter((m) => m.at).length;
  return (
    <Card className="px-4 py-4" testId="habit-achievements">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-display text-[17px] font-semibold tracking-wide">成就</h3>
        <span className="text-[12px] text-ink-soft">{reached} / {milestones.length}</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {milestones.map((m) => {
          const Icon = MILESTONE_ICONS[m.id];
          const done = m.at !== null;
          return (
            <div key={m.id} className={`rounded-[14px] border px-3 py-2.5 ${done ? "border-accent/20 bg-accent/5" : "border-line bg-paper/60"}`} data-testid={`habit-milestone-${m.id}`} data-reached={done}>
              <span className={`grid size-8 place-items-center rounded-full ${done ? "bg-accent text-accent-ink" : "bg-paper-deep text-ink-faint"}`}>
                <Icon className="size-4" />
              </span>
              <div className="mt-2 text-[14px] font-medium leading-snug">{m.title}</div>
              <div className="mt-0.5 text-[12px] leading-snug text-ink-faint">{done ? `${dayLabel(m.at as string)}做到` : m.hint}</div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
