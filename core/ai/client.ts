// 一个很小的 OpenAI 兼容对话接口客户端：流式读取，兼容智谱这类在 delta 里带 reasoning_content 的实现。
// 不依赖 SDK，避免为一两个请求引入一大串传递依赖。
//
// 装成 APK 后，页面发请求要受浏览器的跨域限制，而智谱这类接口不支持预检，
// 所以留了一个"原生网络通道"：应用在手机上运行时注册它，请求改由系统发出，一次拿回完整结果。
import { normalizeAiEndpoint } from "./endpoint";

export interface AiHttpConfig {
  baseUrl: string;
  apiKey: string;
}

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

/** 模型想调用的一次工具：arguments 是 JSON 字符串 */
export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** 交给模型的工具说明，parameters 是 JSON Schema */
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export type ChatMessage =
  | { role: "system" | "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  /** 要求模型输出 JSON 对象。带工具时不要用 */
  jsonMode?: boolean;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  timeoutMs?: number;
  /** 给模型可调用的工具 */
  tools?: ToolDef[];
  onReasoning?: (delta: string) => void;
  onContent?: (delta: string) => void;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  promptTokens?: number;
  completionTokens?: number;
  latencyMs: number;
  toolCalls?: ToolCall[];
}

export class AiHttpError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "AiHttpError";
    this.status = status;
  }
}

interface Usage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
}

interface StreamChunk {
  error?: { message?: unknown };
  choices?: Array<{
    finish_reason?: unknown;
    delta?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown };
  }>;
  usage?: Usage;
}

interface FullCompletion {
  error?: { message?: unknown; code?: unknown };
  choices?: Array<{
    finish_reason?: unknown;
    message?: {
      content?: unknown;
      reasoning_content?: unknown;
      reasoning?: unknown;
      // 标准写法是 function: { name, arguments }；个别服务直接把 name、arguments 放在外面，两种都认
      tool_calls?: Array<{ id?: unknown; function?: { name?: unknown; arguments?: unknown }; name?: unknown; arguments?: unknown }>;
    };
  }>;
  usage?: Usage;
}

/**
 * 发给接口的消息。接口要求把模型上一轮的调用请求原样带回，形状是 { id, type, function: { name, arguments } }；
 * 代码里为了用着方便把它摊平了，所以发出去之前要再包回去
 */
function toWire(message: ChatMessage): Record<string, unknown> {
  if (message.role === "assistant" && message.tool_calls?.length) {
    return {
      role: "assistant",
      content: message.content,
      tool_calls: message.tool_calls.map((call) => ({ id: call.id, type: "function", function: { name: call.name, arguments: call.arguments } })),
    };
  }
  return message;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 把接口的错误码翻译成用户能看懂的话 */
function describe(status: number, code: unknown, raw: string): string {
  if (status === 401) return "API Key 无效或已过期（401）";
  if (status === 403) return "这个 Key 没有调用该模型的权限（403）";
  if (status === 404) return "模型名不存在，或接口地址不对（404）";
  if (status === 429) return String(code) === "1113" ? "账户余额不足（429）" : "调用频率或额度超限（429）";
  if (status === 400) return `请求被拒绝（400）：${raw.slice(0, 160)}`;
  return `AI 接口返回 ${status}：${raw.slice(0, 160)}`;
}

async function toError(res: Response): Promise<AiHttpError> {
  return errorFromText(res.status, await res.text().catch(() => ""));
}

function errorFromText(status: number, text: string): AiHttpError {
  let message = text;
  let code: unknown;
  try {
    const parsed = JSON.parse(text) as FullCompletion & { error?: { message?: unknown; code?: unknown }; message?: unknown; code?: unknown };
    const err = parsed.error ?? parsed;
    if (typeof err.message === "string") message = err.message;
    code = err.code;
  } catch {
    // 不是 JSON，保留原文
  }
  return new AiHttpError(describe(status, code, message), status);
}

// ───────────── 原生网络通道 ─────────────

export interface NativeHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export type NativeHttp = (req: NativeHttpRequest) => Promise<{ status: number; text: string }>;

let nativeHttp: NativeHttp | null = null;

/** 应用在手机上运行时注册原生通道；之后所有请求都走它，返回完整结果而不是逐字流 */
export function setNativeHttp(fn: NativeHttp | null): void {
  nativeHttp = fn;
}

class UsageSink {
  promptTokens?: number;
  completionTokens?: number;
  take(u?: Usage) {
    if (!u) return;
    if (typeof u.prompt_tokens === "number") this.promptTokens = u.prompt_tokens;
    if (typeof u.completion_tokens === "number") this.completionTokens = u.completion_tokens;
  }
}

async function readStream(res: Response, opts: ChatOptions, usage: UsageSink): Promise<{ content: string; reasoning: string }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let reasoning = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;

      let chunk: StreamChunk;
      try {
        chunk = JSON.parse(payload) as StreamChunk;
      } catch {
        continue;
      }
      if (chunk.error) throw new AiHttpError(String(chunk.error.message ?? "AI 接口返回错误"));

      const delta = chunk.choices?.[0]?.delta ?? {};
      const r = delta.reasoning_content ?? delta.reasoning;
      if (typeof r === "string" && r) {
        reasoning += r;
        opts.onReasoning?.(r);
      }
      if (typeof delta.content === "string" && delta.content) {
        content += delta.content;
        opts.onContent?.(delta.content);
      }
      usage.take(chunk.usage);
    }
  }
  return { content, reasoning };
}

/** 一次性返回的结果：正文、思考过程，以及模型想调用的工具 */
function readFull(json: FullCompletion, opts: ChatOptions, usage: UsageSink): { content: string; reasoning: string; toolCalls?: ToolCall[] } {
  if (json.error) throw new AiHttpError(String(json.error.message ?? "AI 接口返回错误"));
  const message = json.choices?.[0]?.message ?? {};
  const content = String(message.content ?? "");
  const reasoning = String(message.reasoning_content ?? message.reasoning ?? "");
  if (content) opts.onContent?.(content);
  usage.take(json.usage);
  const toolCalls = (message.tool_calls ?? [])
    .map((call, index) => ({ id: String(call.id ?? `call_${index}`), name: String(call.function?.name ?? call.name ?? ""), arguments: String(call.function?.arguments ?? call.arguments ?? "{}") }))
    .filter((call) => call.name);
  return { content, reasoning, toolCalls: toolCalls.length ? toolCalls : undefined };
}

async function requestOnce(url: string, apiKey: string, body: Record<string, unknown>, opts: ChatOptions, started: number): Promise<ChatResult> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const usage = new UsageSink();
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
    let content = "";
    let reasoning = "";
    let toolCalls: ToolCall[] | undefined;

    if (nativeHttp) {
      const out = await nativeHttp({ url, headers, body: JSON.stringify(body), timeoutMs });
      if (out.status < 200 || out.status >= 300) throw errorFromText(out.status, out.text);
      let json: FullCompletion;
      try {
        json = JSON.parse(out.text) as FullCompletion;
      } catch {
        throw new AiHttpError(`AI 接口返回的内容无法解析：${out.text.slice(0, 160)}`);
      }
      ({ content, reasoning, toolCalls } = readFull(json, opts, usage));
    } else {
      let res: Response;
      try {
        res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal, redirect: "error" });
      } catch (err) {
        const timedOut = err instanceof Error && err.name === "AbortError";
        throw new AiHttpError(timedOut ? "连接 AI 接口超时" : `连接 AI 接口失败：${err instanceof Error ? err.message : String(err)}`);
      }
      if (!res.ok) throw await toError(res);
      if ((res.headers.get("content-type") ?? "").includes("event-stream")) {
        ({ content, reasoning } = await readStream(res, opts, usage));
      } else {
        ({ content, reasoning, toolCalls } = readFull((await res.json()) as FullCompletion, opts, usage));
      }
    }
    return { content, reasoning, toolCalls, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

/** 网络错误、429、5xx 会重试；401/403/404 这类配置问题直接抛出 */
export async function chat(cfg: AiHttpConfig, opts: ChatOptions): Promise<ChatResult> {
  if (!cfg.apiKey) throw new AiHttpError("还没有填写 API Key");
  const url = `${normalizeAiEndpoint(cfg.baseUrl)}/chat/completions`;
  // 原生通道拿不到逐字的流；带工具的调用也不需要流式
  const stream = !nativeHttp && !opts.tools?.length;
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: opts.messages.map(toWire),
    stream,
    max_tokens: opts.maxTokens ?? 6000,
    temperature: opts.temperature ?? 0.6,
  };
  if (opts.topP !== undefined) body.top_p = opts.topP;
  if (opts.jsonMode) body.response_format = { type: "json_object" };
  if (opts.tools?.length) {
    body.tools = opts.tools.map((tool) => ({ type: "function", function: tool }));
    body.tool_choice = "auto";
  }

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      return await requestOnce(url, cfg.apiKey, body, opts, Date.now());
    } catch (err) {
      const status = err instanceof AiHttpError ? err.status : undefined;
      // 个别服务不支持“只输出 JSON”的要求，会直接拒绝：去掉这个要求再问一次（提示词里已经要求输出 JSON）
      if (status === 400 && "response_format" in body) {
        delete body.response_format;
        continue;
      }
      const retryable = status === undefined || status === 429 || (status !== undefined && status >= 500);
      if (!retryable || attempt === 3) throw err;
      await sleep(800 * 2 ** (attempt - 1) + Math.random() * 500);
    }
  }
  throw new AiHttpError("请求失败");
}
