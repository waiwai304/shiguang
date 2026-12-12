// 和助手的对话记录。只存在本机：每次对话时把最近几轮交给助手当上下文，助手才接得住“那后天呢”“再加一个”。
// 窗口再往前的轮次会被压成一段摘要（见 summary.ts），对话记录被裁掉之后助手仍然记得更早聊过什么。
import { chatTurnSchema, chatSummarySchema } from "../shared/schemas";
import type { ChatSummary, ChatTurn } from "../shared/schemas";
import type { Store } from "./store";

const KEY = "chat";
const KEY_SUMMARY = "chatSummary";
/** 最多留多少轮 */
export const CHAT_KEEP = 40;
/** 每次对话带上最近几轮 */
export const CONTEXT_TURNS = 6;

export async function loadChat(store: Store): Promise<ChatTurn[]> {
  const raw = await store.kv.get(KEY);
  if (!Array.isArray(raw)) return [];
  // 认不出来的条目直接跳过，不让一条坏数据挡住整段对话
  return raw
    .flatMap((item) => {
      const parsed = chatTurnSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })
    .sort((a, b) => a.at.localeCompare(b.at));
}

export async function saveChat(store: Store, turns: ChatTurn[]): Promise<void> {
  await store.kv.set(KEY, turns.slice(-CHAT_KEEP));
}

export async function loadSummary(store: Store): Promise<ChatSummary> {
  const parsed = chatSummarySchema.safeParse(await store.kv.get(KEY_SUMMARY));
  return parsed.success ? parsed.data : chatSummarySchema.parse({});
}

export async function saveSummary(store: Store, summary: ChatSummary): Promise<void> {
  await store.kv.set(KEY_SUMMARY, summary);
}

/** 接上新的一轮。最早的那几轮被裁掉时，摘要的进度也跟着往前挪，不然会指错位置 */
export async function appendChat(store: Store, turn: ChatTurn): Promise<void> {
  const turns = [...(await loadChat(store)), turn];
  const cut = turns.length - CHAT_KEEP;
  if (cut > 0) {
    const summary = await loadSummary(store);
    await saveSummary(store, { ...summary, through: Math.max(0, summary.through - cut) });
  }
  await saveChat(store, turns);
}

export async function clearChat(store: Store): Promise<void> {
  await store.kv.set(KEY, null);
  await store.kv.set(KEY_SUMMARY, null);
}

/** 最近几轮，作为这一轮对话的上下文 */
export const recentTurns = (turns: ChatTurn[]): ChatTurn[] => turns.slice(-CONTEXT_TURNS);
