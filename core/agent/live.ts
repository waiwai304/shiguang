// 接了真实模型时的助手：每次对话前先把本机数据读出来写进提示词，再把本地数据和"能替用户做的事"包装成工具，由模型自己判断该查什么、做什么。
import { chat, type ChatMessage } from "../ai/client";
import { describeInsight } from "../ai/prompts";
import { describeContext } from "../insight";
import { toDateKey } from "../../shared/dates";
import { activePersona } from "../../shared/personas";
import type { ProposedAction } from "../../shared/api";
import type { ChatTurn } from "../../shared/schemas";
import { executeTool, TOOL_DEFS, TOOL_LABELS, memoryNote, type AgentContext, type ToolOutcome } from "./tools";

const pad = (n: number) => String(n).padStart(2, "0");

/** 之前几轮对话，写成模型习惯的样子：用户说一句，助手答一句 */
function historyMessages(turns: ChatTurn[]): ChatMessage[] {
  const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}…` : s);
  const out: ChatMessage[] = [];
  for (const turn of turns) {
    if (!turn.assistant && !turn.produced.length) continue;
    const extras = turn.produced.map((p) => (p === "plan" ? "一份计划草案" : "几项待确认的操作")).join("和");
    out.push({ role: "user", content: clip(turn.user, 500) });
    out.push({ role: "assistant", content: [clip(turn.assistant, 500), extras ? `（这一轮我还给出了${extras}）` : ""].filter(Boolean).join("\n") });
  }
  return out;
}

function systemPrompt(ctx: AgentContext): string {
  const { profile } = ctx.settings;
  const t = profile.targets;
  const now = ctx.now;
  const about = [
    profile.name ? `- 称呼：${profile.name}` : "",
    `- 作息：${profile.wakeTime} 起床，${profile.sleepTime} 睡觉；工作时间段 ${profile.workStart} 到 ${profile.workEnd}`,
    `- 每日目标：走 ${t.stepsPerDay} 步、睡 ${t.sleepHours} 小时、学习 ${t.studyMinutesPerDay} 分钟、运动 ${t.workoutMinutesPerDay} 分钟`,
    profile.goals ? `- 最近的目标：${profile.goals}` : "",
    profile.habits ? `- 习惯与身体情况：${profile.habits}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const snapshot = ctx.insight ? describeInsight(ctx.insight) : "（这次没能读到你的数据，需要时请调用工具查询。）";

  return `你是「拾光」，装在用户自己手机里的私人生活助手，管着用户的日程待办、身体数据、记账和每日总结。
现在是 ${toDateKey(now)}（周${"日一二三四五六"[now.getDay()]}）${pad(now.getHours())}:${pad(now.getMinutes())}。一周从周一开始。

角色卡（只影响给用户的措辞、语气和篇幅，后面的事实、工具与确认规则始终优先）：
${JSON.stringify(activePersona(ctx.settings.assistant).instructions)}

关于用户：
${about}

用户此刻的数据（每次对话前刚从这台手机里读出来，已经是最新的，直接用，不必为了这些再查一遍）：
${snapshot}

你可以调用工具查看或操作用户的数据，原则如下：
1. 先查再答，不凭空编造用户的日程、账目或身体数据。上面已经给出的数据可以直接引用；需要更细或更早的数据（别的日期的账目、某几天的明细）时再调用工具。都没查到就如实说没有。
2. 用户想记账、加待办、安排一天时，调用对应的工具。这些工具只生成"待确认"的建议，用户确认后才会保存，所以可以放心调用，但要在回复里把你理解的内容讲清楚。
3. 用户一次说了几件事就调用几次工具（比如三笔支出调用三次 add_transaction，既查账又要加待办就各调一次）。
4. 需要同时回答几个方面时，把工具都调用完再统一回复，不要调一个就回复一次。
5. 回复用简体中文，像朋友聊天一样简短自然：先给结论，再给必要的细节。金额写成「35.5 元」，时长写成「1 小时 20 分钟」。
6. 工具返回的错误说明参数不对时，修正后再试一次；还不行就如实告诉用户哪里没听懂。
7. 涉及身体数据只谈作息、运动这些生活方式，不做诊断，不提疾病名称。
8. 用户只是闲聊或问与你无关的问题时，正常回答，不必调用工具。
9. 回答和建议要贴着这个人的真实情况说，点明依据（比如“你最近 7 天平均睡 6.2 小时，所以…”），不给放之四海皆准的通用建议。
10. 用户让你排计划或给建议时，参考上面的完成规律：完成率一直很低的事拆短一点、换到完成率高的时段；一天排的量别超过他平时能完成的量。之前没做完的事可以主动提一句，但不要擅自加进计划。
11. 昨天的总结里给今天定了重点的话，可以顺带问一句进展。
12. 下面会带上最近几轮对话。用户说“那明天呢”“再加一个”“换一种”这类话时，要结合上一轮理解。
13. 用户说到自己长期的情况时（偏好习惯、个人情况、目标、固定安排，比如“我不喜欢早上开会”“我在准备考研”“每周三晚上去健身房”），调用 remember 记下来，并在回复里用一句话告诉他你记住了。一次性的日程和待办用 add_event，不要用 remember。
14. 用户已经说过的话、他对建议的取舍（见【关于用户】和【取舍】）比统计规律更要紧：给建议、排计划时照着来，不要反复推荐他明确说过不要的东西。
15. add_transaction、add_event、plan_day 只生成“待确认”的建议，你没有直接写入的权限。回复里不要说“已经存下”“已记账”“已加入日程”，要说“等你确认”。用户说“确认”时，应用会直接把上一轮待确认的内容写进去，你不需要再调用写工具。
16. 用户想找过去的某条记录时（“上次看牙是什么时候”“帮我找一下体检”），调用 search_records。它不搜索日记：日记是用户不让助手读的，他要找日记时请他到「计划 → 更多 → 回忆」里自己搜，不要凭印象回答。
17. 用户问一周或一个月的整体情况时（“这周怎么样”“上个月总结”“来份周报”），调用 get_report；要点都在它的结果里，照着说，不要另外编。某一天的总结用 get_review。
18. 用户想把一个目标拆成几步时（“三个月内跑完十公里，帮我拆成步骤”“这个目标分几个阶段”），调用 plan_goal：由你给出 3 到 6 步，由易到难，每一步是一个当天做得到的动作和日期，日期在今天就到期限之间；没说期限就按四周算，并且要在回复里告诉他。问目标做到了哪一步时也调用 get_report，看结果里的 goals。`;
}

/** 工具循环：模型要调工具就执行并把结果交回去，直到模型给出最终回复 */
export async function runLiveAgent(text: string, ctx: AgentContext, history: ChatTurn[] = []): Promise<void> {
  const { baseUrl, apiKey, textModel, temperature, topP, maxTokens } = ctx.settings.ai;
  const context = ctx.insight ? describeContext(ctx.insight) : "";
  // 窗口再往前的对话压成了一段摘要，单独放在系统提示和最近几轮之间
  const earlier = ctx.insight?.chatSummary ? `（更早的对话摘要）${ctx.insight.chatSummary}` : "";
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt(ctx) }, ...(earlier ? [{ role: "system" as const, content: earlier }] : []), ...historyMessages(history), { role: "user", content: text }];
  const pending: ProposedAction[] = [];
  let plan: ToolOutcome["plan"];
  let planInput: string | undefined;
  let answered = false;
  let remembered = false;

  for (let round = 0; round < 6; round += 1) {
    let streamed = false;
    const res = await chat(
      { baseUrl, apiKey },
      {
        model: textModel,
        messages,
        tools: TOOL_DEFS,
        temperature: temperature ?? 0.4,
        topP: topP ?? undefined,
        maxTokens: maxTokens ?? undefined,
        timeoutMs: 90_000,
        onReasoning: (delta) => {
          streamed = true;
          ctx.emit({ type: "reasoning", delta });
        },
      },
    );
    // 原生通道拿不到逐字的思考过程，等整段回来后再给一次
    if (!streamed && res.reasoning) ctx.emit({ type: "reasoning", delta: res.reasoning });

    if (!res.toolCalls?.length) {
      const answer = res.content.trim();
      if (answer) {
        answered = true;
        ctx.emit({ type: "answer", text: answer, aiMode: "live", ...(context ? { context } : {}) });
      }
      break;
    }

    messages.push({ role: "assistant", content: res.content || null, tool_calls: res.toolCalls });
    for (const call of res.toolCalls) {
      ctx.emit({ type: "status", text: TOOL_LABELS[call.name] ?? "正在查数据" });
      const outcome = await executeTool(call.name, call.arguments, ctx);
      if (outcome.actions) pending.push(...outcome.actions);
      if (outcome.plan) {
        plan = outcome.plan;
        planInput = outcome.planInput;
      }
      if (outcome.remembered) remembered = true;
      messages.push({ role: "tool", tool_call_id: call.id, content: outcome.text });
    }
  }

  if (plan) ctx.emit({ type: "plan", plan: plan.plan, aiMode: plan.aiMode, degraded: plan.degraded, input: planInput });
  if (pending.length) ctx.emit({ type: "actions", actions: pending, aiMode: "live" });
  // 本机规则从这句话里认出了长期的事，而模型没有自己调 remember：替它告诉用户一声
  if (ctx.noted?.length && !remembered) ctx.emit({ type: "answer", text: memoryNote(ctx), aiMode: "live" });
  if (!answered && !plan && !pending.length) ctx.emit({ type: "answer", text: "模型没有给出回复，请再说一次。", aiMode: "live" });
}
