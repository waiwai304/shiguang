// 短随机 id：各条数据的主键。手机上的页面可能不是安全上下文，所以不用 crypto.randomUUID。
const HEX = "0123456789abcdef";

function randomHex(length: number): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += HEX[byte % 16];
  return out;
}

export function newId(prefix = ""): string {
  const id = randomHex(16);
  return prefix ? `${prefix}_${id}` : id;
}

/** 当前时刻的 ISO 字符串 */
export function nowIso(): string {
  return new Date().toISOString();
}
