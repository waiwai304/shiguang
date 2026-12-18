// 套餐的设备签名。每个带凭证的请求都要用这台设备的私钥签名，服务器用激活时登记的公钥验，
// 所以把凭证拷到别处没有用。签什么、怎么验见 relay-site/app/relay.php 的 plan_verify_signature。
//
// 私钥放在哪里由运行环境决定：安卓应用里是系统密钥库（导不出来），由 web/src/native.ts 用 setPlanSigner 换上；
// 这里默认用 WebCrypto 在内存里生成一对，测试和浏览器里用。
export interface PlanSigner {
  /** 这台设备的公钥：base64 的 DER（SPKI 格式），P-256 */
  publicKey(): Promise<string>;
  /** 用私钥对一段文字签名，返回 base64 的 DER 签名 */
  sign(data: string): Promise<string>;
}

let current: PlanSigner | null = null;

/** 换一个签名用的实现（安卓应用启动时换成系统密钥库的那个） */
export function setPlanSigner(next: PlanSigner | null): void {
  current = next;
}

/** 现在用的签名实现；没有换过就用 WebCrypto 的 */
export async function planSigner(): Promise<PlanSigner> {
  current ??= await webSigner();
  return current;
}

const subtle = () => globalThis.crypto.subtle;

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

/** WebCrypto 给的签名是 r、s 各 32 字节并排；Java 和 PHP 认的是 DER 编码，转一下 */
export function rawToDer(raw: Uint8Array): Uint8Array {
  const half = raw.length / 2;
  const integer = (start: number): number[] => {
    const bytes = Array.from(raw.subarray(start, start + half));
    while (bytes.length > 1 && bytes[0] === 0) bytes.shift();
    return bytes[0] & 0x80 ? [0, ...bytes] : bytes;
  };
  const r = integer(0);
  const s = integer(half);
  return Uint8Array.from([0x30, r.length + s.length + 4, 0x02, r.length, ...r, 0x02, s.length, ...s]);
}

/** 反过来：DER 的签名（Java 给的）转回 r、s 并排，WebCrypto 的 verify 认这个 */
export function derToRaw(der: Uint8Array): Uint8Array {
  const out = new Uint8Array(64);
  let at = 2;
  for (let part = 0; part < 2; part += 1) {
    const length = der[at + 1];
    let value = Array.from(der.subarray(at + 2, at + 2 + length));
    at += 2 + length;
    while (value.length > 32 && value[0] === 0) value = value.slice(1);
    for (let index = 0; index < 32; index += 1) out[part * 32 + index] = value[value.length - 32 + index] ?? 0;
  }
  return out;
}

/** 用 WebCrypto 现生成一对 P-256 的密钥。私钥不可导出，只留在内存里 */
export async function webSigner(): Promise<PlanSigner> {
  const pair = await subtle().generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const publicKey = toBase64(new Uint8Array(await subtle().exportKey("spki", pair.publicKey)));
  const encoder = new TextEncoder();
  return {
    publicKey: async () => publicKey,
    sign: async (data) => toBase64(rawToDer(new Uint8Array(await subtle().sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, encoder.encode(data))))),
  };
}
