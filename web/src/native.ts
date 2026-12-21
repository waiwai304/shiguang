// 装成手机应用后才有的几件事。在浏览器里运行时，除了给出"这不是应用"的判断，这里什么都不做。
//   · 模型请求改走原生网络通道：应用里的页面直接请求模型接口，会被浏览器的跨域检查拦住
//   · 提醒交给系统通知：关屏、切到后台也会准时响，重启手机后由系统恢复
//   · 备份用系统的分享面板导出
import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";
import { AiHttpError, setNativeHttp } from "../../core/ai/client";
import { setPlanDeviceId, setPlanPlatform } from "../../core/plan";
import { setPlanSigner } from "../../core/plan/signer";
import { listEvents } from "../../core/events";
import { briefLines } from "../../core/notices";
import { loadSettings } from "../../core/settings";
import type { SpeechRequest, SpeechResponse } from "../../core/voice";
import { openIdbStore } from "../../core/store.idb";
import { addDays, todayLocal } from "../../shared/dates";
import { categoryLabel } from "../../shared/schemas";
import { setBackupFileIO } from "./backup";
import { setPermissionBridge, setSystemScheduler, type PermissionState } from "./reminders";
import type { LocalNotificationSchema } from "@capacitor/local-notifications";

export const isNativeApp = Capacitor.isNativePlatform();
export const isIOS = Capacitor.getPlatform() === "ios";

// 套餐要拿系统密钥库里的私钥签名，所以只在安卓应用里提供：网页版和 iPhone 上不显示开通入口
setPlanPlatform(isNativeApp && !isIOS);

/** Capacitor 自带的系统栏插件：状态栏、导航栏的图标用深色还是浅色 */
interface SystemBarsPlugin {
  setStyle(options: { style: "LIGHT" | "DARK" | "DEFAULT" }): Promise<void>;
}

const SystemBars = registerPlugin<SystemBarsPlugin>("SystemBars");

/** 安卓系统设置入口和电池优化状态 */
interface SystemInfoPlugin {
  /** 打开系统里这个应用自己的通知设置页 */
  openAppNotificationSettings(): Promise<void>;
  /** 系统省电会不会拦下这个应用 */
  power(): Promise<{ ignoring: boolean }>;
  /** 打开系统的“电池优化”列表，让用户自己设置 */
  openBatterySettings(): Promise<{ opened: boolean }>;
  /** 状态栏和手势条的实际高度（CSS 像素）。页面是 edge-to-edge 的，env() 在一部分机型的 WebView 上是 0 */
  safeInsets(): Promise<{ top: number; bottom: number }>;
}

const SystemInfo = registerPlugin<SystemInfoPlugin>("SystemInfo");

/**
 * 套餐用的设备密钥对。私钥在安卓的系统密钥库里，导不出来：把应用的数据整个拷走也拿不到，
 * 所以服务端的套餐接口只认激活过的那台手机（见 core/plan/signer.ts、relay-site/app/relay.php）。
 */
interface PlanKeyPlugin {
  /** 生成（或取回已有的）一对 P-256 密钥，回公钥：base64 的 DER */
  publicKey(): Promise<{ publicKey: string }>;
  /** 对一段文字签名，回 base64 的 DER 签名 */
  sign(options: { data: string }): Promise<{ signature: string }>;
  /** 系统给这台应用的设备编号（ANDROID_ID）：应用重装它也不变，卡密不用解绑就能重新激活 */
  deviceId(): Promise<{ deviceId: string }>;
}

const PlanKey = registerPlugin<PlanKeyPlugin>("PlanKey");

/** 系统通知要用一个整数编号：由一条稳定的文字算出来，同一条行程每次拿到的都是同一个编号 */
function idFor(key: string): number {
  let hash = 5381;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 33 + key.charCodeAt(i)) | 0;
  return (hash & 0x7fffffff) || 1;
}

const hhmm = (value: string): [number, number] => [Number(value.slice(0, 2)), Number(value.slice(3, 5))];

let started: Promise<void> | null = null;
/** 应用启动时调用一次 */
export function setupNative(): Promise<void> {
  started ??= setup();
  return started;
}

async function setup(): Promise<void> {
  if (!isNativeApp) return;
  const [core, notificationsModule, appModule, filesystemModule, shareModule] = await Promise.all([
    import("@capacitor/core"),
    import("@capacitor/local-notifications"),
    import("@capacitor/app"),
    import("@capacitor/filesystem"),
    import("@capacitor/share"),
  ]);
  const { CapacitorHttp } = core;
  const { LocalNotifications } = notificationsModule;
  const { App: AppPlugin } = appModule;
  const { Filesystem, Directory, Encoding } = filesystemModule;
  const { Share } = shareModule;
  const store = await openIdbStore();

  // ───────────── 套餐的设备密钥 ─────────────

  // 私钥生成在系统密钥库里，签名交给它；页面这一侧拿不到私钥，也导不出去
  setPlanSigner({
    publicKey: async () => (await PlanKey.publicKey()).publicKey,
    sign: async (data) => (await PlanKey.sign({ data })).signature,
  });
  // 设备编号用系统给这台应用的（重装不变，卡密不用解绑就能重新激活）；读不到就退回应用自己生成的随机编号
  setPlanDeviceId(async () => {
    try {
      return (await PlanKey.deviceId()).deviceId;
    } catch {
      return "";
    }
  });

  // ───────────── 模型请求 ─────────────

  setNativeHttp(async (req) => {
    let status: number;
    let data: unknown;
    let headers: Record<string, string> | undefined;
    try {
      const res = await CapacitorHttp.request({
        url: req.url,
        method: "POST",
        headers: req.headers,
        data: req.body,
        connectTimeout: Math.min(req.timeoutMs, 30_000),
        readTimeout: req.timeoutMs,
        responseType: "text",
        disableRedirects: true,
      });
      status = res.status;
      data = res.data;
      headers = res.headers ? Object.fromEntries(Object.entries(res.headers).map(([name, value]) => [name, String(value)])) : undefined;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new AiHttpError(/timeout|timed out/i.test(message) ? "连接模型接口超时" : `连接模型接口失败：${message.slice(0, 80)}`);
    }
    if (!(status >= 100)) throw new AiHttpError("连接模型接口失败：手机现在似乎没有网络");
    // 接口返回 JSON 时会被自动解析，这里统一还原成文字交给上层处理
    return { status, text: typeof data === "string" ? data : JSON.stringify(data), headers };
  });

  // ───────────── 提醒 ─────────────

  await LocalNotifications.createChannel({
    id: "reminders",
    name: "日程提醒",
    description: "到点提醒你做安排好的事",
    importance: 5,
    lights: true,
    lightColor: "#c8553d",
    vibration: true,
  }).catch(() => undefined);

  const permission = await LocalNotifications.checkPermissions().catch(() => ({ display: "denied" as const }));
  if (permission.display === "prompt") await LocalNotifications.requestPermissions().catch(() => undefined);

  // 这里登记过的提醒编号：行程和早晚简报。“一分钟后提醒我”的临时提醒、从通知里认出事情时的那条提醒不归这里管，
  // 所以重排时不能用 cancelAll（会把它们一起取消），只取消这一次不再需要的那些
  const managed = new Set<number>();

  /** 把之后 90 天内还要做的行程和早晚简报登记到系统里。每次数据有变化都整体重排，数量不大 */
  const scheduleAll = async (): Promise<void> => {
    const settings = await loadSettings(store);
    const reminders: LocalNotificationSchema[] = [];
    if (settings.reminders.enabled) {
      const today = todayLocal();
      const now = Date.now();
      const upcoming = (await listEvents(store, today, addDays(today, 90))).filter((e) => e.status === "pending" && e.remindAt && new Date(e.remindAt).getTime() > now);
      reminders.push(
        ...upcoming.map((e) => {
          const when = e.date === today ? `今天 ${e.start}` : `${Number(e.date.slice(5, 7))} 月 ${Number(e.date.slice(8))} 日 ${e.start}`;
          return {
            id: idFor(e.id),
            title: e.title,
            body: [`${when} 开始`, categoryLabel(e.category), e.note].filter(Boolean).join(" · "),
            schedule: { at: new Date(e.remindAt!), allowWhileIdle: true },
          };
        }),
      );
      const r = settings.reminders;
      // 早晚简报说的是哪一天的事：那个点今天还没过就说今天，已经过了就说明天。
      // 简报由系统每天按时发，内容在重排的这时候按本机的记录写好；每次数据有变化、回到前台都会重排一遍
      const nowDate = new Date(now);
      const briefTarget = (time: string) => {
        const at = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate(), ...hhmm(time), 0, 0);
        if (at.getTime() > now) return { date: today, at: at.getTime() };
        at.setDate(at.getDate() + 1);
        return { date: addDays(today, 1), at: at.getTime() };
      };
      if (r.morningBrief) {
        const [hour, minute] = hhmm(r.morningBriefTime);
        const target = briefTarget(r.morningBriefTime);
        const lines = await briefLines(store, target.date, target.at);
        reminders.push({ id: idFor("brief:morning"), title: "早上好", body: lines.morning, schedule: { on: { hour, minute }, allowWhileIdle: true } });
      }
      if (r.eveningReview) {
        const [hour, minute] = hhmm(r.eveningReviewTime);
        const target = briefTarget(r.eveningReviewTime);
        const lines = await briefLines(store, target.date, target.at);
        reminders.push({ id: idFor("brief:evening"), title: "该写今天的总结了", body: lines.evening, schedule: { on: { hour, minute }, allowWhileIdle: true } });
      }
    }
    const keep = new Set(reminders.map((n) => n.id));
    const stale = [...managed].filter((id) => !keep.has(id));
    if (stale.length) await LocalNotifications.cancel({ notifications: stale.map((id) => ({ id })) });
    // 编号相同的提醒会被新的那一条替换，所以全部重新登记一遍就够了
    if (reminders.length) await LocalNotifications.schedule({ notifications: reminders });
    managed.clear();
    for (const n of reminders) managed.add(n.id);
  };

  // "1 分钟后提醒我"这类临时提醒
  setSystemScheduler(async (at, id, title, body) => {
    await LocalNotifications.cancel({ notifications: [{ id: idFor(id) }] });
    await LocalNotifications.schedule({ notifications: [{ id: idFor(id), title, body, schedule: { at, allowWhileIdle: true } }] });
  });

  // 系统把“还没问过”叫 prompt，页面的说法是 default
  const toPermissionState = (display: string): PermissionState => (display === "granted" ? "granted" : display === "denied" ? "denied" : "default");

  setPermissionBridge({
    check: async () => {
      const res = await LocalNotifications.checkPermissions().catch(() => ({ display: "denied" as const }));
      return toPermissionState(res.display);
    },
    request: async () => toPermissionState((await LocalNotifications.requestPermissions().catch(() => ({ display: "denied" as const }))).display),
  });

  // ───────────── 备份导出 ─────────────

  setBackupFileIO({
    share: async (fileName, text) => {
      const { uri } = await Filesystem.writeFile({ path: `exports/${fileName}`, recursive: true, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
      try {
        await Share.share({ title: fileName, files: [uri], dialogTitle: "把备份存到哪里" });
      } catch (err) {
        // 用户在分享面板里点了取消时，插件抛出的说明里带着 cancel
        const message = err instanceof Error ? err.message : String((err as { message?: unknown } | null)?.message ?? err);
        throw new Error(/cancel/i.test(message) ? "已取消分享" : "分享失败");
      }
    },
  });

  // ───────────── 生命周期 ─────────────

  let timer: number | null = null;
  const onResumed = () => {
    void scheduleAll().catch((err) => console.error("重排系统提醒失败", err));
  };
  document.addEventListener("shiguang:data-changed", () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      onResumed();
    }, 500);
  });
  await AppPlugin.addListener("resume", onResumed).catch(() => undefined);
  // 注册了监听之后 Capacitor 不再自己处理返回键，交给页面决定：先关弹层，再退回上一级页面，最后才退出
  await AppPlugin.addListener("backButton", () => document.dispatchEvent(new CustomEvent("shiguang:back"))).catch(() => undefined);

  onResumed();
}

/** 跳到系统里这个应用自己的通知设置页（仅应用内；iOS 上没有这个原生接口，去系统设置里手动找） */
export async function openNotificationSettings(): Promise<void> {
  if (!isNativeApp || isIOS) return;
  await SystemInfo.openAppNotificationSettings().catch(() => undefined);
}

/** 系统省电会不会拦下这个应用；网页里恒为“不会” */
export async function notificationPower(): Promise<{ ignoring: boolean }> {
  if (!isNativeApp) return { ignoring: true };
  return SystemInfo.power().catch(() => ({ ignoring: true }));
}

/** 打开系统的“电池优化”列表，让用户自己把拾光设成“不限制”（仅应用内） */
export async function openBatterySettings(): Promise<{ opened: boolean }> {
  if (!isNativeApp) return { opened: false };
  return SystemInfo.openBatterySettings().catch(() => ({ opened: false }));
}

/**
 * 打开一个 https 网址（买卡密的页面）。
 * 网页版开新标签页。装成应用后把地址交给系统浏览器：Capacitor 对不属于应用自己的地址会用
 * 系统的 ACTION_VIEW 打开，页面本身留在原地，不会把应用内的界面换掉。
 */
export function openExternal(url: string): boolean {
  if (!/^https:\/\//.test(url)) return false;
  if (!isNativeApp) return Boolean(window.open(url, "_blank", "noopener,noreferrer"));
  window.location.href = url;
  return true;
}

/**
 * 页面换了主题：让安卓状态栏、导航栏的图标跟着换成深色或浅色（仅应用内）。
 * LIGHT 是深色图标配浅色背景，DARK 是浅色图标配深色背景，DEFAULT 跟随系统。
 */
export async function setSystemBarsStyle(style: "LIGHT" | "DARK" | "DEFAULT"): Promise<void> {
  if (!isNativeApp) return;
  await SystemBars.setStyle({ style }).catch(() => undefined);
}

/**
 * 把状态栏和手势条的真实高度交给页面：应用是 edge-to-edge 的（页面画到状态栏底下），
 * env(safe-area-inset-top) 在一部分机型的 WebView 上是 0，页面顶到状态栏里去了。
 * 问过原生侧之后写进根节点的变量（index.css 里 --safe-top 优先用它），转屏幕、折叠展开时再问一遍。
 */
export async function watchSafeInsets(): Promise<void> {
  if (!isNativeApp || isIOS) return;
  const apply = async () => {
    const insets = await SystemInfo.safeInsets().catch(() => null);
    if (!insets) return;
    const root = document.documentElement;
    root.style.setProperty("--safe-area-inset-top", `${insets.top}px`);
    root.style.setProperty("--safe-area-inset-bottom", `${insets.bottom}px`);
  };
  await apply();
  window.addEventListener("resize", () => void apply(), { passive: true });
}

/** 退到后台而不是退出（仅应用内） */
export async function minimizeApp(): Promise<void> {
  if (!isNativeApp) return;
  const { App: AppPlugin } = await import("@capacitor/app");
  await AppPlugin.minimizeApp();
}

// ───────────── 别的应用分享来的文字 ─────────────

interface ShareInPlugin {
  /** 这次打开应用时带着的那段分享文字；没有、或者已经取过一次时 text 是空字符串 */
  take(): Promise<{ text: string }>;
  addListener(eventName: "sharedText", listener: (data: { text: string }) => void): Promise<PluginListenerHandle>;
}

const ShareIn = registerPlugin<ShareInPlugin>("ShareIn");

/** 接收分享文字的原生代码只在安卓工程里；iOS 和网页上这两件事都不做 */
const canReceiveShare = isNativeApp && !isIOS;

/**
 * 应用开着的时候又分享了一次。要先等 ready（监听挂好了）才不会漏掉事件。
 * 只在安卓应用里有效，别处 ready 立刻就好，也不会有事件来
 */
export function onSharedText(handler: (text: string) => void): { ready: Promise<void>; remove: () => void } {
  const listen = canReceiveShare ? ShareIn.addListener("sharedText", (data) => handler(data.text)).catch(() => null) : Promise.resolve(null);
  return {
    ready: listen.then(() => undefined),
    remove: () => void listen.then((handle) => handle?.remove().catch(() => undefined)),
  };
}

/** 应用是带着分享的文字打开的：把它取出来。只取一次，之后启动意图就换回普通的了 */
export async function takeSharedText(): Promise<string | null> {
  if (!canReceiveShare) return null;
  return (await ShareIn.take().catch(() => null))?.text || null;
}

// ───────────── 语音对话（点话筒直接说，不靠输入法） ─────────────

/** 原生层的语音对话此刻的情况 */
export interface VoiceStatus {
  recording: boolean;
  speaking: boolean;
  /** ready 能读中文；loading 引擎还在启动；unavailable 手机没有语音引擎；noChinese 默认的引擎读不了中文 */
  tts: "ready" | "loading" | "unavailable" | "noChinese";
  /** 一次最多能说多久 */
  maxMs: number;
  /** 麦克风权限：系统那边的说法（granted / denied / prompt） */
  mic: string;
  /** 手机有没有自带的语音识别（不用 Key，厂商或谷歌的引擎，一般要联网） */
  recognizer: boolean;
  /** 安装包里有没有带离线识别模型（不用 Key、不联网） */
  offline: boolean;
  /** 离线识别引擎已经加载进内存了（第一次用要先加载，一两秒到十几秒） */
  offlineReady: boolean;
}

/**
 * 一段录音为什么停了。manual 页面叫停；autospeech 说完停顿了一下；maxduration 说到了上限；
 * nospeech 一直没听到人说话；cancelled 这一段不要了；error 录音出了岔子
 */
export interface RecordingStopped {
  seq: number;
  reason: "manual" | "autospeech" | "maxduration" | "nospeech" | "cancelled" | "error";
  durationMs: number;
  /** 用内置的离线识别时认出来的几段话（每说一段、停一下算一段；词之间有空格、没有标点） */
  segments?: string[];
  /** 用内置的离线识别时没听成的原因（引擎没加载起来之类） */
  error?: string;
}

/** 内置的离线识别边听边认出来的字，用来在状态栏上露个脸 */
export interface RecordingPartial {
  seq: number;
  segments: string[];
}
/** 一段回答读完了，或者被停下了 */
export interface SpeakingDone {
  id: string;
  status: "done" | "stopped" | "error";
}

interface VoicePlugin {
  status(): Promise<VoiceStatus>;
  /** 没有麦克风权限时系统会先问一次；用户同意后才开始录，所以这个 Promise 可能要等一等。offline 为真时用内置的离线引擎边录边认 */
  startRecording(options?: { autoStop?: boolean; offline?: boolean }): Promise<{ started: boolean; maxMs?: number; seq?: number; waitMs?: number }>;
  /** 录到此为止，这一段拿去听写 */
  stopRecording(): Promise<{ stopped: boolean }>;
  /** 这一段不要了 */
  cancelRecording(): Promise<void>;
  /** 把刚录的那一段从原生层直接发给模型接口；页面只拿回状态码和正文 */
  transcribe(options: SpeechRequest): Promise<SpeechResponse>;
  /** 刚录的那一段改用内置的离线识别来认；页面只拿回几段话 */
  transcribeOffline(): Promise<{ segments: string[] }>;
  /** 手里那段录音丢掉 */
  clearRecording(): Promise<void>;
  /** 提前把内置的离线识别引擎加载进内存（第一次要先把模型解出来）。加载不了时拒绝，code 是 UNAVAILABLE（包里没带模型）或 OFFLINE_FAILED */
  warmOffline(): Promise<{ ready: boolean; cold?: boolean }>;
  /** 用手机自带的语音识别听一句话（不用 Key）；说完它自己结束，文字从 systemResult 事件来 */
  startSystemListening(): Promise<{ started: boolean; seq?: number }>;
  /** 说完了，让识别把结果交出来 */
  stopSystemListening(): Promise<{ stopped: boolean }>;
  /** 这一句不要了 */
  cancelSystemListening(): Promise<void>;
  speak(options: { text: string }): Promise<{ id: string; started: boolean }>;
  stopSpeaking(): Promise<{ stopped: boolean }>;
  requestPermissions(): Promise<{ mic?: string }>;
  addListener(eventName: "recordingLevel", listener: (data: { level: number; speaking: boolean }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "recordingStopped", listener: (data: RecordingStopped) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "recordingPartial", listener: (data: RecordingPartial) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "recordingWaiting", listener: (data: { seq: number }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "systemPartial", listener: (data: { seq: number; text: string }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "systemResult", listener: (data: { seq: number; text: string }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "systemError", listener: (data: { seq: number; code: number }) => void): Promise<PluginListenerHandle>;
  addListener(eventName: "speakingDone", listener: (data: SpeakingDone) => void): Promise<PluginListenerHandle>;
}

const Voice = registerPlugin<VoicePlugin>("Voice");

/** 语音对话只在安卓应用里才有：录音和朗读的原生代码目前只写了安卓这一份 */
export const hasVoice = isNativeApp && !isIOS;

/** 语音对话此刻的情况（仅安卓应用内；别处为 null） */
export async function voiceStatus(): Promise<VoiceStatus | null> {
  if (!hasVoice) return null;
  return Voice.status().catch(() => null);
}

/** 请系统弹出“允许使用麦克风”。返回到底允没允许（仅安卓应用内） */
export async function allowMicrophone(): Promise<boolean> {
  if (!hasVoice) return false;
  const res = await Voice.requestPermissions().catch(() => null);
  return res?.mic === "granted";
}

/**
 * 开始听。autoStop 为真时，说完停顿一下自动结束；offline 为真时用内置的离线引擎边录边认，
 * 录音停了文字直接跟着 recordingStopped 事件来（不用再交给模型接口）。
 * 返回一次最多能说多久（毫秒）和这一段的编号；waitMs 是录音停了之后、离线引擎还没加载好时原生层最多再等多久。
 * 拒绝时的 code：PERMISSION 没给麦克风权限；BUSY 麦克风被占用；FAILED 打不开麦克风；UNAVAILABLE 包里没带离线模型
 */
export async function startVoiceRecording(autoStop: boolean, offline = false): Promise<{ maxMs: number; seq: number; waitMs: number }> {
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  const res = await Voice.startRecording({ autoStop, offline });
  return { maxMs: res.maxMs ?? 28_000, seq: res.seq ?? 0, waitMs: res.waitMs ?? 0 };
}

/** 提前把内置的离线识别引擎加载进内存。加载不了时抛出带说明的错误 */
export async function warmOfflineEngine(): Promise<void> {
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  await Voice.warmOffline();
}

/** 说到这里：让录音停下来，这一段拿去听写 */
export async function finishVoiceRecording(): Promise<void> {
  if (!hasVoice) return;
  await Voice.stopRecording().catch(() => undefined);
}

/** 正在听的这一段不要了 */
export async function dropVoiceRecording(): Promise<void> {
  if (!hasVoice) return;
  await Voice.cancelRecording().catch(() => undefined);
}

/** 把刚录的那一段交给原生层，由它直接发给模型接口 */
export function sendSpeech(request: SpeechRequest): Promise<SpeechResponse> {
  if (!hasVoice) return Promise.reject(new Error("只有装成安卓应用之后才能用语音对话"));
  return Voice.transcribe(request);
}

/** 刚录的那一段还在原生层手里：改用内置的离线识别把它认出来，返回几段话。认不了时抛出带说明的错误 */
export async function transcribeHeldRecording(): Promise<string[]> {
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  const res = await Voice.transcribeOffline();
  return res.segments ?? [];
}

/** 原生层手里那段录音丢掉（听写完了，或者不听了） */
export async function forgetRecording(): Promise<void> {
  if (!hasVoice) return;
  await Voice.clearRecording().catch(() => undefined);
}

/**
 * 用手机自带的语音引擎读一句话，返回这一段的编号；读完或被停下时原生会推 speakingDone。
 * 拒绝时的 code 说明为什么读不了：TTS_LOADING / TTS_UNAVAILABLE / TTS_NO_CHINESE
 */
export async function speakText(text: string): Promise<{ id: string; started: boolean }> {
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  const res = await Voice.speak({ text });
  return { id: res.id, started: res.started !== false };
}

/** 不读了 */
export async function stopSpeakingText(): Promise<void> {
  if (!hasVoice) return;
  await Voice.stopSpeaking().catch(() => undefined);
}

/** 订阅原生层推来的语音事件。ready 了结时监听已经挂好，开录音之前先等它，免得漏掉事件 */
function onVoiceEvent<V>(eventName: string, handler: (data: V) => void): { ready: Promise<void>; remove: () => void } {
  const listen = hasVoice ? (Voice.addListener as unknown as (name: string, listener: (data: V) => void) => Promise<PluginListenerHandle>)(eventName, handler).catch(() => null) : Promise.resolve(null);
  return {
    ready: listen.then(() => undefined),
    remove: () => void listen.then((handle) => handle?.remove().catch(() => undefined)),
  };
}

/** 录音时的音量（0 到 1）和此刻有没有人在说话 */
export function onRecordingLevel(handler: (data: { level: number; speaking: boolean }) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("recordingLevel", handler);
}

/** 一段录音停下来了（说完了、被叫停、一直没声音……） */
export function onRecordingStopped(handler: (data: RecordingStopped) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("recordingStopped", handler);
}

/** 内置的离线识别边听边认出来的字变了 */
export function onRecordingPartial(handler: (data: RecordingPartial) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("recordingPartial", handler);
}

/** 录音停了，内置的离线引擎还在加载：先把“正在听”换成“正在转文字” */
export function onRecordingWaiting(handler: (data: { seq: number }) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("recordingWaiting", handler);
}

/** 一段回答读完了，或者被停下了 */
export function onSpeakingDone(handler: (data: SpeakingDone) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("speakingDone", handler);
}

// ───────────── 手机自带的语音识别 ─────────────

/** 开始用手机自带的语音识别听一句话（不用 Key、不用模型接口） */
export async function startSystemListening(): Promise<{ seq: number }> {
  if (!hasVoice) throw new Error("只有装成安卓应用之后才能用语音对话");
  const res = await Voice.startSystemListening();
  return { seq: res.seq ?? 0 };
}

/** 说完了，让识别把结果交出来 */
export async function finishSystemListening(): Promise<void> {
  if (!hasVoice) return;
  await Voice.stopSystemListening().catch(() => undefined);
}

/** 这一句不要了 */
export async function cancelSystemListening(): Promise<void> {
  if (!hasVoice) return;
  await Voice.cancelSystemListening().catch(() => undefined);
}

/** 系统识别的中间结果：识别到一半的文字，用来在状态栏上露个脸 */
export function onSystemPartial(handler: (data: { seq: number; text: string }) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("systemPartial", handler);
}

/** 系统识别出了结果：一句话听完了 */
export function onSystemResult(handler: (data: { seq: number; text: string }) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("systemResult", handler);
}

/** 系统识别出了错；错误码是 android.speech.SpeechRecognizer 的那一套 */
export function onSystemError(handler: (data: { seq: number; code: number }) => void): { ready: Promise<void>; remove: () => void } {
  return onVoiceEvent("systemError", handler);
}
