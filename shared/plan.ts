// 套餐（按月订阅的云端模型）。卡密和设备绑定：换一台手机要另外开通。
// 这里只有展示用的类型、几处常量和默认地址，真正的读写与联网在 core/plan.ts。
//
// ───────────── 三处地址 ─────────────
//
// 默认指向发行方自己的服务（api.ianit.top）。要在别的环境下调试或换一套服务，在项目根目录建
// `.env.local`（已在 .gitignore 里）覆盖，然后 npm run build：
//
//   VITE_PLAN_API_BASE=https://…/api/plan
//   VITE_PLAN_BUY_URL=https://…/plan.html
//   VITE_PLAN_MODEL_BASE=https://…/api/llm
//
// 三项都清空时，设置里只显示“还没开通”的占位，AI 接入的其它部分照旧。
//
// 套餐服务要认下面两个 POST（都是 JSON，返回 JSON）：
//
//   POST {PLAN_API_BASE}/activate.php   { code, deviceId, publicKey }
//        → { ok: true, token, refresh, tokenExpiresAt, expiresAt, baseUrl?, textModel?, visionModel?,
//            planId?, dailyLimit?, usedToday? }
//        卡密不对、被别的设备用过、已过期时 → { ok: false, message } 或 4xx
//        publicKey 是这台设备密钥对的公钥（P-256，base64 的 DER）。服务器把它和卡密绑在一起
//
//   POST {PLAN_API_BASE}/validate.php   Authorization: Bearer <refresh>，外加设备号和签名头
//        → 同上：一对新的凭证（旧的 refresh 从此作废），到期时间以这次为准
//
// 入口都写成 .php 文件：站点用的 nginx 会把不带斜杠的目录地址（/api/plan/activate）跳转走，POST 跟不过去。
//
// validate.php 和模型接口的每一个请求都要带（见 relay-site/app/relay.php 的 plan_verify_signature）：
//   X-Plan-Device     设备号
//   X-Plan-Timestamp  秒级时间戳
//   X-Plan-Nonce      随机数，同一个不能用两次
//   X-Plan-Signature  用设备私钥对「POST\n路径\n时间戳\n随机数\n请求体的 SHA-256」的签名（ECDSA P-256，base64 的 DER）
//
// 模型接口：激活结果里的 baseUrl（没给就用 modelBase）是完整的对话接口地址时（以 .php 结尾）原样使用，
// 否则按 OpenAI 兼容的惯例在后面拼 /chat/completions（core/ai/client.ts 的 chatCompletionsUrl）。
// 调用时 Authorization 是访问凭证；应答头 X-Plan-Limit / X-Plan-Used / X-Plan-Remaining 是每日上限和今天已用。
//
// deviceId 是这台手机上随机生成、存在本机的编号，不进备份。卡密在服务端和它（还有设备的公钥）绑定：
// 同一个卡密换一台手机激活，服务端会拒绝。
export const PLAN_SERVICE = {
  /** 套餐服务地址：激活和校验都发到这里（后面拼 /activate.php、/validate.php） */
  apiBase: "https://api.ianit.top/api/plan",
  /** 用户买卡密的页面。打开时带上 ?device=<deviceId> */
  buyUrl: "https://api.ianit.top/plan.html",
  /** 套餐的模型接口地址，指向完整的对话接口。激活结果里给了 baseUrl 就用服务端给的，没给用这里 */
  modelBase: "https://api.ianit.top/api/llm/chat/completions.php",
};

/** 启动时由 web/src/main.tsx 把构建环境里的地址填进来；测试里也直接改这三项 */
export function configurePlanService(next: Partial<typeof PLAN_SERVICE>): void {
  Object.assign(PLAN_SERVICE, next);
}

/** 购买页地址，带上这台设备的编号和要买的套餐 */
export function planBuyLink(deviceId: string, planId = ""): string {
  if (!PLAN_SERVICE.buyUrl) return "";
  const sep = PLAN_SERVICE.buyUrl.includes("?") ? "&" : "?";
  const query = [`device=${encodeURIComponent(deviceId)}`];
  if (planId) query.push(`plan=${encodeURIComponent(planId)}`);
  return `${PLAN_SERVICE.buyUrl}${sep}${query.join("&")}`;
}

/** 一档套餐。真正的价格和到期时间由套餐服务决定，这里只是店面上摆的那张卡片 */
export interface PlanOffer {
  id: string;
  name: string;
  /** 多少钱，单位是分。9.9 元就是 990 */
  priceCents: number;
  /** 这一档大致能用多少天；实际到期时间以服务端返回的为准 */
  days: number;
  note: string;
}

/** 服务端没给套餐列表时，店里摆的这一档 */
export const PLAN_CATALOG: readonly PlanOffer[] = [
  { id: "monthly", name: "按月套餐", priceCents: 990, days: 30, note: "开通后直接用拾光配套的模型接口，不用自己填 Key" },
];

export const PLAN_KEY = "plan";

/** 存在本机的一条开通记录。这个键不进备份，也不进设置 */
export interface PlanRecord {
  /** 卡密原文。只在激活和校验时用，界面上只显示尾号 */
  code: string;
  /** 访问凭证：调模型接口时当作 Key 用，一小时后过期 */
  token: string;
  /** 刷新凭证：只能用来换新的访问凭证，在服务器上每用一次就作废 */
  refresh: string;
  /** 访问凭证什么时候过期（ISO）。快过期时应用自动换新的 */
  tokenExpiresAt: string;
  /** 激活时这台设备的编号。卡密和它绑在一起，每个请求都要带 */
  deviceId: string;
  planId: string;
  /** 服务端给的模型接口地址和模型名，开通后照着用；服务端没给就留空，用应用默认的 */
  baseUrl: string;
  textModel: string;
  visionModel: string;
  activatedAt: string;
  /** 到期时间（ISO）。本机按它判断还能不能用，不联网也能判断 */
  expiresAt: string;
  /** 上一次校验的时间 */
  checkedAt: string;
  /** 用户自己暂停了：套餐还在，但先不用它的接口 */
  paused: boolean;
  /** 今天（北京时间）已经调了多少次、每天最多多少次。0 表示不限 */
  usedToday: number;
  dailyLimit: number;
  /** usedToday 是哪一天的（北京时间），换了日子就归零 */
  usageDay: string;
  /** 今天的次数用完了：在这个时间（ISO）之前不去调套餐的接口，直接用本机规则或用户自己填的 */
  exhaustedUntil: string;
  /** 手机和服务器差了多少秒（服务器 − 手机）：签名里的时间戳按服务器的算 */
  clockSkew: number;
  /** 上次服务器明确拒绝的原因（卡密到期、停用、绑在别的设备上）。非空时不再去调，界面上显示出来 */
  lastError: string;
}

/** 给界面看的套餐状态：不带卡密和凭证 */
export interface PlanPublic {
  /** 套餐服务配好了地址，这台设备也能用（现在只有安卓应用能开通） */
  serviceReady: boolean;
  /** 地址配了，但这不是安卓应用：套餐只在安卓应用里提供 */
  androidOnly: boolean;
  /** 卡密在有效期里，也没有被停用（今天的次数用完了也算开通） */
  active: boolean;
  /** 开通过，但已经到期 */
  expired: boolean;
  /** 开通过，用户自己暂停了 */
  paused: boolean;
  /** 今天的调用次数用完了，到时间自动恢复 */
  exhausted: boolean;
  planId: string;
  planName: string;
  /** 到期时间（ISO）；没开通过是空字符串 */
  expiresAt: string;
  /** 还剩几天，向上取整；没开通或者已到期是 0 */
  daysLeft: number;
  /** 卡密的尾号，例如 “••••A1B2” */
  codeHint: string;
  /** 今天（北京时间）已调用多少次；没开通是 0 */
  usedToday: number;
  /** 每天最多调用多少次；0 表示不限 */
  dailyLimit: number;
  /** 上次服务器明确拒绝的原因；空字符串表示没有 */
  lastError: string;
}

export const emptyPlan = (serviceReady: boolean, androidOnly = false): PlanPublic => ({
  serviceReady, androidOnly, active: false, expired: false, paused: false, exhausted: false,
  planId: "", planName: "", expiresAt: "", daysLeft: 0, codeHint: "", usedToday: 0, dailyLimit: 0, lastError: "",
});

/** 9.9 元这种写法：整数不带小数，其余保留两位 */
export function yuan(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(/0$/, "");
}
