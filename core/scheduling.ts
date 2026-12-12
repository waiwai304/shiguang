// 排程要用到的基础结构：分钟区间、空闲时段计算、冲突平移。
// 演示引擎和真实模型的输出都经过这里，保证最终落到日程表上的时间块是合法的。
import { fromMinutes, toMinutes } from "../shared/dates";
import type { Category } from "../shared/schemas";

/** 一天内的分钟区间 [start, end)，例如 08:30-09:00 是 { start: 510, end: 540 } */
export interface Range {
  start: number;
  end: number;
}

export interface BlockSpec extends Range {
  category: Category;
  title: string;
  note: string;
  remindBeforeMin: number;
  /**
   * 起止时间是用户自己写明的（"9 点到 10 点半开会"）。
   * 这样的块如果已经开始，就从现在接着做到原定结束；没写明的块则整体挪到现在之后。
   */
  fixed?: boolean;
  /** 对应一条已有的行程：确认后是给它定时间或改期，不是新建一条 */
  eventId?: string;
}

export interface DayWindow {
  wake: number;
  sleep: number;
}

export function windowFrom(profile: { wakeTime: string; sleepTime: string }): DayWindow {
  return { wake: toMinutes(profile.wakeTime), sleep: toMinutes(profile.sleepTime) };
}

/** 向上取整到 step 分钟 */
export function ceilTo(minutes: number, step = 5): number {
  return Math.ceil(minutes / step) * step;
}

export function mergeRanges(ranges: Range[]): Range[] {
  const sorted = [...ranges].filter((r) => r.end > r.start).sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** 在 window 里挖掉 occupied，得到空闲时段 */
export function freeSlots(occupied: Range[], window: Range): Range[] {
  const busy = mergeRanges(occupied);
  const out: Range[] = [];
  let cursor = window.start;
  for (const b of busy) {
    if (b.end <= window.start || b.start >= window.end) continue;
    if (b.start > cursor) out.push({ start: cursor, end: Math.min(b.start, window.end) });
    cursor = Math.max(cursor, b.end);
    if (cursor >= window.end) break;
  }
  if (cursor < window.end) out.push({ start: cursor, end: window.end });
  return out.filter((s) => s.end > s.start);
}

/** 找到 priorityWindow 内第一个放得下的位置，找不到再考虑整个 window */
export function firstFit(free: Range[], duration: number): Range | null {
  for (const s of free) {
    if (s.end - s.start >= duration) return { start: s.start, end: s.start + duration };
  }
  return null;
}

/** 把 hh:mm 字符串转成用于展示的分钟说明 */
export function labelRange(r: Range): string {
  return `${fromMinutes(r.start)}-${fromMinutes(r.end)}`;
}

export interface ResolveOptions {
  window: DayWindow;
  occupied: Range[];
  /** 今天排程时传当前分钟数，过去的块会被挪到现在之后；排其他日子不传 */
  nowMin?: number;
  /** 块与块之间、块与已有行程之间留出的缓冲 */
  gapMin?: number;
}

export interface ResolveResult {
  placed: BlockSpec[];
  /** 放不进作息窗口而被丢弃的块 */
  dropped: BlockSpec[];
  /** 被挪动过时间的数量 */
  moved: number;
}

/**
 * 让一串时间块在一天里站得住：不早于现在、不与已有行程重叠、不越过睡觉时间。
 * 冲突时整体向后平移；今天已经过去的时间：用户写明起止的块从现在接着做，其余的整块挪到现在之后；放不下的丢弃。
 */
export function resolveDayBlocks(specs: BlockSpec[], opts: ResolveOptions): ResolveResult {
  const gap = opts.gapMin ?? 10;
  const earliest = Math.max(opts.window.wake, opts.nowMin ?? 0);
  const busy: Range[] = [...opts.occupied];
  const placed: BlockSpec[] = [];
  const dropped: BlockSpec[] = [];
  let moved = 0;

  for (const spec of specs) {
    const duration = spec.end - spec.start;
    if (duration <= 0) {
      dropped.push(spec);
      continue;
    }
    let start = spec.start;
    let length = duration;

    if (start < earliest) {
      const remaining = spec.end - earliest;
      if (spec.fixed && remaining >= 15) {
        // 已经开始但还没结束：从现在接着做，到原定结束为止
        start = earliest;
        length = Math.min(duration, remaining);
      } else {
        start = ceilTo(earliest, 5);
      }
      moved += 1;
    }

    for (let guard = 0; guard < 64; guard += 1) {
      const end = start + length;
      const hit = busy.find((b) => start < b.end + gap && end > b.start - gap);
      if (!hit) break;
      start = ceilTo(hit.end + gap, 5);
      moved += 1;
    }

    if (start + length > opts.window.sleep) {
      dropped.push(spec);
      continue;
    }
    const block = { ...spec, start, end: start + length };
    placed.push(block);
    busy.push({ start, end: block.end });
  }

  placed.sort((a, b) => a.start - b.start);
  return { placed, dropped, moved };
}
