// 对话摘要：带进对话的只有最近几轮，再往前的每攒够一批就压成一段话，接在旧摘要后面。
// 接了真实模型时交给模型压（顺带把它认出的长期偏好记进“助手记忆”），否则用规则数一数这一段里做过什么。
import { chat } from "./ai/client";
import { resolveAiMode } from "./ai/engine";
import { summarizeMessages } from "./ai/prompts";
import { MEMORY_KINDS, extractJsonObject } from "../shared/schemas";
import type { ChatSummary, ChatTurn, MemoryKind, Settings } from "../shared/schemas";
import { CONTEXT_TURNS, loadChat, loadSummary, saveSummary } from "./chat";
import { nowIso } from "./ids";
import { addMemory } from "./memory";
import type { Store } from "./store";

/** 窗口外每攒够这么多轮，就把它们压进摘要 */
export const FOLD_EVERY = 10;
/** 摘要最多留这么多行、这么多字；超了先丢最早的 */
const MAX_LINES = 5;
const MAX_CHARS = 700;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** 把新的几句接在旧摘要后面，太长就丢最早的几行 */
function merge(old: string, add: string): string {
  const lines = [...old.split("\n").map((line) => line.trim()).filter(Boolean), clip(add.trim(), MAX_CHARS)];
  while (lines.length > 1 && (lines.length > MAX_LINES || lines.join("\n").length > MAX_CHARS)) lines.shift();
  return lines.join("\n");
}

/** 规则压出来的摘要：不读内容，只数这一段对话里做过什么，再把问得最多的几句原话留下 */
export function digestTurns(turns: ChatTurn[]): string {
  if (!turns.length) return "";
  const planDays = [...new Set(turns.filter((t) => t.produced.includes("plan")).map((t) => t.planDate).filter((d): d is string => Boolean(d)))];
  const actions = turns.filter((t) => t.produced.includes("actions")).length;
  const schedule = turns.filter((t) => t.query === "schedule").length;
  const health = turns.filter((t) => t.query === "health").length;
  // 其余的按原话归并（接了真实模型时不知道问的是哪一类，原话最靠得住）
  const asked = new Map<string, number>();
  for (const t of turns) {
    if (t.produced.length || t.query) continue;
    const q = t.user.replace(/\s+/g, " ").trim().slice(0, 24);
    if (q) asked.set(q, (asked.get(q) ?? 0) + 1);
  }
  const top = [...asked].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([q, n]) => `「${q}」${n > 1 ? `${n} 次` : ""}`);
  const parts: string[] = [];
  if (planDays.length) parts.push(`排过 ${planDays.length} 次计划（${planDays.map((d) => d.slice(5)).join("、")}）`);
  if (actions) parts.push(`给过 ${actions} 次待确认的记账或日程`);
  if (schedule) parts.push(`问过 ${schedule} 次安排`);
  if (health) parts.push(`问过 ${health} 次身体数据`);
  if (top.length) parts.push(`问过${top.join("、")}`);
  const day = (iso: string) => iso.slice(5, 10).replace("-", "/");
  const first = day(turns[0].at);
  const last = day(turns[turns.length - 1].at);
  return `${first === last ? first : `${first} 到 ${last}`}：${parts.join("，")}。`;
}

interface ModelDigest {
  summary: string;
  memories: Array<{ kind: MemoryKind; text: string }>;
}

/** 交给模型压：把新的一段对话并进旧摘要，并挑出新出现的长期偏好 */
async function digestWithModel(settings: Settings, old: string, turns: ChatTurn[]): Promise<ModelDigest> {
  const res = await chat(
    { baseUrl: settings.ai.baseUrl, apiKey: settings.ai.apiKey },
    { model: settings.ai.textModel, messages: summarizeMessages(old, turns), jsonMode: true, maxTokens: 1500, temperature: 0.3 },
  );
  const obj = extractJsonObject(res.content) as Record<string, unknown>;
  const memories: ModelDigest["memories"] = (Array.isArray(obj.memories) ? obj.memories : []).flatMap((item) => {
    const v = (item ?? {}) as Record<string, unknown>;
    const kind = MEMORY_KINDS.find((k) => k === v.kind);
    const text = typeof v.text === "string" ? v.text.trim().slice(0, 120) : "";
    return kind && text.length >= 2 ? [{ kind, text }] : [];
  });
  const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
  if (!summary) throw new Error("模型没有给出摘要");
  return { summary, memories };
}

/**
 * 窗口外的旧对话攒够一批了，就压进摘要。每次和助手说话之前调用一次，模型才用得上更早的上下文。
 * 不够一批时什么都不做。
 */
export async function foldChat(store: Store, settings: Settings): Promise<ChatSummary> {
  const [turns, summary] = await Promise.all([loadChat(store), loadSummary(store)]);
  // 最近几轮会原样带进对话，不压；只压窗口以外的
  const outside = turns.length - CONTEXT_TURNS;
  if (outside - summary.through < FOLD_EVERY) return summary;
  const batch = turns.slice(summary.through, outside);
  let text = merge(summary.text, digestTurns(batch));
  if (resolveAiMode(settings.ai) === "live") {
    try {
      const digest = await digestWithModel(settings, summary.text, batch);
      // 模型交回来的是并好之后的完整摘要：整段换掉。接在旧摘要后面的话，同一件事会越写越多
      text = clip(digest.summary, MAX_CHARS);
      if (settings.assistant.memory) {
        for (const m of digest.memories) await addMemory(store, { ...m, source: "chat", evidence: "从更早的对话里整理出来的" });
      }
    } catch {
      // 模型压不了就用规则压的那一份：摘要照常有，只是粗一些
    }
  }
  const next: ChatSummary = { text, through: outside, updatedAt: nowIso() };
  await saveSummary(store, next);
  return next;
}
