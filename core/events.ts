// 行程的增删改查。提醒时间在这里算好存下来，到点由本机（网页或手机系统）负责触发。
import { AppError } from "./errors";
import { newId, nowIso } from "./ids";
import type { EventRow, Store } from "./store";
import { addDays, combine, normalizeDateInput, toDateKey, todayLocal, toMinutes } from "../shared/dates";
import type { EventInput, EventItem } from "../shared/schemas";
import { describeZodError, eventInputSchema, eventPatchSchema } from "../shared/schemas";
import type { z } from "zod";

export type EventPatch = z.output<typeof eventPatchSchema>;
export type EventSource = EventItem["source"];

const byTime = (a: EventItem, b: EventItem) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start);

export function toEvent(row: EventRow): EventItem {
  return {
    id: row.id,
    date: row.date,
    start: row.start,
    end: row.end,
    title: row.title,
    note: row.note,
    category: row.category,
    status: row.status,
    remindBeforeMin: row.remindBeforeMin,
    // 这个字段是后来加的：旧数据里没有，一律当成有时间
    untimed: row.untimed === true,
    remindAt: row.remindAt,
    source: row.source,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** 开始时间往前推若干分钟；lead 为 0 就在开始那一刻提醒。不限时间的待办不提醒 */
export function remindAtFor(date: string, start: string, leadMin: number): string | null {
  if (!start) return null;
  const at = combine(date, start).getTime() - leadMin * 60_000;
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
}

/** 写入前把日期和输入整体校验一遍 */
export function normalizeEventInput(input: unknown): EventInput {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  // 不限时间的待办没有钟点：不管传进来什么，都存成空的
  const untimed = raw.untimed === true;
  const parsed = eventInputSchema.safeParse(untimed ? { ...raw, start: "", end: "" } : raw);
  if (!parsed.success) throw new AppError(describeZodError(parsed.error));
  const clean = parsed.data;
  if (!untimed && (!clean.start || !clean.end)) throw new AppError("需要写明开始和结束时间");
  if (!untimed && toMinutes(clean.end) <= toMinutes(clean.start)) throw new AppError("结束时间需要晚于开始时间");
  return { ...clean, date: normalizeDateInput(clean.date, todayLocal()) };
}

export async function listEvents(store: Store, from: string, to: string): Promise<EventItem[]> {
  return (await store.events.all()).filter((e) => e.date >= from && e.date <= to).sort(byTime).map(toEvent);
}

/** 一件不限时间的待办到了某一天还该不该出现：还没做的就一直跟着；做完了只在收尾的那一天留着给人看 */
function carriedOn(event: EventItem, date: string): boolean {
  if (event.status === "pending") return true;
  if (event.status === "skipped") return false;
  return toDateKey(new Date(event.updatedAt)) === date;
}

/**
 * 某一天要面对的行程：这一天的，加上不限时间、原定在更早的日子、还没做完的待办。
 * 不限时间的待办没做完就一直顺延，所以“今天”的清单里会带着它们；它们本身还留在原定的那一天。
 */
export async function dayEvents(store: Store, date: string): Promise<EventItem[]> {
  const [own, earlier] = await Promise.all([listEvents(store, date, date), listEvents(store, "0000-01-01", addDays(date, -1))]);
  const carried = earlier.filter((e) => e.untimed && carriedOn(e, date));
  // 有钟点的按时间排，不限时间的排在后面、先记的在前
  const untimedOrder = (a: EventItem, b: EventItem) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);
  return [...own.filter((e) => !e.untimed), ...[...own.filter((e) => e.untimed), ...carried].sort(untimedOrder)];
}

export async function getEvent(store: Store, id: string): Promise<EventItem | null> {
  const row = await store.events.get(id);
  return row ? toEvent(row) : null;
}

export async function insertEvent(store: Store, input: unknown, source: EventSource, planId: string | null = null): Promise<EventItem> {
  const clean = normalizeEventInput(input);
  const now = nowIso();
  const row: EventRow = {
    id: newId("ev"),
    ...clean,
    remindAt: clean.untimed ? null : remindAtFor(clean.date, clean.start, clean.remindBeforeMin),
    source,
    planId,
    createdAt: now,
    updatedAt: now,
  };
  await store.events.put(row);
  return toEvent(row);
}

export async function updateEvent(store: Store, id: string, rawPatch: unknown): Promise<EventItem | null> {
  const row = await store.events.get(id);
  if (!row) return null;
  const parsed = eventPatchSchema.safeParse(rawPatch ?? {});
  if (!parsed.success) throw new AppError(describeZodError(parsed.error));
  const patch = parsed.data;
  const untimed = patch.untimed ?? row.untimed === true;
  const clean = normalizeEventInput({
    date: patch.date ?? row.date,
    start: patch.start ?? row.start,
    end: patch.end ?? row.end,
    title: patch.title ?? row.title,
    note: patch.note ?? row.note,
    category: patch.category ?? row.category,
    remindBeforeMin: patch.remindBeforeMin ?? row.remindBeforeMin,
    status: patch.status ?? row.status,
    untimed,
  });
  const next: EventRow = { ...row, ...clean, remindAt: clean.untimed ? null : remindAtFor(clean.date, clean.start, clean.remindBeforeMin), updatedAt: nowIso() };
  await store.events.put(next);
  return toEvent(next);
}

export async function deleteEvent(store: Store, id: string): Promise<boolean> {
  return store.events.delete(id);
}
