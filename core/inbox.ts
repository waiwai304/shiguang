// 通知收件箱：用户粘贴或分享的文字先识别成"事项"，由用户确认后再变成行程。
import { AppError } from "./errors";
import { newId, nowIso } from "./ids";
import type { Store } from "./store";
import { createEngine } from "./ai/engine";
import { fromMinutes, normalizeDateInput, normalizeTimeInput, toDateKey, toMinutes } from "../shared/dates";
import type { ExtractResponse } from "../shared/api";
import type { EventItem, Extraction, InboxItem, Settings } from "../shared/schemas";
import { describeZodError, inboxAcceptSchema, inboxIngestSchema, inboxItemSchema, splitDateTime } from "../shared/schemas";
import { insertEvent } from "./events";

const byReceived = (a: InboxItem, b: InboxItem) => b.receivedAt.localeCompare(a.receivedAt);

/** 与备份导入共用同一套字段校验，覆盖安装后旧记录也不再带出应用名称。 */
export async function readInbox(store: Store): Promise<InboxItem[]> {
  return (await store.inbox.all()).map((item) => inboxItemSchema.parse(item));
}

export async function listInbox(store: Store, status?: string): Promise<InboxItem[]> {
  return (await readInbox(store)).filter((item) => !status || item.status === status).sort(byReceived).slice(0, 100);
}

export async function pendingCount(store: Store): Promise<number> {
  return (await store.inbox.all()).filter((item) => item.status === "pending").length;
}

/** 出行类的事占的时间长，其余默认一小时 */
function defaultLengthMin(title: string): number {
  return /航班|高铁|火车|动车|登机/.test(title) ? 120 : 60;
}

/** 把收件箱里的一条转成行程。overrides 可以修正识别出的日期、时间和提醒 */
export async function acceptInbox(store: Store, id: string, rawOverrides: unknown = {}): Promise<EventItem> {
  const row = await store.inbox.get(id);
  if (!row) throw new AppError("这条通知不存在");
  const parsed = inboxAcceptSchema.safeParse(rawOverrides);
  if (!parsed.success) throw new AppError(describeZodError(parsed.error));
  const overrides = parsed.data;
  const extraction: Extraction | null = row.extraction;
  if (!extraction) throw new AppError("这条通知还没有识别结果，请先重新识别");

  // 识别结果里的日期时间；认不出日期就按收到通知的那天算
  const found = splitDateTime(extraction.start, toDateKey(new Date(row.receivedAt)));
  const date = overrides.date ? normalizeDateInput(overrides.date, found.date) : found.date;
  // 通知里没有钟点、用户也没有补一个：建成不限时间的待办，不设时间、不提醒，没做完一直顺延
  const untimed = overrides.untimed === true || (overrides.untimed !== false && !overrides.start && !found.time);
  const start = untimed ? "" : (overrides.start ? normalizeTimeInput(overrides.start) : found.time);
  if (!untimed && !start) throw new AppError("这条通知里没有具体时间，请先补上开始时间");

  // 结束时间：用户改过就用改的，不然用识别出来的，都没有就按事项的长短定
  const end = untimed ? "" : (overrides.end ? normalizeTimeInput(overrides.end) : (splitDateTime(extraction.end, date).time ?? null));
  const lengthMin = end && start && toMinutes(end) > toMinutes(start) ? toMinutes(end) - toMinutes(start) : defaultLengthMin(extraction.title);

  const event = await insertEvent(
    store,
    {
      date,
      start,
      end: end && start && toMinutes(end) > toMinutes(start) ? end : start ? fromMinutes(toMinutes(start) + lengthMin) : "",
      untimed,
      title: extraction.title || row.title || "通知里的事项",
      note: [extraction.location ? `地点：${extraction.location}` : "", row.text.slice(0, 200)].filter(Boolean).join("\n"),
      category: extraction.category,
      remindBeforeMin: untimed ? 0 : (overrides.remindBeforeMin ?? extraction.remindBeforeMin ?? 30),
      status: "pending",
    },
    "inbox",
  );
  await store.inbox.put({ ...inboxItemSchema.parse(row), status: "accepted", eventId: event.id, updatedAt: nowIso() });
  return event;
}

export async function dismissInbox(store: Store, id: string): Promise<boolean> {
  const row = await store.inbox.get(id);
  if (!row) return false;
  await store.inbox.put({ ...inboxItemSchema.parse(row), status: "dismissed", updatedAt: nowIso() });
  return true;
}

/** 识别用户主动提交的文字。认出的事项留在收件箱里等用户确认。 */
export async function ingestNotification(store: Store, settings: Settings, rawInput: unknown): Promise<ExtractResponse> {
  const parsed = inboxIngestSchema.safeParse(rawInput);
  if (!parsed.success) throw new AppError(describeZodError(parsed.error));
  const title = parsed.data.title.trim().slice(0, 200);
  const text = parsed.data.text.trim().slice(0, 2000);
  const receivedAt = new Date();
  const engine = createEngine(settings);
  const { extraction, degraded } = await engine.extract({ title, text, receivedAt });

  const now = nowIso();
  const item: InboxItem = {
    id: newId("nb"),
    receivedAt: receivedAt.toISOString(),
    origin: parsed.data.origin,
    title,
    text,
    status: extraction.isEvent ? "pending" : "ignored",
    extraction,
    eventId: null,
    createdAt: now,
    updatedAt: now,
  };
  await store.inbox.put(item);
  return { item, aiMode: engine.mode, degraded };
}
