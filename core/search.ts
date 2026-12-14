// 回忆：在这台手机上的日程、待办、账目和每日总结里找关键词，或者按日期翻某一天的记录。
// 日记默认不参加：助手不读日记，是定下的边界。只有在“回忆”页里用户自己打开“也搜日记”时，
// 日记正文才会在本机被读一遍；结果只给人看，不交给任何模型。
import { addDays } from "../shared/dates";
import { categoryLabel } from "../shared/schemas";
import type { EventItem, Review } from "../shared/schemas";
import type { SearchResult, SearchHit, SearchKind, TimelineDay, TimelineEntry } from "../shared/api";
import { allDiary, diaryIndex } from "./diary";
import { listEvents } from "./events";
import { loadHabitLog } from "./habit-log";
import { listTransactions } from "./ledger";
import { listReviews } from "./review";
import type { Store } from "./store";

export const SEARCH_KIND_LABELS: Record<SearchKind, string> = { event: "日程和待办", transaction: "账目", review: "每日总结", diary: "日记" };
const KIND_ORDER: SearchKind[] = ["event", "transaction", "review", "diary"];
const ALL = { from: "0000-01-01", to: "9999-12-31" };
/** 一类最多留几条、一共最多留几条 */
export const SEARCH_PER_KIND = 20;
export const SEARCH_LIMIT = 60;

/** 把输入框里的字拆成几个词：按空白分开，最多六个 */
export function parseSearchTerms(raw: string): string[] {
  const trim = (s: string) => s.replace(/^[\s，。,.；;！!？?、]+|[\s，。,.；;！!？?、]+$/g, "");
  return [...new Set(raw.split(/\s+/).map(trim).filter(Boolean))].slice(0, 6);
}

/** 不分大小写地比。个别字母换大小写后长度会变，变了就按原样比，免得位置对不上 */
function fold(text: string): string {
  const lower = text.toLowerCase();
  return lower.length === text.length ? lower : text;
}

const termsOf = (raw: string) => parseSearchTerms(raw).map(fold);

/** 每个词都要出现 */
function matchesAll(terms: string[], text: string): boolean {
  const hay = fold(text);
  return terms.every((term) => hay.includes(term));
}

/** 命中处前后的一小段。找不到词时给开头一段 */
function snippetOf(text: string, terms: string[], radius = 16): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const hay = fold(flat);
  let at = -1;
  for (const term of terms) {
    const index = hay.indexOf(term);
    if (index >= 0 && (at < 0 || index < at)) at = index;
  }
  if (at < 0) return flat.slice(0, radius * 2);
  const start = Math.max(0, at - radius);
  const end = Math.min(flat.length, at + radius * 2);
  return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

const reviewText = (r: Review) => [r.verdict, ...r.sections.map((s) => `${s.area}：${s.summary}`), ...r.highlights, ...r.advice.map((a) => `${a.title} ${a.detail}`), ...r.tomorrowFocus].filter(Boolean).join("\n");

/** 新的在前，同一类里每类最多 SEARCH_PER_KIND 条，一共最多 SEARCH_LIMIT 条 */
function cut(found: SearchHit[]): SearchHit[] {
  const sorted = [...found].sort((a, b) => b.date.localeCompare(a.date) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id));
  const kept: SearchHit[] = [];
  const perKind: Record<SearchKind, number> = { event: 0, transaction: 0, review: 0, diary: 0 };
  for (const hit of sorted) {
    if (kept.length >= SEARCH_LIMIT) break;
    if (perKind[hit.kind] >= SEARCH_PER_KIND) continue;
    perKind[hit.kind] += 1;
    kept.push(hit);
  }
  return kept;
}

/**
 * 搜这台手机上的记录。diary 为真时连日记正文一起找，只能由用户在“回忆”页里自己打开。
 * 空白或只有标点的查询返回空结果。
 */
export async function searchRecords(store: Store, rawQuery: string, { diary = false } = {}): Promise<SearchResult> {
  const terms = termsOf(rawQuery);
  const counts: Record<SearchKind, number> = { event: 0, transaction: 0, review: 0, diary: 0 };
  if (!terms.length) return { terms, hits: [], counts, diary: false };

  const [events, transactions, reviews, entries] = await Promise.all([
    listEvents(store, ALL.from, ALL.to),
    listTransactions(store, ALL.from, ALL.to),
    listReviews(store, ALL.from, ALL.to),
    diary ? allDiary(store) : Promise.resolve([]),
  ]);
  const found: SearchHit[] = [];
  for (const e of events) {
    const text = [e.title, e.note, categoryLabel(e.category)].filter(Boolean).join(" ");
    if (!matchesAll(terms, text)) continue;
    counts.event += 1;
    found.push({ kind: "event", id: e.id, date: e.date, title: e.title, snippet: snippetOf(text, terms), status: e.status });
  }
  for (const t of transactions) {
    const text = [t.note, t.category, t.account].filter(Boolean).join(" ");
    if (!matchesAll(terms, text)) continue;
    counts.transaction += 1;
    found.push({ kind: "transaction", id: t.id, date: t.date, title: t.note || t.category, snippet: snippetOf(text, terms) });
  }
  for (const r of reviews) {
    const text = reviewText(r);
    if (!matchesAll(terms, text)) continue;
    counts.review += 1;
    found.push({ kind: "review", id: r.id, date: r.date, title: r.verdict || "这一天的总结", snippet: snippetOf(text, terms) });
  }
  for (const { item, text: body } of entries) {
    if (!matchesAll(terms, `${item.title} ${body}`)) continue;
    counts.diary += 1;
    found.push({ kind: "diary", id: item.id, date: item.date, title: item.title || "无标题日记", snippet: snippetOf(body, terms), group: item.group, length: item.length, revision: item.revision });
  }
  return { terms, hits: cut(found), counts, diary };
}

/**
 * 助手找记录时用：先按整段找；没找到、而且不止两个字时，再拿开头和结尾各两个字碰一下
 * （“看牙齿”→“牙齿”“看牙”）。永远不找日记。
 */
export async function searchLoose(store: Store, phrase: string): Promise<{ terms: string[]; hits: SearchHit[] }> {
  const direct = await searchRecords(store, phrase);
  const chars = [...phrase.trim()];
  if (direct.hits.length || chars.length < 3) return { terms: direct.terms, hits: direct.hits };
  for (const part of [chars.slice(0, 2).join(""), chars.slice(-2).join("")]) {
    const again = await searchRecords(store, part);
    if (again.hits.length) return { terms: again.terms, hits: again.hits };
  }
  return { terms: direct.terms, hits: [] };
}

const STATUS_TEXT: Record<EventItem["status"], string> = { done: "已完成", pending: "还没做", skipped: "跳过了" };

/** 某一天的记录：记下的日程、账目、日记（只看目录）和打卡；再加上往年同一个日子 */
export async function dayTimeline(store: Store, date: string): Promise<TimelineDay> {
  const [events, transactions, reviews, diary, habits, pastEvents, pastTransactions] = await Promise.all([
    listEvents(store, date, date),
    listTransactions(store, date, date),
    listReviews(store, date, date),
    diaryIndex(store),
    loadHabitLog(store),
    listEvents(store, ALL.from, addDays(date, -1)),
    listTransactions(store, ALL.from, addDays(date, -1)),
  ]);

  const eventEntry = (e: EventItem): TimelineEntry => ({
    kind: "event",
    id: e.id,
    date: e.date,
    title: e.title,
    detail: [e.untimed ? "待办" : `${e.start}–${e.end}`, STATUS_TEXT[e.status], e.note].filter(Boolean).join(" · "),
    status: e.status,
    category: e.category,
  });
  const transactionEntry = (t: (typeof transactions)[number]): TimelineEntry => ({
    kind: "transaction",
    id: t.id,
    date: t.date,
    title: t.note || t.category,
    detail: `${t.type === "expense" ? "支出" : "收入"} ${(t.amountCents / 100).toFixed(2)} 元 · ${t.category}`,
  });

  const entries: TimelineEntry[] = [
    ...events.map(eventEntry),
    ...transactions.map(transactionEntry),
    ...diary
      .filter((item) => item.date === date)
      .map((item): TimelineEntry => ({ kind: "diary", id: item.id, date, title: item.title || "无标题日记", detail: `${item.group} · ${item.length} 字`, revision: item.revision })),
    ...habits.filter((h) => h.dates.includes(date)).map((h): TimelineEntry => ({ kind: "habit", id: h.title, date, title: `打卡「${h.title}」`, detail: "" })),
  ];

  // 往年今日：同一个月、同一天。二月二十九在平年没有对应的日子，那年就不显示
  const suffix = date.slice(4);
  const earlier = new Map<string, TimelineEntry[]>();
  const put = (entry: TimelineEntry) => earlier.set(entry.date, [...(earlier.get(entry.date) ?? []), entry]);
  for (const e of pastEvents) if (e.date.endsWith(suffix)) put(eventEntry(e));
  for (const t of pastTransactions) if (t.date.endsWith(suffix)) put(transactionEntry(t));
  const yearsAgo = [...earlier.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 3)
    .map(([day, list]) => ({ date: day, entries: list }));

  return { date, entries, score: reviews[0]?.score ?? null, yearsAgo };
}
