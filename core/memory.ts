// 助手的长期记忆：用户在对话里说到的偏好、习惯、目标、固定安排和个人情况。
// 对话记录只留最近几十轮，这些话却长期有效：记在这里，之后的回答、排程和每日推荐都用得上。
// 只存在本机；用户在“设置 → 助手记忆”里看得到、删得掉，也可以关掉“从对话里记”。
import { DATE_WORD_RE } from "../shared/dates";
import { MEMORY_KIND_LABELS, memorySchema } from "../shared/schemas";
import type { MemoryItem, MemoryKind } from "../shared/schemas";
import { newId, nowIso } from "./ids";
import type { Store } from "./store";

const KEY = "memories";
/** 最多记多少条。记满了先淘汰最久没再提到的 */
export const MEMORY_KEEP = 60;
/** 写进提示词时最多带几条 */
export const MEMORY_PROMPT = 12;

/** 比较两句话是不是同一件事：去掉空白和标点再比 */
export const normMemory = (text: string) => text.replace(/[\s，。,.；;！!？?、:：“”"‘’'（）()《》]/g, "").toLowerCase();
export const sameMemory = (a: string, b: string) => normMemory(a) === normMemory(b);

/** limit：最多要几条（最近提到过的优先） */
export async function loadMemories(store: Store, limit = Infinity): Promise<MemoryItem[]> {
  const raw = await store.kv.get(KEY);
  if (!Array.isArray(raw)) return [];
  // 认不出来的条目直接跳过；最近提到过的排在前面
  return raw
    .flatMap((item) => {
      const parsed = memorySchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

/** 记一件事。同一件事再说一遍只累加次数；说法和以前正相反的（以前不喜欢、现在喜欢），旧的那条让位 */
export async function addMemory(store: Store, input: { kind: MemoryKind; text: string; source?: MemoryItem["source"]; evidence?: string }): Promise<{ memory: MemoryItem; created: boolean }> {
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, 120);
  if (text.length < 2) throw new Error("这件事太短了，记不下来");
  const list = await loadMemories(store);
  const key = normMemory(text);
  const now = nowIso();
  const opposite = list.find((m) => {
    const k = normMemory(m.text);
    return k === `不${key}` || `不${k}` === key || k === `别${key}` || `别${k}` === key;
  });
  const same = list.find((m) => normMemory(m.text) === key);
  if (same) {
    // 说得越多越靠前；类别以最近说的为准
    const memory: MemoryItem = { ...same, kind: input.kind, seen: same.seen + 1, updatedAt: now, evidence: input.evidence ?? same.evidence };
    await store.kv.set(KEY, [memory, ...list.filter((m) => m !== same)]);
    return { memory, created: false };
  }
  const memory: MemoryItem = { id: newId("mem"), kind: input.kind, text, source: input.source ?? "chat", evidence: (input.evidence ?? "").slice(0, 160), seen: 1, createdAt: now, updatedAt: now };
  const next = [memory, ...list.filter((m) => m !== opposite)];
  // 满了先淘汰对话里记下的、最久没提到的那条；自己添加的尽量留着。刚记下的这条不动
  while (next.length > MEMORY_KEEP) {
    let victim = -1;
    for (let i = next.length - 1; i >= 1; i -= 1) {
      if (next[i].source === "chat") {
        victim = i;
        break;
      }
    }
    next.splice(victim >= 0 ? victim : next.length - 1, 1);
  }
  await store.kv.set(KEY, next);
  return { memory, created: true };
}

export async function forgetMemory(store: Store, id: string): Promise<void> {
  await store.kv.set(KEY, (await loadMemories(store)).filter((m) => m.id !== id));
}

export async function forgetAllMemories(store: Store): Promise<void> {
  await store.kv.set(KEY, null);
}

/** 记忆这一刻的样子。一次对话前后各看一眼，变了才通知界面重新读 */
export async function memoriesStamp(store: Store): Promise<string> {
  const raw = await store.kv.get(KEY);
  return Array.isArray(raw) ? raw.map((m) => `${m?.id}:${m?.updatedAt}`).join("|") : "";
}

/** 导入备份时合并记忆：按编号合并，改得晚的留下；replace 时整体换成备份里的。返回写进去几条 */
export async function mergeMemories(store: Store, incoming: MemoryItem[], replace: boolean): Promise<number> {
  const byId = new Map((replace ? [] : await loadMemories(store)).map((m) => [m.id, m] as const));
  let written = 0;
  for (const m of incoming) {
    const existing = byId.get(m.id);
    if (existing && m.updatedAt <= existing.updatedAt) continue;
    byId.set(m.id, m);
    written += 1;
  }
  await store.kv.set(KEY, [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
  return written;
}

/** 写进提示词或回答里的样子 */
export function describeMemories(list: MemoryItem[]): string {
  return list.map((m) => `- [${MEMORY_KIND_LABELS[m.kind]}] ${m.text}${m.seen > 1 ? `（说过 ${m.seen} 次）` : ""}`).join("\n");
}

// ───────────── 从一句话里认出值得长期记住的事 ─────────────

const ROUTINE_STRICT_RE = /每(?:个)?(?:周|月|年|学期|隔天|隔周|个工作日|个周末)|(?:周|星期)[一二三四五六日天]/;
const GOAL_RE =
  /(?:想|打算|准备|计划|希望|要|目标).{0,14}(?:考(?:研|证|公|编|上|过)|学完|读完|看完|学会|背完|写完|练成|减(?:到|掉|\d)|攒(?:到|够|\d)|完成|通过|拿下|达到|\d+(?:\.\d+)?\s*(?:公里|千米|[kK][mM]|页|章|本|次|分钟|小时|块|元|斤|公斤|[kK][gG]|套|遍))|^(?:目标|小目标)[:：]|(?:这|本)(?:个)?(?:月|周|星期|年|学期)(?:想|要|打算|的目标|目标)/;
const PREFERENCE_RE =
  /习惯|一般|通常|总是|喜欢|最爱|不爱|不喜欢|讨厌|偏好|更喜欢|更习惯|更倾向|更爱|倾向于|偏向|受不了|忌口|过敏|不习惯|不太喜欢|不太习惯|不太想|不愿|不能吃|不能喝|不能用|不吃|不喝|不坐|不用|不爱吃/;
const FACT_RE = /^我(?:是|在|住|从|姓|今年|已|本科|硕士|读|上班|上学|带|全职|自由)|^我的(?:生日|公司|学校|专业|职业|工作|岗位|家|孩子|爸妈)|我(?:在|是).{0,12}(?:上班|工作|上学|读书|考研|实习|带娃|休假|出差|毕业)/;

/** 问句、一次性的请求、让它当场去做的事，都不是长期有效的事 */
const NOT_MEMORY_RE = /提醒我|帮我|给我|安排|排一?下|排进|排满|规划|记一?笔|记账|加个|添加|新建|删掉|删除|改一下|改成|查|看看|怎么样|如何|多少|什么时候|哪个|哪些|什么|为什么|吗\s*[？?]?\s*$|呢|行不行|可不可以/;
/** 明显是在说长期的事的说法 */
const LONG_TERM_RE = /每天|天天|每周|每月|每年|每个|习惯|一般|通常|总是|喜欢|不爱|讨厌|偏好|忌口|过敏|目标|不吃|不喝|不能吃|不能喝/;

function kindOf(clause: string): MemoryKind | null {
  if (GOAL_RE.test(clause)) return "goal";
  if (ROUTINE_STRICT_RE.test(clause)) return "routine";
  if (PREFERENCE_RE.test(clause)) return "preference";
  if (/每天|天天/.test(clause)) return "routine";
  if (FACT_RE.test(clause)) return "fact";
  return null;
}

/** 去掉口头上的引导词和语气词，留下事情本身，主语不再是“我” */
function tidy(clause: string): string {
  return clause
    .trim()
    .replace(/^(?:我想让你|我希望你|我要你|我想|我希望|请|麻烦你|麻烦|以后请|以后都|以后|从今以后|今后|往后|记着|记住|记得)[:：\s]*/, "")
    .replace(/^我的/, "")
    .replace(/^我是/, "是")
    .replace(/^我(?=是|在|住|从|姓|已|本科|硕士|读|上班|上学|带|全职|自由)/, "")
    .replace(/^我/, "")
    .replace(/[，,。；;！!？?\s]+$/, "")
    .replace(/(?:好吗|行吗|可以吗|好不好|吧|哦|啦|呀|啊|哈)+[。！!？?]?\s*$/, "")
    .trim();
}

/**
 * 这句话里有没有值得长期记住的事。只认得很明确的说法：
 * “记住……”“我习惯……”“我不喜欢……”“我每周三……”“我这个月想……”“我在准备……”。
 * 认不准的宁可不当成记忆：记错一条，比漏掉一条更烦人。
 */
export function extractMemories(text: string): Array<{ kind: MemoryKind; text: string; evidence: string }> {
  const out: Array<{ kind: MemoryKind; text: string; evidence: string }> = [];
  const seen = new Set<string>();
  for (const raw of text.split(/[，,。；;！!？?\n]/)) {
    const clause = raw.trim();
    if (clause.length < 4 || clause.length > 90) continue;
    // “记住我不吃香菜”“帮我记住下周要体检”：明确让记的，后面那截就是要记的事
    const explicit = clause.match(/^(?:(?:帮我|请你?|麻烦你|我要你|我想让你)\s*)?(?:记住|记得|记一下|记着|记下)[:：\s]*/);
    const body = explicit ? clause.slice(explicit[0].length).trim() : clause;
    if (body.length < 3 || body.length > 80) continue;
    // 让它记的是一次性的安排（“记住下周三要体检”），那是日程，不是记忆。带着“每周”“习惯”这类长期说法的才留
    if (explicit && /明天|后天|大后天|下周|周[一二三四五六日天]|\d+\s*号|\d{1,2}\s*点/.test(body) && !LONG_TERM_RE.test(body)) continue;
    if (!explicit) {
      // 没说“记住”的，只认用户在说自己的事（以“我”开头）。“每天跑步”这种是在下指令，不是在介绍自己
      if (!/^我(?:的)?/.test(body) || NOT_MEMORY_RE.test(clause)) continue;
    }
    // 「我想明天跑步三十分钟」是一次安排，不能用来推断以后的运动目标。
    if (DATE_WORD_RE.test(body) && !/(?:每天|天天|每周|每月|每年|每个|从.+(?:起|开始)|习惯|一般|通常|总是)/.test(body)) continue;
    const kind = kindOf(body);
    if (!kind) continue;
    const cleaned = tidy(body);
    if (cleaned.length < 3) continue;
    const key = normMemory(cleaned);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, text: cleaned.slice(0, 120), evidence: clause.slice(0, 160) });
  }
  return out;
}

/** 把这句话里值得记的记下来，返回这次新记下的（以前记过的不算） */
export async function absorbMemories(store: Store, text: string): Promise<MemoryItem[]> {
  const added: MemoryItem[] = [];
  for (const found of extractMemories(text)) {
    const { memory, created } = await addMemory(store, { ...found, source: "chat" });
    if (created) added.push(memory);
  }
  return added;
}
