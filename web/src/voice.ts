// 语音对话和原生层、界面之间的那一层：
//   · recordOnce 录一句话：开录音 → 等它停下来 → 交给模型接口听成文字，或者由内置的离线引擎边录边认
//   · hearWithSystem 用手机自带的语音识别听一句话
//   · sayOnce 用手机自带的语音引擎读一句话
//   · useVoiceTalk 挑好用哪一边听写，把“点话筒 → 听 → 想 → 读 → 再听”这一圈接到助手的会话上
// 录音、识别、上传、朗读都在原生层（安卓的 Voice 插件）；这里只管先后和出错时怎么说。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  VoiceLoop,
  VoiceStop,
  isUnsupportedTranscriber,
  recognizerFailure,
  resolveVoiceInput,
  shapeOfflineTranscript,
  voiceUnavailableNote,
  type VoiceInput,
  type VoicePrefs,
  type VoiceRoute,
  type VoiceState,
} from "../../core/voice";
import { api } from "./api";
import {
  cancelSystemListening,
  dropVoiceRecording,
  finishSystemListening,
  finishVoiceRecording,
  forgetRecording,
  hasVoice,
  onRecordingPartial,
  onRecordingStopped,
  onRecordingWaiting,
  onSpeakingDone,
  onSystemError,
  onSystemPartial,
  onSystemResult,
  sendSpeech,
  speakText,
  startSystemListening,
  startVoiceRecording,
  stopSpeakingText,
  transcribeHeldRecording,
  voiceStatus,
  warmOfflineEngine,
  type RecordingStopped,
  type VoiceStatus,
} from "./native";

const errorOf = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

/** 正在听的时候界面上的“正在听 / 正在转文字” */
type PhaseListener = (phase: "listening" | "transcribing") => void;

interface ListeningSession {
  signal: AbortSignal;
  partial: (text: string) => void;
}

/** 听一句话的几个选项 */
export interface ListenOptions {
  /** 说完停顿一下就自动结束 */
  autoStop: boolean;
  /** 用内置的离线识别（不用 Key、不联网）；否则录完了交给模型接口 */
  offline?: boolean;
  /** 模型接口不做听写时，改用内置的离线识别把这一段认出来，用户不用再说一遍 */
  allowFallback?: boolean;
  /** 改用离线识别认了一回：以后别再先找模型接口 */
  onFallback?: () => void;
}

/** 正在读的那一段：用户打断时先让它了结，不用等引擎的回调 */
let currentSpeech: (() => void) | null = null;

/** 不读了。接下来要听的时候也会先调它，免得把读的声音录进去 */
export async function hushSpeech(): Promise<void> {
  currentSpeech?.();
  currentSpeech = null;
  await stopSpeakingText();
}

/**
 * 用手机自带的语音引擎读一句话。读不出来时把原因交给 onUnavailable，
 * 对话照常继续（回答已经在屏幕上了），不会因为没声音卡住。
 */
export async function sayOnce(text: string, onUnavailable: (message: string) => void): Promise<void> {
  if (!hasVoice) return;
  let finish: () => void = () => undefined;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  currentSpeech = finish;
  let timer: number | null = null;
  let utterance = "";
  const listener = onSpeakingDone((data) => {
    if (utterance && data.id === utterance) finish();
  });
  try {
    await listener.ready;
    if (currentSpeech !== finish) return;
    let started: { id: string; started: boolean };
    try {
      started = await speakText(text);
    } catch (err) {
      onUnavailable(errorOf(err, "这台手机现在读不出声音，回答只显示文字"));
      return;
    }
    utterance = started.id;
    if (!started.started) return;
    // 个别系统不会把“读完了”回调回来：等够了时间也算读完，别让对话停在半路
    timer = window.setTimeout(finish, Math.min(120_000, text.length * 400 + 8000));
    await done;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
    if (currentSpeech === finish) currentSpeech = null;
    listener.remove();
  }
}

/** 没听到人说话的那一类结束：不算出错，说一声就停 */
const NO_SPEECH = "没听到你说话。靠近麦克风再试一次。";
const MISHEARD = "没听清。周围安静一点，离麦克风近一点再说一次";

/**
 * 录一句话并听成文字。offline 时由内置的离线引擎边录边认（认出来的字从 recordingPartial 事件里看），
 * 录音停了文字跟着就来；否则录完了交给模型接口。
 * 说完了、被叫停、一直没听到声音，都算这一段结束。
 * 没听成时抛出带说明的错误（没听到人说话的那一类是 VoiceStop，quiet 为 true）。
 */
async function recordOnce(options: ListenOptions, onPhase: PhaseListener, session?: ListeningSession): Promise<string> {
  const { autoStop, offline = false, allowFallback = false, onFallback } = options;
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  // 正在读的回答停下再听，免得录进去自己的声音
  await hushSpeech();
  let finish: (value: RecordingStopped) => void = () => undefined;
  const done = new Promise<RecordingStopped>((resolve) => {
    finish = resolve;
  });
  // 上一段的“停了”可能晚到：按编号认，只认这一次的
  let seq = -1;
  let armed = false;
  const mine = (data: { seq: number }) => armed && data.seq === seq;
  const cancel = () => finish({ seq, reason: "cancelled", durationMs: 0 });
  session?.signal.addEventListener("abort", cancel);
  const partial = session && offline
    ? onRecordingPartial((data) => {
        if (mine(data)) session.partial(shapeOfflineTranscript(data.segments));
      })
    : null;
  const listener = onRecordingStopped((data) => {
    if (mine(data)) finish(data);
  });
  // 录音停了、离线引擎还在加载：界面先把“正在听”换成“正在转文字”
  const waiting = offline
    ? onRecordingWaiting((data) => {
        if (mine(data)) onPhase("transcribing");
      })
    : null;
  let timer: number | null = null;
  try {
    await Promise.all([listener.ready, waiting?.ready, partial?.ready]);
    session?.signal.throwIfAborted();
    const started = await startVoiceRecording(autoStop, offline);
    // 第一次申请麦克风权限时，用户可能已退出。
    if (session?.signal.aborted) {
      await dropVoiceRecording();
      throw new VoiceStop("已结束语音对话", true);
    }
    seq = started.seq;
    armed = true;
    onPhase("listening");
    // 原生层没把“停了”送回来（出了岔子）：到点了就把这一段丢掉，别一直等
    timer = window.setTimeout(() => {
      void dropVoiceRecording();
      finish({ seq, reason: "error", durationMs: 0 });
    }, started.maxMs + started.waitMs + 6000);
    const stopped = await done;
    session?.signal.throwIfAborted();
    if (timer !== null) window.clearTimeout(timer);
    if (stopped.reason === "cancelled") throw new VoiceStop("这一段没有听", true);
    if (stopped.error) throw new Error(stopped.error);
    if (stopped.reason === "nospeech") throw new VoiceStop(NO_SPEECH, true);
    if (stopped.reason === "error") throw new Error("录音没有正常结束，再试一次");
    if (stopped.durationMs < 500) throw new VoiceStop("时间太短，没录到什么。说完停一下再试", true);
    if (offline) {
      const text = shapeOfflineTranscript(stopped.segments ?? []);
      if (!text) throw new VoiceStop(MISHEARD, true);
      return text;
    }
    onPhase("transcribing");
    try {
      return await api.transcribeSpeech((request) => {
        session?.signal.throwIfAborted();
        return sendSpeech(request);
      });
    } catch (err) {
      session?.signal.throwIfAborted();
      if (!allowFallback || !isUnsupportedTranscriber(err)) throw err;
      // 模型接口不做听写：这一段录音还在原生层手里，让内置的离线引擎认，用户不用再说一遍
      const segments = await transcribeHeldRecording();
      onFallback?.();
      const text = shapeOfflineTranscript(segments);
      if (!text) throw new VoiceStop(MISHEARD, true);
      return text;
    }
  } finally {
    armed = false;
    if (timer !== null) window.clearTimeout(timer);
    listener.remove();
    waiting?.remove();
    partial?.remove();
    session?.signal.removeEventListener("abort", cancel);
    // 听写完了或者不听了：原生层手里那段录音丢掉
    void forgetRecording();
  }
}

/** 手机自带的识别给出结果了：text 是听出来的话；没听成时 message 是原因 */
interface SystemOutcome {
  text?: string;
  message?: string;
  quiet?: boolean;
}

/**
 * 用手机自带的语音识别听一句话：不用 Key，厂商或谷歌的引擎，一般要联网。
 * 说完它自己结束，把文字交回来。没听成时抛出带说明的错误。
 */
export async function hearWithSystem(onPhase: PhaseListener = () => undefined, session?: ListeningSession): Promise<string> {
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  await hushSpeech();
  let finish: (value: SystemOutcome) => void = () => undefined;
  const done = new Promise<SystemOutcome>((resolve) => {
    finish = resolve;
  });
  let seq = -1;
  let armed = false;
  const mine = (data: { seq: number }) => armed && data.seq === seq;
  const cancel = () => finish({ message: "已结束语音对话", quiet: true });
  session?.signal.addEventListener("abort", cancel);
  const partial = session && onSystemPartial((data) => {
    if (mine(data)) session.partial(data.text);
  });
  const results = onSystemResult((data) => {
    if (mine(data)) finish({ text: data.text });
  });
  const errors = onSystemError((data) => {
    if (!mine(data)) return;
    const failure = recognizerFailure(data.code);
    finish({ message: failure.message, quiet: failure.quiet });
  });
  let timer: number | null = null;
  try {
    await Promise.all([results.ready, errors.ready, partial?.ready]);
    session?.signal.throwIfAborted();
    const started = await startSystemListening();
    if (session?.signal.aborted) {
      await cancelSystemListening();
      throw new VoiceStop("已结束语音对话", true);
    }
    seq = started.seq;
    armed = true;
    onPhase("listening");
    // 识别服务没声音时会自己报“没听到”；它要是一声不吭，到点就不再等
    timer = window.setTimeout(() => {
      void cancelSystemListening();
      finish({ message: "手机自带的语音识别没有回应，再试一次" });
    }, 60_000);
    const outcome = await done;
    if (outcome.text !== undefined) {
      const text = outcome.text.trim();
      if (!text) throw new VoiceStop(NO_SPEECH, true);
      return text;
    }
    throw new VoiceStop(outcome.message ?? "语音识别没成功，再试一次。", outcome.quiet === true);
  } finally {
    armed = false;
    if (timer !== null) window.clearTimeout(timer);
    session?.signal.removeEventListener("abort", cancel);
    partial?.remove();
    results.remove();
    errors.remove();
  }
}

/** 听一句话并听成文字（设置页“试一下”用）：offline 时用内置的离线引擎，否则交给模型接口 */
export async function hearOnce(options: ListenOptions, onPhase: PhaseListener = () => undefined): Promise<string> {
  return recordOnce(options, onPhase);
}

export interface VoiceTalk {
  /** 能不能用：安卓应用里就有。听写有三条路，总有一条不用 Key */
  enabled: boolean;
  state: VoiceState;
  /** 原生层确认开始后才允许手动结束这一句 */
  capturing: boolean;
  /** 边听边认出来的字，等最终结果期间保留 */
  heard: string;
  /** 说完停一下就自动发送 */
  autoStop: boolean;
  /** 回答读完后自动接着听 */
  continuous: boolean;
  /** 读不出来的说明，比如手机里没有中文语音引擎 */
  notice: string | null;
  begin: () => void;
  /** 正在听：说到这里，拿去听写 */
  finish: () => void;
  /** 结束语音对话：不听了、不读了 */
  end: () => void;
  setContinuous: (next: boolean) => void;
}

/** 语音对话只在安卓应用里有 */
export const voiceEnabled = hasVoice;

/** 进页面时问一下原生层：有没有系统识别、有没有离线模型。问不到就当只有离线模型（安装包里一直带着） */
async function askMachine(): Promise<VoiceStatus> {
  const status = await voiceStatus();
  return status ?? { recording: false, speaking: false, tts: "loading", maxMs: 28_000, mic: "prompt", recognizer: false, offline: hasVoice, offlineReady: false };
}

/**
 * 语音对话的界面状态和动作。reply 把听到的话交给助手，回答的文字用来读出来；
 * live 为真（接了真实模型）时听写可以走模型接口；busy 为真（助手正在回答上一句）时不开始新的听。
 */
export function useVoiceTalk(options: { enabled: boolean; active: boolean; live: boolean; busy: () => boolean; reply: (text: string) => Promise<string> }): VoiceTalk {
  const { enabled } = options;
  const [state, setState] = useState<VoiceState>({ phase: "idle" });
  const [capturing, setCapturing] = useState(false);
  const attempt = useRef(0);
  const capture = useRef<AbortController | null>(null);
  // 麦克风权限弹窗的结果可能晚到，上一轮收尾后再打开下一轮。
  const pending = useRef<Promise<string> | null>(null);
  const [heard, setHeard] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [autoStop, setAutoStop] = useState(true);
  const [continuous, setContinuousState] = useState(false);
  const prefs = useRef<VoicePrefs | null>(null);
  /** 原生层那边的情况：手机有没有系统识别、安装包里有没有离线模型 */
  const machine = useRef<VoiceStatus | null>(null);
  /** 这次打开应用以来，模型接口已经说过“不支持听写”：后面直接用离线的，别每句都白试一次 */
  const modelUnsupported = useRef(false);
  /** 「说完了」和「结束对话」需要通知正在使用的录音或系统识别服务 */
  const routeInUse = useRef<VoiceRoute | null>(null);
  /** 这一次手动改过“连续对话”：读设置回来时别把它盖回去 */
  const continuousTouched = useRef(false);
  const live = useRef(options);
  live.current = options;
  const loopRef = useRef<VoiceLoop | null>(null);

  /** 这次的听写用哪一条路；哪边都不行就带着原因停下来 */
  const routeFor = useCallback((pref: VoiceInput): VoiceRoute => {
    const status = machine.current;
    const route = resolveVoiceInput(pref, {
      offline: status ? status.offline : hasVoice,
      system: status?.recognizer === true,
      live: live.current.live && !modelUnsupported.current,
    });
    if (route) return route;
    throw new VoiceStop(voiceUnavailableNote(pref));
  }, []);

  if (!loopRef.current) {
    loopRef.current = new VoiceLoop({
      listen: async (onPhase) => {
        const controller = new AbortController();
        capture.current = controller;
        const { signal } = controller;
        if (pending.current) await pending.current.catch(() => undefined);
        signal.throwIfAborted();
        // 助手还在回上一句就先等一会儿：连续对话时回答刚结束，页面的 busy 可能还没刷新过来
        for (let i = 0; i < 30 && live.current.busy(); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
        signal.throwIfAborted();
        if (live.current.busy()) throw new VoiceStop("助手还在回答上一句，等它说完再继续");
        // 每一句都重新问一下：手机上有没有系统识别，可能是刚变的
        machine.current = await askMachine();
        const p = await api.voiceSettings().catch(() => null);
        signal.throwIfAborted();
        if (!p) throw new VoiceStop("无法读取听写设置，请重新打开助手");
        prefs.current = p;
        const pref = p.voiceInput;
        const route = routeFor(pref);
        routeInUse.current = route;
        setAutoStop(route === "system" || p.autoStop);
        const session: ListeningSession = {
          signal,
          partial: (text) => {
            if (!signal.aborted) setHeard(text);
          },
        };
        const progress: PhaseListener = (phase) => {
          if (signal.aborted) return;
          setCapturing(phase === "listening");
          onPhase(phase);
        };
        const listening = route === "system"
          ? hearWithSystem(progress, session)
          : recordOnce(
              { autoStop: p.autoStop, offline: route === "offline", allowFallback: pref === "auto", onFallback: () => void (modelUnsupported.current = true) },
              progress,
              session,
            );
        pending.current = listening;
        try {
          return await listening;
        } finally {
          if (pending.current === listening) pending.current = null;
        }
      },
      reply: (text) => live.current.reply(text),
      speak: async (text) => {
        setNotice(null);
        const ticket = attempt.current;
        const speak = await api.voiceSettings().then((p) => p.speak).catch(() => false);
        if (speak && ticket === attempt.current) await sayOnce(text, setNotice);
      },
      hush: hushSpeech,
      drop: async () => {
        capture.current?.abort();
        if (routeInUse.current === "system") await cancelSystemListening();
        else if (routeInUse.current) await dropVoiceRecording();
      },
      // 轮次自己停下时（没听到、出错、点了结束）界面上的“连续对话”也跟着关掉，别让人以为还在听
      update: (next) => {
        setState(next);
        if (next.phase !== "listening") setCapturing(false);
        if (next.phase !== "listening" && next.phase !== "transcribing") setHeard("");
        if (loopRef.current && !loopRef.current.continuous) setContinuousState(false);
      },
    });
  }

  // 进了页面才知道那几项开关
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void api
      .voiceSettings()
      .then((p) => {
        if (!alive) return;
        prefs.current = p;
        setAutoStop(p.autoStop);
        setContinuousState(p.continuous);
      })
      .catch(() => undefined);
    // 要用离线识别的话，趁现在把引擎加载好：点话筒时就不用等（第一次要先把模型解出来，慢一些）
    void (async () => {
      const status = await askMachine();
      if (!alive) return;
      machine.current = status;
      const p = prefs.current ?? (await api.voiceSettings().catch(() => null));
      if (!alive || !p) return;
      const route = resolveVoiceInput(p.voiceInput, { offline: status.offline, system: status.recognizer, live: live.current.live });
      if (route === "offline") void warmOfflineEngine().catch(() => undefined);
    })();
    return () => {
      alive = false;
      attempt.current += 1;
      void loopRef.current?.end();
    };
  }, [enabled]);

  const begin = useCallback(() => {
    const loop = loopRef.current;
    if (!loop || !enabled || !live.current.active) return;
    const ticket = ++attempt.current;
    setState({ phase: "listening" });
    setNotice(null);
    void (async () => {
      const p = await api.voiceSettings().catch(() => null);
      if (ticket !== attempt.current || !live.current.active) return;
      if (p) {
        prefs.current = p;
        loop.speakReplies = p.speak;
        // 这一次已经手动点过“连续对话”了：以他点的那一下为准
        if (!continuousTouched.current) {
          loop.continuous = p.continuous;
          setContinuousState(p.continuous);
        }
        setAutoStop(p.autoStop);
      }
      setHeard("");
      await loop.begin(loop.continuous);
    })();
  }, [enabled]);

  const finish = useCallback(() => {
    if (!capturing || loopRef.current?.phase !== "listening") return;
    setCapturing(false);
    setState({ phase: "transcribing" });
    void (routeInUse.current === "system" ? finishSystemListening() : finishVoiceRecording());
  }, [capturing]);

  const end = useCallback(() => {
    attempt.current += 1;
    continuousTouched.current = false;
    setNotice(null);
    void loopRef.current?.end();
    routeInUse.current = null;
  }, []);

  const setContinuous = useCallback((next: boolean) => {
    continuousTouched.current = true;
    setContinuousState(next);
    const base: VoicePrefs = prefs.current ?? { speak: true, autoStop: true, continuous: next, voiceInput: "auto", asrModel: "" };
    prefs.current = { ...base, continuous: next };
    if (loopRef.current) loopRef.current.continuous = next;
    // 记下来：下次打开还是这样；失败了也不影响这一次
    void api.updateSettings({ assistant: { voiceContinuous: next } }).catch(() => undefined);
  }, []);

  return {
    enabled,
    state,
    capturing,
    heard,
    autoStop,
    continuous,
    notice,
    begin,
    finish,
    end,
    setContinuous,
  };
}
