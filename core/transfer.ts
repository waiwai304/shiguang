// 备份的导出与导入：换手机时把全部数据带过去。
// 导出是一份普通的 JSON 文件；导入时逐条校验，认不出来的条目跳过并如实告知。
import { z } from "zod";
import { AppError } from "./errors";
import { nowIso } from "./ids";
import { readInbox } from "./inbox";
import { loadSettings, updateSettings } from "./settings";
import { toEvent, remindAtFor } from "./events";
import type { Store, Table } from "./store";
import { BACKUP_GROUPS, type BackupGroup, type ExportBundle, type ImportPreview, type ImportSummary, type SelectiveExportBundle } from "../shared/api";
import { normalizeDateInput, toMinutes } from "../shared/dates";
import { chatTurnSchema, eventSchema, healthRecordSchema, inboxItemSchema, memorySchema, reviewSchema, settingsSchema, transactionSchema } from "../shared/schemas";
import type { Settings } from "../shared/schemas";
import { loadChat, loadSummary, saveChat, saveSummary } from "./chat";
import { loadMemories, mergeMemories } from "./memory";
import { diaryEntrySchema } from "../shared/diary";
import { exportDiary, restoreDiary } from "./diary";
import { habitLogSchema } from "../shared/habits";
import { loadHabitLog, restoreHabits } from "./habit-log";
import { budgetSchema, recurringBillSchema } from "../shared/budget";
import { countdownSchema } from "../shared/countdown";
import { loadBills, loadBudget, restoreBudget } from "./budget";
import { loadCountdowns, restoreCountdowns } from "./countdown";
import { clearDailyPlan } from "./daily";
import { clearPendingActions } from "./pending";
import { normalizeAiEndpoint, sameAiEndpoint } from "./ai/endpoint";

const FORMAT = "shiguang-backup";
const SELECTIVE_FORMAT = "shiguang-selective-backup";
const APP_NAME = "拾光";

export async function exportAll(store: Store, includeKey: boolean): Promise<ExportBundle> {
  const [settings, eventRows, records, habits, diary, transactions, inbox, reviews, chat, chatSummary, memories, budget, bills, countdowns] = await Promise.all([
    loadSettings(store),
    store.events.all(),
    store.healthRecords.all(),
    loadHabitLog(store),
    exportDiary(store),
    store.ledger.all(),
    readInbox(store),
    store.reviews.all(),
    loadChat(store),
    loadSummary(store),
    loadMemories(store),
    loadBudget(store),
    loadBills(store),
    loadCountdowns(store),
  ]);
  return {
    format: FORMAT,
    version: 1,
    exportedAt: nowIso(),
    appName: APP_NAME,
    settings: includeKey ? settings : { ...settings, ai: { ...settings.ai, apiKey: "" } },
    events: eventRows.map(toEvent),
    records,
    habits,
    diary,
    transactions,
    inbox,
    reviews,
    chat,
    chatSummary: chatSummary.text,
    memories,
    budget,
    bills,
    countdowns,
  };
}

export async function exportSelected(store: Store, includeKey: boolean, groups: readonly BackupGroup[]): Promise<SelectiveExportBundle> {
  const selected = BACKUP_GROUPS.filter((group) => groups.includes(group));
  if (!selected.length) throw new AppError("请至少选择一类数据");
  const read = {
    events: async () => (await store.events.all()).map(toEvent),
    records: () => store.healthRecords.all(),
    habits: () => loadHabitLog(store),
    diary: () => exportDiary(store),
    transactions: () => store.ledger.all(),
    inbox: () => readInbox(store),
    reviews: () => store.reviews.all(),
    chat: async () => ({ turns: await loadChat(store), summary: (await loadSummary(store)).text }),
    memories: () => loadMemories(store),
    settings: async () => {
      const settings = await loadSettings(store);
      return includeKey ? settings : { ...settings, ai: { ...settings.ai, apiKey: "" } };
    },
  };
  const sections = Object.fromEntries(await Promise.all(selected.map(async (group) => [group, await read[group]()] as const)));
  // 预算和周期账单跟着“账目”走，倒数日跟着“日程”走
  if (selected.includes("transactions")) {
    const [budget, bills] = await Promise.all([loadBudget(store), loadBills(store)]);
    Object.assign(sections, { budget, bills });
  }
  if (selected.includes("events")) Object.assign(sections, { countdowns: await loadCountdowns(store) });
  return { format: SELECTIVE_FORMAT, version: 2, appName: APP_NAME, exportedAt: nowIso(), sections };
}

const backupShape = z.object({
  format: z.string().optional(),
  version: z.number().optional(),
  exportedAt: z.string().optional(),
  appName: z.string().optional(),
  settings: z.unknown().optional(),
  events: z.array(z.unknown()).default([]),
  records: z.array(z.unknown()).default([]),
  habits: z.array(z.unknown()).default([]),
  diary: z.array(z.unknown()).default([]),
  transactions: z.array(z.unknown()).default([]),
  inbox: z.array(z.unknown()).default([]),
  reviews: z.array(z.unknown()).default([]),
  // 早先的备份里没有对话记录、摘要和助手记忆
  chat: z.array(z.unknown()).default([]),
  chatSummary: z.string().optional(),
  memories: z.array(z.unknown()).default([]),
  // 1.10 起才有：预算、周期账单、倒数日。更早的备份里没有这三项，导入时不动本机的
  budget: z.unknown().optional(),
  bills: z.array(z.unknown()).optional(),
  countdowns: z.array(z.unknown()).optional(),
});

export interface ParsedBackup {
  bundle: ExportBundle;
  preview: ImportPreview;
}

/** 逐条校验并整理。合法的留下，不合法的数出来 */
function validRows<T>(rows: unknown[], schema: z.ZodType<T>, fix: (row: T) => T | null = (row) => row): { rows: T[]; invalid: number } {
  const out: T[] = [];
  let invalid = 0;
  for (const raw of rows) {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      invalid += 1;
      continue;
    }
    const fixed = fix(parsed.data);
    if (fixed) out.push(fixed);
    else invalid += 1;
  }
  return { rows: out, invalid };
}

/** 读一份备份文件，得到可以导入的内容和给用户看的概要。不会写入任何数据 */
export function readBackup(text: string): ParsedBackup {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AppError("这个文件不是有效的备份：内容不是 JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AppError("这个文件不是拾光的备份");
  const envelope = raw as Record<string, unknown>;
  let source = envelope;
  if (envelope.format === SELECTIVE_FORMAT) {
    if (envelope.version !== 2 || !envelope.sections || typeof envelope.sections !== "object" || Array.isArray(envelope.sections)) {
      throw new AppError("无法读取这份分项备份的版本或内容");
    }
    const sections = envelope.sections as Record<string, unknown>;
    source = { format: FORMAT, exportedAt: envelope.exportedAt };
    for (const group of BACKUP_GROUPS) {
      if (!Object.hasOwn(sections, group)) continue;
      if (group !== "chat") {
        source[group] = sections[group];
        continue;
      }
      const chat = z.object({ turns: z.array(z.unknown()), summary: z.string() }).safeParse(sections.chat);
      if (!chat.success) throw new AppError("分项备份中的对话数据格式不正确");
      source.chat = chat.data.turns;
      source.chatSummary = chat.data.summary;
    }
    for (const extra of ["budget", "bills", "countdowns"] as const) {
      if (Object.hasOwn(sections, extra)) source[extra] = sections[extra];
    }
  } else if (envelope.format === FORMAT && envelope.version !== undefined && envelope.version !== 1) {
    throw new AppError("这个备份版本暂不支持，请用新版拾光读取");
  }
  const groups = BACKUP_GROUPS.filter((group) => Object.hasOwn(source, group) || (group === "chat" && Object.hasOwn(source, "chatSummary")));
  const shape = backupShape.safeParse(source);
  if (!shape.success) throw new AppError("这个文件不是拾光的备份");
  const file = shape.data;
  const known = (file.events.length ? 1 : 0) + (file.records.length ? 1 : 0) + (file.transactions.length ? 1 : 0) + (file.inbox.length ? 1 : 0) + (file.reviews.length ? 1 : 0);
  if (!known && file.format !== FORMAT) throw new AppError("这个文件不是拾光的备份");
  if (!groups.length) throw new AppError("备份里没有能导入的数据分类");

  const events = validRows(file.events, eventSchema, (e) => {
    const date = normalizeDateInput(e.date, "");
    if (!date) return null;
    // 不限时间的待办没有钟点：不比较先后，也不设提醒
    if (e.untimed) return { ...e, date, start: "", end: "", remindAt: null };
    // 提醒时间按这台手机自己的时区重算
    return toMinutes(e.end) > toMinutes(e.start) ? { ...e, date, remindAt: remindAtFor(date, e.start, e.remindBeforeMin) } : null;
  });
  const records = validRows(file.records, healthRecordSchema, (r) => {
    const date = normalizeDateInput(r.date, "");
    return date && Number.isFinite(r.value) ? { ...r, date } : null;
  });
  const habits = validRows(file.habits, habitLogSchema);
  const diary = validRows(file.diary, diaryEntrySchema);
  const transactions = validRows(file.transactions, transactionSchema, (t) => {
    const date = normalizeDateInput(t.date, "");
    return date && Number.isInteger(t.amountCents) && t.amountCents >= 0 ? { ...t, date } : null;
  });
  const inbox = validRows(file.inbox, inboxItemSchema);
  const reviews = validRows(file.reviews, reviewSchema, (r) => (normalizeDateInput(r.date, "") ? r : null));
  const chat = validRows(file.chat, chatTurnSchema, (t) => (t.planDate && !normalizeDateInput(t.planDate, "") ? null : t));
  const memories = validRows(file.memories, memorySchema, (m) => (m.text.trim() ? m : null));
  // 1.10 起才有的三项；更早的备份里没有，就当这份备份没带
  const bills = validRows(file.bills ?? [], recurringBillSchema);
  const countdowns = validRows(file.countdowns ?? [], countdownSchema);
  const budgetParsed = file.budget === undefined ? null : budgetSchema.safeParse(file.budget);

  const settingsParsed = settingsSchema.safeParse(file.settings ?? {});
  const settings: Settings = settingsParsed.success ? settingsParsed.data : settingsSchema.parse({});
  let validSettings = settingsParsed.success && file.settings !== null;
  if (validSettings && groups.includes("settings")) {
    try {
      normalizeAiEndpoint(settings.ai.baseUrl);
    } catch {
      validSettings = false;
    }
  }
  const invalidByGroup = {
    events: events.invalid + countdowns.invalid,
    records: records.invalid,
    habits: habits.invalid,
    diary: diary.invalid,
    transactions: transactions.invalid + bills.invalid + (budgetParsed && !budgetParsed.success ? 1 : 0),
    inbox: inbox.invalid,
    reviews: reviews.invalid,
    chat: chat.invalid,
    memories: memories.invalid,
    settings: groups.includes("settings") && !validSettings ? 1 : 0,
  };

  const bundle: ExportBundle = {
    format: FORMAT,
    version: 1,
    exportedAt: typeof file.exportedAt === "string" ? file.exportedAt : "",
    appName: APP_NAME,
    settings,
    events: events.rows,
    records: records.rows,
    habits: habits.rows,
    diary: diary.rows,
    transactions: transactions.rows,
    inbox: inbox.rows,
    reviews: reviews.rows,
    chat: chat.rows,
    chatSummary: typeof file.chatSummary === "string" ? file.chatSummary.slice(0, 1000) : "",
    memories: memories.rows,
    ...(budgetParsed?.success ? { budget: budgetParsed.data } : {}),
    ...(file.bills !== undefined ? { bills: bills.rows } : {}),
    ...(file.countdowns !== undefined ? { countdowns: countdowns.rows } : {}),
  };
  return {
    bundle,
    preview: {
      exportedAt: bundle.exportedAt,
      events: events.rows.length,
      records: records.rows.length,
      habits: habits.rows.length,
      diary: diary.rows.length,
      transactions: transactions.rows.length,
      inbox: inbox.rows.length,
      reviews: reviews.rows.length,
      chat: chat.rows.length,
      memories: memories.rows.length,
      groups,
      invalidByGroup,
      invalid: Object.values(invalidByGroup).reduce((total, count) => total + count, 0),
      hasApiKey: Boolean(settings.ai.apiKey),
      profileName: settings.profile.name,
    },
  };
}

/** 一条数据最后一次修改的时间；没有这个字段的（身体记录）按创建时间算 */
function updatedAtOf(row: { id: string; createdAt?: string }): string {
  return "updatedAt" in row ? String((row as { updatedAt?: unknown }).updatedAt ?? "") : String(row.createdAt ?? "");
}

/** 同一条数据两边都有时，保留修改时间更新的那一份 */
async function mergeRows<T extends { id: string }>(table: Table<T>, rows: T[], replace: boolean): Promise<number> {
  let written = 0;
  for (const row of rows) {
    const existing = replace ? undefined : await table.get(row.id);
    if (existing && updatedAtOf(row) <= updatedAtOf(existing)) continue;
    await table.put(row);
    written += 1;
  }
  return written;
}

async function importSettings(store: Store, incoming: Settings, replace: boolean): Promise<void> {
  const current = await loadSettings(store);
  if (replace) {
    // Key 随接口地址保留，地址改了而备份没带 Key 时，由用户重新填写。
    const apiKey = incoming.ai.apiKey || (sameAiEndpoint(incoming.ai.baseUrl, current.ai.baseUrl) ? current.ai.apiKey : "");
    await updateSettings(store, { ...incoming, ai: { ...incoming.ai, apiKey } });
    return;
  }
  const p = current.profile;
  const q = incoming.profile;
  await updateSettings(store, {
    profile: { name: p.name || q.name, goals: p.goals || q.goals, habits: p.habits || q.habits },
    ai: !current.ai.apiKey && incoming.ai.apiKey ? { ...incoming.ai, provider: current.ai.provider } : undefined,
  });
}

async function importChat(store: Store, bundle: ExportBundle, replace: boolean): Promise<number> {
  const turns = [...bundle.chat].sort((a, b) => a.at.localeCompare(b.at));
  if (replace) {
    await saveChat(store, turns);
    await saveSummary(store, { text: bundle.chatSummary, through: 0, updatedAt: "" });
    return turns.length;
  }
  const current = await loadChat(store);
  const byId = new Map(current.map((turn) => [turn.id, turn]));
  const count = byId.size;
  for (const turn of turns) {
    if (!byId.has(turn.id)) byId.set(turn.id, turn);
  }
  if (byId.size > count) {
    await saveChat(store, [...byId.values()].sort((a, b) => a.at.localeCompare(b.at)));
    const summary = await loadSummary(store);
    await saveSummary(store, { ...summary, text: summary.text || bundle.chatSummary, through: 0 });
  } else if (bundle.chatSummary && !(await loadSummary(store)).text) {
    await saveSummary(store, { text: bundle.chatSummary, through: 0, updatedAt: "" });
  }
  return byId.size - count;
}

/** 只导入文件中存在且已选中的分组。覆盖和写入在同一个事务里完成。 */
export async function importBackup(
  store: Store,
  { bundle, preview }: ParsedBackup,
  mode: "merge" | "replace",
  groups: readonly BackupGroup[] = preview.groups,
): Promise<ImportSummary> {
  const replace = mode === "replace";
  const selected = new Set(preview.groups.filter((group) => groups.includes(group)));
  if (!selected.size) throw new AppError("请至少选择一类数据");
  if (replace && [...selected].some((group) => (preview.invalidByGroup[group] ?? 0) > 0)) {
    throw new AppError("选中的分类有损坏记录，请改用合并导入或取消勾选该分类");
  }
  return store.atomicWrite(async (db) => {
    const restoreRows = async <T extends { id: string }>(group: BackupGroup, table: Table<T>, rows: T[]) => {
      if (!selected.has(group)) return 0;
      if (replace) await table.clear();
      return mergeRows(table, rows, replace);
    };
    if (selected.has("settings") && !preview.invalidByGroup.settings) await importSettings(db, bundle.settings, replace);
    if (replace) {
      if ((["events", "records", "habits", "transactions", "chat"] as const).some((group) => selected.has(group))) await clearPendingActions(db);
      if ((["events", "records", "habits", "reviews", "memories", "settings"] as const).some((group) => selected.has(group))) await clearDailyPlan(db);
    }
    // 预算和周期账单是账目的一部分，倒数日是日程的一部分；备份里没带的（更早的版本）就不动本机的
    if (selected.has("transactions")) await restoreBudget(db, bundle.budget, bundle.bills, replace);
    if (selected.has("events") && bundle.countdowns) await restoreCountdowns(db, bundle.countdowns, replace);
    return {
      chat: selected.has("chat") ? await importChat(db, bundle, replace) : 0,
      memories: selected.has("memories") ? await mergeMemories(db, bundle.memories, replace) : 0,
      events: await restoreRows("events", db.events, bundle.events.map((event) => ({ ...event, planId: null }))),
      records: await restoreRows("records", db.healthRecords, bundle.records),
      diary: selected.has("diary") ? await restoreDiary(db, bundle.diary, replace) : 0,
      habits: selected.has("habits") ? await restoreHabits(db, bundle.habits, replace) : 0,
      transactions: await restoreRows("transactions", db.ledger, bundle.transactions),
      inbox: await restoreRows("inbox", db.inbox, bundle.inbox),
      reviews: await restoreRows("reviews", db.reviews, bundle.reviews),
    };
  });
}

/** 备份文件名，例如 拾光备份-2026-12-06-1530.json */
export function backupFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${APP_NAME}备份-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}
