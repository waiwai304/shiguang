// 上一轮对话里给出的“待确认”操作。用户接着在对话里说“确认/保存”，
// 不必再点卡片上的按钮，也能把这几条真正写进去——不然模型会顺着“确认”两个字编一句“都存下了”，账本里其实什么都没有。
// 只保留最近一批：新的一轮又给出待确认内容时，以新的为准。
import { newId, nowIso } from "./ids";
import type { AiMode, ProposedAction } from "../shared/api";
import type { Store } from "./store";

const KEY = "pendingActions";

export interface PendingActions {
  id: string;
  at: string;
  mode: AiMode;
  actions: ProposedAction[];
}

export async function savePendingActions(store: Store, actions: ProposedAction[], mode: AiMode): Promise<void> {
  if (!actions.length) return;
  const pending: PendingActions = { id: newId("pa"), at: nowIso(), mode, actions };
  await store.kv.set(KEY, pending);
}

export async function loadPendingActions(store: Store): Promise<PendingActions | null> {
  const raw = await store.kv.get(KEY);
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.actions) || obj.actions.length === 0) return null;
  const actions = obj.actions.filter((item): item is ProposedAction => {
    const a = (item ?? {}) as Record<string, unknown>;
    return (a.kind === "transaction" || a.kind === "event" || a.kind === "habit" || a.kind === "health") && typeof a.input === "object" && a.input !== null;
  });
  if (!actions.length) return null;
  return {
    id: typeof obj.id === "string" ? obj.id : "",
    at: typeof obj.at === "string" ? obj.at : "",
    mode: obj.mode === "live" || obj.mode === "device" ? obj.mode : "demo",
    actions,
  };
}

export async function clearPendingActions(store: Store): Promise<void> {
  await store.kv.set(KEY, null);
}

/** 明确的“确认”：放在有等待确认的内容时，连“好的、可以”也算 */
const CONFIRM_RE = /^(?:确认|确定|保存|都保存|都存下|存下来|存下|存吧|可以|可以了|没问题|好的|好|行|嗯|对)[。！!…\s]*$/;
/** 没有等待确认的内容时，只有这几个词才算“确认”，免得把“好的”当成在确认空气 */
const STRONG_CONFIRM_RE = /^(?:确认|确定|保存|都保存|都存下|存下来|存下|存吧)[。！!…\s]*$/;
const CANCEL_RE = /^(?:取消|不要了|先不(?:要)?了?|算了|不用了|别记了|不记了)[。！!…\s]*$/;

export const isConfirmText = (text: string): boolean => CONFIRM_RE.test(text.trim());
export const isStrongConfirmText = (text: string): boolean => STRONG_CONFIRM_RE.test(text.trim());
export const isCancelText = (text: string): boolean => CANCEL_RE.test(text.trim());
