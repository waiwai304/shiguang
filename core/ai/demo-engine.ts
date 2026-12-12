// 演示引擎：不联网、不调模型。
// 排程用规则引擎，识图返回示例数据，通知识别和每日总结按数据用规则生成。
import type { CategoryProgress, PlanStreamEvent } from "../../shared/api";
import type { Category, Extraction, Review, VisionResult, VisionWorkout } from "../../shared/schemas";
import { categoryLabel, formatYuan } from "../../shared/schemas";
import { fmtMinutes, normalizeDateInput, normalizeTimeInput, toDateKey, toMinutes } from "../../shared/dates";
import { formatHealthValue, hasHealthData } from "../../shared/health";
import { HISTORY_DAYS, SLOT_LABELS, focusTitle, normTitle } from "../insight";
import { buildDemoPlan, emptyPlanDraft } from "./demo-plan";
import { NOTIFICATION_EVENT_RE, NOTIFICATION_IGNORE_RE, NOTIFICATION_TIMED_EVENT_RE, normalizeClock } from "./rules";
import { readNumber } from "../agent/parse";
import type { Engine, ExtractInput, PlanContext, ReviewContext } from "./types";

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const pad = (n: number) => String(n).padStart(2, "0");

// ───────────── 识图：示例数据 ─────────────

const SAMPLE_WORKOUT: VisionWorkout = {
  type: "户外跑步",
  durationMin: 32,
  distanceKm: 4.6,
  avgHr: 146,
  maxHr: 171,
  calories: 318,
  pace: "6分57秒/公里",
  steps: 5210,
  note: "",
};

/** 演示模式读不了真实图片，返回一份模拟"小米运动健康首页"的解析结果 */
export function sampleVisionResult(): VisionResult {
  return {
    kind: "health",
    app: "示例数据",
    date: "",
    bills: [],
    metrics: [
      { kind: "steps", label: "步数", value: 8634, unit: "步" },
      { kind: "distance_km", label: "行走距离", value: 6.12, unit: "公里" },
      { kind: "calories", label: "总消耗", value: 412, unit: "千卡" },
      { kind: "active_calories", label: "活动消耗", value: 236, unit: "千卡" },
      { kind: "sleep_hours", label: "睡眠时长", value: 6.83, unit: "小时", detail: { 入睡: "23:48", 醒来: "06:50" } },
      { kind: "deep_sleep_hours", label: "深睡", value: 1.42, unit: "小时" },
      { kind: "sleep_score", label: "睡眠得分", value: 78, unit: "分" },
      { kind: "resting_hr", label: "静息心率", value: 58, unit: "次/分" },
      { kind: "spo2", label: "血氧", value: 98, unit: "%" },
      { kind: "stress", label: "压力指数", value: 32, unit: "" },
    ],
    workouts: [SAMPLE_WORKOUT],
    notes: ["演示模式没有调用识图模型，以上是示例结果。在设置里填入 AI Key 后，才会真正读取图片里的数字。"],
    summary: "示例：小米运动健康首页。今日步数 8634，昨晚睡眠 6 小时 50 分，另有一次 4.6 公里的户外跑步。",
    confidence: 0,
  };
}

// ───────────── 通知提取：规则 ─────────────

const PLACE_SUFFIX =
  "会议室|教室|门口|楼下|大厅|机场|医院|大厦|大楼|中心|广场|校区|食堂|操场|酒店|银行|网点|药店|社区|活动室|实验室|报告厅|体育馆|健身房|游泳馆|车站|地铁站|火车站|汽车站|公园|写字楼|产业园|科技园|园区|门诊|诊所|药房";
/** "地点：X" 且 X 以常见地点词结尾；地点内部允许有空格，比如 "3 楼 会议室" */
const PLACE_RE = new RegExp(`(?:地点|地址)\\s*(?:在|是|位于)?\\s*[:：]?\\s*([^\\s，,。；;（）()](?:(?!的)[^，,。；;（）()]){0,13}?(?:${PLACE_SUFFIX}))`);
/** "在 X 会议室"；"现在开会"这类后面没有地点词的不会命中 */
const PLACE_AT_RE = new RegExp(`在\\s*([^\\s，,。；;（）()](?:(?!的)[^，,。；;（）()]){0,14}?(?:${PLACE_SUFFIX}))`);
/** "地点在一教 301" 这种不带常见地点词的：取到第一个分隔符为止，后面可以跟房间号 */
const PLACE_LOOSE_RE = /(?:地点|地址)\s*(?:在|是|位于)?\s*[:：]?\s*([^\s，,。；;（）()]{2,8}(?:\s+[A-Za-z0-9#-]{1,6})?)/;

function findLocation(text: string): string {
  const match = text.match(PLACE_RE) ?? text.match(PLACE_AT_RE) ?? text.match(PLACE_LOOSE_RE);
  return (match?.[1] ?? "").trim();
}
/** 日期、时段加钟点的各种写法，起事项名时要去掉 */
const TIME_EXPR_RE =
  /(?:大后天|后天|明天|今天|今晚|明晚|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{4}-\d{1,2}-\d{1,2})?\s*(?:凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜间|睡前)?\s*\d{1,2}\s*(?:[:：]\s*\d{1,2}|\s*点(?:\s*\d{1,2}\s*分|\s*半)?)|大后天|后天|明天|今天|今晚|明晚|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?/g;

/** 只有时段词时，先按这个时段的开头算 */
const PERIOD_START: Record<string, number> = { 凌晨: 6 * 60, 早上: 9 * 60, 早晨: 9 * 60, 上午: 9 * 60 + 30, 中午: 12 * 60, 下午: 15 * 60, 傍晚: 18 * 60, 晚上: 19 * 60 + 30, 夜间: 20 * 60, 睡前: 22 * 60 };

interface When {
  date: string;
  time: string | null;
  exact: boolean;
  basis: string;
}

/** “半小时后”“十分钟后”“1个半小时后”一类的说法：多少分钟以后；不是这种说法返回 null */
function minutesLater(text: string): number | null {
  const hourAndHalf = text.match(/(\d+)\s*个?半小时后/);
  if (hourAndHalf) return Number(hourAndHalf[1]) * 60 + 30;
  if (/半(?:个)?小时后/.test(text)) return 30;
  const minutes = text.match(/(\d+|[零〇一二两三四五六七八九十]{1,3})\s*分钟后/);
  if (minutes) return readNumber(minutes[1]);
  const hours = text.match(/(\d+|[零〇一二两三四五六七八九十]{1,3})(?:\.\d+)?\s*(?:个)?小时后/);
  const n = hours ? readNumber(hours[1]) : null;
  return n === null ? null : n * 60;
}

/** 从通知文本里找出时间。找不到就如实返回 time 为 null，不编一个 */
function findWhen(text: string, received: Date): When {
  const today = toDateKey(received);
  const nowMin = received.getHours() * 60 + received.getMinutes();
  const at = (d: Date, basis: string): When => ({ date: toDateKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, exact: true, basis });

  const later = minutesLater(text);
  if (later !== null) return at(new Date(received.getTime() + later * 60_000), "按收到通知的时间往后推算");

  const dateWord = text.match(/大后天|后天|明天|今天|今晚|明晚|(?:本|这|下)?(?:周|星期)[一二三四五六日天]|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|\d{4}-\d{1,2}-\d{1,2}/)?.[0];
  let day = dateWord ? normalizeDateInput(dateWord.replace("今晚", "今天").replace("明晚", "明天"), today) : today;

  const clock = text.match(/(凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜间|睡前)?\s*(\d{1,2})\s*[点:：]\s*(半|\d{1,2})?\s*分?/);
  if (clock) {
    const hour = Number(clock[2]);
    const minute = clock[3] === "半" ? "30" : clock[3] ?? "00";
    let time = normalizeTimeInput(`${clock[1] ?? ""}${hour}:${minute}`);
    // 没写时段的小钟点：半夜几点基本都指下午或晚上；当天已经过了也按下午算
    if (!clock[1] && time && hour < 8 && (hour <= 5 || (day === today && toMinutes(time) <= nowMin))) time = normalizeTimeInput(`${hour + 12}:${minute}`);
    if (!dateWord && time && day === today && toMinutes(time) <= nowMin) day = normalizeDateInput("明天", today);
    // 说明里写换算出来的钟点，不照抄原文：“八点半”这时已经改写成了“8点30分”，照抄反而对不上
    const written = time ?? clock[0].trim();
    const basis = dateWord
      ? `通知里写了"${dateWord}"，钟点是 ${written}`
      : time && time !== normalizeTimeInput(`${hour}:${minute}`)
        ? `通知里只写了 ${hour} 点，没写上午还是下午，按 ${time} 算`
        : `通知里只写了钟点 ${written}，没写哪一天，按最近的一个算`;
    return { date: day, time, exact: true, basis };
  }

  const period = text.match(/凌晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜间|睡前/)?.[0];
  if (period) {
    const start = PERIOD_START[period] ?? 9 * 60;
    const time = `${pad(Math.floor(start / 60))}:${pad(start % 60)}`;
    if (!dateWord && day === today && toMinutes(time) <= nowMin) day = normalizeDateInput("明天", today);
    return { date: day, time, exact: false, basis: `通知里只写了"${period}"，先按这个时段的开头算，你可以再改` };
  }
  if (dateWord) {
    const isDeadline = /截止|之前|以前|前发|前交|前提交|前完成|前给|前还|前到|(?:周|星期)[一二三四五六日天]前|月底前|年底前/.test(text);
    return { date: day, time: "09:00", exact: false, basis: `通知里只写了"${dateWord}"，先按上午 9 点算${isDeadline ? "（这是截止时间）" : ""}` };
  }
  return { date: day, time: null, exact: false, basis: "通知里没有能识别的时间，需要你手动补上" };
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 去掉时间表达、艾特、地点和客套话，留下能当事项名的短语 */
function cleanForTitle(s: string, location: string): string {
  let out = s
    .replace(/【[^】]*】/g, "")
    .replace(/@[^\s，,。；;]+/g, "")
    .replace(TIME_EXPR_RE, " ");
  if (location) out = out.replace(new RegExp(`^\\s*(?:在|到|去)\\s*${escapeRegExp(location)}`), " ");
  return out
    .replace(/^(?:\s|请问|请|各位|大家|同学们|小伙伴们|你的|您|麻烦|记得|务必|准时|谢谢)+/, "")
    .replace(/\s+/g, " ")
    // 截止类通知结尾的"周五前发我"对事项名没有用
    .replace(/(?:之前|以前|前)?\s*(?:发我|发给我|交给?我|给我|发给\S*|提交|上交|交)$/, "")
    .trim();
}

/** 取件码、订单号这类是凭证，不是要做的事 */
const NOT_A_TASK_RE = /^(?:取件码|验证码|订单号|快递单号|运单号|取件时间|取件地址)/;

/** 通知标题往往是群名或发信人，所以优先从正文里找含事项的分句来当事项名。eventRe 用来认哪个分句说的是这件事 */
function makeTitle(title: string, text: string, location: string, eventRe: RegExp = NOTIFICATION_EVENT_RE): string {
  /** "高等数学考试时间为" 这类句子，尾巴上的虚词和"时间"都不属于事项名 */
  const trimTail = (s: string) => {
    let out = s.trim();
    for (let i = 0; i < 3; i += 1) {
      const next = out.replace(/(?:为|是|将|定于|定在|安排在|时间|安排)$/, "").trim();
      if (next === out) break;
      out = next;
    }
    return out;
  };
  const clauses = text
    .split(/[。！!？?\n；;：]/)
    .flatMap((sentence) => sentence.split(/[，,]/))
    .map((clause) => trimTail(cleanForTitle(clause, location)))
    .filter((clause) => eventRe.test(clause) && clause.length >= 2 && !NOT_A_TASK_RE.test(clause));
  // "快递已到 X" 说成 "到 X 取快递" 更像一件要做的事
  const parcel = clauses.find((clause) => /^快递已到/.test(clause));
  if (parcel) return `到${parcel.replace(/^快递已到/, "")}取快递`.slice(0, 20);
  // 几个分句都像事项时取最短的那个，它通常最具体：是"高等数学考试"，而不是"关于……考试安排的通知"
  const fromBody = [...clauses].sort((a, b) => a.length - b.length)[0];
  return fromBody ?? (trimTail(cleanForTitle(title, location)).slice(0, 20) || "通知里的事项");
}

function ruleCategory(full: string): Category {
  if (/(运动|跑步|健身|训练|羽毛球|篮球|足球|瑜伽|游泳|马拉松|骑行)/.test(full)) return "exercise";
  if (/(上课|开课|课程|考试|测验|作业|学习|培训|讲座|答辩|开题|复习)/.test(full) && !/(部门|项目|组|工作)例会/.test(full)) return "study";
  // 取件、缴费、看病、聚会是生活琐事，不算工作
  if (/(快递|取件|驿站|包裹|外卖|缴费|还款|挂号|就诊|生日|聚会|聚餐|车票|航班|值机|酒店)/.test(full) && !/(报销|发票|合同|客户|领导|同事|加班|值班)/.test(full)) return "other";
  if (NOTIFICATION_EVENT_RE.test(full) || /上班|打卡|到岗|签到|交班/.test(full)) return "work";
  return "other";
}

function ruleExtract(item: ExtractInput): Extraction {
  // “八点半”“十点二十”先写成阿拉伯数字，后面的规则只认这种
  const full = normalizeClock(`${item.title}\n${item.text}`.trim());
  const notEvent: Extraction = { isEvent: false, confidence: 0.9, title: "", start: "", end: "", location: "", category: "other", remindBeforeMin: 30, reason: "" };

  if (!full) return { ...notEvent, reason: "通知内容为空" };
  if (NOTIFICATION_IGNORE_RE.test(full)) return { ...notEvent, reason: "看起来是验证码、推广或系统提示，不是要做的事" };
  const hasEventWord = NOTIFICATION_EVENT_RE.test(full);
  // 只提到了“上班”“打卡”这类词：得有具体的钟点才算一件要安排的事
  const timedOnly = !hasEventWord && NOTIFICATION_TIMED_EVENT_RE.test(full);
  if (!hasEventWord && !timedOnly) return { ...notEvent, confidence: 0.7, reason: "没有找到会议、约见、截止、出行这类事项" };

  const when = findWhen(full, item.receivedAt);
  if (timedOnly && !when.exact) return { ...notEvent, reason: "提到了上班、打卡这类事，但没有写明具体时间" };
  const location = findLocation(full);
  return {
    isEvent: true,
    confidence: when.time === null ? 0.55 : when.exact ? 0.92 : 0.78,
    title: makeTitle(item.title, normalizeClock(item.text), location, timedOnly ? NOTIFICATION_TIMED_EVENT_RE : NOTIFICATION_EVENT_RE),
    start: when.time ? `${when.date} ${when.time}` : "",
    end: "",
    location,
    category: ruleCategory(full),
    remindBeforeMin: /航班|高铁|火车|动车|登机|出发/.test(full) ? 60 : 30,
    reason: `${when.basis}。这是演示引擎按规则判断的，接入 AI Key 后会更准。`,
  };
}

// ───────────── 每日总结：规则 ─────────────

function statusBy(done: number, planned: number): "good" | "ok" | "poor" {
  if (planned <= 0) return "ok";
  const ratio = done / planned;
  return ratio >= 0.8 ? "good" : ratio >= 0.4 ? "ok" : "poor";
}

export function ruleReview(ctx: ReviewContext): Review {
  const h = ctx.health;
  const targets = ctx.profile.targets;
  const by = Object.fromEntries(ctx.byCategory.map((c) => [c.category, c])) as Record<string, CategoryProgress | undefined>;
  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
  const hasData = hasHealthData(h);

  const completion = ctx.totalCount ? ctx.percent / 100 : 0.6;
  const stepsOk = h.steps === null ? 0.5 : clamp01(h.steps / Math.max(1, targets.stepsPerDay));
  const sleepOk = h.sleepHours === null ? 0.5 : clamp01(h.sleepHours / Math.max(1, targets.sleepHours));
  const moveGoal = Math.max(1, targets.workoutMinutesPerDay);
  const exerciseRatio = clamp01((by.exercise?.doneMin ?? 0) / Math.max(1, by.exercise?.plannedMin ?? 1));
  const moveOk = h.workoutMinutes > 0 ? clamp01(h.workoutMinutes / moveGoal) : hasData || by.exercise ? exerciseRatio : 0.5;
  const score = Math.round(completion * 50 + (stepsOk * 30 + sleepOk * 40 + moveOk * 30) * 0.5);

  const plannedLine = (label: string, c?: CategoryProgress) =>
    !c || c.totalCount === 0 ? `${label}今天没有安排。` : `计划 ${fmtMinutes(c.plannedMin)}，实际完成 ${fmtMinutes(c.doneMin)}（${c.doneCount}/${c.totalCount} 项）。`;

  const pendingExercise = ctx.events.filter((e) => e.category === "exercise" && e.status === "pending").map((e) => e.title);
  let moveLine = h.workoutCount
    ? `完成 ${h.workoutCount} 次运动共 ${fmtMinutes(h.workoutMinutes)}（${[...new Set(h.workouts.map((w) => w.type))].join("、")}），${h.workoutMinutes >= moveGoal ? "达到" : "未到"}每日 ${moveGoal} 分钟的目标。`
    : "今天没有运动记录。";
  if (!h.workoutCount && pendingExercise.length) moveLine += `计划里的「${pendingExercise.join("」「")}」没有完成。`;

  const sleeps = ctx.trend.map((x) => x.sleepHours).filter((v): v is number => v !== null);
  const avgSleep = sleeps.length ? sleeps.reduce((a, b) => a + b, 0) / sleeps.length : null;
  const bodyParts: string[] = [];
  if (h.sleepHours === null) bodyParts.push("没有睡眠数据");
  else bodyParts.push(`昨晚睡了 ${formatHealthValue("sleep_hours", h.sleepHours)}，${h.sleepHours >= targets.sleepHours ? "达到" : "没到"} ${targets.sleepHours} 小时的目标`);
  if (avgSleep !== null && h.sleepHours !== null && sleeps.length >= 3) {
    bodyParts[0] += h.sleepHours < avgSleep - 0.5 ? `，比近几天平均少 ${(avgSleep - h.sleepHours).toFixed(1)} 小时` : "，和近几天差不多";
  }
  if (h.restingHr !== null) bodyParts.push(`静息心率 ${Math.round(h.restingHr)} 次/分`);
  if (h.steps !== null) bodyParts.push(`走了 ${h.steps.toLocaleString("zh-CN")} 步（目标 ${targets.stepsPerDay.toLocaleString("zh-CN")}）`);

  // 消费：和本月此前的日均支出比一比
  const spend = ctx.spending;
  const yuan = (cents: number) => formatYuan(cents, false);
  let spendLine: string;
  let spendStatus: "good" | "ok" | "poor" = "ok";
  let overspent = false;
  if (!spend.expenseCents && !spend.incomeCents) {
    spendLine = "今天没有记账。";
  } else {
    const top = spend.topCategories.slice(0, 2).map((c) => `${c.category} ${yuan(c.amountCents)} 元`).join("、");
    spendLine = `支出 ${yuan(spend.expenseCents)} 元${spend.incomeCents ? `，收入 ${yuan(spend.incomeCents)} 元` : ""}${top ? `，主要是${top}` : ""}`;
    const avg = spend.monthDailyAverageCents;
    if (avg !== null && avg > 0) {
      const ratio = spend.expenseCents / avg;
      spendLine += ratio <= 1.1 ? `，和本月日均（${yuan(avg)} 元）差不多。` : ratio <= 1.6 ? `，比本月日均（${yuan(avg)} 元）高一些。` : `，明显高于本月日均（${yuan(avg)} 元）。`;
      spendStatus = ratio <= 1.1 ? "good" : ratio <= 1.6 ? "ok" : "poor";
      overspent = ratio > 1.6;
    } else {
      spendLine += "。";
    }
  }

  const doneTitles = ctx.events.filter((e) => e.status === "done").map((e) => e.title);
  const pendingTitles = ctx.events.filter((e) => e.status === "pending").map((e) => e.title);
  const highlights: string[] = [];
  if (doneTitles.length) highlights.push(`按计划完成了「${doneTitles.slice(0, 3).join("」「")}」`);
  // 昨天的总结说今天要先做的事，做到了就点出来
  const followed = ctx.yesterdayFocus.map(focusTitle).filter((f) => doneTitles.some((t) => normTitle(t) === normTitle(f)));
  if (followed.length) highlights.unshift(`做到了昨天定下的重点「${followed[0]}」`);
  if (h.workoutCount && h.workoutMinutes >= moveGoal) highlights.push(`运动 ${fmtMinutes(h.workoutMinutes)}，达到每日目标`);
  if (h.steps !== null && h.steps >= targets.stepsPerDay) highlights.push(`走了 ${h.steps} 步，超过每日目标`);
  if (h.sleepHours !== null && h.sleepHours >= targets.sleepHours) highlights.push(`睡满 ${formatHealthValue("sleep_hours", h.sleepHours)}，恢复充分`);
  if (!highlights.length) highlights.push("今天节奏不快，能坚持记录下来就已经在往前走了");

  // 和最近几篇总结对照：分数有没有进步，同样的建议是不是已经说过
  const recent = ctx.recentReviews;
  const recentScores = recent.slice(0, 6).map((r) => r.score).filter((n) => n > 0);
  const recentAvg = recentScores.length >= 2 ? Math.round(recentScores.reduce((a, b) => a + b, 0) / recentScores.length) : null;
  const lastTwo = recent.slice(0, 2);
  /** 最近两篇总结里，有没有一条建议是这样开头的 */
  const saidRecently = (...prefixes: string[]) => lastTwo.some((r) => r.advice.some((title) => prefixes.some((p) => title.startsWith(p))));
  /** 这件事最近两篇总结里是不是已经提过 */
  const naggedAbout = (title: string) => lastTwo.some((r) => r.advice.some((a) => a.includes(`「${title}」`)));

  const advice: Array<{ title: string; detail: string }> = [];
  if (h.sleepHours !== null && h.sleepHours < targets.sleepHours - 0.5) {
    advice.push(
      saidRecently("今晚早点休息", "睡前只改一件事")
        ? { title: "睡前只改一件事", detail: `最近几天都睡得不够（昨晚 ${formatHealthValue("sleep_hours", h.sleepHours)}）。今晚不定大目标：比昨晚提前 15 分钟放下手机上床就算做到。` }
        : { title: "今晚早点休息", detail: `昨晚只睡了 ${formatHealthValue("sleep_hours", h.sleepHours)}。今晚比平时提前半小时上床，睡前一小时别看手机。` },
    );
  }
  if (pendingTitles.length) {
    advice.push(
      naggedAbout(pendingTitles[0])
        ? { title: `「${pendingTitles[0]}」只做 5 分钟`, detail: "这件事前几天就提过，一直没动。明天把它排在第一件，只做 5 分钟版本；实在不想做，就明确说挪到哪天，别一直挂着。" }
        : { title: `给「${pendingTitles[0]}」留个小口子`, detail: "这件事今天没做完。明天先做 10 分钟版本，开了头往往就能继续。" },
    );
  }
  // 长期完成率低、今天又没做完的类别：按规律给一个更小的做法
  const weakNow = ctx.byCategory.find((c) => (ctx.patterns.weak as string[]).includes(c.category) && c.doneCount < c.totalCount);
  if (weakNow) {
    const stat = ctx.patterns.byCategory.find((c) => c.category === weakNow.category);
    const best = ctx.patterns.bySlot.filter((s) => s.total >= 3 && s.rate !== null).sort((a, b) => b.rate! - a.rate!)[0];
    advice.push({
      title: `${categoryLabel(weakNow.category)}的事拆小一点`,
      detail: `过去 ${HISTORY_DAYS} 天里，${categoryLabel(weakNow.category)}类的事只完成了 ${Math.round((stat?.rate ?? 0) * 100)}%，今天也没做完。明天这类事一次只排 30 分钟${best ? `，放在${SLOT_LABELS[best.slot]}，你在这个时段完成得最好` : ""}。`,
    });
  }
  if (h.steps !== null && h.steps < targets.stepsPerDay) {
    advice.push(
      saidRecently("补上大约", "把走路固定")
        ? { title: "把走路固定到一个时间", detail: "最近几天步数都没到目标。明天定一个固定的时间走 15 分钟，比如午饭后或晚饭后，大约就是 1500 步。" }
        : { title: `补上大约 ${targets.stepsPerDay - h.steps} 步`, detail: "饭后快走 15 分钟约 1500 步，通勤提前一站下车也能补上。" },
    );
  }
  if (!h.workoutCount && h.sleepHours !== null && h.sleepHours >= 6.5) {
    advice.push(
      saidRecently("明天动一动", "运动从")
        ? { title: "运动从 10 分钟开始", detail: "最近几天都没有动。明天只做 10 分钟：一组拉伸，或者下楼走一圈，先让身体记住这个时间。" }
        : { title: "明天动一动", detail: "今天没有运动，睡眠是够的。明天从 20 分钟快走或一组拉伸开始就好。" },
    );
  }
  if (!hasData) advice.push({ title: "同步手表数据", detail: "今天没有身体数据。把小米运动健康的截图发给我，明天的总结会更准确。" });
  if (overspent) advice.push({ title: "明天收紧一点", detail: "今天花得比平时多。明天先不买非必需的东西，想买的记下来，过一天再决定。" });
  if (advice.length < 2) advice.push({ title: "保持节奏", detail: "今天的完成情况不错，明天的计划别排得比今天更满，留一点弹性。" });

  const goals = ctx.profile.goals.split(/[。；;\n]/).map((s) => s.trim()).filter(Boolean);
  const oldest = ctx.backlog[ctx.backlog.length - 1];
  const tomorrowFocus = pendingTitles.length
    ? pendingTitles.slice(0, 3).map((title) => `完成「${title}」`)
    : oldest
      ? [`清掉之前拖下的「${oldest.title}」`]
      : goals.length
        ? goals.slice(0, 2).map((g) => `朝目标推进：${g}`)
        : ["保持今天的节奏"];

  const verdict =
    score >= 80
      ? "完成得扎实，身体状态也在线，是很稳的一天。"
      : score >= 65
        ? "整体平稳，有几处小缺口，明天补上就好。"
        : score >= 45
          ? "今天有些吃力，先把睡眠照顾好，任务可以往后挪一挪。"
          : "身体和任务都在亮黄灯，明天给自己减减负。";
  const compare = recentAvg === null ? "" : score >= recentAvg + 3 ? `，比最近几篇的平均（${recentAvg} 分）高` : score <= recentAvg - 3 ? `，比最近几篇的平均（${recentAvg} 分）低` : "";

  return {
    id: "",
    date: ctx.date,
    score,
    verdict: `${verdict}（完成 ${ctx.doneCount}/${ctx.totalCount} 项${h.workoutCount ? `，运动 ${fmtMinutes(h.workoutMinutes)}` : ""}${h.sleepHours !== null ? `，睡眠 ${formatHealthValue("sleep_hours", h.sleepHours)}` : ""}${compare}）`,
    sections: [
      { area: "学习", summary: plannedLine("学习", by.study), status: statusBy(by.study?.doneMin ?? 0, by.study?.plannedMin ?? 0) },
      { area: "运动", summary: moveLine, status: h.workoutMinutes >= moveGoal ? "good" : h.workoutCount || !pendingExercise.length ? "ok" : "poor" },
      { area: "身体", summary: `${bodyParts.join("；")}。`, status: sleepOk >= 0.95 && (h.restingHr === null || h.restingHr < 70) ? "good" : sleepOk >= 0.8 ? "ok" : "poor" },
      { area: "工作", summary: plannedLine("工作", by.work), status: statusBy(by.work?.doneMin ?? 0, by.work?.plannedMin ?? 0) },
      { area: "消费", summary: spendLine, status: spendStatus },
    ],
    highlights,
    advice: advice.slice(0, 3),
    tomorrowFocus,
    model: "demo",
    createdAt: new Date().toISOString(),
    updatedAt: "",
  };
}

// ───────────── 引擎 ─────────────

export class DemoEngine implements Engine {
  readonly mode = "demo" as const;
  readonly model = "本地演示引擎";

  async plan(input: { text: string; ctx: PlanContext }, emit: (e: PlanStreamEvent) => void) {
    emit({ type: "status", text: "正在理解你的安排" });
    await delay(400);
    emit({ type: "status", text: "结合作息、已有行程、身体数据和你过去的记录排时间块" });
    await delay(450);
    const { draft } = buildDemoPlan(input.text, input.ctx);
    if (!draft.blocks.length && !draft.analysis) {
      emit({ type: "status", text: "没有认出具体要做的事" });
      return emptyPlanDraft(draft.date);
    }
    emit({ type: "status", text: draft.blocks.length ? "计划草案已生成，确认后会设置提醒" : "认出了事项，但这一天放不下" });
    return draft;
  }

  async vision() {
    await delay(900);
    return { result: sampleVisionResult() };
  }

  async extract(item: ExtractInput) {
    await delay(500);
    return { extraction: ruleExtract(item) };
  }

  async review(ctx: ReviewContext) {
    await delay(600);
    return ruleReview(ctx);
  }

  async test() {
    await delay(150);
    return { ok: true, message: "本地演示引擎已就绪（没有连接真实模型）", latencyMs: 150 };
  }
}
