// 倒数日和纪念日：存在本机的 kv 里。
import { z } from "zod";
import { countdownInputSchema, countdownSchema, countdownDays, nextOccurrence, type Countdown, type CountdownView } from "../shared/countdown";
import { AppError } from "./errors";
import { newId, nowIso } from "./ids";
import type { Store } from "./store";

const KEY = "countdowns";

export async function loadCountdowns(store: Store): Promise<Countdown[]> {
  const rows = await store.kv.get(KEY);
  if (rows == null) return [];
  const parsed = z.array(countdownSchema).safeParse(rows);
  if (!parsed.success) throw new AppError("倒数日的记录读不出来，请先从备份恢复");
  return parsed.data;
}

/** 排好序给页面看：还没到的按远近排在前，已经过去的（不每年重复的）排在后、越早过去的越靠后 */
export function countdownViews(items: readonly Countdown[], today: string): CountdownView[] {
  const rank = (days: number) => (days < 0 ? 1_000_000 - days : days);
  return items
    .map((item) => ({ ...item, next: nextOccurrence(item, today), days: countdownDays(item, today) }))
    .sort((a, b) => rank(a.days) - rank(b.days) || a.title.localeCompare(b.title, "zh-CN"));
}

export async function saveCountdown(store: Store, input: unknown, id?: string): Promise<Countdown> {
  const parsed = countdownInputSchema.safeParse(input);
  if (!parsed.success) throw new AppError("倒数日要写清名称和日期");
  const items = await loadCountdowns(store);
  const index = id ? items.findIndex((item) => item.id === id) : -1;
  if (id && index < 0) throw new AppError("没有找到这个倒数日");
  const item: Countdown = { ...parsed.data, id: items[index]?.id ?? newId("day"), createdAt: items[index]?.createdAt || nowIso() };
  if (index >= 0) items[index] = item;
  else items.push(item);
  await store.kv.set(KEY, items);
  return item;
}

export async function deleteCountdown(store: Store, id: string): Promise<boolean> {
  const items = await loadCountdowns(store);
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return false;
  items.splice(index, 1);
  await store.kv.set(KEY, items);
  return true;
}

/** 备份里的倒数日。replace 时以备份为准；合并时按编号去重，两边都有的留本机的 */
export async function restoreCountdowns(store: Store, incoming: Countdown[], replace: boolean): Promise<number> {
  const mine = replace ? [] : await loadCountdowns(store);
  const byId = new Map(mine.map((item) => [item.id, item]));
  let count = 0;
  for (const item of incoming) {
    if (!byId.has(item.id)) count += 1;
    byId.set(item.id, replace ? item : (byId.get(item.id) ?? item));
  }
  await store.kv.set(KEY, [...byId.values()]);
  return count;
}
