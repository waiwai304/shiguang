// 智能助手可以调用的工具。每个工具对应一类本地数据，或一种"想替用户做的事"。
// 读取类直接查库返回结果；写入类不落库，只生成等用户确认的操作。
import { z } from "zod";
import { toNumber } from "../ai/coerce";
import type { Engine } from "../ai/types";
import { listEvents } from "../events";
import { summaryFor } from "../health";
import { listTransactions, summarizeLedger } from "../ledger";
import { addMemory, sameMemory } from "../memory";
import { generatePlan } from "../planner";
import type { GeneratedPlan } from "../planner";
import { getReview } from "../review";
import { buildTrend } from "../stats";
import type { Insight } from "../insight";
import type { Store } from "../store";
import { DATE_WORD_RE, addDays, fmtDateCN, fromMinutes, normalizeDateInput, normalizeTimeInput, toDateKey, toMinutes, weekdayLabel } from "../../shared/dates";
import type { AgentEvent, PlanStreamEvent, ProposedAction } from "../../shared/api";
import { CATEGORIES, LEDGER_EXPENSE_CATEGORIES, LEDGER_INCOME_CATEGORIES, MEMORY_KIND_LABELS, MEMORY_KINDS, describeZodError, transactionInputSchema } from "../../shared/schemas";
import type { Category, MemoryItem, MemoryKind, Settings, TransactionInput } from "../../shared/schemas";

export interface AgentContext {
  store: Store;
  settings: Settings;
  now: Date;
  emit: (event: AgentEvent) => void;
  engine: Engine;
  /** 这次对话开始前刚从本机读出来的数据：此刻的情况和过往的规律 */
  insight?: Insight;
  /** 用户这一轮说的原话 */
  text?: string;
  /** 用户这句话里刚记下的关于他的事（偏好、目标、固定安排）：回答里要告诉他一声 */
  noted?: MemoryItem[];
}

export interface ToolOutcome {
  /** 交给模型的文字结果 */
  text: string;
  /** 需要用户确认后才执行的操作 */
  actions?: ProposedAction[];
  /** 生成的计划草案，需要用户确认 */
  plan?: GeneratedPlan;
  /** 排这份计划所依据的原话（已去掉日期说法）。存进对话记录，用户接着说“后天呢”时沿用 */
  planInput?: string;
  /** 这一轮调用了 remember：回答里不用再额外提“我记下了” */
  remembered?: boolean;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 各工具的参数形状不同，统一放进一个清单里
interface AgentTool<A = any> {
  name: string;
  /** 给模型看的说明 */
  description: string;
  /** 执行时给用户看的一句状态 */
  label: string;
  parameters: z.ZodType<A>;
  run(args: A, ctx: AgentContext): Promise<ToolOutcome>;
}

const DEFAULT_MINUTES: Record<Category, number> = { study: 60, work: 90, exercise: 45, other: 30 };
const yuan = (cents: number) => Math.round(cents) / 100;

/** 排程过程里的状态和思考过程转给对话；最终的计划由调用方发出 */
function forwardProgress(ctx: AgentContext): (e: PlanStreamEvent) => void {
  return (e) => {
    if (e.type === "status" || e.type === "reasoning" || e.type === "error") ctx.emit(e);
  };
}

const transactionAction = (input: TransactionInput): ProposedAction => ({
  kind: "transaction",
  input,
  summary: `${input.type === "expense" ? "支出" : "收入"} ${input.amount.toFixed(2)} 元 · ${input.category}${input.note && input.note !== input.category ? ` · ${input.note}` : ""}${input.account ? ` · ${input.account}` : ""}`,
});

// ───────────── 查账 ─────────────

const queryLedgerTool: AgentTool = {
  name: "query_ledger",
  description: "查询账本：一段时间内的支出、收入、结余、支出分类排行和明细。用户问花了多少、账单、某类开销、收入、最大的开销时调用。",
  label: "正在翻账本",
  parameters: z.object({
    startDate: z.string().optional().describe("起始日期 YYYY-MM-DD；不传默认本月 1 号"),
    endDate: z.string().optional().describe("结束日期 YYYY-MM-DD；不传默认今天"),
    type: z.enum(["expense", "income"]).optional().describe("只看支出或只看收入；不传看全部"),
    category: z.string().optional().describe("按分类筛选，例如 餐饮、交通"),
    keyword: z.string().optional().describe("备注里要包含的字词"),
  }),
  async run(args, ctx) {
    const today = toDateKey(ctx.now);
    const from = normalizeDateInput(args.startDate ?? "", `${today.slice(0, 7)}-01`);
    const to = normalizeDateInput(args.endDate ?? "", today);
    if (from > to) return { text: "起始日期晚于结束日期，请核对后再查" };
    let rows = await listTransactions(ctx.store, from, to);
    if (args.type) rows = rows.filter((t) => t.type === args.type);
    if (args.category) rows = rows.filter((t) => t.category.includes(args.category!) || args.category!.includes(t.category));
    if (args.keyword) rows = rows.filter((t) => `${t.note} ${t.category}`.includes(args.keyword!));
    const summary = summarizeLedger(rows);
    return {
      text: JSON.stringify({
        range: { from, to },
        expenseYuan: yuan(summary.expenseCents),
        incomeYuan: yuan(summary.incomeCents),
        balanceYuan: yuan(summary.balanceCents),
        count: summary.count,
        byCategory: summary.byCategory.map((c) => ({ category: c.category, amountYuan: yuan(c.amountCents), count: c.count, percent: c.percent })),
        transactions: rows.slice(0, 40).map((t) => ({ date: t.date, type: t.type === "expense" ? "支出" : "收入", amountYuan: yuan(t.amountCents), category: t.category, account: t.account, note: t.note })),
      }),
    };
  },
};

// ───────────── 记账 ─────────────

const addTransactionTool: AgentTool = {
  name: "add_transaction",
  description: `记一笔账。只会生成待用户确认的账目，用户确认后才保存，所以可以放心调用。用户一次说了几笔就调用几次。支出分类：${LEDGER_EXPENSE_CATEGORIES.join("、")}；收入分类：${LEDGER_INCOME_CATEGORIES.join("、")}。`,
  label: "正在记一笔",
  parameters: z.object({
    type: z.enum(["expense", "income"]).describe("expense 支出，income 收入"),
    amount: z.number().positive("金额要大于 0").describe("金额，单位元"),
    category: z.string().describe("分类，从说明里的分类中选；都不合适写 其他"),
    note: z.string().optional().describe("这一笔是干什么的，例如 午饭、地铁、本月工资"),
    account: z.string().optional().describe("支付方式：微信、支付宝、现金、银行卡；没说就不传"),
    date: z.string().optional().describe("这笔账的日期 YYYY-MM-DD；没说就不传，默认今天"),
  }),
  async run(args, ctx) {
    const parsed = transactionInputSchema.safeParse({
      type: args.type,
      amount: args.amount,
      category: args.category ?? "其他",
      account: args.account ?? "",
      note: args.note ?? "",
      date: normalizeDateInput(args.date ?? "", toDateKey(ctx.now)),
    });
    if (!parsed.success) return { text: `这笔账没有生成：${describeZodError(parsed.error)}` };
    const input = parsed.data;
    return {
      text: `已生成一笔待用户确认的账目（${input.date}）：${transactionAction(input).summary}。用户确认后才会保存。`,
      actions: [transactionAction(input)],
    };
  },
};

// ───────────── 查日程 ─────────────

const queryEventsTool: AgentTool = {
  name: "query_events",
  description: "查看日程和待办：某几天里有哪些事、什么时间、是否完成。用户问有什么安排、要做什么、今天做了什么、某件事定了没有时调用。",
  label: "正在看日程",
  parameters: z.object({
    startDate: z.string().optional().describe("YYYY-MM-DD；不传从今天开始"),
    endDate: z.string().optional().describe("YYYY-MM-DD；不传看到今天之后第 7 天"),
    includeDone: z.boolean().optional().describe("是否包含已完成和已跳过的事；不传只看还要做的"),
  }),
  async run(args, ctx) {
    const today = toDateKey(ctx.now);
    const from = normalizeDateInput(args.startDate ?? "", today);
    const to = normalizeDateInput(args.endDate ?? "", addDays(today, 7));
    if (from > to) return { text: "起始日期晚于结束日期，请核对后再查" };
    const all = await listEvents(ctx.store, from, to);
    const rows = (args.includeDone ? all : all.filter((e) => e.status === "pending")).slice(0, 60);
    // 不限时间、还没做完的待办从更早的日子顺延过来，问“有什么要做的”时也要算上
    const carried = from > "0000-01-01" ? (await listEvents(ctx.store, "0000-01-01", addDays(from, -1))).filter((e) => e.untimed && e.status === "pending").slice(-20) : [];
    return {
      text: JSON.stringify({
        range: { from, to },
        pendingCount: all.filter((e) => e.status === "pending").length + carried.length,
        doneCount: all.filter((e) => e.status === "done").length,
        // 日期区间之前记下、没做完的不限时间的待办，现在仍然要做
        carriedTodos: carried.map((e) => ({ date: e.date, title: e.title, category: e.category })),
        events: rows.map((e) => ({ date: e.date, weekday: weekdayLabel(e.date), start: e.start || null, end: e.end || null, untimed: e.untimed || undefined, title: e.title, category: e.category, status: e.status })),
      }),
    };
  },
};

// ───────────── 加待办 ─────────────

const addEventTool: AgentTool = {
  name: "add_event",
  description:
    "新建一条提醒或待办。只会生成待用户确认的日程，用户确认后才保存。用户说“提醒我…”“加个待办…”“周五要去…”“三天后要交…”时调用。如果用户是想安排一整天的几件事，改用 plan_day。没说时间就不要传 start：那会建成不限时间的待办，不设钟点、不提醒，没做完一直顺延到后面几天。只有用户明确要你替他定时间时，才自己给出 start。",
  label: "正在加日程",
  parameters: z.object({
    title: z.string().min(1).max(60).describe("事项名称，简洁的说法，例如 取快递、牙医复查"),
    date: z.string().optional().describe("YYYY-MM-DD；“三天后”“下周三”要换算成具体日期；没说就不传，默认今天"),
    start: z.string().optional().describe("开始时间 HH:mm。只有用户说了时间才传；不传就是不限时间的待办"),
    durationMinutes: z.number().int().min(5).max(480).optional().describe("持续多少分钟；不传按类别取默认值"),
    category: z.enum(CATEGORIES).optional().describe("study 学习｜work 工作｜exercise 运动｜other 生活"),
    note: z.string().max(300).optional().describe("补充说明，例如地点"),
    remindBeforeMin: z.number().int().min(0).max(240).optional().describe("提前多少分钟提醒；不传默认 10。不限时间的待办不提醒"),
  }),
  async run(args, ctx) {
    const date = normalizeDateInput(args.date ?? "", toDateKey(ctx.now));
    const category: Category = args.category ?? "other";
    const title = args.title.trim();
    const note = (args.note ?? "").trim();

    // 没说时间：不限时间的待办。不替用户编一个钟点，也不提醒
    if (!args.start) {
      const label = `${fmtDateCN(date)}（${weekdayLabel(date)}）待办 ${title}`;
      return {
        text: `已生成一条待用户确认的待办（不限时间，不提醒，没做完会一直顺延）：${label}。用户确认后才会保存。`,
        actions: [{ kind: "event", input: { date, start: "", end: "", untimed: true, title, note, category, remindBeforeMin: 0, status: "pending" }, summary: label }],
      };
    }

    const duration = Math.min(480, Math.max(15, args.durationMinutes ?? DEFAULT_MINUTES[category]));
    const existing = (await listEvents(ctx.store, date, date)).filter((e) => e.status !== "skipped" && !e.untimed);
    const startMin = toMinutes(normalizeTimeInput(args.start) ?? "09:00");
    const clash = existing.find((e) => startMin < toMinutes(e.end) && startMin + duration > toMinutes(e.start));
    const clashNote = clash ? `（这个时段已经有「${clash.title}」）` : "";
    const start = fromMinutes(startMin);
    const end = fromMinutes(Math.min(startMin + duration, 23 * 60 + 59));
    const remindBeforeMin = args.remindBeforeMin ?? ctx.settings.reminders.defaultLeadMinutes;
    const label = `${fmtDateCN(date)}（${weekdayLabel(date)}）${start}–${end} ${title}`;
    return {
      text: `已生成一条待用户确认的日程：${label}。用户确认后才会保存。`,
      actions: [{ kind: "event", input: { date, start, end, untimed: false, title, note: [note, clashNote].filter(Boolean).join(" "), category, remindBeforeMin, status: "pending" }, summary: label }],
    };
  },
};

// ───────────── 排一天 ─────────────

const planDayTool: AgentTool = {
  name: "plan_day",
  description: "为某一天安排时间表：用户想把几件事排进今天或明天（学习、运动、工作），或者让你“帮我安排一下”时调用。会结合已有行程、作息、身体数据，以及用户过去的完成规律（哪类事做得成、常做的事通常几点做）给出计划草案，需要用户确认。",
  label: "正在排时间",
  parameters: z.object({
    text: z.string().min(1).max(1500).describe("用户想做的事，保留原话里的时间、时长和先后顺序"),
    date: z.string().optional().describe("排哪一天，YYYY-MM-DD。用户说“明天”就写明天的日期；没说不传"),
  }),
  async run(args, ctx) {
    const today = toDateKey(ctx.now);
    const date = normalizeDateInput(args.date ?? "", today);
    // 日期说法抹掉后留下的事，才是“排了什么”。用户接着说“后天呢”时，拿它换个日子再排
    const planInput = args.text.replace(new RegExp(DATE_WORD_RE.source, "g"), " ").replace(/\s+/g, " ").trim();
    const { plan, aiMode, degraded } = await generatePlan(ctx.store, ctx.settings, { text: args.text, date }, forwardProgress(ctx), ctx.engine);
    const blocks = plan.blocks.map((b) => `${b.start}-${b.end} ${b.title}`).join("；");
    return {
      text: plan.blocks.length ? `已为用户生成 ${date} 的计划草案（需要用户确认）：${blocks}。` : `这一天没能排出时间：${plan.analysis}`,
      plan: { plan, aiMode, degraded },
      planInput,
    };
  },
};

// ───────────── 身体数据 ─────────────

const getHealthTool: AgentTool = {
  name: "get_health",
  description: "查看身体数据：步数、睡眠、心率、血氧、体重、运动时长。用户问睡得怎么样、走了多少步、最近状态时调用。",
  label: "正在看身体数据",
  parameters: z.object({
    date: z.string().optional().describe("看哪一天，YYYY-MM-DD；不传是今天（昨晚的睡眠记在今天）"),
    days: z.number().int().min(2).max(31).optional().describe("看最近几天的趋势时传天数，例如 7；不传只看一天"),
  }),
  async run(args, ctx) {
    const today = toDateKey(ctx.now);
    if (args.days) {
      const days = args.days;
      const points = await buildTrend(ctx.store, today, days);
      const withData = points.filter((p) => p.steps !== null || p.sleepHours !== null);
      const avg = (pick: (p: (typeof points)[number]) => number | null) => {
        const values = withData.map(pick).filter((v): v is number => v !== null);
        return values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100 : null;
      };
      return {
        text: JSON.stringify({
          days,
          daysWithData: withData.length,
          avgSteps: avg((p) => p.steps),
          avgSleepHours: avg((p) => p.sleepHours),
          totalWorkoutMinutes: points.reduce((n, p) => n + p.workoutMinutes, 0),
          avgDonePercent: avg((p) => (p.totalCount ? Math.round((p.doneCount / p.totalCount) * 100) : null)),
          daily: withData.map((p) => ({ date: p.date, steps: p.steps, sleepHours: p.sleepHours, workoutMinutes: p.workoutMinutes })),
        }),
      };
    }
    const date = normalizeDateInput(args.date ?? "", today);
    const h = await summaryFor(ctx.store, date);
    return {
      text: JSON.stringify({
        date,
        steps: h.steps,
        sleepHours: h.sleepHours,
        deepSleepHours: h.deepSleepHours,
        sleepScore: h.sleepScore,
        restingHr: h.restingHr,
        spo2: h.spo2,
        stress: h.stress,
        weight: h.weight,
        calories: h.calories,
        workoutMinutes: h.workoutMinutes,
        workouts: h.workouts.map((w) => ({ type: w.type, minutes: Math.round(w.durationMin), distanceKm: w.distanceKm, avgHr: w.avgHr })),
        targets: ctx.settings.profile.targets,
        hasData: [h.steps, h.sleepHours, h.restingHr, h.spo2, h.stress, h.weight, h.calories].some((v) => v !== null) || h.workoutMinutes > 0,
      }),
    };
  },
};

// ───────────── 每日总结 ─────────────

const getReviewTool: AgentTool = {
  name: "get_review",
  description: "查看某一天的每日总结和建议。用户问总结、日报、昨天表现怎么样时调用。",
  label: "正在找总结",
  parameters: z.object({
    date: z.string().optional().describe("YYYY-MM-DD；不传是今天"),
  }),
  async run(args, ctx) {
    const date = normalizeDateInput(args.date ?? "", toDateKey(ctx.now));
    const review = await getReview(ctx.store, date);
    return {
      text: review
        ? JSON.stringify({ date, score: review.score, verdict: review.verdict, sections: review.sections, highlights: review.highlights, advice: review.advice, tomorrowFocus: review.tomorrowFocus })
        : `${date} 还没有总结。告诉用户：这一天过完以后，晚上会在「数据」页的每日回顾里生成总结。`,
    };
  },
};

// ───────────── 记住用户的事 ─────────────

const rememberTool: AgentTool = {
  name: "remember",
  description:
    "记住关于用户的一件长期有效的事，以后的回答、排程和每日推荐都会参考它。四种：偏好习惯（“我不喜欢早上开会”）、个人情况（“我在准备考研”）、目标（“这个月想跑 100 公里”）、固定安排（“每周三晚上去健身房”）。一次性的日程和待办不用它，用 add_event。用户明确说“记住……”时一定要调用。",
  label: "正在记下你的偏好",
  parameters: z.object({
    kind: z.enum(MEMORY_KINDS).describe("preference 偏好习惯｜fact 个人情况｜goal 目标｜routine 固定安排"),
    text: z.string().min(2).max(120).describe("一句话，主语是事情本身，不带“我”：例如 不喜欢早上开会、习惯晚上 8 点跑步、在准备考研"),
  }),
  async run(args, ctx) {
    if (!ctx.settings.assistant.memory) return { text: "用户在设置里关掉了“记住对话里说的话”，这条没有记下。回复里不用提。" };
    const text = args.text.trim();
    const kind: MemoryKind = args.kind;
    // 本机规则这一轮已经先把同一件事记下了：不再记一遍，不然“说过几次”会多算一次
    const { created } = ctx.noted?.some((m) => sameMemory(m.text, text)) ? { created: false } : await addMemory(ctx.store, { kind, text, source: "chat", evidence: ctx.text ?? text });
    return { text: created ? `已记下（${MEMORY_KIND_LABELS[kind]}）：${text}。回复里用一句话告诉用户你记下了这件事。` : `这件事之前已经记过：${text}`, remembered: true };
  },
};

export const TOOLS: AgentTool[] = [queryLedgerTool, addTransactionTool, queryEventsTool, addEventTool, planDayTool, getHealthTool, getReviewTool, rememberTool];

/** 执行时给用户看的状态文字，按工具名取 */
export const TOOL_LABELS: Record<string, string> = Object.fromEntries(TOOLS.map((tool) => [tool.name, tool.label]));

/** 交给模型的工具清单 */
export const TOOL_DEFS = TOOLS.map((tool) => {
  const { $schema, ...schema } = z.toJSONSchema(tool.parameters, { io: "input" }) as Record<string, unknown>;
  return { name: tool.name, description: tool.description, parameters: schema };
});

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** 这个参数在清单里声明的是不是数字（包在 optional、default 里的也算） */
function isNumeric(schema: z.ZodType): boolean {
  const def = (schema as { _zod?: { def?: { type?: string; innerType?: z.ZodType } } })._zod?.def;
  if (!def) return false;
  if (def.type === "number") return true;
  const inner: z.ZodType | undefined = def.innerType;
  if (!inner || !["optional", "default", "nullable"].includes(def.type ?? "")) return false;
  return isNumeric(inner);
}

/**
 * 模型把数字写成了文字（“32.5 元”“30 分钟”）的，按清单里声明的类型换成数字。
 * 清单是给模型看的，保持原样；只在执行之前松一松。
 */
function coerceNumericArgs(tool: AgentTool, args: Record<string, unknown>): Record<string, unknown> {
  const shape = (tool.parameters as z.ZodObject<Record<string, z.ZodType>>).shape;
  if (!shape) return args;
  const out = { ...args };
  for (const [key, schema] of Object.entries(shape)) {
    const raw = out[key];
    if (isNumeric(schema) && typeof raw === "string") {
      const n = toNumber(raw);
      if (n !== null) out[key] = n;
    }
  }
  return out;
}

/** 执行模型要调用的一次工具。出错不抛出，把原因当成结果交还给模型 */
export async function executeTool(name: string, rawArguments: string, ctx: AgentContext): Promise<ToolOutcome> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `没有叫 ${name} 的工具` };
  let args: unknown;
  try {
    args = JSON.parse(rawArguments || "{}");
  } catch {
    return { text: "工具参数不是合法的 JSON" };
  }
  const parsed = tool.parameters.safeParse(isRecord(args) ? coerceNumericArgs(tool, args) : args);
  if (!parsed.success) return { text: `参数不合法：${describeZodError(parsed.error)}` };
  try {
    return await tool.run(parsed.data, ctx);
  } catch (err) {
    return { text: `工具执行失败：${err instanceof Error ? err.message : String(err)}` };
  }
}

/** 本机规则从用户这句话里认出了长期的事：回答里要告诉他一声，记了什么由他自己决定留不留 */
export function memoryNote(ctx: AgentContext): string {
  return `（我记下了：${(ctx.noted ?? []).map((m) => m.text).join("；")}。不想让我记，可以在 设置 → 助手记忆 里删掉。）`;
}

export { transactionAction };
