// 调用真实多模态模型（默认智谱 GLM）的引擎。
import type { AiSettings } from "../../shared/schemas";
import { coercePlanDraft } from "../../shared/schemas";
import type { Extraction, PlanDraft, Review, VisionResult } from "../../shared/schemas";
import type { AiProbeTarget, PlanStreamEvent } from "../../shared/api";
import { chat, AiHttpError, type AiHttpConfig } from "./client";
import { coerceExtraction, coerceReview, coerceVisionResult } from "./coerce";
import { extractMessages, planMessages, reviewMessages, visionMessages } from "./prompts";
import type { Engine, ExtractInput, PlanContext, ReviewContext } from "./types";

// 一张 1x1 的透明 PNG，测试连接时顺便验证识图能力
const PROBE_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export class LiveEngine implements Engine {
  readonly mode = "live" as const;

  constructor(private readonly cfg: AiSettings) {}

  get model(): string {
    return this.cfg.visionModel;
  }

  private get http(): AiHttpConfig {
    return { baseUrl: this.cfg.baseUrl, apiKey: this.cfg.apiKey };
  }

  async plan(input: { text: string; ctx: PlanContext }, emit: (e: PlanStreamEvent) => void): Promise<PlanDraft> {
    let streamed = false;
    const res = await chat(this.http, {
      model: this.cfg.textModel,
      messages: planMessages(input.text, input.ctx),
      jsonMode: true,
      onReasoning: (delta) => {
        streamed = true;
        emit({ type: "reasoning", delta });
      },
    });
    // 原生通道拿不到逐字的思考过程，等整段回来后再给一次
    if (!streamed && res.reasoning) emit({ type: "reasoning", delta: res.reasoning });
    const plan = coercePlanDraft(res.content, input.ctx.date);
    // 时间块和不限时间的待办一个都没有，才算模型什么都没给
    if (!plan.blocks.length && !plan.todos.length) throw new AiHttpError("模型没有返回任何时间块");
    return plan;
  }

  // 下面三处都先过一遍修整：模型给的 JSON 总有出入，能修的修，不让一处小出入把整份结果作废
  async vision(images: Array<{ mime: string; base64: string }>): Promise<{ result: VisionResult }> {
    const res = await chat(this.http, { model: this.cfg.visionModel, messages: visionMessages(images), jsonMode: true });
    return { result: coerceVisionResult(res.content) };
  }

  async extract(item: ExtractInput): Promise<{ extraction: Extraction }> {
    const res = await chat(this.http, { model: this.cfg.textModel, messages: extractMessages(item), jsonMode: true, maxTokens: 1500 });
    return { extraction: coerceExtraction(res.content, item.receivedAt) };
  }

  async review(ctx: ReviewContext): Promise<Review> {
    const res = await chat(this.http, { model: this.cfg.textModel, messages: reviewMessages(ctx), jsonMode: true, maxTokens: 4000 });
    return { ...coerceReview(res.content), date: ctx.date, model: this.cfg.textModel, createdAt: new Date().toISOString() };
  }

  async test(target: AiProbeTarget = "vision"): Promise<{ ok: boolean; message: string; latencyMs: number }> {
    const started = Date.now();
    const model = target === "text" ? this.cfg.textModel : this.cfg.visionModel;
    const res = await chat(this.http, {
      model,
      messages: [
        {
          role: "user",
          content: target === "text" ? "请只回复两个字：正常" : [
            { type: "text", text: "请只回复两个字：正常" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${PROBE_PNG}` } },
          ],
        },
      ],
      maxTokens: 512,
      timeoutMs: 40_000,
    });
    const answer = res.content.trim();
    if (!answer) throw new AiHttpError("模型已响应，但没有返回文字");
    return { ok: true, message: `模型 ${model} 回复：${answer.slice(0, 40)}`, latencyMs: Date.now() - started };
  }
}
