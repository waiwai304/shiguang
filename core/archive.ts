// 云端备份的打包与加密。
//
// 包：一份普通的 zip，里面是 data.json（和“导出备份”同一种格式，readBackup 直接认）和 manifest.json。
// 密文：明文按 1 MiB 一段用 AES-256-GCM 加密，再拼成一个文件（SGBK1）。分段是为了手机上不用把整份数据
// 一次性交给加密接口，也让每一段都带校验：少一段、换顺序、改一个字节都打不开。
//
//   偏移   长度   内容
//   0      5      "SGBK1"
//   5      1      版本（1）
//   6      16     盐：每份备份随机生成，加密密钥由“备份密钥 + 盐”派生
//   22     12     计数器基准：第 n 段的 nonce = 基准的前 8 个字节 + n
//   34     4      每段明文的大小（字节，大端）
//   38     8      明文总长度（大端）
//   46     …      每段：4 字节的密文长度 + 密文（末尾 16 字节是校验）
//
// 身份与凭证也从备份密钥派生（HKDF，用途字符串各不相同）：id 让服务器找到这份数据，auth 是每次请求带的凭证。
// 服务器上没有解密密钥，拿到服务器数据库的人也只能看到密文。
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { AppError } from "./errors";
import type { ExportBundle } from "../shared/api";
import { CLOUD_MAX_BYTES, backupKeyToBytes } from "../shared/cloud";

const MAGIC = [0x53, 0x47, 0x42, 0x4b, 0x31]; // "SGBK1"
const VERSION = 1;
const HEADER = 46;
const SALT_AT = 6;
const NONCE_AT = 22;
const CHUNK_AT = 34;
const LENGTH_AT = 38;
const TAG_BYTES = 16;
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const CHUNK_BYTES = 1024 * 1024;
const MIN_CHUNK = 64 * 1024;
const MAX_CHUNK = 16 * 1024 * 1024;
const MAX_PLAIN = CLOUD_MAX_BYTES;
const ARCHIVE_ENTRIES = ["data.json", "manifest.json"];

/** 压缩包里的说明文件：什么时候、从哪台设备备份的，各有多少条 */
export interface ArchiveManifest {
  format: "shiguang-cloud-backup";
  version: 1;
  app: string;
  createdAt: string;
  fingerprint: string;
  device: string;
  counts: Record<string, number>;
}

export interface PackedArchive {
  bytes: Uint8Array;
  /** 明文的指纹：内容和上一次一样时它是同一个值 */
  fingerprint: string;
}

const subtle = (): SubtleCrypto => crypto.subtle;

function writeU32(target: Uint8Array, at: number, value: number): void {
  target[at] = (value >>> 24) & 255;
  target[at + 1] = (value >>> 16) & 255;
  target[at + 2] = (value >>> 8) & 255;
  target[at + 3] = value & 255;
}

function readU32(source: Uint8Array, at: number): number {
  return ((source[at] << 24) >>> 0) + (source[at + 1] << 16) + (source[at + 2] << 8) + source[at + 3];
}

function writeU64(target: Uint8Array, at: number, value: number): void {
  let rest = value;
  for (let i = 7; i >= 0; i -= 1) {
    target[at + i] = rest % 256;
    rest = Math.floor(rest / 256);
  }
}

function readU64(source: Uint8Array, at: number): number {
  let value = 0;
  for (let i = 0; i < 8; i += 1) value = value * 256 + source[at + i];
  return value;
}

/** 取出一段并拷一份：加密接口只认以 ArrayBuffer 为底的视图 */
function take(source: Uint8Array, start: number, end: number): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(end - start);
  copy.set(source.subarray(start, end));
  return copy;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hkdf(seed: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>, purpose: string): Promise<Uint8Array<ArrayBuffer>> {
  const key = await subtle().importKey("raw", seed, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: strToU8(purpose) }, key, 256));
}

function seedOf(key: string): Uint8Array<ArrayBuffer> {
  const seed = backupKeyToBytes(key);
  if (!seed) throw new AppError("备份密钥的格式不对");
  // backupKeyToBytes 可能给出以别的内存为底的视图，拷一份再交给加密接口
  return take(seed, 0, seed.length);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await subtle().digest("SHA-256", take(bytes, 0, bytes.length)));
  let text = "";
  for (const byte of digest) text += byte.toString(16).padStart(2, "0");
  return text;
}

/** 备份密钥派生出的两样东西：id 让服务器找到这一份数据，auth 是每次请求带的凭证 */
export async function cloudIdentity(key: string): Promise<{ id: string; auth: string }> {
  const seed = seedOf(key);
  const zero = new Uint8Array(SALT_BYTES);
  const [id, auth] = await Promise.all([hkdf(seed, zero, "shiguang-cloud-id"), hkdf(seed, zero, "shiguang-cloud-auth")]);
  return { id: toBase64Url(id), auth: toBase64Url(auth) };
}

function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** 把一份备份压成 zip。指纹只看内容，不看导出时间 */
export async function packArchive(bundle: ExportBundle, device: string): Promise<PackedArchive> {
  const text = JSON.stringify(bundle);
  const stable: Record<string, unknown> = JSON.parse(text);
  delete stable.exportedAt;
  const manifest: ArchiveManifest = {
    format: "shiguang-cloud-backup",
    version: 1,
    app: bundle.appName,
    createdAt: bundle.exportedAt,
    fingerprint: await sha256Hex(strToU8(JSON.stringify(stable))),
    device,
    counts: {
      events: bundle.events.length,
      records: bundle.records.length,
      habits: bundle.habits.length,
      diary: bundle.diary.length,
      transactions: bundle.transactions.length,
      inbox: bundle.inbox.length,
      reviews: bundle.reviews.length,
      chat: bundle.chat.length,
      memories: bundle.memories.length,
    },
  };
  const bytes = zipSync({ "manifest.json": strToU8(JSON.stringify(manifest)), "data.json": strToU8(text) }, { level: 6 });
  return { bytes, fingerprint: manifest.fingerprint };
}

/** 解开 zip，取出里面那份和“导出备份”同格式的 JSON */
export function unpackArchive(zip: Uint8Array): { text: string; manifest: ArchiveManifest | null } {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(take(zip, 0, zip.length), { filter: (file) => ARCHIVE_ENTRIES.includes(file.name) && file.originalSize <= MAX_PLAIN });
  } catch {
    throw new AppError("这份备份打不开：压缩包不完整");
  }
  const data = files["data.json"];
  if (!data) throw new AppError("这份备份里没有数据");
  let manifest: ArchiveManifest | null = null;
  try {
    manifest = JSON.parse(strFromU8(files["manifest.json"])) as ArchiveManifest;
  } catch {
    manifest = null;
  }
  return { text: strFromU8(data), manifest };
}

async function dataKey(key: string, salt: Uint8Array<ArrayBuffer>, usage: KeyUsage): Promise<CryptoKey> {
  const material = await hkdf(seedOf(key), salt, "shiguang-cloud-data");
  return subtle().importKey("raw", material, "AES-GCM", false, [usage]);
}

function nonceFor(base: Uint8Array, index: number): Uint8Array<ArrayBuffer> {
  const nonce = new Uint8Array(NONCE_BYTES);
  nonce.set(base.subarray(0, 8));
  writeU32(nonce, 8, index);
  return nonce;
}

/** 每一段的附加校验数据：文件头 + 段号，换顺序或者改了头都会让校验失败 */
function aadFor(header: Uint8Array, index: number): Uint8Array<ArrayBuffer> {
  const aad = new Uint8Array(HEADER + 4);
  aad.set(header.subarray(0, HEADER));
  writeU32(aad, HEADER, index);
  return aad;
}

/** 明文 → 密文（SGBK1） */
export async function sealBytes(plain: Uint8Array, key: string): Promise<Uint8Array<ArrayBuffer>> {
  if (plain.length <= 0) throw new AppError("没有可以备份的内容");
  if (plain.length > MAX_PLAIN) throw new AppError("备份太大了，没办法上传");
  const header = new Uint8Array(HEADER);
  header.set(MAGIC);
  header[5] = VERSION;
  header.set(crypto.getRandomValues(new Uint8Array(SALT_BYTES)), SALT_AT);
  const base = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  header.set(base, NONCE_AT);
  writeU32(header, CHUNK_AT, CHUNK_BYTES);
  writeU64(header, LENGTH_AT, plain.length);
  const cryptoKey = await dataKey(key, take(header, SALT_AT, SALT_AT + SALT_BYTES), "encrypt");
  const count = Math.ceil(plain.length / CHUNK_BYTES);
  const parts: Uint8Array[] = [header];
  for (let index = 0; index < count; index += 1) {
    const chunk = take(plain, index * CHUNK_BYTES, Math.min((index + 1) * CHUNK_BYTES, plain.length));
    const sealed = new Uint8Array(await subtle().encrypt({ name: "AES-GCM", iv: nonceFor(base, index), additionalData: aadFor(header, index) }, cryptoKey, chunk));
    const framed = new Uint8Array(4 + sealed.length);
    writeU32(framed, 0, sealed.length);
    framed.set(sealed, 4);
    parts.push(framed);
  }
  return concat(parts);
}

/** 密文 → 明文。密钥不对、内容被改过、缺了后面的段，都报同一句话 */
export async function openBytes(sealed: Uint8Array, key: string): Promise<Uint8Array<ArrayBuffer>> {
  if (sealed.length < HEADER) throw new AppError("这不是拾光的云端备份");
  for (let i = 0; i < MAGIC.length; i += 1) {
    if (sealed[i] !== MAGIC[i]) throw new AppError("这不是拾光的云端备份");
  }
  if (sealed[5] !== VERSION) throw new AppError("这份备份来自更新的版本，请先升级拾光");
  const chunkSize = readU32(sealed, CHUNK_AT);
  const length = readU64(sealed, LENGTH_AT);
  if (chunkSize < MIN_CHUNK || chunkSize > MAX_CHUNK || length <= 0 || length > MAX_PLAIN) throw new AppError("这份备份的头信息不对");
  const header = take(sealed, 0, HEADER);
  const base = take(sealed, NONCE_AT, NONCE_AT + NONCE_BYTES);
  const cryptoKey = await dataKey(key, take(sealed, SALT_AT, SALT_AT + SALT_BYTES), "decrypt");
  const count = Math.ceil(length / chunkSize);
  const parts: Uint8Array[] = [];
  let at = HEADER;
  try {
    for (let index = 0; index < count; index += 1) {
      if (at + 4 > sealed.length) throw new AppError("incomplete");
      const size = readU32(sealed, at);
      at += 4;
      if (size < TAG_BYTES || size > chunkSize + TAG_BYTES || at + size > sealed.length) throw new AppError("incomplete");
      parts.push(new Uint8Array(await subtle().decrypt(
        { name: "AES-GCM", iv: nonceFor(base, index), additionalData: aadFor(header, index) },
        cryptoKey,
        take(sealed, at, at + size),
      )));
      at += size;
    }
  } catch {
    throw new AppError("备份密钥不对，或者这份备份被改动过");
  }
  const plain = concat(parts);
  // 长度对不上、或者后面还跟着别的东西，都当被动过
  if (plain.length !== length || at !== sealed.length) throw new AppError("备份密钥不对，或者这份备份被改动过");
  return plain;
}
