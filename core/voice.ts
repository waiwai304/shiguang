// 语音对话里不碰麦克风、网络和扬声器的几段逻辑：
//   · 一段录音交给模型接口之后，请求怎么写、结果怎么读、出了错怎么跟用户说
//   · 这次听写用哪一边：内置的离线识别、手机自带的识别，还是模型接口
//   · “听 → 想 → 读 → 再听”这个圈怎么推进、什么时候停
// 录音、上传、朗读本身在手机的原生层（安卓的 Voice 插件，见 web/src/native.ts），录音不经过页面。
import { resolveAiMode } from "./ai/engine";
import { normalizeAiEndpoint } from "./ai/endpoint";
import { AppError } from "./errors";
import type { Settings } from "../shared/schemas";

/** 智谱现在的听写模型。接口地址就是对话用的那一个 */
export const ZHIPU_ASR_MODEL = "glm-asr-2512";
/** 智谱上一代的听写模型：新的模型名哪天不能用了，退回它再试一次 */
const ZHIPU_ASR_FALLBACK = "glm-asr";
/** OpenAI 兼容接口上最常见的听写模型 */
export const OPENAI_ASR_MODEL = "whisper-1";
/** 读出来的回答最多这么长，再长的后面只在屏幕上看 */
export const SPEAK_MAX_CHARS = 220;

/** 交给原生层的一次听写：录音在原生层手里，页面只告诉它发到哪里、用哪个模型 */
export interface SpeechRequest {
  url: string;
  apiKey: string;
  model: string;
  /** 和录音一起交上去的文字字段 */
  fields: Record<string, string>;
}

/** 原生层发完请求交回来的：状态码和响应正文 */
export interface SpeechResponse {
  status: number;
  text: string;
}

export type SpeechSend = (req: SpeechRequest) => Promise<SpeechResponse>;

/**
 * 听写用哪一边：
 *   offline 安装包里带的离线识别（不用 Key、不联网，录音不出手机，准确率一般）；
 *   system 手机系统自带的识别（不用 Key，厂商或谷歌的引擎，一般要联网）；
 *   model 模型接口听写（要接了真实模型，最准）；
 *   auto 自动挑。
 */
export type VoiceInput = "auto" | "offline" | "system" | "model";

export type VoiceRoute = Exclude<VoiceInput, "auto">;

/** 这台手机此刻能用的三条路 */
export interface VoiceOptions {
  /** 安装包里带了离线识别模型，并且引擎加载得起来 */
  offline: boolean;
  /** 手机有系统自带的语音识别 */
  system: boolean;
  /** 接了真实模型，可以请模型接口听写 */
  live: boolean;
}

/** 语音对话的几项开关 */
export interface VoicePrefs {
  /** 用语音说的话，回答读出来 */
  speak: boolean;
  /** 说完停顿一下就自动发送 */
  autoStop: boolean;
  /** 回答读完后自动接着听 */
  continuous: boolean;
  /** 听写用哪一边 */
  voiceInput: VoiceInput;
  /** 听写模型；空字符串表示按接口地址用默认的 */
  asrModel: string;
}

export function voicePrefsOf(settings: Settings): VoicePrefs {
  const { voiceSpeak, voiceAutoStop, voiceContinuous, voiceInput, asrModel } = settings.assistant;
  // 厂商语音服务可能联网。本机模型只允许内置 Vosk 听写，也不把回答交给系统朗读。
  if (settings.ai.provider === "device") return { speak: false, autoStop: voiceAutoStop, continuous: false, voiceInput: "offline", asrModel: "" };
  return { speak: voiceSpeak, autoStop: voiceAutoStop, continuous: voiceContinuous, voiceInput, asrModel };
}

/**
 * 这次听写到底用哪一边。auto 时手机自带的优先（一般最准、带标点），其次模型接口，
 * 最后才是内置的离线识别。哪一边都不行时返回 null，语音对话就不能用。
 */
export function resolveVoiceInput(pref: VoiceInput, options: VoiceOptions): VoiceRoute | null {
  const { offline, system, live } = options;
  if (pref === "offline") return offline ? "offline" : null;
  if (pref === "system") return system ? "system" : null;
  if (pref === "model") return live ? "model" : null;
  if (system) return "system";
  if (live) return "model";
  return offline ? "offline" : null;
}

/** 选定的听写方式在这台手机上用不了时，跟用户怎么说 */
export function voiceUnavailableNote(pref: VoiceInput): string {
  if (pref === "offline") return "内置的离线识别在这台手机上用不了。到“设置 → 语音对话”看看它报了什么，或者换一种听写方式。";
  if (pref === "system") return "这台手机没有系统自带的语音识别（国行手机多半没有）。到“设置 → 语音对话”把听写方式换成“离线识别（内置）”。";
  if (pref === "model") return "听写方式选的是“模型接口”，可是还没在“AI 接入”里填 Key。填一个支持听写的，或者把听写方式换成“离线识别（内置）”。";
  return "这台手机现在用不了语音：没有系统自带的识别，内置的离线识别也没加载起来。可以打字，或者到“设置 → 语音对话”看看是哪种情况。";
}

/** 系统语音识别的错误码（android.speech.SpeechRecognizer）换成给用户看的话；quiet 表示不算出错，只是没听到人说话 */
export function recognizerFailure(code: number): { message: string; quiet: boolean } {
  switch (code) {
    case 6:
      return { message: "没听到你说话。点一下话筒再说一次，离麦克风近一点", quiet: true };
    case 7:
      return { message: "没听清，再说一遍", quiet: true };
    case 1:
    case 2:
      return { message: "手机自带的语音识别要联网，现在连不上它的服务。换个网络再试，或者到“设置 → 语音对话”换成“离线识别（内置）”。", quiet: false };
    case 3:
      return { message: "录音出了问题，再试一次。", quiet: false };
    case 4:
      return { message: "手机自带的语音识别服务这会儿出了错，稍等一下再试。", quiet: false };
    case 5:
      return { message: "手机自带的语音识别服务异常。可以到“设置 → 语音对话”换成“离线识别（内置）”。", quiet: false };
    case 8:
      return { message: "语音识别正忙（上一次可能还没结束），等一两秒再试。", quiet: false };
    case 9:
      return { message: "麦克风权限没给。到系统设置里允许“拾光”使用麦克风，或者重新点一次话筒按允许。", quiet: false };
    default:
      return { message: `语音识别没成功（代码 ${code}）。可以到“设置 → 语音对话”换一种听写方式。`, quiet: false };
  }
}

/** 一个汉字（或中文标点、全角字符） */
const CJK_CHAR = "[\\u3400-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]";
const CJK_GAP = new RegExp(`(${CJK_CHAR}) +(?=${CJK_CHAR})`, "g");

/**
 * 内置的离线识别给出的是一串一串的词：词和词之间有空格，没有标点；说了一段、停一下算一段。
 * 这里把汉字之间的空格去掉（英文单词之间的留着），段和段之间补上逗号，后面的解析才认得出来。
 */
export function shapeOfflineTranscript(segments: readonly string[]): string {
  return segments
    .map((piece) => piece.replace(/\s+/g, " ").trim().replace(CJK_GAP, "$1"))
    .filter(Boolean)
    .join("，");
}

export function transcriptionUrl(baseUrl: string): string {
  return `${baseUrl.trim().replace(/\/+$/, "")}/audio/transcriptions`;
}

/** 是不是智谱的接口：它的听写要带 stream=false，模型名也和别处不一样 */
export function isZhipu(baseUrl: string): boolean {
  try {
    return /(^|\.)bigmodel\.cn$/i.test(new URL(baseUrl.trim()).hostname);
  } catch {
    return false;
  }
}

/** 这个接口地址上默认的听写模型，能试的排在前面 */
export function defaultAsrModels(baseUrl: string): string[] {
  return isZhipu(baseUrl) ? [ZHIPU_ASR_MODEL, ZHIPU_ASR_FALLBACK] : [OPENAI_ASR_MODEL];
}

export interface TranscriptionOutcome {
  text?: string;
  /** 给用户看的说明 */
  error?: string;
  /** 换一个听写模型再试一次也许就行了 */
  retry?: boolean;
  /** 这个接口根本不做听写：换模型名也没用 */
  unsupported?: boolean;
}

/** 接口说自己不认识这个模型时的几种说法 */
const MODEL_MISSING = /模型不存在|模型.{0,8}不(?:存在|正确|合法|可用)|(?:invalid|unknown|not found|decommissioned|does not exist|not exist).{0,30}model|model.{0,60}(?:invalid|unknown|not found|decommissioned|does not exist|not exist|no longer)/i;

/** 从响应里找出听出来的那句话。各家接口的写法不一样：有的直接给 text，有的套在对话接口的形状里 */
function transcriptOf(json: unknown): string {
  if (!json || typeof json !== "object") return "";
  const root = json as { text?: unknown; choices?: Array<{ message?: { content?: unknown }; delta?: { content?: unknown } }> };
  const candidates = [root.text, root.choices?.[0]?.message?.content, root.choices?.[0]?.delta?.content];
  for (const value of candidates) if (typeof value === "string" && value.trim()) return value.trim();
  return "";
}

/** 没能听写时，照着状态码说清楚是哪里的问题 */
function httpFailure(status: number, body: string, model: string): TranscriptionOutcome {
  let message = "";
  let code: unknown;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown; code?: unknown }; message?: unknown; code?: unknown } | null;
    const err = parsed?.error ?? parsed;
    if (typeof err?.message === "string") message = err.message;
    code = err?.code;
  } catch {
    // 不是 JSON：保留原文
  }
  const detail = (message || body).replace(/\s+/g, " ").trim().slice(0, 120);
  if (status === 404 || status === 405) {
    return { error: `你填的模型接口不支持语音听写（${status}）。可以到“设置 → 语音对话”换成“离线识别（内置）”。`, unsupported: true };
  }
  if (status === 401) return { error: "API Key 无效或已过期（401），没能听写。到“AI 接入”检查一下。" };
  if (status === 403) return { error: "这个 Key 没有调用听写模型的权限（403）。可以换一个 Key，或者到“设置 → 语音对话”里换一个听写模型。" };
  if (status === 429) return { error: String(code) === "1113" ? "账户余额不足（429），没能听写。" : "调用频率或额度超限（429），等一下再说。" };
  if (status === 400 || status === 422) {
    if (String(code) === "1211" || MODEL_MISSING.test(`${message} ${String(code ?? "")}`)) {
      return { error: `听写模型“${model}”不可用（${detail || status}）。到“设置 → 语音对话”里换一个听写模型。`, retry: true };
    }
    return { error: `听写被拒绝了（${status}）：${detail || "接口没有说明原因"}。一次最多说 28 秒，太长的话说得短一点再试。` };
  }
  return { error: `模型接口返回 ${status}：${detail || "没有说明原因"}` };
}

/** 读一遍听写接口的响应：听出来的是哪句话，或者为什么没听出来 */
export function readTranscription(status: number, body: string, model: string): TranscriptionOutcome {
  if (status < 200 || status >= 300) return httpFailure(status, body, model);
  let json: unknown = null;
  try {
    json = JSON.parse(body);
  } catch {
    // 不是 JSON 就当没听出来
  }
  const text = transcriptOf(json);
  return text ? { text } : { error: "没听清，再说一遍。" };
}

/**
 * 把原生层刚录的一段话交给模型接口听成文字。
 * 录音从头到尾留在原生层：这里只把接口地址、Key 和模型名交给 send，由应用去发。
 * 模型名不存在时按这个接口的默认名字再试一次，别让用户一上来就卡在模型名上。
 * 接口不支持听写（404、405）时抛出的错误 status 是 404：调用的人据此换成内置的离线识别。
 */
export async function transcribeSpeech(settings: Settings, send: SpeechSend): Promise<string> {
  if (resolveAiMode(settings.ai) !== "live") {
    throw new AppError("语音听写要用到你在“AI 接入”里填的模型接口。填上 API Key 之后才能用语音说。");
  }
  const base = normalizeAiEndpoint(settings.ai.baseUrl);
  const models = [...new Set([settings.assistant.asrModel.trim(), ...defaultAsrModels(base)].filter(Boolean))];
  const url = transcriptionUrl(base);
  const apiKey = settings.ai.apiKey.trim();
  const fields: Record<string, string> = isZhipu(base) ? { stream: "false" } : {};
  let last = "没能听写这段话。";
  let unsupported = false;
  for (const model of models) {
    let res: SpeechResponse;
    try {
      res = await send({ url, apiKey, model, fields });
    } catch (err) {
      throw new AppError(err instanceof Error && err.message ? err.message : "连接模型接口失败，没能听写。");
    }
    const outcome = readTranscription(res.status, res.text, model);
    if (outcome.text !== undefined) return outcome.text;
    last = outcome.error ?? last;
    unsupported = outcome.unsupported === true;
    if (!outcome.retry) break;
  }
  throw new AppError(last, unsupported ? UNSUPPORTED_STATUS : 400);
}

/** 模型接口不支持听写时，transcribeSpeech 抛出的错误带着这个 status */
export const UNSUPPORTED_STATUS = 404;

/** 是不是“这个模型接口不做听写”的错误 */
export function isUnsupportedTranscriber(err: unknown): boolean {
  return err instanceof AppError && err.status === UNSUPPORTED_STATUS;
}

const END_PUNCTUATION = /[。！？!?；;…]$/;
const PAUSE_PUNCTUATION = /[：:，,、]$/;

/** 助手的回答拿来读时，去掉排版符号；太长的只读前面一段，后面的留在屏幕上看 */
export function speechable(text: string): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, "\n（一段内容在屏幕上）\n")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^\s*[-*•·]\s+/gm, "")
    .replace(/^\s*\d+[.、)]\s+/gm, "")
    .replace(/[#>|]+/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const lines = flat
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  let spoken = "";
  for (const line of lines) {
    spoken += line;
    // 一行读完要停一下；原来就有句读的不用再加
    if (!END_PUNCTUATION.test(line) && !PAUSE_PUNCTUATION.test(line)) spoken += "。";
  }
  if (spoken.length > SPEAK_MAX_CHARS) spoken = `${spoken.slice(0, SPEAK_MAX_CHARS)}。后面的内容在屏幕上看`;
  return spoken;
}

// ───────────── 对话的推进 ─────────────

/** idle 没在用语音；listening 正在听；transcribing 正在转文字；thinking 助手在想；speaking 正在读回答 */
export type VoicePhase = "idle" | "listening" | "transcribing" | "thinking" | "speaking";

export interface VoiceState {
  phase: VoicePhase;
  /** 给用户看的一句话：正在做什么，或者为什么停下了 */
  note?: string;
}

/** 这一轮没听下去的原因。quiet 表示不是出错，只是没听到人说话 */
export class VoiceStop extends Error {
  constructor(
    message: string,
    readonly quiet: boolean = false,
  ) {
    super(message);
  }
}

export interface VoiceDeps {
  /** 听一句话并听成文字；onPhase 报告此刻是在听还是在转文字 */
  listen(onPhase: (phase: "listening" | "transcribing") => void): Promise<string>;
  /** 把这句话交给助手，返回助手的回答；没有文字回答时返回空字符串 */
  reply(text: string): Promise<string>;
  /** 把回答读出来，读完或者被打断才返回 */
  speak(text: string): Promise<void>;
  /** 停下正在读的回答 */
  hush(): Promise<void>;
  /** 放弃正在听的这一段，不发给助手 */
  drop(): Promise<void>;
  update(state: VoiceState): void;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 语音对话的圈：听一句 → 交给助手 → 把回答读出来 → （连续对话时）再听。
 * 只管先来后到；麦克风、听写、扬声器都交给 deps，所以在 Node 里也能用假的两三下跑完。
 */
export class VoiceLoop {
  /** 回答读完后自动接着听 */
  continuous = false;
  /** 用语音说的话，回答要不要读出来 */
  speakReplies = true;
  private epoch = 0;
  private state: VoiceState = { phase: "idle" };

  constructor(
    private readonly deps: VoiceDeps,
    /** 连续对话时，读完到再听之间停多久：免得把回答的尾音也录进去 */
    private readonly relistenDelayMs = 400,
  ) {}

  get phase(): VoicePhase {
    return this.state.phase;
  }

  private set(phase: VoicePhase, note?: string): void {
    this.state = { phase, note };
    this.deps.update(this.state);
  }

  /** 用户点了话筒。正在读的时候点，是打断它、接着说 */
  async begin(continuous = this.continuous): Promise<void> {
    if (this.phase === "listening" || this.phase === "transcribing" || this.phase === "thinking") return;
    if (this.phase === "speaking") {
      // 旧的那一轮到这里为止，别让它读完又接着听
      const ticket = ++this.epoch;
      await this.deps.hush();
      if (ticket !== this.epoch) return;
    }
    this.continuous = continuous;
    await this.turn();
  }

  /** 结束语音对话：不听了、不读了，正在想的那一句照常显示在屏幕上 */
  async end(): Promise<void> {
    const listening = this.phase === "listening" || this.phase === "transcribing";
    const speaking = this.phase === "speaking";
    this.continuous = false;
    this.epoch += 1;
    this.set("idle");
    if (listening) await this.deps.drop();
    if (speaking) await this.deps.hush();
  }

  private async turn(): Promise<void> {
    const epoch = this.epoch;
    for (;;) {
      this.set("listening");
      let text: string;
      try {
        text = await this.deps.listen((phase) => {
          if (epoch === this.epoch) this.set(phase);
        });
      } catch (err) {
        if (epoch !== this.epoch) return;
        // 没听到人说话、或者出了别的错：说一声就停下，不接着空转
        this.continuous = false;
        this.set("idle", err instanceof Error && err.message ? err.message : "没能听清，再说一遍。");
        return;
      }
      if (epoch !== this.epoch) return;

      this.set("thinking");
      const answer = await this.deps.reply(text);
      if (epoch !== this.epoch) return;

      if (this.speakReplies && answer) {
        this.set("speaking");
        await this.deps.speak(answer);
        if (epoch !== this.epoch) return;
      }
      if (!this.continuous) {
        this.set("idle");
        return;
      }
      await sleep(this.relistenDelayMs);
      if (epoch !== this.epoch) return;
      if (!this.continuous) {
        this.set("idle");
        return;
      }
    }
  }
}
