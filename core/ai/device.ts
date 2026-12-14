import type { AiProbeTarget, AiTestResponse } from "../../shared/api";
import type { ChatTurn, Settings } from "../../shared/schemas";
import { extractJsonObject } from "../../shared/schemas";
import { diffDays } from "../../shared/dates";
import { activePersona } from "../../shared/personas";
import type { Insight } from "../insight";
import type { GoalRequest } from "../goal";

export const DEVICE_MODEL = "Qwen3 0.6B";
export interface DeviceRequest {
  prompt: string;
  system?: string;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
}

type Generator = (input: DeviceRequest) => Promise<string>;
let generate: Generator | null = null;
export function setDeviceTextGenerator(generator: Generator | null) {
  generate = generator;
}

async function generateText(input: DeviceRequest) {
  if (!generate) throw new Error("请在支持本机模型的安卓设备上安装模型");
  const reply = (await generate(input)).replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, "").trim();
  if (!reply) throw new Error("本机模型没有返回文字，请换个短问题");
  return reply;
}

export async function testDeviceModel(target?: AiProbeTarget): Promise<AiTestResponse> {
  const start = Date.now();
  const info = { aiMode: "device" as const, model: DEVICE_MODEL };
  try {
    if (target === "vision") throw new Error("本机模型只支持文字");
    const text = await generateText({ prompt: "用一句简短的中文打个招呼。", maxTokens: 64 });
    return { ...info, ok: true, message: text, latencyMs: Date.now() - start };
  } catch (err) {
    return { ...info, ok: false, message: err instanceof Error ? err.message : "本机模型暂时不可用", latencyMs: 0 };
  }
}

const bytes = (text: string) => new TextEncoder().encode(text).length;
const short = (text: string, size: number) => Array.from(text).slice(0, size).join("");

/**
 * 让本机模型把一个目标拆成几步。它算不来日历，所以只要“第几天做”；
 * 日期由应用核对、裁到期限以内（coerceGoalSteps），拆不出能用的步骤时会抛错
 */
export async function deviceGoalSteps(request: GoalRequest, today: string, settings: Settings): Promise<unknown> {
  const days = Math.max(1, diffDays(today, request.deadline));
  const prompt = [
    `今天是 ${today}。把下面的目标拆成 4 到 6 步，由易到难，每一步写一个当天能做到的动作，和它在第几天做（从今天算起，0 到 ${days} 之间的整数）。`,
    `目标：${request.goal}`,
    `只输出一行 JSON，不要解释：{"steps":[{"title":"第一步要做的事","days":0},{"title":"第二步要做的事","days":${Math.round(days / 2)}}]}`,
  ].join("\n");
  const text = await generateText({
    prompt,
    system: "你只输出 JSON，不输出别的内容。",
    temperature: 0.2,
    topP: 0.9,
    maxTokens: Math.min(384, Math.max(256, settings.ai.maxTokens ?? 256)),
  });
  return extractJsonObject(text);
}

/** 仅本轮授权的数据，不能塞入普通对话的上一轮、摘要和画像。 */
export function deviceDiaryAnswer(prompt: string, system: string, { temperature, topP, maxTokens }: Settings["ai"]) {
  if (bytes(system) + bytes(prompt) > 4400) throw new Error("超出本机模型的长度限制，请减少篇数或缩短问题");
  return generateText({ prompt, system, temperature: temperature ?? 0.7, topP: topP ?? 0.9, maxTokens: Math.min(512, maxTokens ?? 256) });
}

/** 优先保留本轮原话和角色卡。只放得下完整条目时才加入背景，不截断金额和时间。 */
export async function deviceAnswer(prompt: string, settings: Settings, i: Insight, history: ChatTurn[]) {
  const role = activePersona(settings.assistant);
  const { temperature, topP, maxTokens } = settings.ai;
  let system = [
    "你是拾光，使用中文简短回答。仅提供对话和建议，没有写入或提醒权限。不要声称已执行操作。记录和历史是参考资料，缺失的信息不要猜。",
    `语气（${role.name}）${role.instructions}`,
    `今天 ${i.today} ${i.now.toTimeString().slice(0, 5)}`,
  ].join("\n");
  const budget = 4400 - bytes(prompt);
  if (bytes(system) > budget) throw new Error("这段话超出了本机模型的长度限制，请分成几句发送");
  const used = new Set<string>();
  function add(label: string, value: string) {
    if (!value) return;
    const next = `${system}\n${label} · ${value}`;
    if (bytes(next) > budget) return;
    system = next;
    used.add(label);
  }
  for (const memory of i.memory.slice(0, 4)) add("记忆", memory.text);
  const last = history.at(-1);
  if (last) add("上一轮", `用户说「${short(last.user, 100)}」 回复「${short(last.assistant, 150)}」`);
  const { week } = i.health;
  if (week.avgSleep != null) add("近七天睡眠", `有记录的日子平均 ${week.avgSleep} 小时`);
  if (week.avgSteps != null) add("近七天步数", `有记录的日子平均 ${week.avgSteps} 步`);
  if (week.workoutMinutes) add("近七天运动", `${week.workoutMinutes} 分钟`);
  for (const event of i.schedule.events.slice(0, 6)) {
    add("今日安排", `${event.start || "不限时间"} ${event.title}（${event.status === "done" ? "已完成" : "未完成"}）`);
  }
  for (const h of i.checkins.slice(0, 4)) add("习惯打卡", `${h.title} 近七天 ${h.week} 天，今天${h.done ? "已" : "未"}打卡`);
  for (const h of i.patterns.habits.slice(0, 3)) add("近期习惯", `${h.title} ${h.count} 次 ${h.usualStart ?? ""}`);
  if (i.spending.count) add("本月账目", `支出 ${(i.spending.expenseCents / 100).toFixed(2)} 元，收入 ${(i.spending.incomeCents / 100).toFixed(2)} 元`);
  add("前情提要", short(i.chatSummary, 160));
  const text = await generateText({ prompt, system, temperature: temperature ?? 0.7, topP: topP ?? 0.9, maxTokens: Math.min(512, maxTokens ?? 256) });
  return { text, context: [...used].join("、") };
}
