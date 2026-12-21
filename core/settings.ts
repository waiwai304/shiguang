// 设置的读取与局部更新。没有后台了，设置也存在本机。
import { AppError } from "./errors";
import { normalizeAiEndpoint, sameAiEndpoint } from "./ai/endpoint";
import type { Store } from "./store";
import { aiSettingsSchema, appearanceSchema, assistantSettingsSchema, profileSchema, reminderSettingsSchema, settingsSchema, storedSettingsSchema } from "../shared/schemas";
import type { Settings, SettingsUpdate } from "../shared/schemas";

const SECTION_SCHEMAS = {
  profile: profileSchema,
  ai: aiSettingsSchema,
  reminders: reminderSettingsSchema,
  appearance: appearanceSchema,
  assistant: assistantSettingsSchema,
};

type Section = keyof typeof SECTION_SCHEMAS;

export async function loadSettings(store: Store): Promise<Settings> {
  const raw: Record<string, unknown> = {};
  for (const key of Object.keys(SECTION_SCHEMAS) as Section[]) {
    const value = await store.kv.get(key);
    // 清空后存的是 null，等同于没有
    if (value !== undefined && value !== null) raw[key] = value;
  }
  return storedSettingsSchema.parse(raw);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 合并两层：传进来的内容里没提到的字段沿用原值，提到了就覆盖 */
function mergeSection(current: unknown, incoming: unknown): unknown {
  if (!isRecord(current) || !isRecord(incoming)) return incoming;
  const out: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    out[key] = isRecord(out[key]) && isRecord(value) ? { ...out[key], ...value } : value;
  }
  return out;
}

/**
 * 局部更新：传了什么就改什么，没提到的字段保持原值。
 * ai.apiKey 传空字符串表示清除 Key。
 */
export async function updateSettings(store: Store, patch: SettingsUpdate): Promise<Settings> {
  if (typeof patch !== "object" || patch === null || Array.isArray(patch)) throw new AppError("设置内容不合法");
  const current = await loadSettings(store);
  const next: Record<string, unknown> = { ...current };
  for (const key of Object.keys(SECTION_SCHEMAS) as Section[]) {
    const incoming = (patch as Record<string, unknown>)[key];
    if (incoming === undefined) continue;
    const merged = mergeSection(current[key], incoming);
    if (key === "ai" && isRecord(incoming) && typeof incoming.baseUrl === "string" && isRecord(merged)) {
      const baseUrl = normalizeAiEndpoint(incoming.baseUrl);
      merged.baseUrl = baseUrl;
      if (incoming.apiKey === undefined && !sameAiEndpoint(current.ai.baseUrl, baseUrl)) merged.apiKey = "";
    }
    next[key] = SECTION_SCHEMAS[key].parse(merged);
  }
  for (const key of Object.keys(next) as Section[]) await store.kv.set(key, next[key]);
  return settingsSchema.parse(next);
}
