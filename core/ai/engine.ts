// 对话可以选择本机模型。排程、提取和回顾只在选用云端时才建立远程引擎。
import type { Settings } from "../../shared/schemas";
import type { Extraction, PlanDraft, Review, VisionResult } from "../../shared/schemas";
import type { AiMode, PlanStreamEvent } from "../../shared/api";
import { DemoEngine, sampleVisionResult } from "./demo-engine";
import { LiveEngine } from "./live";
import type { Engine, ExtractInput, PlanContext, ReviewContext } from "./types";

export function resolveAiMode(ai: Settings["ai"]): AiMode {
  if (ai.provider === "device") return "device";
  return ai.provider === "demo" || !ai.apiKey.trim() ? "demo" : "live";
}

/** 真实模型出错时不要让用户卡住：改用演示引擎完成这次请求，并把原因带回去 */
class ResilientEngine implements Engine {
  readonly mode = "live" as const;

  constructor(
    private readonly live: LiveEngine,
    private readonly demo: DemoEngine,
  ) {}

  get model(): string {
    return this.live.model;
  }

  private reason(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  async plan(input: { text: string; ctx: PlanContext }, emit: (e: PlanStreamEvent) => void): Promise<PlanDraft & { degraded?: string }> {
    try {
      return await this.live.plan(input, emit);
    } catch (err) {
      const degraded = this.reason(err);
      emit({ type: "status", text: `真实模型调用失败（${degraded}），已改用本地演示引擎生成` });
      return { ...(await this.demo.plan(input, emit)), degraded };
    }
  }

  async vision(images: Array<{ mime: string; base64: string }>): Promise<{ result: VisionResult; degraded?: string }> {
    try {
      return await this.live.vision(images);
    } catch (err) {
      const degraded = this.reason(err);
      const sample = sampleVisionResult();
      return { result: { ...sample, notes: [`真实模型调用失败：${degraded}`, ...sample.notes] }, degraded };
    }
  }

  async extract(item: ExtractInput): Promise<{ extraction: Extraction; degraded?: string }> {
    try {
      return await this.live.extract(item);
    } catch (err) {
      const degraded = this.reason(err);
      const { extraction } = await this.demo.extract(item);
      return { extraction: { ...extraction, reason: `${extraction.reason}（真实模型调用失败：${degraded}）` }, degraded };
    }
  }

  async review(ctx: ReviewContext): Promise<Review & { degraded?: string }> {
    try {
      return await this.live.review(ctx);
    } catch (err) {
      const degraded = this.reason(err);
      return { ...(await this.demo.review(ctx)), degraded };
    }
  }

  async test() {
    // 测试连接不降级，如实报告真实模型是否可用
    return this.live.test();
  }
}

export function createEngine(settings: Settings): Engine {
  const demo = new DemoEngine();
  return resolveAiMode(settings.ai) === "live" ? new ResilientEngine(new LiveEngine(settings.ai), demo) : demo;
}
