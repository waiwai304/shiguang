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
  /** 接口在应答里给的错误码 */
  code?: unknown;
  /** 套餐今天的调用次数用完了（不是频率限制，重试没有用） */
  planLimited?: boolean;
  /** 服务器说手机时间差太多时，它自己的时间（秒） */
  serverTime?: number;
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

/** 套餐接口自己的错误码：它们的 message 是写给用户看的（“今天的 200 次已经用完了”），原样显示 */
const PLAN_CODES = ["limit", "device", "token-expired", "replayed", "invalid", "wrong-kind", "disabled", "expired", "signature", "clock", "nokey"];

/** 把接口的错误码翻译成用户能看懂的话 */
function describe(status: number, code: unknown, raw: string): string {
  if (typeof code === "string" && PLAN_CODES.includes(code) && raw) return raw;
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
  let serverTime: number | undefined;
  try {
    const parsed = JSON.parse(text) as FullCompletion & { error?: { message?: unknown; code?: unknown }; message?: unknown; code?: unknown; serverTime?: unknown };
    const err = parsed.error ?? parsed;
    if (typeof err.message === "string") message = err.message;
    code = err.code;
    if (typeof parsed.serverTime === "number") serverTime = parsed.serverTime;
  } catch {
    // 不是 JSON，保留原文
  }
  const error = new AiHttpError(describe(status, code, message), status);
  error.code = code;
  error.serverTime = serverTime;
  return error;
}

// ───────────── 原生网络通道 ─────────────

export interface NativeHttpRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

/** headers：应答头（原生通道和 fetch 都尽量原样带回；套餐的每日用量记在里面） */
export type NativeHttp = (req: NativeHttpRequest) => Promise<{ status: number; text: string; headers?: Record<string, string> }>;

let nativeHttp: NativeHttp | null = null;

/** 应用在手机上运行时注册原生通道；之后所有请求都走它，返回完整结果而不是逐字流 */
export function setNativeHttp(fn: NativeHttp | null): void {
  nativeHttp = fn;
}

/**
 * 发请求之前让别的模块补几个请求头：套餐的接口除了凭证，还要设备号和这台手机的签名（core/plan.ts）。
 * 每次重试都会重新问一遍，因为请求体可能变了（签名里有请求体的哈希）。
 */
export type ChatHeaderProvider = (url: string, apiKey: string, payload: string) => Promise<Record<string, string> | null>;

export interface ChatHooks {
  /** 套餐今天的次数用完了。retryAfter 是离恢复还有多少秒 */
  onPlanLimited?: (used: number, limit: number, retryAfter: number) => void | Promise<void>;
  /** 套餐的接口每回一次，报一下今天用了多少 */
  onPlanUsage?: (used: number, limit: number) => void | Promise<void>;
  /** 服务器说手机时间和它差太多：记下它给出的时间（秒），按它校正签名里的时间戳 */
  onPlanClock?: (serverTime: number) => void | Promise<void>;
}

let headerProvider: ChatHeaderProvider | null = null;
let chatHooks: ChatHooks = {};

export function setChatHeaderProvider(fn: ChatHeaderProvider | null): void {
  headerProvider = fn;
}

export function setChatHooks(hooks: ChatHooks): void {
  chatHooks = hooks;
}

/** 从应答头里取一个值，名字不分大小写 */
function headerOf(headers: Record<string, string> | undefined, name: string): string {
  if (!headers) return "";
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return String(value);
  }
  return "";
}

/** 套餐接口的应答头里带着每日用量；429 且 code 是 limit 说明今天的次数用完了 */
function notePlan(headers: Record<string, string> | undefined, error?: AiHttpError): void {
  const usedText = headerOf(headers, "x-plan-used");
  if (usedText === "") return;
  const used = Number(usedText);
  const limit = Number(headerOf(headers, "x-plan-limit"));
  if (!Number.isFinite(used) || !Number.isFinite(limit)) return;
  if (error) {
    if (error.status !== 429 || error.code !== "limit") return;
    error.planLimited = true;
    const retryAfter = Number(headerOf(headers, "retry-after"));
    void chatHooks.onPlanLimited?.(used, limit, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 300);
    return;
  }
  void chatHooks.onPlanUsage?.(used, limit);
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
    const payload = JSON.stringify(body);
    const headers: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` };
    // 套餐的接口要设备号和签名，由 core/plan.ts 补上；别的接口不多加
    if (headerProvider) Object.assign(headers, (await headerProvider(url, apiKey, payload)) ?? {});
    let content = "";
    let reasoning = "";
    let toolCalls: ToolCall[] | undefined;

    if (nativeHttp) {
      const out = await nativeHttp({ url, headers, body: payload, timeoutMs });
      if (out.status < 200 || out.status >= 300) {
        const error = errorFromText(out.status, out.text);
        notePlan(out.headers, error);
        throw error;
      }
      notePlan(out.headers);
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
        res = await fetch(url, { method: "POST", headers, body: payload, signal: controller.signal, redirect: "error" });
      } catch (err) {
        const timedOut = err instanceof Error && err.name === "AbortError";
        throw new AiHttpError(timedOut ? "连接 AI 接口超时" : `连接 AI 接口失败：${err instanceof Error ? err.message : String(err)}`);
      }
      if (!res.ok) {
        const error = await toError(res);
        notePlan(Object.fromEntries(res.headers.entries()), error);
        throw error;
      }
      notePlan(Object.fromEntries(res.headers.entries()));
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
/**
 * 对话接口的完整地址。一般是“根地址 + /chat/completions”；
 * 根地址本身已经指向一个文件（以 .php 结尾）时就原样使用——发行方自己的中转入口是这种写法
 * （服务器上不带斜杠的目录地址会被跳转，POST 会丢），见 relay-site/README.md。
 */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = normalizeAiEndpoint(baseUrl);
  return /\.php$/i.test(base) ? base : `${base}/chat/completions`;
}

export async function chat(cfg: AiHttpConfig, opts: ChatOptions): Promise<ChatResult> {
  if (!cfg.apiKey) throw new AiHttpError("还没有填写 API Key");
  const url = chatCompletionsUrl(cfg.baseUrl);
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
      // 手机的时间和服务器差得太多：按服务器的时间校正一下再问一次（套餐用的签名里带着时间戳）
      if (err instanceof AiHttpError && err.code === "clock" && typeof err.serverTime === "number") {
        await chatHooks.onPlanClock?.(err.serverTime);
        continue;
      }
      // 个别服务不支持“只输出 JSON”的要求，会直接拒绝：去掉这个要求再问一次（提示词里已经要求输出 JSON）
      if (status === 400 && "response_format" in body) {
        delete body.response_format;
        continue;
      }
      // 套餐今天的次数用完了：再试也是一样，直接交回去（会回到本机规则或用户自己填的接口）
      const planLimited = err instanceof AiHttpError && err.planLimited === true;
      const retryable = !planLimited && (status === undefined || status === 429 || (status !== undefined && status >= 500));
      if (!retryable || attempt === 3) throw err;
      await sleep(800 * 2 ** (attempt - 1) + Math.random() * 500);
    }
  }
  throw new AiHttpError("请求失败");
}

/**
 * 发一个普通的 POST（JSON 进、文字出），云端备份用它。和聊天请求走同一条路：装成应用时走原生通道，网页里用 fetch。不做重试。
 * extraHeaders 用来带凭证和签名（云端备份的 Authorization、X-Backup-Id）。套餐的激活和换新凭证也走这里，
 * 签名头由 core/plan.ts 自己算好放进 extraHeaders（这里的 headerProvider 只管聊天请求）。
 */
export async function postJson(
  url: string,
  body: Record<string, unknown>,
  timeoutMs = 20_000,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  const headers = { "Content-Type": "application/json", ...extraHeaders };
  const payload = JSON.stringify(body);
  if (nativeHttp) return nativeHttp({ url, headers, body: payload, timeoutMs });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "POST", headers, body: payload, signal: controller.signal, redirect: "error" });
    return { status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}
