// 日常记录先走本机解析。只接受完整陈述，不能把目标、日程、问题或大约的数当实测值。
import type { ProposedAction } from "../../shared/api";
import { addDays, fromMinutes, normalizeTimeInput, relativeDateLabel, toMinutes } from "../../shared/dates";
import { habitKey, habitProgress, habitTitleSchema } from "../../shared/habits";
import { formatHealthRecord, HEALTH_KIND_META } from "../../shared/health";
import type { HealthKind } from "../../shared/schemas";
import { loadHabitLog } from "../habit-log";
import type { Store } from "../store";
import { readNumber } from "./parse";

const numberWord = /^(?:\d+(?:\.\d+)?|[零一二两三四五六七八九十百千万]+(?:点[零一二三四五六七八九]+)?)$/;

function numberOf(raw: string): number {
  if (!numberWord.test(raw) || /[一二两三四五六七八九]{2}/.test(raw.split("点")[0])) return NaN;
  return readNumber(raw) ?? NaN;
}

function durationMinutes(text: string): number {
  if (/^半个?小时$/.test(text)) return 30;
  const min = text.match(/^(.+?)分钟?$/);
  if (min && !text.includes("小时")) return numberOf(min[1]);
  const hours = text.match(/^(.+?)个?(半)?小时(?:(半)|(.+?)分钟?)?$/);
  if (!hours || (hours[2] && (hours[3] || hours[4]))) return NaN;
  const h = numberOf(hours[1]);
  const m = hours[2] || hours[3] ? 30 : hours[4] ? numberOf(hours[4]) : 0;
  if (m >= 60 || (m && !Number.isInteger(h))) return NaN;
  return h * 60 + m;
}

/** 仅识别明确说出的入睡与起床时间。以起床日归档，只算两者的间隔。 */
function sleepInterval(text: string, today: string): ProposedAction | null {
  const pair = text.replace(/\s+/g, "").match(/^(?:我)?(昨晚|昨夜|昨天晚上)(.{1,9}?)(?:入睡|睡着了?|睡觉|睡了?)[，,、。]?(?:今天早上|今早|今天|早上|早晨)?(.{1,8}?)(?:起床了?|起了?|醒了?)$/);
  if (!pair) return null;
  const start = normalizeTimeInput("晚上" + pair[2]);
  const end = normalizeTimeInput(pair[3]);
  if (!start || !end || !/[点:：]/.test(pair[2]) || !/[点:：]/.test(pair[3])) return null;
  const evening = toMinutes(start);
  const startMin = evening < 780 ? evening - 720 : evening;
  const minutes = (toMinutes(end) - startMin + 1440) % 1440;
  if (!minutes || toMinutes(end) >= 720 || (startMin >= 60 && startMin < 1080) || (startMin < 60 && toMinutes(end) <= startMin)) return null;
  const value = minutes / 60;
  const detail = { start: fromMinutes(startMin), end };
  return {
    kind: "health",
    input: { date: today, kind: "sleep_hours", value, label: "睡眠时长", unit: "小时", workoutType: "", detail },
    summary: `昨晚 ${detail.start} 至今早 ${end} · 睡眠 ${formatHealthRecord("sleep_hours", value, "小时")}`,
  };
}

function parseEntry(text: string, date: string, today: string): ProposedAction | null {
  const day = relativeDateLabel(date, today);
  const check = text.match(/^(?:打卡了?(.+)|(.+?)打卡(?:了|完成)?)$/);
  if (check) {
    const parsed = habitTitleSchema.safeParse((check[1] ?? check[2]).replace(/^[：:]/, ""));
    if (!parsed.success || /(?:什么|哪些|情况|记录|天数|几天|多少|了吗|没|没有|取消|删除|撤销|不要|忘了|未完成|帮我|我想|想要|需要)/.test(parsed.data)) return null;
    return { kind: "habit", input: { title: parsed.data, date }, summary: `${day} · 打卡「${parsed.data}」` };
  }
  const metric = (kind: HealthKind, value: number, workoutType = ""): ProposedAction | null => {
    if (!Number.isFinite(value) || value <= 0) return null;
    const { label, unit } = HEALTH_KIND_META[kind];
    return {
      kind: "health",
      input: { date, kind, label, unit, value, workoutType },
      summary: `${day} · ${workoutType || label} ${formatHealthRecord(kind, value, unit)}`,
    };
  };
  const sleep = text.match(/^(?:睡眠(?:时长)?|睡觉|睡)(?:了|是|有|为)?(.+)$/);
  if (sleep) {
    const minutes = durationMinutes(sleep[1]);
    return minutes <= 1440 ? metric("sleep_hours", minutes / 60) : null;
  }
  const exercise = text.match(/^(跑步|慢跑|快走|散步|走路|骑行|游泳|锻炼|运动|健身|跳绳|瑜伽|力量训练|打球|跑)(?:了|时长)?(.+)$/);
  if (exercise && !text.endsWith("步")) {
    const minutes = durationMinutes(exercise[2]);
    return minutes <= 1440 && Number.isInteger(minutes) ? metric("workout", minutes, exercise[1] === "跑" ? "跑步" : exercise[1]) : null;
  }
  const steps = text.match(/^步数(?:为|是)?(.+?)步?$/) ?? text.match(/^(?:走路|走)?(?:了)?(.+?)步$/);
  if (steps) {
    const value = numberOf(steps[1]);
    return Number.isInteger(value) ? metric("steps", value) : null;
  }
  const water = text.match(/^(?:喝了?水|饮水量?|喝了)(.+?)(毫升|ml|升|l)水?$/i);
  if (water) {
    const value = numberOf(water[1]) * (/^(升|l)$/i.test(water[2]) ? 1000 : 1);
    return Number.isInteger(value) ? metric("water", value) : null;
  }
  const weight = text.match(/^体重(?:为|是)?(.+?)(公斤|千克|kg|斤)$/i);
  if (weight) return metric("weight", numberOf(weight[1]) / (weight[2] === "斤" ? 2 : 1));
  return null;
}

export interface LifeReply {
  answer: string;
  actions: ProposedAction[];
}

export async function lifeReply(store: Store, input: string, today: string): Promise<LifeReply | null> {
  const text = input.trim().replace(/[。！!]+$/, "");
  if (/^(?:看看|查询|我的|最近|今天|这周|本周)?(?:习惯)?打卡(?:情况|记录|怎么样|了什么|了哪些|了几天|统计)[？?]?$/.test(text)) {
    const rows = await loadHabitLog(store);
    const lines = rows.map((row) => {
      const p = habitProgress(row, today);
      return `${p.title} · 今天${p.done ? "已" : "未"}打卡，近 7 天 ${p.week} 天，连续 ${p.streak} 天`;
    });
    return { actions: [], answer: lines.join("\n") || "还没有习惯记录。可以说「打卡阅读」，也可以到「计划」页的习惯打卡里添加。" };
  }
  if (!text || /[？?]|(?:明天|后天|每天|每周|下周|今晚|计划|提醒|安排|打算|准备|目标|别记|不要|大概|差不多|左右|可能|应该|想要|几天|多久|多少|怎么|是否|吗$|呢$)/.test(text)) return null;
  const interval = sleepInterval(text, today);
  if (interval) return { actions: [interval], answer: "已按入睡和起床时间算出间隔。如果中间醒过，可以改用实际睡眠时长记录。核对后说「确认」保存。" };
  const parts = text.split(/[，,、。；;\n]+|然后|并且/).map((s) => s.trim()).filter(Boolean);
  const actions: ProposedAction[] = [];
  let date = today;
  for (const part of parts) {
    const clause = part.replace(/^(?:请)?(?:帮我|给我)?(?:记录一下|记一下|记录|记下|补记)?[：:]?/, "").trim();
    const match = clause.match(/^(?:我)?(今天|昨晚|昨天|前天|今早|昨夜|刚才|刚刚)?(?:我)?(?:早上|上午|中午|下午|晚上)?(?:还|又)?(.*)$/);
    if (!match) return null;
    const [, prefix, raw] = match;
    if (prefix) {
      const lastNight = prefix === "昨晚" || prefix === "昨夜";
      date = addDays(today, prefix === "前天" ? -2 : prefix === "昨天" || (lastNight && !raw.startsWith("睡")) ? -1 : 0);
    }
    const body = raw.replace(/^(?:记录一下|记一下|记录|记下|补记)[：:]?/, "").trim();
    const compact = body.replace(/\s+/g, "");
    const action = parseEntry(body.includes("打卡") ? body : compact, date, today);
    if (!action) {
      if (/^(?:睡了|睡眠|跑了|运动了|步数|走了|喝了|饮水量|体重)/.test(compact) && /(?:多|约|半|小时|分钟|毫升|公斤|步$)/.test(compact) && !/(?:好|够|太|少|建议|如何)/.test(compact)) {
        return { answer: "有一项数字或单位没听清，这次还没有保存。可以说「昨晚睡了七小时二十分，跑步半小时」。", actions: [] };
      }
      return null;
    }
    if (action.kind === "habit" && actions.some((a) => a.kind === "habit" && a.input.date === date && habitKey(a.input.title) === habitKey(action.input.title))) continue;
    actions.push(action);
  }
  if (!actions.length) return null;
  return { actions, answer: `整理了 ${actions.length} 项生活记录。核对后说「确认」保存，也可以在卡片里逐项选择。` };
}
