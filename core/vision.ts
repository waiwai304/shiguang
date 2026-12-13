// 识图：把小米运动健康这类 App 的截图交给多模态模型，读出里面的数字。
import { AppError } from "./errors";
import { createEngine } from "./ai/engine";
import type { Engine } from "./ai/types";
import { normalizeDateInput, todayLocal } from "../shared/dates";
import { normalizeKind } from "../shared/health";
import type { VisionResponse } from "../shared/api";
import type { Settings } from "../shared/schemas";

const MAX_IMAGES = 4;

/** 一张准备送给模型的图：页面里的图片会先压成 JPEG 再转成 base64，不经过任何服务器 */
export interface SourceImage {
  mime: string;
  base64: string;
}

/** 一次最多看 4 张图；多张图一起送，模型会把重复的指标合并掉 */
export async function analyzeImages(settings: Settings, images: SourceImage[], engine: Engine = createEngine(settings)): Promise<VisionResponse> {
  if (settings.ai.provider === "device") throw new AppError("本机文字模型不支持识图，请手动录入数据。图片没有上传。");
  if (!images.length) throw new AppError("请先选至少一张截图");
  const { result, degraded } = await engine.vision(images.slice(0, MAX_IMAGES));
  return {
    result: {
      ...result,
      date: result.date ? normalizeDateInput(result.date, todayLocal()) : todayLocal(),
      metrics: result.metrics.map((m) => ({ ...m, kind: normalizeKind(m.kind) })),
    },
    aiMode: engine.mode,
    degraded,
  };
}
