import {
  diaryEntrySchema, diaryIndexSchema, diaryInputSchema, diaryScopeSchema, inDiaryRange,
  type DiaryEntry, type DiaryInput, type DiaryItem, type DiaryScope,
} from "../shared/diary";
import { newId, nowIso } from "./ids";
import type { Store } from "./store";

// 目录和正文分开，打开选择器不加载任何正文。写目录和正文必须在同一事务中。
const INDEX = "diaryIndex";
const bodyKey = (id: string) => "diaryText:" + id;
type Ref = Pick<DiaryItem, "id" | "revision">;

export async function diaryIndex(db: Store): Promise<DiaryItem[]> {
  const parsed = diaryIndexSchema.array().safeParse((await db.kv.get(INDEX)) ?? []);
  if (!parsed.success) throw new Error("日记目录损坏，请从备份恢复");
  return parsed.data.sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
}

function current(index: DiaryItem[], ref: Ref) {
  const item = index.find((e) => e.id === ref.id);
  if (!item || item.revision !== ref.revision) throw new Error("日记已修改或删除，请重新选择");
  return item;
}

async function readBody(db: Store, item: DiaryItem): Promise<DiaryEntry> {
  const raw = await db.kv.get(bodyKey(item.id));
  const entry = diaryEntrySchema.safeParse({ ...item, text: raw });
  if (!entry.success || entry.data.text.length !== item.length) throw new Error("日记正文损坏，请检查备份");
  return entry.data;
}

export function readDiary(store: Store, ref: Ref) {
  return store.atomicWrite(async (db) => readBody(db, current(await diaryIndex(db), ref)));
}

async function put(db: Store, { text, ...meta }: DiaryEntry): Promise<DiaryItem> {
  await db.kv.set(bodyKey(meta.id), text);
  return { ...meta, length: text.length, revision: newId() };
}

export async function saveDiary(db: Store, input: DiaryInput, ref?: Ref) {
  const parsed = diaryInputSchema.safeParse(input);
  if (!parsed.success) throw new Error("请检查日期和分组，正文需有内容且不超过 5 万字");
  const index = await diaryIndex(db);
  const before = ref && current(index, ref);
  const now = nowIso();
  const next = await put(db, {
    ...parsed.data, id: before?.id ?? newId("di"), createdAt: before?.createdAt ?? now, updatedAt: now,
  });
  await db.kv.set(INDEX, [next, ...index.filter((e) => e.id !== next.id)]);
  return next;
}

export async function deleteDiary(db: Store, ref: Ref) {
  const index = await diaryIndex(db);
  const item = current(index, ref);
  await db.kv.delete(bodyKey(item.id));
  await db.kv.set(INDEX, index.filter((e) => e.id !== item.id));
}

export function exportDiary(store: Store) {
  return store.atomicWrite(async (db) => Promise.all((await diaryIndex(db)).map((e) => readBody(db, e))));
}

/**
 * 全部日记，连同目录里的版本号。只在用户自己打开“也搜日记”时给本机的搜索用；
 * 正文读坏了的那几篇跳过，不让一篇坏数据挡住整次搜索。
 */
export function allDiary(store: Store) {
  return store.atomicWrite(async (db) =>
    Promise.all(
      (await diaryIndex(db)).map(async (item) => {
        const parsed = diaryEntrySchema.safeParse({ ...item, text: await db.kv.get(bodyKey(item.id)) });
        return parsed.success && parsed.data.text.length === item.length ? { item, text: parsed.data.text } : null;
      }),
    ),
  ).then((rows) => rows.filter((row): row is { item: DiaryItem; text: string } => row !== null));
}

export async function restoreDiary(db: Store, rows: DiaryEntry[], replace: boolean) {
  const index = new Map((await diaryIndex(db)).map((e) => [e.id, e]));
  if (replace) {
    for (const id of index.keys()) await db.kv.delete(bodyKey(id));
    index.clear();
  }
  let count = 0;
  for (const row of rows) {
    const entry = diaryEntrySchema.parse(row);
    const old = index.get(entry.id);
    if (old && Date.parse(entry.updatedAt) <= Date.parse(old.updatedAt)) continue;
    index.set(entry.id, await put(db, entry));
    count++;
  }
  await db.kv.set(INDEX, [...index.values()]);
  return count;
}

// 授权绑定本轮所选的具体版本。选择后新增、移组、导入的内容不能悄悄进入请求。
export function selectedDiary(store: Store, selection: DiaryScope, target: string) {
  const parsed = diaryScopeSchema.safeParse(selection);
  if (!parsed.success || parsed.data.target !== target) throw new Error("日记范围或模型已变化，请重新选择");
  const scope = parsed.data;
  return store.atomicWrite(async (db) => {
    const index = await diaryIndex(db);
    const items = scope.entries.map((ref) => current(index, ref));
    if (new Set(items.map((e) => e.id)).size !== items.length || items.some((e) => !inDiaryRange(e, scope))) {
      throw new Error("所选日记不在授权范围内，请重新选择");
    }
    return Promise.all(items.map((item) => readBody(db, item)));
  });
}
