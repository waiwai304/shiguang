// 云端备份：把这台手机上的数据打包、加密后存到发行方的服务器，换手机时用备份密钥找回来。
//
// 备份密钥是一串随机字符，只存在这台手机的本地存储里；数据在手机上先加密再上传，服务器拿到的只是密文。
// 身份和凭证都从这串密钥派生，服务器那一边不需要账号。
//
// ───────────── 地址 ─────────────
//
// 默认指向发行方自己的服务（api.ianit.top）。要在别的环境下调试，在项目根目录建 `.env.local`
// （已在 .gitignore 里）填 `VITE_CLOUD_API_BASE=https://…/api/backup`，然后 npm run build。
// 清空时设置里只显示“还没开通”的占位，其它功能不受影响。
//
// 服务端要认下面几个 POST。除 upload.php 外都是 JSON 进、JSON 出；每个请求都带
// X-Backup-Id（由密钥派生的编号）和 Authorization: Bearer <凭证>（同样由密钥派生）：
//
//   POST {apiBase}/bind.php       {}
//        → { ok, vault: { created, backups, bytes, keep } }
//   POST {apiBase}/list.php       {}
//        → { ok, backups: [{ id, createdAt, size, name, device }] }
//   POST {apiBase}/upload.php     原始字节（一段密文），头里带 X-Backup-Upload、X-Backup-Part
//        → { ok, received }
//   POST {apiBase}/commit.php     { upload, parts, size, sha256, fingerprint, name, device }
//        → { ok, backup, skipped? }   内容和上一份相同时 skipped 为 true
//   POST {apiBase}/download.php   { id }
//        → 原始字节（密文），头里带 X-Backup-Sha256
//   POST {apiBase}/delete.php     { id } 或 { all: true }
//        → { ok }
//
// 拒绝时都是 { ok: false, message }，状态码 401（密钥不对）、413/507（放不下）、429（太频繁）、503（暂停使用）。
// 这里只有类型、常量和密钥的编解码；联网与读写本机记录在 core/cloud.ts，打包与加密在 core/archive.ts。
export const CLOUD_SERVICE = {
  /** 云端备份服务的地址 */
  apiBase: "https://api.ianit.top/api/backup",
};

/** 启动时由 web/src/main.tsx 把构建环境里的地址填进来；测试里也直接改 */
export function configureCloudService(next: Partial<typeof CLOUD_SERVICE>): void {
  Object.assign(CLOUD_SERVICE, next);
}

/** 存在本机的那条记录。这个键不进备份，也不进设置：换手机时靠密钥本身找回数据 */
export const CLOUD_KEY = "cloudBackup";

/** 密文按这个大小切段上传，每段一个请求。服务器那边对单个请求体的大小有限制，整份一次传不行 */
export const CLOUD_PART_BYTES = 2 * 1024 * 1024;

/** 打包之后超过这个大小就不再上传（压缩后的 zip，加密前） */
export const CLOUD_MAX_BYTES = 256 * 1024 * 1024;

/** 自动备份最快多久一次 */
export const CLOUD_AUTO_EVERY_MS = 24 * 3600 * 1000;

/** 自动备份失败后，隔多久再试 */
export const CLOUD_RETRY_MS = 30 * 60 * 1000;

export interface CloudRecord {
  /** 备份密钥原文。只在激活和请求时用，界面上默认只显示尾号 */
  key: string;
  /** 用户确认过已经把密钥另行保存（截图、抄下来之类） */
  confirmed: boolean;
  /** 服务端已经认过这个密钥 */
  bound: boolean;
  /** 每天自动备份一次 */
  auto: boolean;
  /** 连用户自己填的 AI Key 一起加密备份 */
  includeKey: boolean;
  /** 这台手机在备份列表里显示的名字（安卓 / iPhone / 网页） */
  device: string;
  /** 上一次成功备份的时间（ISO）；没备份过是空字符串 */
  lastAt: string;
  lastSize: number;
  /** 上一次备份的数据指纹：内容和它一样时不重复上传 */
  lastFingerprint: string;
  /** 上一次自动备份失败的原因（手动备份的失败直接弹出来，不记在这里） */
  lastError: string;
  /** 上一次尝试自动备份的时间，失败后隔一会儿再试 */
  lastTryAt: string;
  /** 上一次绑定时服务端说的保留份数；没绑过是 0 */
  keep: number;
}

/** 给界面看的备份状态：不带密钥 */
export interface CloudPublic {
  /** 服务配好了地址，可以使用 */
  serviceReady: boolean;
  /** 有可用的拾光套餐（云端备份是套餐专享；取回和删除不设门槛） */
  planReady: boolean;
  /** 这台手机上有一份密钥 */
  hasKey: boolean;
  /** 密钥的尾号，例如 “••••7K2M” */
  keyHint: string;
  confirmed: boolean;
  bound: boolean;
  auto: boolean;
  includeKey: boolean;
  lastAt: string;
  lastSize: number;
  lastError: string;
  /** 云端为这个密钥保留几份 */
  keep: number;
}

export const emptyCloud = (serviceReady: boolean, planReady = false): CloudPublic => ({
  serviceReady, planReady, hasKey: false, keyHint: "", confirmed: false, bound: false, auto: false, includeKey: false,
  lastAt: "", lastSize: 0, lastError: "", keep: 0,
});

/** 云端的一份备份 */
export interface CloudBackupEntry {
  id: string;
  /** 备份的时间（ISO） */
  createdAt: string;
  /** 密文的大小，字节 */
  size: number;
  /** 文件名，例如 shiguang-20261215-0830.sgbk */
  name: string;
  /** 从哪台设备上传的 */
  device: string;
}

/** 服务端那一边这个用户的情况 */
export interface CloudVault {
  /** 这次绑定是不是新建的（新建说明以前没有用过这个密钥） */
  created: boolean;
  backups: number;
  bytes: number;
  /** 云端最多保留几份 */
  keep: number;
}

/** 备份进行到哪一步了。上传时 done / total 是已传的字节数 */
export interface CloudProgress {
  stage: "pack" | "upload" | "commit";
  done: number;
  total: number;
}

/** 一次备份的结果 */
export type CloudBackupResult =
  | { skipped: true; reason: string }
  | { skipped: false; size: number; backup: CloudBackupEntry; at: string };

// ───────────── 备份密钥 ─────────────

// 32 个字符正好对应 5 个比特（每位一个字符）：去掉 0 和 1，再去掉和它们长得像的 I、L。O 留着，0 不用了。
// 10 个字节（80 比特）编成 16 个字符
const KEY_ALPHABET = "23456789ABCDEFGHJKMNOPQRSTUVWXYZ";
if (KEY_ALPHABET.length !== 32 || new Set(KEY_ALPHABET).size !== 32) throw new Error("备份密钥的字母表应该是 32 个不同的字符");
export const KEY_CHARS = 16;
export const KEY_BYTES = 10;

/** 随机字节 → 备份密钥（不带分隔符，大写） */
export function backupKeyFromBytes(bytes: Uint8Array): string {
  if (bytes.length !== KEY_BYTES) throw new Error("备份密钥的字节数不对");
  let value = 0n;
  for (const byte of bytes) value = (value << 8n) | BigInt(byte);
  let text = "";
  for (let i = KEY_CHARS - 1; i >= 0; i -= 1) {
    const index = Number(value & 31n);
    text = KEY_ALPHABET[index] + text;
    value >>= 5n;
  }
  return text;
}

/** 备份密钥 → 随机字节。格式不对时返回 null */
export function backupKeyToBytes(key: string): Uint8Array | null {
  if (key.length !== KEY_CHARS) return null;
  let value = 0n;
  for (const char of key) {
    const index = KEY_ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = (value << 5n) | BigInt(index);
  }
  const bytes = new Uint8Array(KEY_BYTES);
  for (let i = KEY_BYTES - 1; i >= 0; i -= 1) {
    bytes[i] = Number(value & 255n);
    value >>= 8n;
  }
  // 80 个比特刚好装满 10 个字节：多出来的高位说明这串字符不是我们的编码
  return value === 0n ? bytes : null;
}

/** 用户输入的密钥：不分大小写，忽略空格和横线；不对时返回空字符串 */
export function parseBackupKey(input: string): string {
  const text = input.toUpperCase().replace(/[\s-]/g, "");
  return backupKeyToBytes(text) ? text : "";
}

/** 备份密钥的显示写法：XXXX-XXXX-XXXX-XXXX */
export function formatBackupKey(key: string): string {
  return key.replace(/(.{4})(?=.)/g, "$1-");
}

/** 只给人看尾号 */
export function backupKeyHint(key: string): string {
  return key.length > 4 ? `••••${key.slice(-4)}` : "";
}
