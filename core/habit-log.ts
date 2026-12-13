import { z } from "zod";
import { habitKey, habitLogSchema, habitTitleSchema, type HabitLog } from "../shared/habits";
import { todayLocal } from "../shared/dates";
import { AppError } from "./errors";
import type { Store } from "./store";

export const HABIT_LOG_KEY = "habitLog";

export async function loadHabitLog(store: Store): Promise<HabitLog[]> {
  const rows = await store.kv.get(HABIT_LOG_KEY);
  if (rows == null) return [];
  const result = z.array(habitLogSchema).safeParse(rows);
  if (!result.success) throw new AppError("习惯记录格式不完整，请先从备份恢复");
  return result.data;
}

export type HabitChange =
  | { type: "add" | "delete"; title: string }
  | { type: "check"; title: string; date: string; done: boolean };

/** 与其他写入一起放在调用方的事务里。按日期设置，重复确认不会多算一天。 */
export async function changeHabit(store: Store, change: HabitChange, allowCreate = false): Promise<void> {
  const parsed = habitTitleSchema.safeParse(change.title);
  if (!parsed.success) throw new AppError("习惯名称请写 1 到 24 个字");
  const title = parsed.data;
  const rows = await loadHabitLog(store);
  const index = rows.findIndex((h) => habitKey(h.title) === habitKey(title));
  if (change.type === "add") {
    if (index >= 0) throw new AppError("已经有这个习惯了");
    rows.push({ title, dates: [] });
  } else if (change.type === "check") {
    if (!z.iso.date().safeParse(change.date).success || change.date > todayLocal()) throw new AppError("只能给今天或过去的日期打卡");
    if (index < 0 && (!allowCreate || !change.done)) throw new AppError("没有找到这个习惯");
    const item = rows[index] ?? { title, dates: [] };
    const dates = new Set(item.dates);
    if (change.done) dates.add(change.date);
    else dates.delete(change.date);
    item.dates = [...dates].sort();
    if (index < 0) rows.push(item);
  } else if (index >= 0) {
    rows.splice(index, 1);
  }
  await store.kv.set(HABIT_LOG_KEY, rows);
}

export async function restoreHabits(store: Store, incoming: HabitLog[], replace: boolean): Promise<number> {
  const rows = replace ? [] : await loadHabitLog(store);
  const byTitle = new Map(rows.map((row) => [habitKey(row.title), row]));
  let count = 0;
  for (const row of incoming) {
    const key = habitKey(row.title);
    const existing = byTitle.get(key);
    const dates = new Set([...(existing?.dates ?? []), ...row.dates]);
    if (existing && existing.dates.length === dates.size) continue;
    byTitle.set(key, { title: existing?.title ?? row.title, dates: [...dates].sort() });
    count += 1;
  }
  await store.kv.set(HABIT_LOG_KEY, [...byTitle.values()]);
  return count;
}
