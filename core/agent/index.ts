// 智能助手的入口：填了 Key 就交给真实模型（由它决定查什么、做什么），否则用本地规则。
// 两条路都不直接写数据，想替用户做的事统一变成"待确认的操作"。
// 每次对话之前都把这台机器上的数据重新读一遍：助手知道的永远是现在的样子，回答和建议才有依据。
import { createEngine } from "../ai/engine";
import { DemoEngine } from "../ai/demo-engine";
import type { Engine } from "../ai/types";
import { insertEvent } from "../events";
import { insertTransaction } from "../ledger";
import { buildInsight } from "../insight";
import { absorbMemories } from "../memory";
import type { Store } from "../store";
import type { AgentEvent, ProposedAction } from "../../shared/api";
import type { ChatTurn, EventItem, Settings, Transaction } from "../../shared/schemas";
import { runDemoAgent } from "./demo";
import { runLiveAgent } from "./live";
import type { AgentContext } from "./tools";

export interface AgentDeps {
  store: Store;
  settings: Settings;
  now?: Date;
  engine?: Engine;
  /** 之前聊过的内容，最近几轮 */
  history?: ChatTurn[];
}

export async function runAgent(text: string, deps: AgentDeps, emit: (event: AgentEvent) => void): Promise<void> {
  const ctx: AgentContext = {
    store: deps.store,
    settings: deps.settings,
    now: deps.now ?? new Date(),
    emit,
    engine: deps.engine ?? createEngine(deps.settings),
    text: text.trim(),
  };
  const trimmed = text.trim();
  if (!trimmed) {
    emit({ type: "error", message: "先跟我说点什么吧" });
    return;
  }
  emit({ type: "status", text: "正在读取你的安排、身体数据和账目" });
  ctx.insight = await buildInsight(deps.store, deps.settings, ctx.now);
  // 用户这句话里说到的偏好、目标、固定安排：先记下来，回答里告诉他一声。设置里关掉了就不记
  if (deps.settings.assistant.memory) ctx.noted = await absorbMemories(deps.store, trimmed).catch(() => []);
  const history = deps.history ?? [];
  if (ctx.engine.mode === "live") {
    try {
      await runLiveAgent(trimmed, ctx, history);
      return;
    } catch (err) {
      // 模型不可用时不要让用户卡住：改用本地规则，并说明原因
      const reason = err instanceof Error ? err.message : String(err);
      emit({ type: "status", text: `真实模型调用失败（${reason}），已改用本地规则处理` });
      await runDemoAgent(trimmed, { ...ctx, engine: new DemoEngine() }, reason, history);
      return;
    }
  }
  await runDemoAgent(trimmed, ctx, undefined, history);
}

/** 用户确认后，把一条待确认的操作真正写进去 */
export async function commitAction(store: Store, action: ProposedAction): Promise<EventItem | Transaction> {
  return action.kind === "transaction" ? insertTransaction(store, action.input, "ai") : insertEvent(store, action.input, "ai");
}
