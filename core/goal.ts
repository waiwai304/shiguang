// 目标：说过的目标存在助手记忆里（类别是 goal）；拆出来的步骤是日程里备注写着“目标：…”的那些事。
// 不另外存一份：目标和步骤各自还是原来的记录，删掉任何一边，进展就照实变。
import { addDays, DATE_WORD_RE, fmtDateCN, fromMinutes, normalizeDateInput, normalizeTimeInput, parseDateKey, toDateKey, todayLocal, toMinutes, weekdayLabel } from "../shared/dates";
import type { ProposedAction, ReportGoal } from "../shared/api";
import { camelizeKeys, CATEGORIES } from "../shared/schemas";
import type { Category, MemoryItem, Settings } from "../shared/schemas";
import { toEvent } from "./events";
import { durationMinutes, toNumber } from "./ai/coerce";
import { readNumber } from "./agent/parse";
import { addMemory, loadMemories, normMemory, sameMemory } from "./memory";
import type { Store } from "./store";

/** 步骤的备注开头。靠它认出一条日程属于哪个目标 */
export const GOAL_NOTE_PREFIX = "目标：";

export const goalNote = (goal: string) => `${GOAL_NOTE_PREFIX}${goal}`;

/** 从一条日程的备注里读出它属于哪个目标；不属于任何目标时为 null */
export function goalOfNote(note: string): string | null {
  const line = note.split("\n").find((l) => l.startsWith(GOAL_NOTE_PREFIX));
  return line ? line.slice(GOAL_NOTE_PREFIX.length).trim() || null : null;
}

/** 同一个目标的两种说法：“减掉五公斤”和“三个月内减掉五公斤” */
function sameGoal(a: string, b: string): boolean {
  const x = normMemory(a);
  const y = normMemory(b);
  return x === y || (y.length >= 2 && x.includes(y)) || (x.length >= 2 && y.includes(x));
}

/** 每个目标走到了哪一步。记在记忆里、还没拆出步骤的目标也列出来（total 是 0） */
export async function goalProgress(store: Store, today: string): Promise<ReportGoal[]> {
  const [memories, rows] = await Promise.all([loadMemories(store), store.events.all()]);
  const events = rows.map(toEvent);
  const progress = (title: string): ReportGoal => {
    const steps = events.filter((e) => {
      const goal = goalOfNote(e.note);
      return goal !== null && sameMemory(goal, title);
    });
    const pending = steps.filter((e) => e.status === "pending").sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
    const next = pending[0];
    return {
      title,
      total: steps.length,
      done: steps.filter((e) => e.status === "done").length,
      next: next ? { date: next.date, title: next.title, overdue: next.date < today } : null,
    };
  };
  const goals = memories.filter((m) => m.kind === "goal").map((m) => progress(m.text));
  // 只写在日程备注里的目标（关掉了助手记忆，或者记忆删掉了）：步骤还在，进展照算
  const fromNotes = new Set(events.map((e) => goalOfNote(e.note)).filter((g): g is string => g !== null));
  for (const title of fromNotes) {
    if (!goals.some((g) => sameMemory(g.title, title))) goals.push(progress(title));
  }
  return goals;
}

/**
 * 这个目标在助手记忆里叫什么：这句话里刚记下的、或者以前说过的同一个目标，就沿用那时的说法；没有就记一条。
 * 关掉了“记住对话里说的话”时什么都不记，目标就用现在的说法（进展照样能从日程备注里算出来）
 */
export async function trackGoal(store: Store, goal: string, settings: Settings, justNoted: MemoryItem[] = []): Promise<{ title: string; memory: MemoryItem | null }> {
  const noted = justNoted.find((m) => m.kind === "goal" && sameGoal(m.text, goal));
  if (noted) return { title: noted.text, memory: noted };
  if (!settings.assistant.memory) return { title: goal, memory: null };
  const existing = (await loadMemories(store)).find((m) => m.kind === "goal" && sameGoal(m.text, goal));
  if (existing) return { title: existing.text, memory: existing };
  const { memory } = await addMemory(store, { kind: "goal", text: goal, source: "chat", evidence: goal });
  return { title: memory.text, memory };
}

// ───────────── 从一句话里读出目标和期限 ─────────────

export interface GoalRequest {
  /** 目标本身，一句话，不带“我想”和期限 */
  goal: string;
  deadline: string;
  /** 用户说没说期限 */
  deadlineGiven: boolean;
}

const NUM = "(?:\\d{1,3}|[零〇一二两三四五六七八九十]{1,4})";
/** “三个月内”“两周内”“10 天之内” */
const SPAN_RE = new RegExp(`(${NUM})\\s*(?:个)?\\s*(年|个月|月|周|星期|礼拜|天|日)\\s*(?:之?内|里|的时间|时间|之?后|以?后)`);
const MONTH_END_RE = /(?:这|本|下)(?:个)?月(?:底|末)/;
const YEAR_END_RE = /(?:这|本)?年(?:底|末)/;
const DAY_BEFORE_RE = /(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]?\s*(?:之?前|以?前)/;
const NEXT_MONTH_RE = /下(?:个)?月/;
const YEAR_WORD_RE = /(?:今|明)年/;
/** 期限的各种说法，连同前后的“在”“之前”。要从一句话里把期限拿掉时用它 */
const DEADLINE_PHRASE_RE = new RegExp(
  [
    `(?:[在于]\\s*)?${SPAN_RE.source}`,
    `(?:[在于]\\s*)?${MONTH_END_RE.source}(?:之?前|以?前)?`,
    `(?:[在于]\\s*)?${YEAR_WORD_RE.source}(?:之?内|里|底|末|之?前|以?前)?`,
    `(?:[在于]\\s*)?${YEAR_END_RE.source}(?:之?前|以?前)?`,
    `(?:[在于]\\s*)?${DAY_BEFORE_RE.source}`,
    `(?:[在于]\\s*)?${NEXT_MONTH_RE.source}(?:之?前|以?前)?`,
  ].join("|"),
  "g",
);

/** 从这句话里读出期限。没说期限时按四周算，given 是 false */
export function parseDeadline(text: string, today: string): { date: string; given: boolean } {
  const start = parseDateKey(today);
  const pad = (n: number) => String(n).padStart(2, "0");
  const monthsLater = (n: number) => todayLocal(new Date(start.getFullYear(), start.getMonth() + n, start.getDate()));
  const found = text.match(DEADLINE_PHRASE_RE)?.[0] ?? "";
  const span = found.match(SPAN_RE);
  if (span) {
    const n = Math.max(1, readNumber(span[1]) ?? 1);
    const date = span[2] === "年" || span[2].includes("月") ? monthsLater(span[2] === "年" ? 12 * n : n) : addDays(today, n * (/[天日]/.test(span[2]) ? 1 : 7));
    return { date, given: true };
  }
  if (YEAR_WORD_RE.test(found)) return { date: `${start.getFullYear() + (found.includes("明年") ? 1 : 0)}-12-31`, given: true };
  if (MONTH_END_RE.test(found)) return { date: todayLocal(new Date(start.getFullYear(), start.getMonth() + (/下/.test(found) ? 2 : 1), 0)), given: true };
  if (YEAR_END_RE.test(found)) return { date: `${start.getFullYear()}-12-31`, given: true };
  const day = found.match(/(\d{1,2})\s*月\s*(\d{1,2})/);
  if (day) {
    const on = (year: number) => normalizeDateInput(`${year}-${pad(Number(day[1]))}-${pad(Number(day[2]))}`, "");
    const thisYear = on(start.getFullYear());
    // 今年的这一天已经过了，说的是明年
    return { date: thisYear && thisYear >= today ? thisYear : on(start.getFullYear() + 1) || defaultDeadline(today), given: true };
  }
  if (NEXT_MONTH_RE.test(found)) return { date: monthsLater(1), given: true };
  return { date: defaultDeadline(today), given: false };
}

/** 整句都是在提要求（“帮我制定一个计划”“怎么拆比较好”），里面没有目标本身 */
const PURE_REQUEST_RE = /制定|安排|可以吗|行不行|好不好|怎么|如何|比较/;
/** 请求开头的“帮我把”“能不能把这个” */
const LEAD_IN = "(?:帮我|请你?|麻烦你?|能不能|可以|能)?(?:把|将)?(?:它|这个)?";
/** “拆”的后半截：几步、四个阶段、四周的计划 */
const COMPLEMENT = "(?:步骤|阶段|小目标|里程碑|部分|计划|步)(?:进行|来做|推进|完成)?";
/** “拆成几步”“分成四个阶段”“拆解一下这个目标”。连同前后的“帮我把”一起拿掉 */
const SPLIT_A_RE = new RegExp(
  [
    `${LEAD_IN}(?:分步骤|分阶段|分几步)(?:来进行|进行|来做|来推进)?`,
    `${LEAD_IN}(?:拆成|拆解|拆分|拆一下|拆开|分解|分成|分为|列成|列出|列一下)[^，。]{0,6}?${COMPLEMENT}`,
    `${LEAD_IN}[拆分][一二两三四五六七八九十\\d几多少]{0,3}\\s*个?\\s*${COMPLEMENT}`,
    `${LEAD_IN}(?:拆解|拆分|拆|分解)(?:一下|出来)?(?:这个|这项|它)?(?:小)?目标`,
    `(?:帮我|请你?|麻烦你?|能不能|可以|能|来)(?:把|将)?(?:它|这个)?(?:拆解|拆分|拆开|拆|分解|分)(?:一下|出来|开)?(?:吧|呢|啊|呀)?$`,
    `(?:拆解|拆分|拆开|拆|分解|分)一下(?:吧|呢|啊|呀)?$`,
  ].join("|"),
  "g",
);
/** “怎么拆”“如何分解”，目标可能在它的前面 */
const SPLIT_B_RE = /(?:应该|要|可以|能)?(?:怎么|如何)(?:一步步)?(?:拆|分解|分)(?:成|解|开|一下)?(?:比较|才)?(?:好|合理)?/g;
const LABEL_RE = /^(?:我的)?(?:小)?目标(?:是|[：:])\s*/;
const TAIL_RE = /(?:这个|这项|它)?(?:小)?目标[：:]?\s*$/;
/** “帮我拆解一下跑完十公里”“拆一下跑完十公里”：拆的动作在目标的前面 */
const VERB_HEAD_RE = /^(?:(?:帮我|请你?|麻烦你?|能不能|可以|能|来)\s*)*(?:把|将)?(?:它|这个)?(?:拆解|拆分|拆开|拆|分解|分)一下\s*/;
const HEAD_RE = /^(?:(?:帮我|请你?|麻烦你?|能不能|可以|能|来)\s*)*(?:把|将)?(?:这个|它)?\s*/;
const INTRO_RE = /^(?:我(?:想|希望|要|打算|准备|得)|我的目标(?:是)?|想|希望|要|争取)+/;

/**
 * 这句话里要拆的目标：“我想在三个月内跑完十公里，帮我拆成步骤”→ 目标“跑完十公里”，期限三个月后。
 * 取不出目标（“帮我把目标拆成几步”）时返回 null
 */
export function parseGoal(text: string, today: string): GoalRequest | null {
  const { date: deadline, given: deadlineGiven } = parseDeadline(text, today);
  const parts = text
    // 期限另算了，先从句子里拿掉
    .replace(DEADLINE_PHRASE_RE, " ")
    .split(/[，,。；;！!？?\n]/)
    .map((clause) =>
      clause
        .trim()
        .replace(SPLIT_A_RE, " ")
        .replace(SPLIT_B_RE, " ")
        .replace(TAIL_RE, " ")
        .replace(LABEL_RE, "")
        .replace(VERB_HEAD_RE, "")
        .replace(HEAD_RE, "")
        .replace(/^[\s：:]+/, "")
        .trim(),
    )
    .filter((clause) => clause && !PURE_REQUEST_RE.test(clause));
  const goal = parts
    .join("，")
    .replace(INTRO_RE, "")
    .replace(/[的了啊吧呢吗]+(?=$|，)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  // 剩下的还是“拆”来“分”去的，说明没听出目标本身
  if ([...goal].length < 2 || /步骤|阶段|里程碑/.test(goal)) return null;
  if (/^(?:拆|分)/.test(goal) && [...goal].length <= 4) return null;
  return { goal: goal.slice(0, 80), deadline, deadlineGiven };
}

// ───────────── 核对模型给的步骤 ─────────────

export interface GoalStep {
  title: string;
  date: string;
  /** 有钟点的是日程，没有的是不限时间的待办 */
  start?: string;
  durationMinutes?: number;
  category?: Category;
  /** 这一步的补充说明，写在备注的第二行 */
  detail?: string;
}

/** YYYY-MM-DD，而且是真实存在的一天 */
const isoDate = (value: string): string | null => {
  const m = value.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? toDateKey(d) : null;
};

/** 这一步排在哪一天：写了日期的按日期；只写了“第几天做”的（本机模型算不来日历）从今天往后数。都没有时返回 null */
function stepDate(row: Record<string, unknown>, today: string): string | null {
  const offset = toNumber(row.days ?? row.afterDays ?? row.dayOffset);
  if (offset !== null && offset >= 0) return addDays(today, Math.min(365, Math.round(offset)));
  const raw = typeof row.date === "string" ? row.date.trim() : "";
  // 模型偶尔把带钟点的完整时间戳写进来，只看前面的日期
  const head = raw.match(/^\d{4}-\d{1,2}-\d{1,2}/)?.[0];
  if (head) return isoDate(head);
  return DATE_WORD_RE.test(raw) || /\d{1,2}\s*月\s*\d{1,2}/.test(raw) ? normalizeDateInput(raw, today) : null;
}

/**
 * 模型给的步骤修一修：标题去空白、没有日期或日期不合法的丢掉、太早或晚于期限的挪到边界上，重复的合并，按日期排好。
 * 修完剩下不足两步时返回 null
 */
export function coerceGoalSteps(raw: unknown, request: GoalRequest, today: string): GoalStep[] | null {
  const list: unknown[] = Array.isArray(raw) ? raw : raw && typeof raw === "object" && Array.isArray((raw as { steps?: unknown }).steps) ? ((raw as { steps: unknown[] }).steps) : [];
  const last = request.deadline > today ? request.deadline : today;
  const steps = new Map<string, GoalStep>();
  for (const item of list.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const row = camelizeKeys(item) as Record<string, unknown>;
    const title = typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim().slice(0, 60) : "";
    const rawDate = stepDate(row, today);
    if (!title || !rawDate) continue;
    const date = rawDate < today ? today : rawDate > last ? last : rawDate;
    const start = row.start ? normalizeTimeInput(row.start) : null;
    const rawDuration = toNumber(row.durationMinutes);
    const duration = rawDuration !== null ? Math.round(rawDuration) : durationMinutes(row.durationMinutes);
    const detail = typeof row.detail === "string" ? row.detail.replace(/\s+/g, " ").trim().slice(0, 120) : "";
    const step: GoalStep = {
      title,
      date,
      ...(start ? { start } : {}),
      ...(duration && duration >= 5 && duration <= 480 ? { durationMinutes: Math.round(duration) } : {}),
      ...(CATEGORIES.includes(row.category as Category) ? { category: row.category as Category } : {}),
      ...(detail ? { detail } : {}),
    };
    steps.set(`${date}|${start ?? ""}|${title}`, step);
  }
  const sorted = [...steps.values()].sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? "99:99").localeCompare(b.start ?? "99:99"));
  return sorted.length >= 2 ? sorted.slice(0, 8) : null;
}

/** 带钟点、没说时长的一步按半小时算 */
const STEP_MINUTES = 30;

/** 每一步是一条等用户确认的日程或待办。备注第一行写着属于哪个目标 */
export function goalActions(goal: string, steps: GoalStep[], leadMinutes: number): ProposedAction[] {
  return steps.map((step) => {
    const note = [goalNote(goal), step.detail ?? ""].filter(Boolean).join("\n");
    const day = `${fmtDateCN(step.date)}（${weekdayLabel(step.date)}）`;
    if (!step.start) {
      return {
        kind: "event",
        input: { date: step.date, start: "", end: "", untimed: true, title: step.title, note, category: step.category ?? "other", remindBeforeMin: 0, status: "pending" },
        summary: `${day}待办 ${step.title}`,
      };
    }
    const end = fromMinutes(Math.min(toMinutes(step.start) + (step.durationMinutes ?? STEP_MINUTES), 23 * 60 + 59));
    return {
      kind: "event",
      input: { date: step.date, start: step.start, end, untimed: false, title: step.title, note, category: step.category ?? "other", remindBeforeMin: leadMinutes, status: "pending" },
      summary: `${day}${step.start}–${end} ${step.title}`,
    };
  });
}

/** 拆好之后怎么说：几步、排在哪段时间、期限是不是他自己说的 */
export function describeGoalSteps(title: string, steps: GoalStep[], deadlineGiven: boolean): string {
  const first = steps[0].date;
  const last = steps[steps.length - 1].date;
  const span = first === last ? `都排在 ${fmtDateCN(first)}` : `排在 ${fmtDateCN(first)} 到 ${fmtDateCN(last)} 之间`;
  const deadline = deadlineGiven ? "" : `你没说期限，我先按四周排（到 ${fmtDateCN(last)}）；想更长或更短，告诉我期限，我重新拆。`;
  return `把「${title}」拆成了 ${steps.length} 步，${span}。确认后才写入日程；每一步的备注里都写着「${goalNote(title)}」，做完打个勾，「计划 → 更多 → 周报」里能看到进展。${deadline}`;
}

/** 没说期限时先按四周排 */
export const defaultDeadline = (start: string) => addDays(start, 28);
