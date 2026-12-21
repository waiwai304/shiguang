// 本地处理明确的数据查询和待确认操作。本机模型仅回答开放式问题，不能执行写入。
// 每次回答之前，入口已经把本机的数据读进了 ctx.insight：照着它来答，建议和安排才是给这个人的。

import { hasHealthData, formatHealthValue } from "../../shared/health";
import { DATE_WORD_RE, addDays, fmtDateCN, normalizeDateInput, parseDateKey, relativeDateLabel, toDateKey, toMinutes, weekdayLabel } from "../../shared/dates";
import { categoryLabel, MEMORY_KIND_LABELS } from "../../shared/schemas";
import type { AgentEvent, PlanStreamEvent, ProposedAction, ReportKind } from "../../shared/api";
import { transactionInputSchema } from "../../shared/schemas";
import type { ChatTurn, Review } from "../../shared/schemas";
import { generatePlan } from "../planner";
import { dayEvents } from "../events";
import { summaryFor } from "../health";
import { buildTrend } from "../stats";
import { listTransactions, summarizeLedger } from "../ledger";
import { createReview, getReview } from "../review";
import { buildReport } from "../report";
import { coerceGoalSteps, describeGoalSteps, goalActions, goalProgress, parseGoal, trackGoal } from "../goal";
import type { GoalStep } from "../goal";
import { SEARCH_KIND_LABELS, searchLoose } from "../search";
import { HISTORY_DAYS, SLOT_LABELS, buildInsight, describeContext, type Insight } from "../insight";
import { deviceAnswer, deviceGoalSteps } from "../ai/device";
import { describePatterns, weekdaysLabel } from "../ai/prompts";
import { sameMemory } from "../memory";
import { detectCategory, detectRange, isGoalPlanQuery, isGoalProgressQuery, isSearchQuery, mentionedDay, parseTransactions, readNumber, searchKeyword } from "./parse";
import { memoryNote, transactionAction, type AgentContext } from "./tools";

// ───────────── 意图判断 ─────────────

const LEDGER_NOUN_RE = /花了|花掉|花销|开销|消费|支出|收入|结余|账|多少钱|最贵|单笔/;
const QUESTION_RE = /多少|统计|查|看看|汇总|排行|最多|最大|哪类|哪个|情况|分析|报告|总共|一共|明细|列表|花得|花得最多/;
const LEDGER_ADD_RE = /记一?笔|记账/;
const SCHEDULE_QUERY_RE = /(有什么|有哪些|还有什么|哪些|什么)[^，。]{0,6}(安排|事|日程|计划|待办)|(安排|日程|待办|计划)(是什么|有哪些|怎么样|如何)|(做了什么|完成了什么|完成得|完成情况)|日程表/;
const HEALTH_WORD_RE = /睡|步数|走了多少|走多少|心率|血氧|压力|体重|卡路里|消耗|运动量|运动时长|运动了|跑了|跑步|饮水|喝了多少水|身体|健康|手表|状态/;
const HEALTH_QUESTION_RE = /多少|多久|怎么样|如何|数据|统计|看看|查|趋势|平均|报告|状态/;
const REVIEW_QUERY_RE = /日报|总结|复盘|点评/;
const ADVICE_RE = /建议|支招|怎么办|提醒我注意|提醒注意|注意什么/;
const PATTERNS_RE =
  /(?:最近|这段时间|这一段|这阵子).*(?:怎么样|如何|表现|规律|状态|趋势|好不好)|(?:完成率|有什么?规律|我的规律|习惯|总是|老是|每次都)|(?:为什么|为啥).*(?:完不成|做不到|拖延|没做完)/;
const PLAN_INTENT_RE = /帮我|安排|排一下|排进|计划|排满|规划|提醒我|待办/;
/** 问助手记得自己什么：长期记忆 + 从记录里看出来的习惯 */
const MEMORY_QUERY_RE = /你(?:还)?记得(?:我|什么|啥|哪些)|记得我(?:的)?(?:什么|哪些|习惯|喜好)|我的(?:偏好|习惯|喜好)(?:是什么|有哪些|都有)|你了解我(?:什么|多少)/;
/** 问之前聊过什么：靠的是更早对话的摘要 */
const CHAT_HISTORY_RE = /(?:之前|以前|上次|早些|刚才)(?:我们|咱们)?(?:聊过|说过|讨论过|谈过|问过)|(?:之前|以前|刚才)(?:聊|说|问)的|接着上次/;
/** 问一周、一个月的整体情况：“这周总结”“上个月表现怎么样”“来份周报”。某一天的总结另有写法 */
const REPORT_RE =
  /(?:这|上|本)(?:一|个)?(?:周|星期|月)[^，。]{0,8}(?:总结|报告|回顾|复盘|表现|完成得|过得|怎么样|如何)|(?:总结|复盘|报告)[^，。]{0,4}(?:这|上|本)(?:一|个)?(?:周|星期|月)|(?:看|给我|来|要|生成|出)(?:一|这|本|上)?份?(?:周报|月报)|(?:周报|月报)(?:在哪|怎么样|看看)|^(?:这|本|上)?(?:周报|月报)[吧呢。！!]*$/;

/** “明天下午整理周报”“周报怎么写”是在说一件事，不是要看周报 */
function isReportQuery(text: string): boolean {
  if (PLAN_INTENT_RE.test(text)) return false;
  if (/(?:写|做|整理|交|发|准备|完成|改)[^，。]{0,4}(?:周报|月报)|(?:周报|月报|报告|总结)[^，。]{0,4}(?:怎么写|写什么|如何写|模板)/.test(text)) return false;
  return REPORT_RE.test(text);
}

const yuan = (cents: number) => (cents / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dayLabel = (date: string, today: string) => (date === today ? "今天" : `${relativeDateLabel(date, today)}（${fmtDateCN(date)} ${weekdayLabel(date)}）`);

// ───────────── 各种回答 ─────────────

async function answerLedger(text: string, ctx: AgentContext, today: string): Promise<string> {
  const range = detectRange(text, today);
  const onlyIncome = /收入|进账|工资|赚/.test(text) && !/支出|花了|消费|开销|花销|结余/.test(text);
  const onlyExpense = !onlyIncome && !/收入|结余|收支/.test(text);
  const category = detectCategory("expense", text);
  const categoryLabel = category === "其他" ? "" : `「${category}」`;

  let rows = await listTransactions(ctx.store, range.from, range.to);
  if (onlyIncome) rows = rows.filter((t) => t.type === "income");
  else if (onlyExpense) rows = rows.filter((t) => t.type === "expense");
  if (categoryLabel) rows = rows.filter((t) => t.type !== "expense" || t.category === category);

  if (!rows.length) {
    const empty = onlyIncome ? "收入记录" : `${categoryLabel}的账目`;
    return `${range.label}还没有${empty}。直接跟我说“午饭 32”就能记一笔。`;
  }

  const s = summarizeLedger(rows);
  const expenses = rows.filter((t) => t.type === "expense");
  const lines: string[] = [];
  if (onlyIncome) lines.push(`${range.label}收入 ${yuan(s.incomeCents)} 元，一共 ${s.count} 笔。`);
  else if (onlyExpense) lines.push(`${range.label}${categoryLabel}支出 ${yuan(s.expenseCents)} 元，一共 ${s.count} 笔。`);
  else lines.push(`${range.label}支出 ${yuan(s.expenseCents)} 元，收入 ${yuan(s.incomeCents)} 元，结余 ${yuan(s.balanceCents)} 元，一共 ${s.count} 笔。`);

  // 问的是这个月整体的支出时，和上个月的日均比一比
  const spending = ctx.insight?.spending;
  const wholeMonth = range.from === `${today.slice(0, 7)}-01` && range.to === today && !categoryLabel && !onlyIncome;
  if (wholeMonth && spending?.dailyAvgCents !== null && spending?.dailyAvgCents !== undefined && spending.lastMonthDailyAvgCents) {
    const diff = Math.round((spending.dailyAvgCents / spending.lastMonthDailyAvgCents - 1) * 100);
    const last = yuan(spending.lastMonthDailyAvgCents);
    lines.push(
      diff > 10
        ? `按日均算，这个月每天花 ${yuan(spending.dailyAvgCents)} 元，比上个月（${last} 元）多了 ${diff}%。`
        : diff < -10
          ? `按日均算，这个月每天花 ${yuan(spending.dailyAvgCents)} 元，比上个月（${last} 元）少了 ${-diff}%。`
          : `日均 ${yuan(spending.dailyAvgCents)} 元，和上个月（${last} 元）差不多。`,
    );
  }

  if (!categoryLabel && s.byCategory.length > 1) {
    lines.push(`支出最多的是：${s.byCategory.slice(0, 3).map((c) => `${c.category} ${yuan(c.amountCents)} 元（占 ${c.percent}%）`).join("、")}。`);
  }
  const biggest = [...expenses].sort((a, b) => b.amountCents - a.amountCents)[0];
  if (biggest && expenses.length > 1) lines.push(`单笔最大的是 ${fmtDateCN(biggest.date)} 的「${biggest.note}」${yuan(biggest.amountCents)} 元。`);
  if (rows.length <= 12) {
    lines.push(`明细：${rows
      .map((t) => `${fmtDateCN(t.date)} ${t.note} ${t.type === "expense" ? "-" : "+"}${yuan(t.amountCents)}`)
      .join("；")}。`);
  } else {
    lines.push(`最近几笔：${rows
      .slice(0, 5)
      .map((t) => `${fmtDateCN(t.date)} ${t.note} ${t.type === "expense" ? "-" : "+"}${yuan(t.amountCents)}`)
      .join("；")}。`);
  }
  return lines.join("\n");
}

async function answerSchedule(text: string, ctx: AgentContext, today: string): Promise<string> {
  const date = mentionedDay(text, today) ?? today;
  // 不限时间、没做完的待办会从更早的日子顺延过来，所以读的是“这一天要面对的”
  const events = (await dayEvents(ctx.store, date)).filter((e) => e.status !== "skipped");
  const done = events.filter((e) => e.status === "done").length;
  if (!events.length) {
    const backlog = date === today ? (ctx.insight?.backlog ?? []) : [];
    const carry = backlog.length ? `\n另外，之前还有 ${backlog.length} 件没做完（「${backlog[backlog.length - 1].title}」${backlog.length > 1 ? "等" : ""}）。想今天补上的话，直接说要做哪一件，我给你排个时间。` : "";
    return `${dayLabel(date, today)}还没有安排。跟我说“${date === today ? "今天" : relativeDateLabel(date, today)}上午写周报，下午跑步 5 公里”，我来帮你排。${carry}`;
  }
  const mark: Record<string, string> = { done: "✓", pending: "·" };
  const lines = [`${dayLabel(date, today)}共 ${events.length} 项，${done ? `已完成 ${done} 项` : "还没开始"}。`];
  lines.push(
    ...events.map((e) =>
      e.untimed
        ? `${mark[e.status] ?? "·"} 待办 ${e.title}${e.date !== date ? `（原定 ${fmtDateCN(e.date)}，没做完顺延过来的）` : ""}`
        : `${mark[e.status] ?? "·"} ${e.start}–${e.end} ${e.title}`,
    ),
  );
  if (date === today) {
    const timed = events.filter((e) => !e.untimed);
    const nowMin = ctx.now.getHours() * 60 + ctx.now.getMinutes();
    const next = timed.find((e) => e.status === "pending" && toMinutes(e.start) > nowMin);
    const current = timed.find((e) => e.status === "pending" && toMinutes(e.start) <= nowMin && toMinutes(e.end) > nowMin);
    if (current) lines.push(`现在是「${current.title}」的时间。`);
    else if (next) lines.push(`下一项是 ${next.start} 的「${next.title}」。`);
    const openTodos = events.filter((e) => e.untimed && e.status === "pending").length;
    if (openTodos) lines.push(`另有 ${openTodos} 件不限时间的待办还没做，做完打个勾，不做完会一直留着。`);
    const backlog = ctx.insight?.backlog ?? [];
    if (backlog.length) {
      lines.push(`另外，之前还有 ${backlog.length} 件没做完（「${backlog[backlog.length - 1].title}」${backlog.length > 1 ? "等" : ""}）。想今天补上的话，直接说要做哪一件，我给你排个时间。`);
    }
  }
  return lines.join("\n");
}

async function answerHealth(text: string, ctx: AgentContext, today: string): Promise<string> {
  const daysWord = text.match(/(\d+|[一二两三四五六七八九十]+)\s*天/);
  const wantsTrend = /最近|近|一周|本周|趋势|平均|几天|\d+\s*天/.test(text);
  if (wantsTrend) {
    const days = Math.min(31, Math.max(3, readNumber(daysWord?.[1] ?? "") ?? 7));
    const points = await buildTrend(ctx.store, today, days);
    const withData = points.filter((p) => p.steps !== null || p.sleepHours !== null || p.workoutMinutes > 0);
    if (!withData.length) return `最近 ${days} 天还没有身体数据。把小米运动健康的截图发到「计划」页右上角菜单的「身体数据」里，我来识别。`;
    const avg = (pick: (p: (typeof withData)[number]) => number | null) => {
      const values = withData.map(pick).filter((v): v is number => v !== null);
      return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
    };
    const parts = [`最近 ${days} 天里有 ${withData.length} 天有数据`];
    const sleep = avg((p) => p.sleepHours);
    const steps = avg((p) => p.steps);
    if (sleep !== null) parts.push(`平均每天睡 ${formatHealthValue("sleep_hours", sleep)}`);
    if (steps !== null) parts.push(`平均每天 ${Math.round(steps)} 步`);
    const workout = points.reduce((n, p) => n + p.workoutMinutes, 0);
    if (workout) parts.push(`运动共 ${Math.round(workout)} 分钟`);
    const target = ctx.settings.profile.targets.sleepHours;
    if (sleep !== null && sleep < target) parts.push(`睡眠比 ${target} 小时的目标少一些，今晚可以早点休息`);
    return `${parts.join("，")}。`;
  }

  const date = /昨晚|昨夜/.test(text) ? today : mentionedDay(text, today) ?? today;
  const h = await summaryFor(ctx.store, date);
  if (!hasHealthData(h)) {
    return `${dayLabel(date, today)}还没有身体数据。把小米运动健康的截图发到「计划」页右上角菜单的「身体数据」里，或者直接发给我，我来识别。`;
  }
  const target = ctx.settings.profile.targets;
  const parts: string[] = [];
  if (h.sleepHours !== null) parts.push(`睡了 ${formatHealthValue("sleep_hours", h.sleepHours)}${h.sleepHours >= target.sleepHours ? `，睡够了 ${target.sleepHours} 小时的目标` : `，比 ${target.sleepHours} 小时的目标少`}`);
  if (h.steps !== null) parts.push(`走了 ${h.steps.toLocaleString("zh-CN")} 步${h.steps >= target.stepsPerDay ? `，超过了 ${target.stepsPerDay} 步的目标` : `，离 ${target.stepsPerDay} 步还差 ${(target.stepsPerDay - h.steps).toLocaleString("zh-CN")} 步`}`);
  if (h.restingHr !== null) parts.push(`静息心率 ${Math.round(h.restingHr)} 次/分`);
  if (h.spo2 !== null) parts.push(`血氧 ${h.spo2.toFixed(1)}%`);
  if (h.stress !== null) parts.push(`压力指数 ${Math.round(h.stress)}`);
  if (h.waterMl !== null) parts.push(`饮水 ${h.waterMl} 毫升`);
  if (h.weight !== null) parts.push(`体重 ${h.weight.toFixed(1)} 公斤`);
  if (h.workoutMinutes > 0) parts.push(`运动 ${Math.round(h.workoutMinutes)} 分钟（${[...new Set(h.workouts.map((w) => w.type))].join("、")}）`);
  else parts.push("今天还没有运动记录");
  return `${dayLabel(date, today)}的数据：${parts.join("；")}。`;
}

function describeReview(review: Review, created: boolean): string {
  const lines = [created ? `我刚根据这一天的数据写了一份总结：${review.verdict}（综合 ${review.score} 分）` : `这一天的总结：${review.verdict}（综合 ${review.score} 分）`];
  if (review.highlights.length) lines.push(`做得好的：${review.highlights.join("；")}`);
  if (review.advice.length) lines.push(`建议：${review.advice.map((a) => a.title).join("、")}`);
  lines.push("完整内容在「计划」页右上角菜单的「每日回顾」里。");
  return lines.join("\n");
}

async function answerReview(text: string, ctx: AgentContext, today: string): Promise<string> {
  const date = mentionedDay(text, today) ?? today;
  if (date > today) return `${dayLabel(date, today)}还没过完，等晚上我再根据完成情况、身体数据和消费写总结。`;
  const existing = await getReview(ctx.store, date);
  if (existing) return describeReview(existing, false);
  try {
    const { review } = await createReview(ctx.store, ctx.settings, date, ctx.engine);
    return describeReview(review, true);
  } catch {
    return `${dayLabel(date, today)}还没有总结，晚些时候可以在「计划」页右上角菜单的「每日回顾」里生成。`;
  }
}

/** 把一组时段按完成率从高到低排 */
function bestSlot(i: Insight) {
  return i.patterns.bySlot.filter((s) => s.total >= 3 && s.rate !== null).sort((a, b) => b.rate! - a.rate!)[0];
}

/** 要建议：从刚读出来的数据里挑最要紧的几条，每条都说清依据 */
async function answerAdvice(ctx: AgentContext): Promise<string> {
  const i = ctx.insight ?? (await buildInsight(ctx.store, ctx.settings, ctx.now));
  const target = ctx.settings.profile.targets;
  const h = i.health;
  const tips: string[] = [];
  const habit = i.checkins.filter((h) => !h.done && h.week > 0).sort((a, b) => b.streak - a.streak || b.week - a.week)[0];
  if (habit) tips.push(`「${habit.title}」近七天打卡了 ${habit.week} 天，今天还没打卡。做完后可以直接说「打卡${habit.title}」。`);

  if (h.today.sleepHours !== null && h.today.sleepHours < target.sleepHours - 0.5) {
    tips.push(`昨晚只睡了 ${formatHealthValue("sleep_hours", h.today.sleepHours)}，没到 ${target.sleepHours} 小时。今天别安排高强度的运动，要坚持的事放在白天，晚上早点休息。`);
  } else if (h.week.avgSleep !== null && h.week.avgSleep < target.sleepHours - 0.5) {
    tips.push(`最近 7 天平均睡 ${formatHealthValue("sleep_hours", h.week.avgSleep)}，比 ${target.sleepHours} 小时的目标少。先把上床时间提前半小时，这比多排一项任务更值。`);
  }

  if (i.backlog.length) {
    const oldest = i.backlog[0];
    tips.push(`之前还有 ${i.backlog.length} 件没做完，最早的是 ${fmtDateCN(oldest.date)} 的「${oldest.title}」。今天先挑最要紧的一件，做个 20 分钟的版本，开了头往往就能做完。`);
  } else if (i.schedule.overdue.length) {
    tips.push(`今天有 ${i.schedule.overdue.length} 件过了时间还没做（「${i.schedule.overdue[0]}」${i.schedule.overdue.length > 1 ? "等" : ""}）。要么现在花 10 分钟开个头，要么明确挪到明天，别一直挂着。`);
  }

  const weak = i.patterns.byCategory.find((c) => i.patterns.weak.includes(c.category));
  if (weak && weak.rate !== null) {
    const best = bestSlot(i);
    tips.push(
      `过去 ${HISTORY_DAYS} 天里，${categoryLabel(weak.category)}类的事只完成了 ${Math.round(weak.rate * 100)}%${best && best.rate !== null ? `，而你在${SLOT_LABELS[best.slot]}的完成率最高（${Math.round(best.rate * 100)}%）` : ""}。下次排这类事，一次别超过 30 分钟${best ? `，放在${SLOT_LABELS[best.slot]}` : ""}。`,
    );
  }

  const p = i.patterns;
  if (p.avgPlanned !== null && p.avgDone !== null && p.days >= 5 && p.completion.rate !== null && p.completion.rate < 0.7) {
    tips.push(`你平均每天排 ${p.avgPlanned} 项、完成 ${p.avgDone} 项，计划比做得到的多。接下来每天少排 1 项，把最要紧的放在前面。`);
  }

  const sp = i.spending;
  if (sp.dailyAvgCents !== null && sp.lastMonthDailyAvgCents && sp.dailyAvgCents > sp.lastMonthDailyAvgCents * 1.15) {
    const top = sp.topCategories[0];
    tips.push(
      `本月日均支出 ${yuan(sp.dailyAvgCents)} 元，比上个月的 ${yuan(sp.lastMonthDailyAvgCents)} 元多了 ${Math.round((sp.dailyAvgCents / sp.lastMonthDailyAvgCents - 1) * 100)}%${top ? `，花得最多的是${top.category}` : ""}。先留意这一类的小额开销。`,
    );
  }

  if (h.today.steps !== null && h.week.targetSteps && h.today.steps < h.week.targetSteps * 0.6 && ctx.now.getHours() >= 18) {
    tips.push(`今天走了 ${h.today.steps.toLocaleString("zh-CN")} 步，离目标还差 ${(h.week.targetSteps - h.today.steps).toLocaleString("zh-CN")} 步。饭后快走 15 分钟大约 1500 步。`);
  }

  if (!tips.length) tips.push("眼下的记录看不出什么要调整的。保持现在的节奏，计划别排得比平时能完成的更多。");
  const picked = tips.slice(0, 4);
  const basis = describeContext(i);
  return `${basis ? `看过你最近的记录（${basis}）` : "你的记录还不多"}，给你 ${picked.length} 条建议：\n${picked.map((t, n) => `${n + 1}. ${t}`).join("\n")}`;
}

/** 问自己最近的表现、规律 */
function answerPatterns(ctx: AgentContext): string {
  const p = ctx.insight?.patterns;
  if (!p || !p.completion.total) {
    return `过去一段时间的记录还不多，我看不出规律。再用几天，我就能告诉你哪类事完成得好、哪个时段最有效率。`;
  }
  const weak = p.weak.map(categoryLabel).join("、");
  const strong = p.strong.map(categoryLabel).join("、");
  const closing = weak ? `总往后拖的是${weak}，排这类事时拆短一点。` : strong ? `${strong}完成得最稳，可以保持。` : "";
  return `根据过去 ${HISTORY_DAYS} 天的记录：\n${describePatterns(p)}\n${closing}\n想让我按这些规律排一天的话，直接说要做哪几件事。`;
}

/** 问助手记得自己什么：说过的长期的话 + 从记录里看出来的习惯 */
function answerMemory(ctx: AgentContext): string {
  const memories = ctx.insight?.memory ?? [];
  const habits = (ctx.insight?.patterns.habits ?? []).slice(0, 5);
  const summary = ctx.insight?.chatSummary ?? "";
  if (!memories.length && !habits.length && !summary) {
    return "我对你的了解都是从你的记录里来的，现在还不多。聊天时说到“我习惯……”“我不喜欢……”“每周三……”，我会记下来；也可以在 设置 → 助手记忆 里直接添加。";
  }
  const lines: string[] = [];
  if (memories.length) lines.push(`你说过的，我都记着：\n${memories.map((m) => `· ${MEMORY_KIND_LABELS[m.kind]}：${m.text}`).join("\n")}`);
  if (habits.length) {
    lines.push(
      `从你的记录里能看出来：\n${habits
        .map((h) => `· ${h.title}，${h.count} 次${h.usualStart ? `，通常 ${h.usualStart}` : ""}${h.weekdays?.length ? `，多在${weekdaysLabel(h.weekdays)}` : h.weekdays?.length === 0 ? "，差不多每天" : ""}`)
        .join("\n")}`,
    );
  }
  if (summary) lines.push(`更早的对话我留了一段摘要：${summary}`);
  lines.push("不想让我记的，在 设置 → 助手记忆 里可以删掉。");
  return lines.join("\n");
}

/** 问之前聊过什么：窗口外的对话只剩摘要，窗口内的还在 */
function answerHistory(ctx: AgentContext, history: ChatTurn[]): string {
  const summary = ctx.insight?.chatSummary ?? "";
  const recent = history.slice(-3).map((t) => `「${t.user}」`).join("");
  if (!summary) return recent ? `最近你问过我：${recent}。再往前的，聊得多了我会压成一段摘要记着，现在还记得。` : "我们还没有聊过什么。想做什么、想问什么，直接跟我说。";
  return [`更早的对话，我记得的是这些：${summary}`, recent ? `最近你问过我：${recent}。` : "", "这些都只存在本机。"].filter(Boolean).join("\n");
}

/** 问周报、月报：要点由本机的记录算出来，原样念给他听 */
async function answerReport(text: string, ctx: AgentContext, today: string): Promise<string> {
  const kind: ReportKind = /月/.test(text) ? "month" : "week";
  const lastMonth = toDateKey(new Date(parseDateKey(today).getFullYear(), parseDateKey(today).getMonth() - 1, 15));
  const anchor = /上(?:一|个)?周/.test(text) ? addDays(today, -7) : /上(?:一)?个?月/.test(text) ? lastMonth : today;
  const report = await buildReport(ctx.store, ctx.settings, kind, anchor, ctx.now);
  if (!report) return "这一期还没开始。";
  return [`${report.label}：`, ...report.notes.map((note) => `· ${note}`), `完整的${kind === "week" ? "周报" : "月报"}在「计划 → 更多 → 周报」里，可以来回翻，也能换成按月看。`].join("\n");
}

/** 找过去的记录：只找日程、待办、账目和总结。日记不找，那是助手不读的 */
async function answerSearch(text: string, ctx: AgentContext, today: string): Promise<string> {
  if (/日记/.test(text)) return "日记我不找：助手默认不读日记。要在日记里找什么，到「计划 → 更多 → 回忆」里打开“也搜日记”自己搜，那只在本机进行。";
  const keyword = searchKeyword(text);
  if (!keyword) return "想找什么？告诉我一个词，比如「找一下看牙的记录」，我在日程、待办、账目和总结里找。";
  if (LEDGER_NOUN_RE.test(keyword)) return answerLedger(text, ctx, today);

  const { terms, hits } = await searchLoose(ctx.store, keyword);
  if (!hits.length) return `没找到和「${keyword}」有关的日程、账目或总结。换个词试试（可以少打几个字），或者到「计划 → 更多 → 回忆」里按日期翻一翻。`;

  const word = terms.join(" ");
  const one = (hit: (typeof hits)[number]) => `${fmtDateCN(hit.date)}（${weekdayLabel(hit.date)}）「${hit.title}」${hit.kind === "event" ? `，${hit.status === "done" ? "已完成" : hit.status === "skipped" ? "跳过了" : "还没做"}` : ""}`;
  const lines: string[] = [];
  // 问“上次是什么时候”的，先把最近的一次摆出来
  if (/上次|上一次|最近一次|什么时候|哪天|哪一天|几号|哪次/.test(text)) {
    const latest = hits.find((h) => h.kind === "event") ?? hits[0];
    lines.push(`最近一次是 ${one(latest)}。`);
  }
  lines.push(`和「${word}」有关的记录一共 ${hits.length} 条：`);
  for (const kind of ["event", "transaction", "review"] as const) {
    const group = hits.filter((h) => h.kind === kind).slice(0, 5);
    if (group.length) lines.push(`${SEARCH_KIND_LABELS[kind]}：${group.map(one).join("；")}${group.length < hits.filter((h) => h.kind === kind).length ? " 等" : ""}`);
  }
  return lines.join("\n");
}

/** 问目标做到了哪一步：按日程里备注写着“目标：…”的那些事来算 */
async function answerGoals(ctx: AgentContext, today: string): Promise<string> {
  const goals = await goalProgress(ctx.store, today);
  if (!goals.length) return "现在还没有记下的目标。跟我说一句，比如「这个月想跑 100 公里」；要我拆成几步也可以。";
  const lines = goals.map((g) => {
    if (!g.total) return `· ${g.title}：还没拆出步骤。`;
    if (g.done === g.total) return `· ${g.title}：${g.total} 步都做完了。`;
    const next = g.next ? (g.next.overdue ? `下一步「${g.next.title}」原定 ${fmtDateCN(g.next.date)}，已经过了日子` : `下一步是 ${fmtDateCN(g.next.date)} 的「${g.next.title}」`) : "";
    return `· ${g.title}：${g.total} 步做完了 ${g.done} 步${next ? `，${next}` : ""}`;
  });
  return [`现在的目标有 ${goals.length} 个：`, ...lines, "完整的进展在「计划 → 更多 → 周报」的目标进展里。"].join("\n");
}

/**
 * 把目标拆成几步：步骤由模型给，应用核对日期、排好序，再等用户确认。
 * 返回 null 表示这句话其实是在排某一天的事（“帮我拆一下明天的事”），交给后面的流程
 */
async function answerGoalPlan(text: string, ctx: AgentContext, today: string, hasTransaction: boolean): Promise<{ text: string; actions?: ProposedAction[] } | null> {
  const request = parseGoal(text, today);
  if (!request) {
    if (mentionedDay(text, today)) return null;
    return { text: "我没听出来你想拆的是哪个目标。把目标本身说一遍，比如「三个月内跑完十公里，帮我拆成几步」。" };
  }
  let steps: GoalStep[] | null = null;
  let tried = false;
  // 本机规则拆不了步骤：选了本机模型才让它试，拆不出来就照实说，不替用户编
  if (ctx.settings.ai.provider === "device") {
    ctx.emit({ type: "status", text: "正在用本机模型拆步骤" });
    tried = true;
    try {
      steps = coerceGoalSteps(await deviceGoalSteps(request, today, ctx.settings), request, today);
    } catch (err) {
      if (err instanceof Error && err.message.includes("已取消")) return { text: "已停止，这次没有拆。" };
    }
  }
  const { title, memory } = await trackGoal(ctx.store, request.goal, ctx.settings, ctx.noted);
  const skipped = hasTransaction ? "\n这句话里的账目我没有记，要记的话单独说一次。" : "";
  const fresh = memory && !ctx.noted?.some((m) => sameMemory(m.text, title));
  if (!steps) {
    const why = tried ? "本机模型这次没拆出能用的步骤（它很小，复杂的目标常常拆不好）" : "这件事本机规则做不了：拆步骤要靠模型，我不想替你编几步";
    return {
      text: `${why}。你可以直接告诉我第一步做什么、什么时候做（比如「提醒我周六上午跑 3 公里」），我帮你加成待确认的日程；或者在设置里选择本机模型、云端模型后再试。${fresh ? `\n我先把「${title}」记成了你的一个目标，不想记可以在 设置 → 助手记忆 里删掉。` : ""}${skipped}`,
    };
  }
  return {
    text: `${describeGoalSteps(title, steps, request.deadlineGiven)}${fresh ? `\n我把「${title}」记成了你的一个目标，之后的安排和建议会参考它；不想记可以在 设置 → 助手记忆 里删掉。` : ""}${skipped}`,
    actions: goalActions(title, steps, ctx.settings.reminders.defaultLeadMinutes),
  };
}

// ───────────── 接着上一轮说 ─────────────

type FollowUp =
  | { kind: "plan"; input: string; date: string | undefined }
  | { kind: "query"; query: "schedule" | "health"; date: string }
  | { kind: "rewrite"; text: string }
  | { kind: "unrelated" };

/** 只说了一个日子：“后天呢”“那明天呢”“换成周五”“三天后呢” */
const DAY_ONLY_RE = new RegExp(
  String.raw`^(?:那|那么|要是|如果|换成|改到|改成|换到|挪到|移到|放到|变成)?\s*(?:${DATE_WORD_RE.source})\s*(?:呢|啦|吗|行不行|可不可以|可以吗|又如何|怎么样|如何)?[。！!？?]*$`,
);
/** “再来一次”“换个方案” */
const REDO_RE = /^(?:那|就)?(?:再来|重新|再|换一个|换一种|换个|换种)(?:一次|一份|一个|一种|个|种)?(?:排|安排|计划|方案)?(?:吧|一下|呗)?[。！!]?$/;
/** “再加一个晚上拉伸”“加上背单词” */
const ADD_PREFIX_RE = /^(?:再加一个|再加个|再加|还要加一个|还要加|也加上|顺便加上|顺便加|加上|加一个|加个|加)/;

/**
 * 这句话是不是接着上一轮说的。只认很短的说法：
 * 单说一个日子，或者“再来一次”“再加一件事”。别的都当作新的请求。
 */
function followUp(text: string, last: ChatTurn | undefined, today: string): FollowUp | null {
  if (!last || text.length > 16) return null;
  const t = text.trim();
  const sameDay = () => (last.planDate ? normalizeDateInput(last.planDate, today) : undefined);

  if (DAY_ONLY_RE.test(t)) {
    const date = mentionedDay(t, today);
    // 过去的日子没法再排，也就没什么可接的
    if (!date || date < today) return { kind: "unrelated" };
    if (last.planInput) return { kind: "plan", input: last.planInput, date };
    if (last.query) return { kind: "query", query: last.query, date };
    return { kind: "unrelated" };
  }
  if (REDO_RE.test(t)) return last.planInput ? { kind: "plan", input: last.planInput, date: sameDay() } : { kind: "unrelated" };
  const add = t.match(ADD_PREFIX_RE);
  if (add) {
    const rest = t.slice(add[0].length).trim();
    // “加个待办…”“加个提醒…”是全新的命令，不是接着上一轮
    if (!rest || /^(?:个|一个)?(?:待办|日程|提醒|行程)/.test(rest)) return null;
    return last.planInput ? { kind: "plan", input: `${last.planInput}，${rest}`, date: sameDay() } : { kind: "rewrite", text: rest };
  }
  return null;
}

// ───────────── 路由 ─────────────

/**
 * 按规则把这句话分给对应的处理方式。
 * degraded 是"真实模型失败后改用本地规则"时的失败原因；history 是之前聊过的内容。
 */
export async function runDemoAgent(text: string, ctx: AgentContext, degraded?: string, history: ChatTurn[] = []): Promise<void> {
  const today = toDateKey(ctx.now);
  const aiMode = "demo" as const;
  const context = ctx.insight ? describeContext(ctx.insight) : "";
  // 这句话里记下了关于用户的长期的事：回答末尾告诉他一声
  const noted = ctx.noted?.length ? memoryNote(ctx) : "";
  const answer = (content: string, query?: "schedule" | "health") =>
    ctx.emit({ type: "answer", text: noted ? `${content}\n\n${noted}` : content, aiMode, degraded, ...(context ? { context } : {}), ...(query ? { query } : {}) } satisfies AgentEvent);
  const forward = (e: PlanStreamEvent) => {
    if (e.type === "status" || e.type === "reasoning" || e.type === "error") ctx.emit(e);
  };
  ctx.emit({ type: "status", text: "正在理解你的意思" });

  // 0. 接着上一轮说：“后天呢”“再加一个晚上拉伸”
  const follow = followUp(text, history.at(-1), today);
  if (follow?.kind === "plan") {
    const input = follow.input;
    const { plan, aiMode: planMode, degraded: planDegraded } = await generatePlan(ctx.store, ctx.settings, { text: input, date: follow.date }, forward, ctx.engine);
    ctx.emit({ type: "plan", plan, aiMode: planMode, degraded: planDegraded ?? degraded, input });
    return;
  }
  if (follow?.kind === "query") {
    const word = relativeDateLabel(follow.date, today);
    if (follow.query === "schedule") answer(await answerSchedule(`${word}有什么安排`, ctx, today), "schedule");
    else answer(await answerHealth(`${word}身体数据怎么样`, ctx, today), "health");
    return;
  }
  if (follow?.kind === "unrelated") {
    answer("想问那一天的安排，还是想在那天排点事？直接告诉我就行，比如「后天有什么安排」或「后天下午跑步 30 分钟」。");
    return;
  }
  if (follow?.kind === "rewrite") text = follow.text;

  // 问助手记得自己什么、之前聊过什么
  if (!PLAN_INTENT_RE.test(text) && MEMORY_QUERY_RE.test(text)) {
    answer(answerMemory(ctx));
    return;
  }
  if (!PLAN_INTENT_RE.test(text) && CHAT_HISTORY_RE.test(text)) {
    answer(answerHistory(ctx, history));
    return;
  }

  // 1. 记账。“拆成几步”的话里带着钱（“一个月存 5000 块，拆成几步”），说的是目标，不是一笔账
  const goalPlan = isGoalPlanQuery(text);
  const tx = parseTransactions(text, today);
  if (tx && !goalPlan) {
    const actions: ProposedAction[] = [];
    for (const item of tx.items) {
      const parsed = transactionInputSchema.safeParse(item);
      if (parsed.success) actions.push(transactionAction(parsed.data));
    }
    if (actions.length) {
      const ignored = tx.ignored ? `还有 ${tx.ignored} 句没有金额，我没当成账目；如果是想安排日程，请单独说一次。` : "";
      answer(`帮你记${actions.length > 1 ? `下这 ${actions.length} 笔` : "一笔"}，确认后才写入账本。${ignored}`);
      ctx.emit({ type: "actions", actions, aiMode, degraded });
      return;
    }
  }
  if (LEDGER_ADD_RE.test(text) && !findAmount(text) && !goalPlan) {
    answer("我没看到金额。可以说“午饭 32 元”“打车 15 块”，我会记好等你确认。");
    return;
  }

  // 1.5 目标：问做到了哪一步，或者要拆成几步
  if (isGoalProgressQuery(text) && !goalPlan) {
    answer(await answerGoals(ctx, today));
    return;
  }
  if (goalPlan) {
    const goal = await answerGoalPlan(text, ctx, today, Boolean(tx?.items.length));
    if (goal) {
      answer(goal.text);
      if (goal.actions?.length) ctx.emit({ type: "actions", actions: goal.actions, aiMode, degraded });
      return;
    }
  }

  // 2. 查账
  if (LEDGER_NOUN_RE.test(text) && QUESTION_RE.test(text)) {
    answer(await answerLedger(text, ctx, today));
    return;
  }

  // 3. 问安排
  if (SCHEDULE_QUERY_RE.test(text)) {
    answer(await answerSchedule(text, ctx, today), "schedule");
    return;
  }

  // 4. 问身体数据
  if (HEALTH_WORD_RE.test(text) && HEALTH_QUESTION_RE.test(text) && !PLAN_INTENT_RE.test(text)) {
    answer(await answerHealth(text, ctx, today), "health");
    return;
  }

  // 周报、月报。“这周总结”里也有“总结”两个字，所以要排在看某一天总结的前面
  if (isReportQuery(text)) {
    answer(await answerReport(text, ctx, today));
    return;
  }

  // 5. 看总结
  if (REVIEW_QUERY_RE.test(text) && !PLAN_INTENT_RE.test(text)) {
    answer(await answerReview(text, ctx, today));
    return;
  }

  // 找过去的记录：“上次看牙是什么时候”“帮我找一下体检”
  if (isSearchQuery(text)) {
    answer(await answerSearch(text, ctx, today));
    return;
  }

  // 明确的提醒、带日期时间的任务沿用排程的确认卡片。普通交谈不创建待办。
  if (ctx.settings.ai.provider === "device" && ctx.insight && !isScheduleRequest(text)) {
    ctx.emit({ type: "status", text: "正在用本机模型回答" });
    try {
      const reply = await deviceAnswer(text, ctx.settings, ctx.insight, history);
      ctx.emit({ type: "answer", aiMode: "device", text: noted ? `${reply.text}\n\n${noted}` : reply.text, context: reply.context });
    } catch (error) {
      const reason = error instanceof Error ? error.message : "本机模型暂时不可用";
      if (reason.includes("已取消")) {
        answer("已停止本机回答。");
        return;
      }
      const help = ADVICE_RE.test(text) ? await answerAdvice(ctx) : PATTERNS_RE.test(text)
        ? answerPatterns(ctx) : "仍可用本机规则排日程、记账和查询记录。";
      answer(`${reason}。没有切换到云端。\n${help}`);
    }
    return;
  }

  // 6. 要建议，或者问自己最近的表现
  if (!PLAN_INTENT_RE.test(text) && ADVICE_RE.test(text)) {
    answer(await answerAdvice(ctx));
    return;
  }
  if (!PLAN_INTENT_RE.test(text) && PATTERNS_RE.test(text)) {
    answer(answerPatterns(ctx));
    return;
  }

  // 7. 排计划、建待办
  // 日期说法抹掉后留下的事，才是“排了什么”。存进对话记录，用户接着说“后天呢”时拿它换个日子
  const planInput = text.replace(new RegExp(DATE_WORD_RE.source, "g"), " ").replace(/\s+/g, " ").trim();
  const { plan, aiMode: planMode, degraded: planDegraded } = await generatePlan(ctx.store, ctx.settings, { text }, forward, ctx.engine);
  ctx.emit({ type: "plan", plan, aiMode: planMode, degraded: planDegraded ?? degraded, input: planInput });
  if (!plan.blocks.length && !plan.todos?.length) {
    answer(
      "这句话我没认出具体要做的事。可以这样说：\n· 上午写周报，下午跑步 5 公里，晚上学英语（排一天）\n· 提醒我周五下午 3 点去取快递（加提醒）\n· 记个待办：给妈妈买生日礼物（不限时间，没做完一直留着）\n· 午饭 32，地铁 4 块（记账）\n· 这个月花了多少 / 今天有什么安排 / 昨晚睡了多久（查数据）\n· 找一下看牙的记录 / 上次体检是什么时候（翻过去的记录）\n· 这周总结 / 来份周报（一周、一个月的整体情况）\n· 我的目标进展怎么样（目标做到了哪一步）\n· 三个月内跑完十公里，帮我拆成几步（把目标拆成几步，要用本机模型或云端模型）\n· 给我点建议 / 我最近表现怎么样（按你的记录来答）\n也可以在设置里选择本机模型或云端模型。",
    );
  } else if (noted) {
    // 排出了计划、这句话里又有值得长期记住的事：计划卡片之外单独说一声
    ctx.emit({ type: "answer", text: noted, aiMode, degraded });
  }
}

function isScheduleRequest(text: string): boolean {
  if (/提醒我(?!注意)|待办|排一下|排进|排满|安排一下|帮我安排|帮我规划|加个?日程|记一下|记得去/.test(text)) return true;
  if (/怎么|如何|为什么|建议|能不能|适合|聊聊|心情|感觉|好累|有点累|好烦|难过|开心|谢谢|[吗呢？?]/.test(text)) return false;
  return /安排|计划|规划|提醒|日程|上午|下午|傍晚|晚上|早上|中午|凌晨|点半|[一二三四五六七八九十两\d]点|\d{1,2}[:：]\d{2}/.test(text)
    || DATE_WORD_RE.test(text) || /^(跑步|锻炼|散步|读书|背单词|学习|取快递|开会)/.test(text);
}

/** 这句话里有没有金额（用来区分"记账"和"查账"） */
function findAmount(text: string): boolean {
  return /[\d零一二两三四五六七八九十百千万]/.test(text) && /元|块|毛|角|万|¥|￥/.test(text);
}
