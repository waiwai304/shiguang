// 提醒调度：到点后同时做三件事——应用内横幅、浏览器系统通知、提示音。
// 网页只能在开着的时候提醒；装成 APK 后另有一套系统本地通知，关屏也能响。
import { CATEGORY_META, type EventItem } from "./shared";

export interface FiredReminder {
  id: string;
  title: string;
  body: string;
  category: EventItem["category"];
  /** 对应的行程 id；纯演示用的临时提醒没有 */
  eventId?: string;
}

type Listener = (r: FiredReminder) => void;
const listeners = new Set<Listener>();

export function onReminder(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 页面加载之前就到点的提醒不补发，否则一打开就弹一串 */
const bootTime = Date.now();
const fired = new Set<string>();
let events: EventItem[] = [];
let enabled = false;
let timer: number | null = null;

// 装成应用后，由原生层登记"系统通知"的安排方式；登记之后临时提醒交给系统，关屏也能响
type SystemScheduler = (at: Date, id: string, title: string, body: string) => Promise<void>;
let systemScheduler: SystemScheduler | null = null;

export function setSystemScheduler(fn: SystemScheduler | null): void {
  systemScheduler = fn;
}

/** 不对应行程的临时提醒，比如"1 分钟后提醒我" */
const oneOff: Array<{ at: number; reminder: FiredReminder }> = [];

async function showSystemNotification(r: FiredReminder) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    // tag 相同的通知互相覆盖，不会堆满通知栏
    const notification = new Notification(r.title, { body: r.body, tag: r.id });
    notification.onclick = () => {
      window.focus();
      notification.close();
    };
  } catch {
    // 个别浏览器不允许后台页面新建通知，应用内横幅仍然会出现
  }
}

function fire(r: FiredReminder): void {
  if (fired.has(r.id)) return;
  fired.add(r.id);
  listeners.forEach((fn) => fn(r));
  void showSystemNotification(r);
  playChime();
}

function tick(): void {
  const now = Date.now();
  if (enabled) {
    for (const e of events) {
      if (e.status !== "pending" || !e.remindAt) continue;
      const at = new Date(e.remindAt).getTime();
      if (Number.isNaN(at) || at < bootTime) continue;
      // 超过两分钟的就不算"刚刚到点"了，比如电脑睡醒之后
      if (at <= now && now - at < 120_000) {
        fire({
          id: `ev:${e.id}`,
          eventId: e.id,
          title: e.title,
          body: [`${e.start} 开始`, CATEGORY_META[e.category].label, e.note].filter(Boolean).join(" · "),
          category: e.category,
        });
      }
    }
  }
  for (let i = oneOff.length - 1; i >= 0; i -= 1) {
    if (oneOff[i].at <= now) fire(oneOff.splice(i, 1)[0].reminder);
  }
}

/** 把最新的行程列表交给调度器；开关由设置里的"提醒"决定 */
export function syncReminders(current: EventItem[], on: boolean): void {
  events = current;
  enabled = on;
  if (timer === null) timer = window.setInterval(tick, 5000);
}

/** 安排一次"一分钟后的提醒"，用来现场看提醒效果。systemNotification 表示到点时会不会弹系统通知 */
export async function demoReminder(title: string, body: string): Promise<{ at: Date; systemNotification: boolean }> {
  const at = new Date(Date.now() + 60_000);
  if (systemScheduler) {
    await systemScheduler(at, `oneoff:${at.getTime()}`, title, body);
    return { at, systemNotification: true };
  }
  const permission = await requestNotificationPermission();
  oneOff.push({ at: at.getTime(), reminder: { id: `oneoff:${at.getTime()}`, title, body, category: "other" } });
  return { at, systemNotification: permission === "granted" };
}

export type PermissionState = NotificationPermission | "unsupported";

// 装成应用后，通知权限由原生层查询和申请；网页里才是浏览器的 Notification
interface PermissionBridge {
  check: () => Promise<PermissionState>;
  request: () => Promise<PermissionState>;
}
let permissionBridge: PermissionBridge | null = null;

export function setPermissionBridge(bridge: PermissionBridge | null): void {
  permissionBridge = bridge;
}

export async function notificationPermission(): Promise<PermissionState> {
  if (permissionBridge) return permissionBridge.check();
  if (!("Notification" in window)) return "unsupported";
  return Notification.permission;
}

export async function requestNotificationPermission(): Promise<PermissionState> {
  if (permissionBridge) return permissionBridge.request();
  if (!("Notification" in window)) return "unsupported";
  const result = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  if (result === "granted") unlockAudio();
  return result;
}

// ───────────── 提示音：两个音的轻响，不依赖音频文件 ─────────────

let audio: AudioContext | null = null;

function unlockAudio(): void {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch {
    audio = null;
  }
}

function playChime(): void {
  const ctx = audio;
  if (!ctx) return;
  const start0 = ctx.currentTime;
  [659.25, 880].forEach((frequency, i) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const at = start0 + i * 0.18;
    osc.type = "sine";
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(0.16, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 0.65);
  });
}
