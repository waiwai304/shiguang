// 云端备份：把这台手机上的数据打包、加密、上传到发行方的服务器；换手机时用备份密钥取回。
//
// 记录存在本机 kv 里（键见 shared/cloud.ts 的 CLOUD_KEY），不进备份：卸载或清空数据之后，只能靠用户
// 另行保存的备份密钥找回。打包和加密在 core/archive.ts；协议写在 shared/cloud.ts 的开头。
//
// JSON 请求和套餐服务走同一条通道（core/ai/client.ts 的 postJson，装成应用时由原生层发出）；
// 密文的分段上传和下载是二进制，原生通道只传文字，所以交给页面自己的 fetch，服务端为它开了跨域。
import { AppError } from "./errors";
import { postJson } from "./ai/client";
import { loadPlan, planProofHeaders, planUsable } from "./plan";
import { exportAll, readBackup } from "./transfer";
import type { ParsedBackup } from "./transfer";
import { cloudIdentity, openBytes, packArchive, sealBytes, sha256Hex, unpackArchive } from "./archive";
import type { Store } from "./store";
import type { CloudBackupEntry, CloudBackupResult, CloudProgress, CloudPublic, CloudRecord, CloudVault } from "../shared/cloud";
import {
  CLOUD_AUTO_EVERY_MS,
  CLOUD_KEY,
  CLOUD_MAX_BYTES,
  CLOUD_PART_BYTES,
  CLOUD_RETRY_MS,
  CLOUD_SERVICE,
  backupKeyFromBytes,
  backupKeyHint,
  emptyCloud,
  parseBackupKey,
} from "../shared/cloud";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (v: unknown, max = 200): string => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** 云端备份服务配好了地址没有。正式环境只认 https；本机调试允许 127.0.0.1 / localhost 的 http */
export function cloudServiceReady(): boolean {
  return /^https:\/\//.test(CLOUD_SERVICE.apiBase) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(CLOUD_SERVICE.apiBase);
}

/** 读本机存的那条记录。密钥格式不对的当作没有 */
export async function loadCloud(store: Store): Promise<CloudRecord | null> {
  const raw = await store.kv.get(CLOUD_KEY);
  if (!isRecord(raw)) return null;
  const key = parseBackupKey(text(raw.key, 64));
  if (!key) return null;
  return {
    key,
    confirmed: raw.confirmed === true,
    bound: raw.bound === true,
    auto: raw.auto === true,
    includeKey: raw.includeKey === true,
    device: text(raw.device, 20),
    lastAt: text(raw.lastAt, 40),
    lastSize: Number(raw.lastSize) || 0,
    lastFingerprint: text(raw.lastFingerprint, 64),
    lastError: text(raw.lastError, 200),
    lastTryAt: text(raw.lastTryAt, 40),
    keep: Number(raw.keep) || 0,
  };
}

async function saveCloud(store: Store, record: CloudRecord | null): Promise<void> {
  if (record) await store.kv.set(CLOUD_KEY, record);
  else await store.kv.delete(CLOUD_KEY);
}

/** 给界面看的备份状态 */
export async function cloudPublic(store: Store): Promise<CloudPublic> {
  const record = await loadCloud(store);
  const planReady = planUsable(await loadPlan(store));
  if (!record) return emptyCloud(cloudServiceReady(), planReady);
  return {
    serviceReady: cloudServiceReady(),
    planReady,
    hasKey: true,
    keyHint: backupKeyHint(record.key),
    confirmed: record.confirmed,
    bound: record.bound,
    auto: record.auto,
    includeKey: record.includeKey,
    lastAt: record.lastAt,
    lastSize: record.lastSize,
    lastError: record.lastError,
    keep: record.keep,
  };
}

// ───────────── 和服务端说话 ─────────────

const base = () => CLOUD_SERVICE.apiBase.replace(/\/+$/, "");

async function authHeaders(store: Store): Promise<Record<string, string>> {
  const record = await loadCloud(store);
  if (!record) throw new AppError("还没有设置备份密钥");
  if (!cloudServiceReady()) throw new AppError("云端备份服务还没开通");
  const { id, auth } = await cloudIdentity(record.key);
  return { "X-Backup-Id": id, Authorization: `Bearer ${auth}` };
}

function describe(status: number, message: string): string {
  if (status === 401) return "备份密钥不对";
  if (status === 507) return message || "云端备份的空间不够了";
  return message || `云端备份服务拒绝了这次请求（${status}）`;
}

function offline(err: unknown): AppError {
  const reason = err instanceof Error ? err.message : String(err);
  return new AppError(`连不上云端备份服务：${err instanceof Error && err.name === "AbortError" ? "超时" : reason}`.slice(0, 140));
}

type JsonPath = "bind" | "list" | "commit" | "delete";

/** JSON 进、JSON 出的请求。服务端拒绝时把原因原样交给用户 */
async function call(store: Store, path: JsonPath, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const headers = await authHeaders(store);
  const url = `${base()}/${path}.php`;
  /* 绑定和提交要拾光套餐：套餐凭证放在 X-Plan-Token 和签名头里（不和备份自己的 Authorization 抢）。
   * 列表、取回、删除不查套餐——到期之后也能拿回自己的数据。 */
  if (path === "bind" || path === "commit") {
    const proof = await planProofHeaders(store, url, JSON.stringify(body));
    if (!proof) throw new AppError("云端备份需要拾光套餐：先在「AI 接入」里开通，再回来开启备份");
    Object.assign(headers, proof);
  }
  let res: { status: number; text: string };
  try {
    res = await postJson(url, body, 30_000, headers);
  } catch (err) {
    throw offline(err);
  }
  let json: unknown;
  try {
    json = JSON.parse(res.text);
  } catch {
    throw new AppError("云端备份服务返回的内容看不懂，请稍后再试");
  }
  const obj = isRecord(json) ? json : {};
  if (res.status < 200 || res.status >= 300 || obj.ok === false) throw new AppError(describe(res.status, text(obj.message, 120)));
  return obj;
}

/** 测试里替换页面的 fetch，模拟断网、超时这类情况 */
let cloudFetch: typeof fetch | null = null;
export function setCloudFetch(fn: typeof fetch | null): void {
  cloudFetch = fn;
}

/** 二进制的请求（一段密文、或者取回一份备份）：走页面自己的 fetch */
async function fetchBytes(
  store: Store,
  path: "upload" | "download",
  extra: Record<string, string>,
  body: BodyInit,
  timeoutMs: number,
): Promise<{ bytes: Uint8Array; sha256: string }> {
  const headers = { ...(await authHeaders(store)), ...extra };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const send = cloudFetch ?? fetch;
    const res = await send(`${base()}/${path}.php`, { method: "POST", headers, body, signal: controller.signal, redirect: "error" });
    if (!res.ok) {
      let message = "";
      try {
        const json: unknown = await res.json();
        if (isRecord(json)) message = text(json.message, 120);
      } catch {
        message = "";
      }
      throw new AppError(describe(res.status, message));
    }
    return { bytes: new Uint8Array(await res.arrayBuffer()), sha256: text(res.headers.get("x-backup-sha256"), 64) };
  } catch (err) {
    throw err instanceof AppError ? err : offline(err);
  } finally {
    clearTimeout(timer);
  }
}

function randomHex(bytes: number): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** 备份在列表里显示的文件名，例如 shiguang-20261215-0830.sgbk */
export function cloudFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `shiguang-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.sgbk`;
}

function entryOf(raw: unknown): CloudBackupEntry | null {
  if (!isRecord(raw) || (typeof raw.id !== "string" && typeof raw.id !== "number")) return null;
  return {
    id: String(raw.id),
    createdAt: text(raw.createdAt, 40),
    size: Number(raw.size) || 0,
    name: text(raw.name, 120),
    device: text(raw.device, 20),
  };
}

/** 传一段密文。网络断了重来一次；密钥不对、服务暂停这类重试也没用的直接报 */
async function sendPart(store: Store, upload: string, index: number, part: Uint8Array<ArrayBuffer>): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await fetchBytes(store, "upload", { "Content-Type": "application/octet-stream", "X-Backup-Upload": upload, "X-Backup-Part": String(index) }, part, 90_000);
      return;
    } catch (err) {
      const failure = err instanceof AppError ? err : offline(err);
      if (!failure.message.startsWith("连不上") || attempt === 1) throw failure;
    }
  }
}

// ───────────── 本机的密钥 ─────────────

/** 生成一把新的备份密钥。确认保存之前（confirmed 为假）不上传，也不绑定。已经有密钥时不覆盖 */
export async function createCloudKey(store: Store, device: string): Promise<string> {
  if (!cloudServiceReady()) throw new AppError("云端备份服务还没开通");
  if (await loadCloud(store)) throw new AppError("这台手机已经有一把备份密钥了");
  const key = backupKeyFromBytes(crypto.getRandomValues(new Uint8Array(10)));
  await saveCloud(store, {
    key, confirmed: false, bound: false, auto: false, includeKey: false, device: text(device, 20),
    lastAt: "", lastSize: 0, lastFingerprint: "", lastError: "", lastTryAt: "", keep: 0,
  });
  return key;
}

/** 换手机：输入以前保存的备份密钥，验证一下，云端有没有备份都算成功 */
export async function adoptCloudKey(store: Store, input: string, device: string): Promise<{ key: string; vault: CloudVault }> {
  const key = parseBackupKey(input);
  if (!key) throw new AppError("备份密钥应该是 16 位字母或数字，请核对一下");
  await saveCloud(store, {
    key, confirmed: true, bound: false, auto: false, includeKey: false, device: text(device, 20),
    lastAt: "", lastSize: 0, lastFingerprint: "", lastError: "", lastTryAt: "", keep: 0,
  });
  const { vault } = await bindCloud(store);
  return { key, vault };
}

/** 让服务端认一次本机的密钥：生成之后第一次用，或者上一次没连上 */
export async function bindCloud(store: Store): Promise<{ vault: CloudVault }> {
  const answer = await call(store, "bind", {});
  const raw = isRecord(answer.vault) ? answer.vault : {};
  const record = await loadCloud(store);
  if (!record) throw new AppError("还没有设置备份密钥");
  await saveCloud(store, { ...record, bound: true, confirmed: true, lastError: "", keep: Number(raw.keep) || record.keep });
  return {
    vault: {
      created: raw.created === true,
      backups: Number(raw.backups) || 0,
      bytes: Number(raw.bytes) || 0,
      keep: Number(raw.keep) || 0,
    },
  };
}

export async function setCloudOptions(store: Store, patch: { auto?: boolean; includeKey?: boolean }): Promise<CloudPublic> {
  const record = await loadCloud(store);
  if (!record) throw new AppError("还没有设置备份密钥");
  await saveCloud(store, { ...record, auto: patch.auto ?? record.auto, includeKey: patch.includeKey ?? record.includeKey });
  return cloudPublic(store);
}

/** 密钥原文。界面先问过用户再调用 */
export async function revealCloudKey(store: Store): Promise<string> {
  return (await loadCloud(store))?.key ?? "";
}

// ───────────── 备份 ─────────────

let running: Promise<CloudBackupResult> | null = null;

/** 现在备份一次。同一时间只能有一个在跑。now 只在测试里指定 */
export async function backupNow(store: Store, onProgress?: (progress: CloudProgress) => void, now = Date.now()): Promise<CloudBackupResult> {
  if (running) throw new AppError("已经在备份了，等它做完再试");
  running = runBackup(store, onProgress, now);
  try {
    return await running;
  } finally {
    running = null;
  }
}

async function runBackup(store: Store, onProgress: ((progress: CloudProgress) => void) | undefined, nowMs: number): Promise<CloudBackupResult> {
  const record = await loadCloud(store);
  if (!record) throw new AppError("还没有设置备份密钥");
  if (!record.bound) throw new AppError("先确认已经保存好备份密钥");
  if (!cloudServiceReady()) throw new AppError("云端备份服务还没开通");

  onProgress?.({ stage: "pack", done: 0, total: 0 });
  const archive = await packArchive(await exportAll(store, record.includeKey), record.device);
  if (archive.bytes.length > CLOUD_MAX_BYTES) throw new AppError("备份太大了（超过 256 MB），没办法上传");

  // 刚备过、内容又没变：不重复上传。隔了一天以上还是传一份，云端按时间留底
  const fresh = record.lastAt !== "" && Math.abs(nowMs - Date.parse(record.lastAt)) < CLOUD_AUTO_EVERY_MS;
  if (fresh && record.lastFingerprint === archive.fingerprint) {
    await saveCloud(store, { ...record, lastError: "" });
    return { skipped: true, reason: "内容和上一次备份时一样" };
  }

  const sealed = await sealBytes(archive.bytes, record.key);
  const sha256 = await sha256Hex(sealed);
  const parts = Math.max(1, Math.ceil(sealed.length / CLOUD_PART_BYTES));
  const upload = randomHex(8);
  for (let index = 0; index < parts; index += 1) {
    onProgress?.({ stage: "upload", done: Math.min(index * CLOUD_PART_BYTES, sealed.length), total: sealed.length });
    await sendPart(store, upload, index, sealed.subarray(index * CLOUD_PART_BYTES, Math.min((index + 1) * CLOUD_PART_BYTES, sealed.length)));
  }
  onProgress?.({ stage: "commit", done: sealed.length, total: sealed.length });
  const stamp = new Date(nowMs).toISOString();
  const answer = await call(store, "commit", {
    upload, parts, size: sealed.length, sha256, fingerprint: archive.fingerprint, name: cloudFileName(new Date(nowMs)), device: record.device,
  });

  // 上传的这段时间里设置可能改过（自动备份、带不带 Key），以现在的为准
  const current = (await loadCloud(store)) ?? record;
  const skipped = answer.skipped === true;
  await saveCloud(store, {
    ...current,
    lastAt: skipped && current.lastAt ? current.lastAt : stamp,
    lastSize: skipped && current.lastAt ? current.lastSize : sealed.length,
    lastFingerprint: archive.fingerprint,
    lastError: "",
  });
  if (skipped) return { skipped: true, reason: "云端已经有一份一样的" };
  return {
    skipped: false,
    size: sealed.length,
    backup: entryOf(answer.backup) ?? { id: "", createdAt: stamp, size: sealed.length, name: cloudFileName(new Date(nowMs)), device: record.device },
    at: stamp,
  };
}

/**
 * 到点了的自动备份：开着、绑定了、离上一次成功备份超过一天才做。
 * 失败不抛出，原因记在本机，界面上看得到；半小时内不再重试。
 */
export async function maybeAutoBackup(store: Store, now = Date.now()): Promise<boolean> {
  const record = await loadCloud(store);
  if (!record?.auto || !record.bound || !cloudServiceReady() || running) return false;
  if (record.lastAt && Math.abs(now - Date.parse(record.lastAt)) < CLOUD_AUTO_EVERY_MS) return false;
  if (record.lastTryAt && Math.abs(now - Date.parse(record.lastTryAt)) < CLOUD_RETRY_MS) return false;
  await saveCloud(store, { ...record, lastTryAt: new Date(now).toISOString() });
  try {
    await backupNow(store, undefined, now);
    return true;
  } catch (err) {
    const latest = await loadCloud(store);
    if (latest) await saveCloud(store, { ...latest, lastError: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

// ───────────── 取回、删除 ─────────────

/** 云端有哪些备份，新的在前 */
export async function listCloudBackups(store: Store): Promise<CloudBackupEntry[]> {
  const answer = await call(store, "list", {});
  const rows = Array.isArray(answer.backups) ? answer.backups : [];
  return rows.map(entryOf).filter((entry): entry is CloudBackupEntry => entry !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** 取回一份备份并解开，交给和“导入备份”一样的流程 */
export async function downloadCloudBackup(store: Store, id: string): Promise<ParsedBackup> {
  if (!/^\d{1,12}$/.test(id)) throw new AppError("备份编号不对");
  const { bytes, sha256 } = await fetchBytes(store, "download", { "Content-Type": "application/json" }, JSON.stringify({ id }), 180_000);
  const record = await loadCloud(store);
  if (!record) throw new AppError("还没有设置备份密钥");
  if (sha256 && sha256 !== (await sha256Hex(bytes))) throw new AppError("下载的备份不完整，请换个网络再试");
  const { text: data } = unpackArchive(await openBytes(bytes, record.key));
  return readBackup(data);
}

/** 删掉云端的一份（或者全部）。本机的密钥留着 */
export async function deleteCloudBackup(store: Store, target: string | "all"): Promise<void> {
  if (target !== "all" && !/^\d{1,12}$/.test(target)) throw new AppError("备份编号不对");
  await call(store, "delete", target === "all" ? { all: true } : { id: target });
}

/** 在这台手机上忘掉备份密钥。deleteRemote 为真时连云端的备份一起删；云端删不掉时本机的也留着 */
export async function forgetCloud(store: Store, deleteRemote: boolean): Promise<void> {
  const record = await loadCloud(store);
  if (!record) return;
  if (deleteRemote && record.bound) await call(store, "delete", { all: true });
  await saveCloud(store, null);
}
