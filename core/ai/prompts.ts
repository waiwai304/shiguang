// 给真实模型用的提示词。上下文用紧凑的可读文本而不是整段 JSON，模型更容易抓住重点。
import type { ChatMessage, ContentPart } from "./client";
import type { ExtractInput, PlanContext, ReviewContext, TrendLite } from "./types";
import { HISTORY_DAYS, SLOT_LABELS, type CompletionStat, type Insight, type Patterns } from "../insight";
import { describeTaste } from "../feedback";
import type { PlanTaste } from "../feedback";
import { describeMemories } from "../memory";
import { categoryLabel, formatYuan } from "../../shared/schemas";
import type { Category, ChatTurn, HealthSummary, MemoryItem, Profile } from "../../shared/schemas";
import { fmtDateCN, fmtMinutes, relativeDateLabel, toDateKey, todayLocal, toMinutes, weekdayLabel } from "../../shared/dates";

function one(value: number | null | undefined, digits = 0): string {
  return value === null || value === undefined ? "无" : value.toFixed(digits);
}

function describeHealth(h: HealthSummary): string {
  const parts: string[] = [];
  if (h.steps !== null) parts.push(`步数 ${h.steps}`);
  if (h.sleepHours !== null) {
    let s = `睡眠 ${one(h.sleepHours, 1)} 小时`;
    if (h.deepSleepHours !== null) s += `（深睡 ${one(h.deepSleepHours, 1)} 小时）`;
    if (h.sleepScore !== null) s += `，睡眠得分 ${h.sleepScore}`;
    parts.push(s);
  }
  if (h.restingHr !== null) parts.push(`静息心率 ${Math.round(h.restingHr)} 次/分`);
  if (h.spo2 !== null) parts.push(`血氧 ${one(h.spo2)}%`);
  if (h.stress !== null) parts.push(`压力 ${one(h.stress)}`);
  if (h.waterMl !== null) parts.push(`饮水 ${h.waterMl} 毫升`);
  if (h.weight !== null) parts.push(`体重 ${one(h.weight, 1)} 公斤`);
  for (const w of h.workouts) {
    const extra = [w.distanceKm ? `${w.distanceKm} 公里` : "", w.avgHr ? `平均心率 ${Math.round(w.avgHr)}` : ""].filter(Boolean);
    parts.push(`已做${w.type} ${Math.round(w.durationMin)} 分钟${extra.length ? `（${extra.join("，")}）` : ""}`);
  }
  return parts.length ? parts.join("；") : "暂无";
}

function describeTrend(trend: TrendLite[], end: string): string {
  const rows = trend.filter((t) => t.steps !== null || t.sleepHours !== null || t.workoutMinutes > 0);
  if (!rows.length) return "暂无";
  return rows
    .slice(-7)
    .map((t) => `${relativeDateLabel(t.date, end)}：步数 ${t.steps ?? "-"}，睡眠 ${one(t.sleepHours, 1)} 小时，运动 ${t.workoutMinutes} 分钟`)
    .join("\n");
}

function describeSpending(s: ReviewContext["spending"]): string {
  const yuan = (cents: number) => formatYuan(cents, false);
  if (!s.expenseCents && !s.incomeCents) return "今天没有记账";
  const parts = [`支出 ${yuan(s.expenseCents)} 元`];
  if (s.incomeCents) parts.push(`收入 ${yuan(s.incomeCents)} 元`);
  if (s.topCategories.length) parts.push(`主要分类：${s.topCategories.map((c) => `${c.category} ${yuan(c.amountCents)} 元`).join("，")}`);
  parts.push(s.monthDailyAverageCents !== null ? `本月到昨天为止的日均支出 ${yuan(s.monthDailyAverageCents)} 元` : "本月此前没有支出记录");
  return parts.join("；");
}

function describeProfile(p: Profile): string {
  const level = { beginner: "入门", intermediate: "进阶", advanced: "高水平" }[p.fitnessLevel];
  const t = p.targets;
  return [
    `- 作息：${p.wakeTime} 起床，${p.sleepTime} 睡觉；工作时间 ${p.workStart}-${p.workEnd}`,
    `- 运动水平：${level}`,
    `- 每日目标：步数 ${t.stepsPerDay}，睡眠 ${t.sleepHours} 小时，学习 ${t.studyMinutesPerDay} 分钟，运动 ${t.workoutMinutesPerDay} 分钟`,
    `- 这段时期的目标：${p.goals.trim() || "未填写"}`,
    `- 习惯与身体情况：${p.habits.trim() || "未填写"}`,
  ].join("\n");
}

const STATUS_WORD: Record<string, string> = { done: "已完成", pending: "未完成", skipped: "已跳过" };

const pct = (s: CompletionStat) => (s.rate === null ? "无记录" : `${Math.round(s.rate * 100)}%（${s.done}/${s.total}）`);

const WEEKDAY = "日一二三四五六";

/** 一件常做的事通常在周几做，写成“周一、周三”；差不多天天做的不用写 */
export function weekdaysLabel(weekdays: number[] | null): string {
  return weekdays?.length ? weekdays.map((d) => `周${WEEKDAY[d]}`).join("、") : "";
}

/** 用户自己的完成规律：排计划和写总结的提示词都用它 */
export function describePatterns(p: Patterns): string {
  if (!p.completion.total) return `过去 ${HISTORY_DAYS} 天还没有足够的记录，看不出规律。`;
  const lines = [
    `过去 ${HISTORY_DAYS} 天里有安排的 ${p.days} 天：一共排了 ${p.completion.total} 项，${p.completion.rate === null ? `完成 ${p.completion.done} 项` : `完成率 ${pct(p.completion)}`}${p.avgPlanned !== null && p.avgDone !== null ? `，平均每天排 ${p.avgPlanned} 项、完成 ${p.avgDone} 项` : ""}。`,
  ];
  const cats = p.byCategory.filter((c) => c.total);
  if (cats.length) lines.push(`按类别：${cats.map((c) => `${categoryLabel(c.category)} ${pct(c)}`).join("，")}。`);
  const slots = p.bySlot.filter((s) => s.total);
  if (slots.length) lines.push(`按开始时间：${slots.map((s) => `${SLOT_LABELS[s.slot]} ${pct(s)}`).join("，")}。`);
  if (p.strong.length || p.weak.length) {
    lines.push(`完成得稳的：${p.strong.map(categoryLabel).join("、") || "暂无"}；总往后拖的：${p.weak.map(categoryLabel).join("、") || "暂无"}。`);
  }
  if (p.habits.length) {
    lines.push(
      `常做的事：${p.habits
        .slice(0, 8)
        .map((h) => {
          const days = weekdaysLabel(h.weekdays);
          return `${h.title}（${h.count} 次${days ? `，多在${days}` : h.weekdays?.length === 0 ? "，差不多每天" : ""}${h.usualStart ? `，通常 ${h.usualStart} 开始` : ""}${h.durationMin ? `、做 ${fmtMinutes(h.durationMin)}` : ""}${h.rate !== null ? `，完成 ${Math.round(h.rate * 100)}%` : ""}）`;
        })
        .join("，")}。`,
    );
  }
  return lines.join("\n");
}

/** 之前的日子没做完的事，写成相对某一天的说法 */
function describeBacklog(backlog: Array<{ date: string; title: string; category: string }>, day: string): string {
  return backlog.map((b) => `${relativeDateLabel(b.date, day)}（${fmtDateCN(b.date)}）「${b.title}」[${categoryLabel(b.category)}]`).join("\n");
}

/** 每次对话之前刚从本机读出来的数据，整段写进助手的提示词 */
export function describeInsight(i: Insight): string {
  const nowMin = i.now.getHours() * 60 + i.now.getMinutes();
  const yuan = (cents: number) => formatYuan(cents, false);
  const sections: string[] = [];

  const s = i.schedule;
  sections.push(`【今天的安排】${fmtDateCN(i.today)}（${weekdayLabel(i.today)}），共 ${s.total} 项${s.total ? `，完成 ${s.done} 项` : ""}`);
  if (s.events.length) {
    const mark: Record<string, string> = { done: "✓", pending: "·" };
    sections.push(
      s.events.map((e) => (e.start ? `${mark[e.status] ?? "·"} ${e.start}-${e.end} ${e.title}${e.status === "done" ? "（已完成）" : toMinutes(e.end) < nowMin ? "（时间已过，还没做）" : ""}` : `· 待办 ${e.title}${e.status === "done" ? "（已完成）" : ""}`)).join("\n"),
    );
    if (s.current) sections.push(`正在进行：「${s.current}」`);
    if (s.next) sections.push(`接下来：${s.next.start}「${s.next.title}」`);
  } else sections.push("今天还没有安排");

  if (i.backlog.length) {
    sections.push(`【之前没做完的】共 ${i.backlog.length} 件\n${describeBacklog(i.backlog, i.today)}`);
  }

  if (i.upcoming.length) {
    const byDay = new Map<string, string[]>();
    for (const u of i.upcoming) byDay.set(u.date, [...(byDay.get(u.date) ?? []), `${u.start} ${u.title}`]);
    sections.push(`【接下来几天已经排好的】\n${[...byDay.entries()].map(([date, items]) => `${relativeDateLabel(date, i.today)}（${fmtDateCN(date)}）：${items.join("；")}`).join("\n")}`);
  }

  if (i.checkins.length) {
    const lines = i.checkins.slice(0, 10).map((h) => `${h.title} · 近七天 ${h.week} 天，连续 ${h.streak} 天，今天${h.done ? "已" : "未"}打卡`);
    sections.push(`【习惯打卡】${lines.join("；")}。未打卡不代表没有做，今天已打卡的习惯不再重复建议。`);
  }
  const h = i.health;
  const health = [`今天：${describeHealth(h.today)}`];
  if (h.week.daysWithData) {
    const w = h.week;
    const parts = [`有数据 ${w.daysWithData} 天`];
    if (w.avgSteps !== null) parts.push(`平均每天 ${Math.round(w.avgSteps).toLocaleString("zh-CN")} 步`);
    if (w.avgSleep !== null) parts.push(`平均睡 ${one(w.avgSleep, 1)} 小时`);
    if (w.workoutMinutes) parts.push(`运动共 ${w.workoutMinutes} 分钟`);
    health.push(`近 7 天：${parts.join("，")}`);
  }
  health.push(`目标：每天 ${h.week.targetSteps} 步、睡 ${h.week.targetSleep} 小时、运动 ${h.week.targetWorkoutMinutes} 分钟、学习 ${h.week.targetStudyMinutes} 分钟`);
  sections.push(`【身体】${health.join("；")}`);

  const sp = i.spending;
  if (sp.count) {
    const parts = [`本月（${Number(sp.month.slice(5))} 月）支出 ${yuan(sp.expenseCents)} 元`];
    if (sp.incomeCents) parts.push(`收入 ${yuan(sp.incomeCents)} 元`);
    parts.push(`共 ${sp.count} 笔`);
    if (sp.topCategories.length) parts.push(`花得最多：${sp.topCategories.map((c) => `${c.category} ${yuan(c.amountCents)} 元（${c.percent}%）`).join("、")}`);
    if (sp.dailyAvgCents !== null) parts.push(`本月日均 ${yuan(sp.dailyAvgCents)} 元`);
    if (sp.lastMonthDailyAvgCents !== null) parts.push(`上个月日均 ${yuan(sp.lastMonthDailyAvgCents)} 元`);
    sections.push(`【账目】${parts.join("；")}`);
  }

  const r = i.reviews;
  if (r.recent.length) {
    const lines = r.recent.map((x) => `${fmtDateCN(x.date)} ${x.score} 分：${x.verdict}${x.advice.length ? `。当时的建议：${x.advice.join("、")}` : ""}`);
    if (r.avgScore !== null && r.recent.length > 1) lines.push(`最近几篇平均 ${r.avgScore} 分`);
    if (r.yesterdayFocus.length) {
      lines.push(`昨天的总结给今天定的重点：${r.yesterdayFocus.join("；")}${r.yesterdayFocusDone !== null ? `（今天已完成其中 ${r.yesterdayFocusDone} 件）` : ""}`);
    }
    sections.push(`【最近的总结】\n${lines.join("\n")}`);
  }

  if (i.patterns.completion.total) sections.push(`【过去 ${HISTORY_DAYS} 天里的规律】\n${describePatterns(i.patterns)}`);
  if (i.inboxPending) sections.push(`【待确认】有 ${i.inboxPending} 条读出来的手机通知还没处理，在「今天」页的“待确认的通知”里，用户问起时可以提醒一句`);
  if (i.memory.length) sections.push(`【关于用户，他自己说过的】这些是长期的，回答和排建议时都要遵守\n${describeMemories(i.memory)}`);
  // 更早对话的摘要不写在这里：助手会把它单独放在最近几轮对话的前面，离对话近一些
  if (i.taste.samples >= 3) sections.push(`【用户对助手给过的建议的取舍】\n${describeTaste(i.taste)}`);
  return sections.join("\n\n");
}

/** 把 "周报" 写成带时长的可读说明，提示词里多处要用。不限时间的待办没有钟点 */
function fmtEvent(e: { start: string; end: string; title: string; category: string; status: string }): string {
  const state = STATUS_WORD[e.status] ?? e.status;
  if (!e.start) return `不限时间 [${categoryLabel(e.category)}] ${e.title}（${state}）`;
  const minutes = Number(e.end.slice(0, 2)) * 60 + Number(e.end.slice(3)) - (Number(e.start.slice(0, 2)) * 60 + Number(e.start.slice(3)));
  return `${e.start}-${e.end}（${fmtMinutes(minutes)}）[${categoryLabel(e.category)}] ${e.title}（${state}）`;
}

const PLAN_SCHEMA = `{
  "date": "YYYY-MM-DD",
  "analysis": "两三句话：你如何理解用户的意思和优先级",
  "dayFocus": "一句话，这一天最重要的事",
  "blocks": [
    { "start": "HH:mm", "end": "HH:mm", "category": "study|work|exercise|other", "title": "不超过 20 字", "note": "可选，一句执行建议", "remindBeforeMin": 10, "eventId": "可选：这一项对应一条已有行程时，原样带回它的编号" }
  ],
  "todos": [
    { "title": "不超过 20 字", "category": "study|work|exercise|other", "note": "可选", "eventId": "可选，同上" }
  ],
  "tips": ["1 到 4 条今天实用的提醒，可以提醒之前没做完的事"],
  "adjustments": "根据身体数据做的调整；没有数据就说明没有数据"
}`;

/** 用户自己说过的话，和对他给过的建议他留下了多少。两样都没有时不占提示词 */
function describePersonal(ctx: { memory?: MemoryItem[]; taste?: PlanTaste | null }): string {
  const parts: string[] = [];
  if (ctx.memory?.length) parts.push(`用户自己说过的偏好、目标和固定安排（排程要遵守；和统计规律不一致时，以他说的为准）：\n${describeMemories(ctx.memory)}`);
  if (ctx.taste && ctx.taste.samples >= 3) parts.push(describeTaste(ctx.taste));
  return parts.join("\n\n");
}

export function planMessages(text: string, ctx: PlanContext): ChatMessage[] {
  const isToday = ctx.date === toDateKey(ctx.now);
  const nowHm = `${String(ctx.now.getHours()).padStart(2, "0")}:${String(ctx.now.getMinutes()).padStart(2, "0")}`;
  const existing = ctx.existing
    .filter((e) => e.status !== "skipped")
    .map((e) => `${e.start}-${e.end} ${e.title}${e.status === "done" ? "（已完成）" : ""}`)
    .join("\n");

  const system = `你是一位懂运动生理和精力管理的个人生活教练，同时是用户的日程管家。用户会用几句口语说出想做的事：说了时间的，你把它排成能执行的时间块；没说时间的，记成不限时间的待办。

排程原则：
1. 只安排用户提到或明确暗示的事，不要凭空增加任务。可以把长任务拆成几段，但不要加新任务。
2. 时间块放在作息时间内，避开已有行程，块之间留 10 分钟缓冲。吃饭、通勤这类必要时间不用单独排出，但排程时要给它们让位。
3. 根据身体数据调整：睡眠不足（少于 6.5 小时）或静息心率明显高于平时，就把高强度运动换成低强度并缩短时长；恢复得好可以按计划进行。
4. 需要专注的学习和工作放在精力好的时段；运动避开饭后一小时和睡前两小时。
5. 已经过去的时间不要再排。可用时间不够就如实说明取舍，把最重要的事排进去。
6. remindBeforeMin 是开始前几分钟提醒：普通事项 10，需要提前出门或准备的（会议、运动、车票）15 到 30。
7. 贴合用户自己的规律：每类事排多少、排在什么时候，参考下面“过去的完成规律”。完成率一直很低的事拆短一点，或换到完成率高的时段；一天排的量别超过用户平时能完成的量。在 analysis 里用一句话说明你据此做的取舍。除非用户提到，否则不要把“之前没做完的事”加进计划，可以放进 tips 提醒。
8. 用户说了时间（钟点或上午、下午这类时段）的事放进 blocks，到点会提醒。没有说时间的事不要替用户编一个时间：放进 todos，它会成为不限时间的待办，不设闹钟，没做完就一直留到后面几天。只有用户明确要你“安排时间”“帮我排一下”时，才给没说时间的事定时间。
9. 日期按收到这句话的日子推算：“三天后”“下周三”“两周后”都要换成具体的 YYYY-MM-DD。

用户画像：
${describeProfile(ctx.profile)}

这一天是 ${ctx.date}（${weekdayLabel(ctx.date)}）。${isToday ? `现在是 ${nowHm}，之后的安排都从现在起算。` : ""}

这天的身体数据：${describeHealth(ctx.health)}

近几天趋势：
${describeTrend(ctx.trend, ctx.date)}

这天已经排好的行程（不要与它们冲突）：
${existing || "暂无"}

用户过去的完成规律（统计到这天之前，排程要贴合它）：
${describePatterns(ctx.patterns)}
${ctx.lastReview ? `\n之前最近的一篇总结（${fmtDateCN(ctx.lastReview.date)}，${ctx.lastReview.score} 分）：当时的建议：${ctx.lastReview.advice.join("、") || "无"}${ctx.lastReview.tomorrowFocus.length ? `；给之后定的重点：${ctx.lastReview.tomorrowFocus.join("；")}` : ""}\n` : ""}${ctx.backlog.length ? `\n之前没做完的事（不要擅自加进计划，可以在 tips 里提醒）：\n${describeBacklog(ctx.backlog, ctx.date)}\n` : ""}${describePersonal(ctx) ? `\n${describePersonal(ctx)}\n` : ""}
只输出一个 JSON 对象，不要输出其他文字。字段如下：
${PLAN_SCHEMA}`;

  return [
    { role: "system", content: system },
    { role: "user", content: text },
  ];
}

const VISION_SCHEMA = `{
  "kind": "health | bill | other",
  "app": "截图来自哪个 App，看不出就留空",
  "date": "YYYY-MM-DD，图里没有日期就留空",
  "metrics": [ { "kind": "steps", "label": "步数", "value": 8532, "unit": "步" } ],
  "workouts": [ { "type": "户外跑步", "durationMin": 35, "distanceKm": 5.12, "avgHr": 142, "maxHr": 168, "calories": 386, "pace": "6分50秒/公里", "steps": 6200, "note": "" } ],
  "bills": [ { "date": "YYYY-MM-DD", "time": "HH:mm", "merchant": "商户或对方", "amount": 30.00, "type": "expense|income", "category": "餐饮|交通|购物|居家|娱乐|医疗|教育|人情|旅行|运动|通讯|工资|奖金|红包|兼职|理财|退款|其他", "account": "微信|支付宝|银行卡|现金|其他" } ],
  "notes": ["看不清或不确定的地方"],
  "summary": "一段话概括这几张图显示了什么",
  "confidence": 0.9
}`;

export function visionMessages(images: Array<{ mime: string; base64: string }>): ChatMessage[] {
  const parts: ContentPart[] = [
    {
      type: "text",
      text: `这些图片是用户的手机截图。先判断它是哪一种：
- health：运动或健康 App（小米运动健康、Keep、悦跑圈、咕咚、Apple 健康）的步数、睡眠、心率、运动记录；
- bill：支付或账单 App（支付宝、微信支付、银行、美团、淘宝订单）的交易记录、账单流水、订单列表；
- other：都不是。

如果同时有身体数据和账目（少见），kind 填 bill，两部分都读。

读身体数据的规则：
1. 只录图里确实出现的数字。看不清、被遮挡、只是从图表上估出来的，不要猜，写进 notes。
2. kind 从这些里选：steps, distance_km, calories, active_calories, sleep_hours, deep_sleep_hours, light_sleep_hours, rem_sleep_hours, sleep_score, resting_hr, avg_hr, max_hr, hrv, spo2, stress, weight, bmi, body_fat, water, floors, stand_hours, other。找不到合适的用 other。
3. 单位换算：睡眠时长用小时，保留两位小数，7 小时 12 分写作 7.2；距离用公里；心率用次/分；血氧填百分数数值，97.5% 写 97.5；体重用公斤；能量用千卡。
4. 一次完整的运动记录（跑步、骑行、力量训练等）放进 workouts，durationMin 是分钟。单次运动里的平均心率、配速不要重复放进 metrics。
5. 同一指标出现多次（今日、本周、详情页）时，优先取“今日”或单次记录的数值。多张图里重复的指标只输出一次。
6. value、durationMin、distanceKm 这些数值字段只填数字本身（JSON 的数字，不要写成字符串，也不要带单位）：步数写 8532，不写“8532 步”；血氧写 97.5，不写“97.5%”；时长写 6.83，不写“6小时50分”。单位写在 unit 里。

读账单的规则：
1. 一行交易就是一条 bills。商户/对方写进 merchant；金额写正数 amount，是支出还是收入看 type（-30.00 是 expense 30，+0.07 是 income 0.07）。
2. 日期按截图上的说法和今天推算成 YYYY-MM-DD：只有“12月9日”没有年份的，用最近的那个 12 月 9 日（今天是 ${todayLocal()}）；“今天”“昨天”同样按今天推算。图里实在没有日期的，date 留空，不要编。
3. 标着“交易关闭”“已关闭”“失败”“已取消”的不算；退款、收益发放、红包按收入（income）记；“等待对方确认收货”这种还没结算的，可以记，但在 notes 里说一句。
4. category 从记账分类里选：支出用 餐饮/交通/购物/居家/娱乐/医疗/教育/人情/旅行/运动/通讯/其他，收入用 工资/奖金/红包/兼职/理财/退款/其他。拿不准填“其他”。
5. account 看截图像哪个 App：支付宝、微信、银行卡、现金、其他。看不出留空。
6. 金额写成 JSON 的数字（30 或 30.5），不要写成字符串，也不要带货币符号。

其他：
- app 填截图来自哪个 App，看不出来留空。
- date 填整张图的主要日期（账单图可留空，逐条写在 bills 里）。
- notes 写看不清、不确定、没读出来的地方；summary 用一两句说这是什么图、读到了什么。
- 不要把整屏文字抄一遍，不要输出手机号、身份证号、银行卡号、验证码。

只输出一个 JSON 对象，不要输出其他文字。字段如下：
${VISION_SCHEMA}`,
    },
  ];
  for (const img of images) {
    parts.push({ type: "image_url", image_url: { url: `data:${img.mime};base64,${img.base64}` } });
  }
  return [{ role: "user", content: parts }];
}

const EXTRACT_SCHEMA = `{
  "isEvent": true,
  "confidence": 0.9,
  "title": "20 字以内的事项名",
  "start": "YYYY-MM-DD HH:mm，认不出时间就留空",
  "end": "YYYY-MM-DD HH:mm 或空",
  "location": "地点或空",
  "category": "study|work|exercise|other",
  "remindBeforeMin": 30,
  "reason": "一句话说明判断依据"
}`;

export function extractMessages(item: ExtractInput): ChatMessage[] {
  const dateKey = toDateKey(item.receivedAt);
  const hh = String(item.receivedAt.getHours()).padStart(2, "0");
  const mm = String(item.receivedAt.getMinutes()).padStart(2, "0");

  const system = `你在帮用户从手机通知里找出需要放进日程的事项。

判断这条通知是否包含"某个时间要做的事"：会议、上课、约见、面试、取件、缴费或提交的截止时间、演出、车次航班、就医预约等。
广告推广、聊天闲聊、验证码、新闻资讯、系统提示都不算事项。

规则：
1. start 写成 YYYY-MM-DD HH:mm。"明天、周三、晚上 8 点、月底前"这类说法，按收到通知的时间推算成具体日期。
2. 只有截止时间的（如"周五前提交"），start 写截止当天 09:00，并在 reason 里说明这是截止时间。
3. 拿不准时间就不要编：isEvent 可以是 true 而 start 留空。
4. category：上课学习 study；工作、作业、缴费提交 work；运动锻炼 exercise；其余 other。
5. remindBeforeMin：需要出门的 60，普通事项 30，没有具体时间就写 30。

只输出一个 JSON 对象，不要输出其他文字。字段如下：
${EXTRACT_SCHEMA}`;

  const user = `收到时间：${dateKey} ${hh}:${mm}（${weekdayLabel(dateKey)}）
来源：${item.sourceApp || "未知"}
标题：${item.title}
正文：${item.text}`;

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

const REVIEW_SCHEMA = `{
  "score": 78,
  "verdict": "一句话总评",
  "sections": [ { "area": "学习|运动|身体|工作|消费", "summary": "结合数据的一两句话", "status": "good|ok|poor" } ],
  "highlights": ["1 到 3 条今天做得好的具体的事"],
  "advice": [ { "title": "建议标题", "detail": "具体怎么做，一两句话" } ],
  "tomorrowFocus": ["明天最值得做的 1 到 3 件事"]
}`;

export function reviewMessages(ctx: ReviewContext): ChatMessage[] {
  const system = `你是用户的私人教练，也是学习和工作效率顾问。根据这一天的数据写一份简短的每日总结。

要求：
1. 语气像一个了解用户的朋友：具体、诚实、可执行。不堆砌套话，不夸大，也不指责。
2. sections 固定写五个领域，顺序是：学习、运动、身体、工作、消费。没有数据的领域如实说没有数据。
3. 涉及身体数据只提生活方式层面的建议，不做任何诊断，不提疾病名称。
4. 消费部分只客观描述，和本月日均对比时用平和的语气，不评判、不指责。
5. score 是综合分：完成情况占一半，身体状态（睡眠、步数、运动量）占一半。
6. advice 给 2 到 3 条，每条都要能明天就做到。
7. 和最近几天比：分数是进步还是退步要说出来。最近几篇总结里已经提过、却一直没有改善的建议，不要原样重复，换一个更小、更具体的做法。
8. 结合长期的规律：哪一类事完成率一直低、哪个时段表现好，在对应领域的总结里点明，并给出贴合这个人的建议。
9. 用户画像，供你判断合理的目标：
${describeProfile(ctx.profile)}
${describePersonal(ctx) ? `\n${describePersonal(ctx)}\n` : ""}
只输出一个 JSON 对象，不要输出其他文字。字段如下：
${REVIEW_SCHEMA}`;

  const user = `日期：${ctx.date}（${relativeDateLabel(ctx.date)}）
整体完成率：${ctx.percent}%（完成 ${ctx.doneCount}/${ctx.totalCount} 项）

当天行程：
${ctx.events.map(fmtEvent).join("\n") || "没有安排"}

分类统计：
${ctx.byCategory.map((c) => `${categoryLabel(c.category)}：计划 ${fmtMinutes(c.plannedMin)}，完成 ${fmtMinutes(c.doneMin)}，${c.doneCount}/${c.totalCount} 项`).join("\n") || "无"}

身体数据：${describeHealth(ctx.health)}

当天消费：${describeSpending(ctx.spending)}

近几天趋势：
${describeTrend(ctx.trend, ctx.date)}

昨天总结里给今天定下的重点：
${ctx.yesterdayFocus.length ? ctx.yesterdayFocus.join("；") : "无"}

之前几天的总结（由近到远）：
${ctx.recentReviews.map((r) => `${fmtDateCN(r.date)} ${r.score} 分：${r.advice.length ? `当时的建议：${r.advice.join("、")}` : "没有建议"}`).join("\n") || "无"}

这几天之前，用户自己的完成规律：
${describePatterns(ctx.patterns)}`;

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

// ───────────── 对话摘要 ─────────────

const SUMMARY_SCHEMA = `{
  "summary": "更新后的完整摘要，200 字以内，用“用户”来称呼对方",
  "memories": [ { "kind": "preference|fact|goal|routine", "text": "一句话，主语是事情本身，不带“我”，例如 不喜欢早上开会" } ]
}`;

/** 把新的一段对话并进旧摘要，顺带挑出新出现的长期偏好 */
export function summarizeMessages(old: string, turns: ChatTurn[]): ChatMessage[] {
  const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
  const lines = turns.flatMap((t) => {
    const extras = t.produced.map((p) => (p === "plan" ? "（这一轮助手给出了一份计划草案）" : "（这一轮助手给出了待确认的记账或日程）")).join("");
    return [`用户：${clip(t.user, 300)}`, `助手：${clip(t.assistant, 400)}${extras}`];
  });
  const system = `你在帮一个私人助手维护它的“对话摘要”。助手每次只带得上最近几轮对话，更早的会压成一段话存着，所以摘要里要留对以后有用的事实：用户定下的安排和决定、正在推进的事、他说过的偏好与目标、还没解决的问题。寒暄、重复的话、过去就失效的细节都不要。

把下面新增的几轮并进旧摘要，输出更新后的完整摘要。再从新增的几轮里挑出新出现的、长期有效的事（偏好习惯、个人情况、目标、固定安排）放进 memories：一次性的日程和待办不算，没有就给空数组。

只输出一个 JSON 对象，不要输出其他文字。字段如下：
${SUMMARY_SCHEMA}`;
  const user = `旧摘要：\n${old || "（还没有）"}\n\n新增的对话：\n${lines.join("\n")}`;
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

// ───────────── 每日推荐 ─────────────

/** 本机按记录挑出来的一件“可以参考的事” */
export interface DailyHint {
  title: string;
  category: Category;
  /** 本机想把它放在什么时候；不限时间的为 null */
  when: string | null;
  /** 为什么是它 */
  why: string;
  /** 对应一条已有行程时的编号 */
  eventId?: string;
}

export interface DailyPromptInput {
  now: Date;
  date: string;
  insight: Insight;
  hints: DailyHint[];
  /** 连待办在内最多排几项 */
  capacity: number;
  /** 第几版 */
  variant: number;
}

/** 用户刚打开应用时，请模型照着他自己的记录排一版今天的建议 */
export function dailyMessages(input: DailyPromptInput): ChatMessage[] {
  const { now, date, insight, hints, capacity, variant } = input;
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const system = `你是「拾光」，装在用户自己手机里的私人生活助手。现在是 ${date}（${weekdayLabel(date)}）${hhmm}。用户刚打开应用，你照着他自己的记录，替他把今天剩下的时间排一版建议。他会逐项过目、确认之后才写进日程，所以可以放开排，但每一项都要有依据。

怎么排：
1. 只从下面“可以参考的事”里挑，不要凭空加任务。有时间的一共不超过 ${capacity} 项：他平时一天也就完成这么多。
2. 用户自己说过的话（见【关于用户，他自己说过的】）优先于统计出来的规律；【用户对助手给过的建议的取舍】里写了基本都会被去掉的时段，别往那里排。
3. 昨天的总结给今天定的重点、一直没做完的待办，先排进去。
4. 已经过去的时间不要再排；避开今天已经排好的行程；时间块之间留 10 分钟。
5. “对应行程”那一栏带编号的，把编号原样写进这一项的 eventId：确认后是给那条已有的行程定上今天的时间，不会再新建一条。没给编号的不要自己编。
6. 一时找不到合适时间的放进 todos（不限时间的待办）。不带 eventId 的新待办不要超过 2 条。
7. 每一项的 note 用一句话写清楚为什么是它、为什么是这个时间，比如“你通常周三 10:00 做这件事”“原定 12 月 5 日，一直没做完”。
8. analysis 里交代你取舍的依据；没排进去、但值得提一句的事放进 tips。
9. 涉及身体数据只谈作息、运动强度，不做诊断，不提疾病名称。
10. 用简体中文。${variant > 1 ? `\n11. 用户已经看过前面 ${variant - 1} 版，这一版换个思路：换顺序、换时段，或者少排一点。` : ""}

${describeInsight(insight)}

可以参考的事（本机按记录挑出来的，大致按要紧程度排）：
${hints.map((h, n) => `${n + 1}. [${categoryLabel(h.category)}] ${h.title}${h.when ? ` · 想放在 ${h.when}` : " · 不限时间"}${h.eventId ? ` · 对应行程 ${h.eventId}` : ""} · ${h.why}`).join("\n") || "（没有）"}

只输出一个 JSON 对象，不要输出其他文字。date 用 ${date}。字段如下：
${PLAN_SCHEMA}`;
  return [
    { role: "system", content: system },
    { role: "user", content: `请给出 ${date} 的安排建议。` },
  ];
}
