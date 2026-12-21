// 套餐：按月订阅的云端模型接口。卡密和这台手机的密钥对绑定，不注册账号。
//
// 开通之后，应用里所有走云端的地方（对话、识图、每日建议、总结、听写）都改用套餐的服务端地址和凭证，
// 用户不用自己填 Key。套餐到期、被暂停、今天的次数用完、服务器明确拒绝时，自动退回本机规则，不会把人卡住。
//
// ───────────── 只有激活过的这台手机能用 ─────────────
//
// 光有凭证是不够的。每个带凭证的请求还要带设备号（X-Plan-Device）和这台手机的签名（X-Plan-Timestamp、
// X-Plan-Nonce、X-Plan-Signature）：私钥在系统密钥库里导不出来，激活时只把公钥交给服务器（core/plan/signer.ts）。
// 所以把凭证拷到别处没有用。签名的内容见 shared/plan.ts。
//
// 凭证分两种，都和其它字段一起存在本机 kv（键见 shared/plan.ts 的 PLAN_KEY），不进备份：
//   访问凭证（token）    调模型用，一小时后过期
//   刷新凭证（refresh）  只用来换新的访问凭证，在服务器上每用一次就作废
// 每次用之前 ensurePlan 看一眼：访问凭证快过期了就用刷新凭证换一对新的；刷新凭证要是作废了（401），
// 就用卡密在这台设备上重新激活。同一时间只换一次：几个模型请求同时发现要换新，也只发一次。
import { AppError } from "./errors";
import { newId, nowIso } from "./ids";
import { postJson, type ChatHeaderProvider } from "./ai/client";
import { normalizeAiEndpoint } from "./ai/endpoint";
import { planSigner } from "./plan/signer";
import { sha256Hex } from "./archive";
import type { Store } from "./store";
import type { Settings } from "../shared/schemas";
import { PLAN_SERVICE, PLAN_KEY, PLAN_CATALOG, emptyPlan } from "../shared/plan";
import type { PlanPublic, PlanRecord } from "../shared/plan";

const DEVICE_KEY = "planDevice";
const DAY = 86_400_000;
/** 访问凭证还剩不到这么多时就提前换新的 */
const REFRESH_MARGIN_MS = 20 * 60_000;
/** 换不到新凭证、又没有应答头可参考时，隔多久再看一次“今天的次数用完了没有” */
const EXHAUSTED_FALLBACK_MS = 5 * 60_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);

/** 北京时间是哪一天（例如 2026-12-16）。每日额度按它算 */
export function beijingDay(now: number = Date.now()): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

/** 地址配了没有（和运行环境无关） */
function planConfigured(): boolean {
  return /^https:\/\//.test(PLAN_SERVICE.apiBase) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(PLAN_SERVICE.apiBase);
}

/** 套餐要拿系统密钥库里的私钥签名，现在只有安卓应用能开通。默认放开（测试里用），网页版启动时关掉 */
let platformOk = true;

export function setPlanPlatform(ok: boolean): void {
  platformOk = ok;
}

/** 这套环境能不能用套餐：地址配了，并且是安卓应用。正式环境只认 https；本机调试允许 127.0.0.1 / localhost 的 http */
export function planServiceReady(): boolean {
  return platformOk && planConfigured();
}

/** 安卓应用里由系统给这台应用的设备编号（重装也不变）；网页和测试里没有这个钩子，用随机编号 */
let nativeDeviceId: (() => Promise<string>) | null = null;

/** 安卓应用启动时换上：读系统的设备编号，应用重装它也不变 */
export function setPlanDeviceId(get: (() => Promise<string>) | null): void {
  nativeDeviceId = get;
}

/** 这台手机的编号：安卓上用系统给这台应用的设备编号——重装应用它也不变，卡密不用解绑就能重新激活；
 *  其它环境第一次用时生成一个随机的，之后一直不变。卡密在服务端和它绑定 */
export async function deviceIdOf(store: Store): Promise<string> {
  const saved = text(await store.kv.get(DEVICE_KEY), 64);
  if (saved) return saved;
  let fromSystem = "";
  try {
    fromSystem = nativeDeviceId ? text(await nativeDeviceId(), 64) : "";
  } catch {
    fromSystem = "";
  }
  // 服务端只认字母数字下划线连字符，记录里这格最多 64 个字（带 android- 前缀）；不合式就用随机的
  const id = /^[A-Za-z0-9_-]{8,56}$/.test(fromSystem) ? `android-${fromSystem}` : newId("dev");
  await store.kv.set(DEVICE_KEY, id);
  return id;
}

/** 读本机存的那条开通记录。字段不齐的当作没有 */
export async function loadPlan(store: Store): Promise<PlanRecord | null> {
  const raw = await store.kv.get(PLAN_KEY);
  if (!isRecord(raw)) return null;
  const code = text(raw.code, 200);
  const token = text(raw.token, 4000);
  const expiresAt = text(raw.expiresAt, 40);
  if (!code || !token || !expiresAt || Number.isNaN(Date.parse(expiresAt))) return null;
  const now = Date.now();
  const day = beijingDay(now);
  // 用量按北京时间的日子算：换了日子就归零
  const sameDay = text(raw.usageDay, 10) === day;
  return {
    code,
    token,
    refresh: text(raw.refresh, 4000),
    tokenExpiresAt: text(raw.tokenExpiresAt, 40),
    deviceId: text(raw.deviceId, 64),
    planId: text(raw.planId, 40) || PLAN_CATALOG[0].id,
    baseUrl: text(raw.baseUrl, 300),
    textModel: text(raw.textModel, 80),
    visionModel: text(raw.visionModel, 80),
    activatedAt: text(raw.activatedAt, 40) || nowIso(),
    expiresAt,
    checkedAt: text(raw.checkedAt, 40),
    paused: raw.paused === true,
    usedToday: sameDay ? num(raw.usedToday) : 0,
    dailyLimit: num(raw.dailyLimit),
    usageDay: day,
    exhaustedUntil: sameDay ? text(raw.exhaustedUntil, 40) : "",
    clockSkew: typeof raw.clockSkew === "number" && Number.isFinite(raw.clockSkew) ? Math.round(raw.clockSkew) : 0,
    lastError: text(raw.lastError, 120),
  };
}

async function savePlan(store: Store, record: PlanRecord | null): Promise<PlanRecord | null> {
  if (record) await store.kv.set(PLAN_KEY, record);
  else await store.kv.delete(PLAN_KEY);
  return record;
}

/** 还剩几天：向上取整；已经到期是 0 */
export function daysLeft(expiresAt: string, now: number = Date.now()): number {
  const left = Date.parse(expiresAt) - now;
  return left > 0 ? Math.ceil(left / DAY) : 0;
}

/** 卡密还在有效期里、没被停用，服务器也没有明确拒绝过 */
export function planUsable(record: PlanRecord | null, now: number = Date.now()): record is PlanRecord {
  return Boolean(record && !record.paused && !record.lastError && daysLeft(record.expiresAt, now) > 0);
}

/** 今天的调用次数用完了（到 exhaustedUntil 为止） */
export function planExhausted(record: PlanRecord | null, now: number = Date.now()): boolean {
  return Boolean(record && record.exhaustedUntil && Date.parse(record.exhaustedUntil) > now);
}

/** 给界面看的套餐状态 */
export async function planPublic(store: Store, now = Date.now()): Promise<PlanPublic> {
  const ready = planServiceReady();
  const record = await loadPlan(store);
  if (!record) return emptyPlan(ready, !ready && planConfigured());
  const left = daysLeft(record.expiresAt, now);
  const offer = PLAN_CATALOG.find((item) => item.id === record.planId);
  return {
    serviceReady: ready,
    androidOnly: !ready && planConfigured(),
    active: planUsable(record, now),
    expired: left <= 0,
    paused: record.paused,
    exhausted: planExhausted(record, now),
    planId: record.planId,
    planName: offer?.name ?? record.planId,
    expiresAt: record.expiresAt,
    daysLeft: left,
    codeHint: record.code.length > 4 ? `••••${record.code.slice(-4)}` : "",
    usedToday: record.usedToday,
    dailyLimit: record.dailyLimit,
    lastError: record.lastError,
  };
}

/* ───────────── 和服务器说话 ───────────── */

/** 套餐服务的应答里带的错误：状态码、错误码，以及时钟偏差时服务器的时间 */
class PlanError extends AppError {
  readonly code: string;
  constructor(message: string, status: number, code = "") {
    super(message, status);
    this.name = "PlanError";
    this.code = code;
  }
}

/** 请求头：设备号 + 这台手机的签名。和服务器约定的一致（relay-site/app/relay.php 的 plan_verify_signature） */
export async function planAuthHeaders(url: string, payload: string, deviceId: string, clockSkew = 0): Promise<Record<string, string>> {
  const timestamp = String(Math.floor(Date.now() / 1000) + clockSkew);
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16))).map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const digest = await sha256Hex(new TextEncoder().encode(payload));
  const signature = await (await planSigner()).sign(`POST\n${new URL(url).pathname}\n${timestamp}\n${nonce}\n${digest}`);
  return { "X-Plan-Device": deviceId, "X-Plan-Timestamp": timestamp, "X-Plan-Nonce": nonce, "X-Plan-Signature": signature };
}

/** 调套餐服务要用的几样东西（一条开通记录就够） */
interface PlanSession {
  refresh: string;
  deviceId: string;
  clockSkew: number;
}

/**
 * 调套餐服务的一个入口。validate 带刷新凭证和签名；activate 带的是卡密和设备公钥，不用签名。
 * session.clockSkew 会在服务器说“时间差太多”时被修正（按服务器给的时间），然后重试一次。
 */
async function call(path: "activate" | "validate", session: PlanSession, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (!planServiceReady()) throw new AppError("套餐服务还没开通");
  // 入口是 .php 文件：服务器上不带斜杠的目录地址会被跳转，POST 跟不过去
  const url = `${PLAN_SERVICE.apiBase.replace(/\/+$/, "")}/${path}.php`;
  const payload = JSON.stringify(body);
  const send = async (): Promise<{ status: number; text: string }> => {
    const headers: Record<string, string> = {};
    if (path === "validate") {
      headers.Authorization = `Bearer ${session.refresh}`;
      Object.assign(headers, await planAuthHeaders(url, payload, session.deviceId, session.clockSkew));
    }
    return postJson(url, body, 20_000, headers);
  };
  const parse = (raw: string): Record<string, unknown> => {
    try {
      const json: unknown = JSON.parse(raw);
      return isRecord(json) ? json : {};
    } catch {
      return {};
    }
  };
  let res: { status: number; text: string };
  try {
    res = await send();
  } catch (err) {
    throw new PlanError(`连不上套餐服务：${err instanceof Error ? err.message : String(err)}`.slice(0, 120), 0, "network");
  }
  let obj = parse(res.text);
  if (res.status < 200 || res.status >= 300 || obj.ok === false) {
    if (obj.code === "clock" && typeof obj.serverTime === "number") {
      // 手机上的时间不准：记住和服务器的差，按服务器的时间再签一次
      session.clockSkew = Math.round(obj.serverTime - Date.now() / 1000);
      try {
        res = await send();
      } catch (err) {
        throw new PlanError(`连不上套餐服务：${err instanceof Error ? err.message : String(err)}`.slice(0, 120), 0, "network");
      }
      obj = parse(res.text);
    }
    if (res.status < 200 || res.status >= 300 || obj.ok === false) {
      throw new PlanError(text(obj.message ?? obj.error, 120) || `套餐服务拒绝了这次请求（${res.status}）`, res.status, text(obj.code, 40));
    }
  }
  return obj;
}

/** 把服务端的一次应答变成本机记录 */
function recordOf(previous: PlanRecord | null, code: string, deviceId: string, answer: Record<string, unknown>, clockSkew: number, now: number): PlanRecord {
  const token = text(answer.token, 4000);
  const refresh = text(answer.refresh, 4000);
  const expiresAt = text(answer.expiresAt, 40);
  if (!token || !refresh) throw new AppError("套餐服务没有给出凭证，请稍后再试");
  if (!expiresAt || Number.isNaN(Date.parse(expiresAt))) throw new AppError("套餐服务没有给出到期时间，请稍后再试");
  const rawBase = text(answer.baseUrl, 300) || previous?.baseUrl || "";
  let baseUrl = "";
  if (rawBase) {
    try {
      baseUrl = normalizeAiEndpoint(rawBase);
    } catch {
      throw new AppError("套餐服务给的模型接口地址不可用");
    }
  }
  return {
    code,
    token,
    refresh,
    tokenExpiresAt: text(answer.tokenExpiresAt, 40) || new Date(now + 3600_000).toISOString(),
    deviceId,
    planId: text(answer.planId, 40) || previous?.planId || PLAN_CATALOG[0].id,
    baseUrl,
    textModel: text(answer.textModel, 80) || previous?.textModel || "",
    visionModel: text(answer.visionModel, 80) || previous?.visionModel || "",
    activatedAt: previous?.activatedAt || nowIso(),
    expiresAt,
    checkedAt: nowIso(),
    paused: false,
    usedToday: num(answer.usedToday),
    dailyLimit: num(answer.dailyLimit),
    usageDay: beijingDay(now),
    exhaustedUntil: "",
    clockSkew,
    lastError: "",
  };
}

/** 用卡密激活这台设备：把设备号和这台手机的公钥一起交给服务器 */
export async function activatePlan(store: Store, code: string, now = Date.now()): Promise<PlanPublic> {
  const trimmed = code.trim();
  if (trimmed.length < 4) throw new AppError("请填完整卡密");
  if (trimmed.length > 200) throw new AppError("卡密太长了，请核对一下");
  const deviceId = await deviceIdOf(store);
  const publicKey = await (await planSigner()).publicKey();
  const answer = await call("activate", { refresh: "", deviceId, clockSkew: 0 }, { code: trimmed, deviceId, publicKey });
  await savePlan(store, recordOf(null, trimmed, deviceId, answer, 0, now));
  return planPublic(store, now);
}

/**
 * 换一对新的凭证。先用刷新凭证；它作废了（401）或者根本没有（旧记录），就用卡密在这台设备上重新激活。
 * 网络不通、服务器忙：把原来的记录交回去，能用到过期为止。
 * 服务器明确拒绝（卡密到期、停用、绑在别的设备上）：把原因记进 lastError，之后不再去调。
 */
async function renew(store: Store, record: PlanRecord, now: number): Promise<PlanRecord> {
  const base: PlanRecord = { ...record, deviceId: record.deviceId || (await deviceIdOf(store)) };
  if (base.refresh) {
    try {
      const answer = await call("validate", base, {});
      return (await savePlan(store, recordOf(base, base.code, base.deviceId, answer, base.clockSkew, now))) as PlanRecord;
    } catch (err) {
      if (!(err instanceof PlanError) || err.status === 0 || err.status >= 500) return base;
    }
  }
  try {
    const publicKey = await (await planSigner()).publicKey();
    const answer = await call("activate", base, { code: base.code, deviceId: base.deviceId, publicKey });
    return (await savePlan(store, recordOf(null, base.code, base.deviceId, answer, base.clockSkew, now))) as PlanRecord;
  } catch (err) {
    if (err instanceof PlanError && err.status >= 400 && err.status < 500) {
      return (await savePlan(store, { ...base, lastError: err.message.slice(0, 120) })) as PlanRecord;
    }
    return base;
  }
}

let renewing: Promise<PlanRecord | null> | null = null;

/**
 * 用套餐之前调一次：凭证还是好的就原样交回；快过期了就换一对新的。
 * 套餐不能用（到期、暂停、服务器拒绝过）或者今天的次数用完了，也原样交回，由 withPlan 决定不用它。
 */
export async function ensurePlan(store: Store, now = Date.now()): Promise<PlanRecord | null> {
  const record = await loadPlan(store);
  if (!record) return null;
  if (!planUsable(record, now) || planExhausted(record, now)) return record;
  const left = record.token ? Date.parse(record.tokenExpiresAt) - now : Number.NaN;
  if (Number.isFinite(left) && left > REFRESH_MARGIN_MS) return record;
  // 几个请求同时发现要换新：只发一次
  renewing ??= renew(store, record, now).finally(() => {
    renewing = null;
  });
  return renewing;
}

/** 重新问一次服务端：到期时间、每日上限以这次为准。卡密快到期、或者上次被拒绝过时，进设置页会顺手调一次 */
export async function refreshPlan(store: Store, now = Date.now()): Promise<PlanPublic> {
  const record = await loadPlan(store);
  if (!record || !planServiceReady()) return planPublic(store, now);
  if (daysLeft(record.expiresAt, now) > 1 && !record.lastError) return planPublic(store, now);
  await renew(store, record, now).catch(() => undefined);
  return planPublic(store, now);
}

/** 重新问一次服务端：到期时间可能续上了，凭证换成新的 */
export async function validatePlan(store: Store, current?: PlanRecord | null, now = Date.now()): Promise<PlanPublic> {
  const record = current ?? (await loadPlan(store));
  if (!record) throw new AppError("还没有激活套餐");
  await renew(store, record, now);
  return planPublic(store, now);
}

/** 用户先不用了 / 又用了 */
export async function setPlanPaused(store: Store, paused: boolean, now = Date.now()): Promise<PlanPublic> {
  const record = await loadPlan(store);
  if (!record) throw new AppError("还没有激活套餐");
  await savePlan(store, { ...record, paused });
  return planPublic(store, now);
}

/** 在这台手机上删掉套餐记录（卡密在服务端仍然有效，只是不再在这台手机上用） */
export async function removePlan(store: Store, now = Date.now()): Promise<PlanPublic> {
  await savePlan(store, null);
  return planPublic(store, now);
}

/**
 * 套餐在用时，把所有云端请求指向套餐的接口。
 * 用户自己填的 Key 和地址原样留着：套餐到期、暂停、今天的次数用完之后，回到原来的配置。
 * 只在“自动”方式下接管：用户明确选了只用本机规则或本机模型时，套餐不改这个选择。
 */
export function withPlan(settings: Settings, record: PlanRecord | null, now = Date.now()): Settings {
  if (!planUsable(record, now) || planExhausted(record, now) || settings.ai.provider !== "auto") return settings;
  const baseUrl = record.baseUrl || PLAN_SERVICE.modelBase || settings.ai.baseUrl;
  return {
    ...settings,
    ai: {
      ...settings.ai,
      provider: "auto",
      baseUrl,
      apiKey: record.token,
      textModel: record.textModel || settings.ai.textModel,
      visionModel: record.visionModel || settings.ai.visionModel,
    },
  };
}

/**
 * 给聊天请求补请求头（core/ai/client.ts 在每个请求发出之前问一次）：
 * 这个请求用的是套餐的访问凭证时，加上设备号和这台手机的签名；用的是用户自己的 Key 时什么都不加。
 */
export function planHeaderProvider(getStore: () => Promise<Store>): ChatHeaderProvider {
  return async (url, apiKey, payload) => {
    const store = await getStore();
    const record = await loadPlan(store);
    if (!record || !planUsable(record) || record.token !== apiKey || !record.deviceId) return null;
    return planAuthHeaders(url, payload, record.deviceId, record.clockSkew);
  };
}

/**
 * 给云端备份这类“套餐专享”的入口补上凭证头（X-Plan-Token + 设备号 + 签名）。
 * 没有可用的套餐时返回 null，调用方据此提示去开通。
 */
export async function planProofHeaders(store: Store, url: string, payload: string): Promise<Record<string, string> | null> {
  const record = await ensurePlan(store);
  if (!record || !planUsable(record)) return null;
  return { "X-Plan-Token": record.token, ...(await planAuthHeaders(url, payload, record.deviceId, record.clockSkew)) };
}

/** 套餐的接口说今天的次数用完了：到恢复之前不去调它 */
export async function notePlanLimited(store: Store, used: number, limit: number, retryAfter: number, now = Date.now()): Promise<void> {
  const record = await loadPlan(store);
  if (!record) return;
  const wait = retryAfter > 0 ? retryAfter * 1000 : EXHAUSTED_FALLBACK_MS;
  await savePlan(store, { ...record, usedToday: used, dailyLimit: limit, exhaustedUntil: new Date(now + wait).toISOString() });
}

/** 套餐的接口每回一次，记下今天用了多少（给设置页显示） */
export async function notePlanUsage(store: Store, used: number, limit: number, now = Date.now()): Promise<void> {
  const record = await loadPlan(store);
  if (!record || (record.usedToday === used && record.dailyLimit === limit)) return;
  await savePlan(store, { ...record, usedToday: used, dailyLimit: limit, usageDay: beijingDay(now) });
}

/** 服务器说手机时间和它差太多：记下这个差，之后签名里的时间戳按服务器的算 */
export async function notePlanClock(store: Store, serverTime: number, now = Date.now()): Promise<void> {
  const record = await loadPlan(store);
  if (!record) return;
  await savePlan(store, { ...record, clockSkew: Math.round(serverTime - now / 1000) });
}
