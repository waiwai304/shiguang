// AI 助手：说几句话排一天、记一笔账、查这个月花了多少、问安排或身体数据；
// 也可以直接点话筒用语音说（安卓应用里），或者上传手表截图识别数据、粘贴通知生成行程。
// 要写入的内容一律先给出待确认的卡片。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { VoiceConversation, type VoiceCaption } from "../components/VoiceConversation";
import { cancelLocalModel } from "../local-model-native";
import { DiaryPicker } from "../components/DiaryPicker";
import type { DiaryScope } from "../../../shared/diary";
import { BookOpen, X, Camera, ClipboardPaste, Mic, Send, Sparkles, Square, Trash2 } from "lucide-react";
import { useNav } from "../App";
import { api } from "../api";
import { compressImage, toSourceImage } from "../images";
import { useBootstrap, useIngestNotification } from "../hooks";
import { useVoiceTalk, voiceEnabled } from "../voice";
import { fmtDateCN, fmtPlanExpiry, todayLocal, type AiMode, type ExtractResponse, type InboxItem, type PlanDraft, type ProposedAction, type UploadRef, type VisionResult } from "../shared";
import { HintText, toast, Button, Sheet, TextArea, TextInput, useConfirm } from "../components/ui";
import { AI_SETTINGS_HINT, AiSettings } from "./SettingsPage";
import { ActionsCard, AnswerCard, NoticeCard, PlanCard, VisionCard, type SavedCounts } from "../components/AssistantCards";

/** 别的页面跳过来时想让助手直接开始做的事 */
export type AssistantRequest = { kind: "plan"; text?: string; date?: string } | { kind: "vision" } | { kind: "notice" };
export type AssistantIntent = AssistantRequest & { nonce: number };

/** 这条消息是什么时候说的。从本机接回来的旧对话没有记时间，就不显示 */
interface Timed {
  at?: number;
}

interface UserMessage extends Timed {
  kind: "user";
  id: number;
  text: string;
}

/** 助手的一次回应：先显示进展，最后变成一段回答 */
interface TurnMessage extends Timed {
  kind: "turn";
  id: number;
  status: string;
  reasoning: string;
  answer: string;
  mode?: AiMode;
  degraded?: string;
  /** 回答之前读了本机的哪些数据 */
  context?: string;
  state: "working" | "ready" | "discarded";
}

interface PlanMessage extends Timed {
  kind: "plan";
  id: number;
  input: string;
  reasoning: string;
  plan: PlanDraft;
  mode: AiMode;
  degraded?: string;
  state: "ready" | "discarded";
}

interface ActionsMessage extends Timed {
  kind: "actions";
  id: number;
  actions: ProposedAction[];
  mode: AiMode;
  degraded?: string;
  state: "ready" | "discarded" | "done";
  /** 在对话里说“确认”写进去的，或者卡片上报的保存结果 */
  saved?: SavedCounts;
}

interface VisionMessage extends Timed {
  kind: "vision";
  id: number;
  state: "working" | "ready" | "discarded";
  uploads: UploadRef[];
  result?: VisionResult;
  mode?: AiMode;
  degraded?: string;
}

interface NoticeMessage extends Timed {
  kind: "notice";
  id: number;
  item: InboxItem;
  mode?: AiMode;
}

interface ErrorMessage extends Timed {
  kind: "error";
  id: number;
  text: string;
}

type Message = UserMessage | TurnMessage | PlanMessage | ActionsMessage | VisionMessage | NoticeMessage | ErrorMessage;

/** 助手说的那几种（回答、卡片）：它们连在一起时只在第一条旁边放头像 */
const ASSISTANT_KINDS = new Set(["turn", "plan", "actions", "vision", "notice"]);

/** 对话里居中显示的时间：今天是“14:05”，昨天带上“昨天”，更早的带上日期 */
function chatTime(at: number): string {
  const date = new Date(at);
  const clock = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const start = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((start(new Date()) - start(date)) / 86400000);
  if (days === 0) return clock;
  if (days === 1) return `昨天 ${clock}`;
  const day = `${date.getMonth() + 1}月${date.getDate()}日`;
  return date.getFullYear() === new Date().getFullYear() ? `${day} ${clock}` : `${date.getFullYear()}年${day} ${clock}`;
}

/** 两条消息隔多久才再标一次时间 */
const TIME_GAP = 5 * 60 * 1000;

function ChatAvatar({ me }: { me?: boolean }) {
  return (
    <div aria-hidden="true" className={`chat-avatar ${me ? "chat-avatar-me" : "chat-avatar-other"}`}>
      {me ? "我" : <Sparkles className="size-5" strokeWidth={1.9} />}
    </div>
  );
}

/** 空状态下面的两个圆形入口，照聊天软件“加号”那一排的样子 */
function Tool({ icon, label, name, onClick }: { icon: ReactNode; label: string; name: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={name} className="flex flex-col items-center gap-1.5">
      <span className="grid size-[54px] place-items-center rounded-[16px] border border-line bg-card text-ink-soft shadow-card transition active:scale-95 [&>svg]:size-6">{icon}</span>
      <span className="text-[12px] text-ink-soft">{label}</span>
    </button>
  );
}

/** 还没编号的消息 */
type WithoutId<T> = T extends { id: number } ? Omit<T, "id"> : never;
type MessageDraft = WithoutId<Message>;

const EXAMPLES = [
  { tag: "排一天", text: "明天上午写周报，下午跑步 5 公里，晚上学英语" },
  { tag: "记一笔", text: "记一笔午饭 32，地铁 4 块" },
  { tag: "记生活", text: "昨晚睡了七个半小时，跑步三十分钟，打卡阅读" },
  { tag: "查账", text: "这个月吃饭花了多少" },
  { tag: "问安排", text: "明天有什么安排" },
  { tag: "要建议", text: "给我点建议" },
];

export function AssistantPage({ active, intent, onIntentHandled }: { active: boolean; intent: AssistantIntent | null; onIntentHandled: () => void }) {
  const { setTab, setSection } = useNav();
  const bootstrap = useBootstrap();
  const confirm = useConfirm();
  const today = bootstrap.data?.today ?? todayLocal();
  const aiMode = bootstrap.data?.aiMode ?? "demo";
  const modelName = bootstrap.data?.aiModel ?? "";

  const [messages, setMessages] = useState<Message[]>([]);
  /** 本机保存的旧对话读完了没有。读完之前不显示“从头开始”的引导卡片 */
  const [restored, setRestored] = useState(false);
  const [input, setInput] = useState("");
  const [voiceStart, setVoiceStart] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [picker, setPicker] = useState(false);
  /** 页头的状态和“模型设置”点开的弹层：模型设置的内容在悬浮窗里看，不切到设置页 */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scope, setScope] = useState<DiaryScope>();
  const privateMessages = useRef(new Set<number>());
  useEffect(() => {
    if (active) return;
    setPicker(false);
    setSettingsOpen(false);
    setScope(undefined);
    const ids = privateMessages.current;
    privateMessages.current = new Set();
    if (ids.size) setMessages((prev) => prev.filter((m) => !ids.has(m.id)));
  }, [active]);
  const seq = useRef(1);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  /** 接回来的旧对话要显示出来了：这一帧画出来之前先跳到最新的一条，不要让人看着它从头滑到底 */
  const jumpToEnd = useRef(false);
  /** 这一帧已经跳过底了，跟着的那个“平滑滚到底”就不再跑 */
  const jumped = useRef(false);
  /** 缩略图用的临时地址，关掉卡片或离开页面时释放 */
  const objectUrls = useRef<string[]>([]);
  const live = useRef({ busy, messages });
  live.current = { busy, messages };

  // 最新的那份 send 留给语音对话和别的页面带来的意图用，它们都只管调用，不关心它什么时候重建
  const sendRef = useRef<(text: string, direct?: boolean) => Promise<string>>(async () => "");

  /**
   * 语音对话：点话筒直接说话，不经过输入法。录音、识别和朗读都在原生层；
   * 听写不用 Key（安装包里带了离线识别），没接模型时回答由本机的规则来。说完的话交给 send，回答的文字读出来。
   */
  const voice = useVoiceTalk({
    enabled: voiceEnabled,
    active,
    live: aiMode === "live",
    busy: () => live.current.busy,
    reply: (text) => sendRef.current(text, true),
  });

  const push = (draft: MessageDraft): number => {
    const id = seq.current++;
    setMessages((prev) => [...prev, { ...draft, id, at: Date.now() } as Message]);
    return id;
  };
  const update = <T extends Message>(id: number, changes: Partial<T>) => setMessages((prev) => prev.map((m) => (m.id === id ? ({ ...m, ...changes } as Message) : m)));

  const releaseImages = (m: VisionMessage) => {
    for (const url of m.uploads.map((u) => u.url)) URL.revokeObjectURL(url);
    objectUrls.current = objectUrls.current.filter((url) => !m.uploads.some((u) => u.url === url));
  };

  useEffect(
    () => () => {
      for (const url of objectUrls.current) URL.revokeObjectURL(url);
    },
    [],
  );

  /**
   * 助手的记性存在本机：把保存下来的对话接上。
   * 当时的计划卡片和待确认卡片不再重画，只在回答里注明那一轮还给出过什么。
   */
  const restore = async () => {
    try {
      const turns = await api.chat();
      const saved = turns
        .filter((turn) => turn.assistant || turn.produced.length)
        .slice(-12)
        .flatMap((turn): Message[] => {
          const extras = turn.produced.map((p) => (p === "plan" ? "计划草案" : "待确认的内容")).join("和");
          return [
            { kind: "user", id: seq.current++, text: turn.user },
            { kind: "turn", id: seq.current++, status: "", reasoning: "", answer: [turn.assistant, extras ? `（这一轮还给出了${extras}）` : ""].filter(Boolean).join("\n\n"), mode: turn.mode, state: "ready" },
          ];
        });
      // 接在前面：读到旧对话的时候，用户可能已经说上了新的一句
      if (saved.length) {
        jumpToEnd.current = true;
        setMessages((prev) => [...saved, ...prev]);
      }
    } catch {
      // 读不出旧对话不影响继续聊
    } finally {
      setRestored(true);
    }
  };

  useEffect(() => {
    void restore();
    // 在设置里导入备份之后对话记录可能变多：这一页还没有内容时重新读一次
    const sync = () => {
      if (!live.current.busy && live.current.messages.length === 0) void restore();
    };
    document.addEventListener("shiguang:data-changed", sync);
    return () => document.removeEventListener("shiguang:data-changed", sync);
    // 只在打开应用时读一次；后面的对话由 send 自己维护
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const closeVoice = useCallback(() => {
    voice.end();
    setScope(undefined);
    setVoiceStart(null);
  }, [voice.end]);

  useEffect(() => {
    if (!active && voiceStart !== null) closeVoice();
  }, [active, voiceStart, closeVoice]);

  // 只展示这次进入语音对话之后的消息。沿用聊天记录，不再另存字幕或录音。
  const captions = useMemo(() => {
    const lines: VoiceCaption[] = [];
    if (voiceStart === null) return lines;
    for (const m of messages) {
      if (m.id < voiceStart) continue;
      const add = (speaker: VoiceCaption["speaker"], text: string) => lines.push({ id: m.id, speaker, text });
      if (m.kind === "user") add("你", m.text);
      if (m.kind === "turn" && m.answer) add("拾光", m.answer);
      if (m.kind === "error") add("提示", m.text);
      if (m.kind === "actions" && m.state !== "discarded") {
        add(m.state === "done" ? "已保存" : "待确认", m.actions.map((item) => item.summary).join("、"));
      }
      if (m.kind === "plan" && m.state === "ready") {
        const items = [...m.plan.blocks, ...(m.plan.todos ?? [])];
        add("计划草案", items.map((item) => item.title).join("、") + "。结束对话后可在助手里确认。");
      }
    }
    return lines;
  }, [messages, voiceStart]);

  // 内容一有变化就跟着滚到底，进展、回答、卡片都是内容。
  // 页面现在在自己那一块里滚，输入区是吸在底上的（不占滚动高度），要滚到“真底”，否则最后一张卡片会被输入区压住
  const scrollToEnd = (behavior: ScrollBehavior = "smooth") => {
    const scroller = endRef.current?.closest(".page-scroll") as HTMLElement | null;
    if (scroller) {
      if (behavior !== "instant") {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior });
        return;
      }
      // “instant” 是较新的写法，老一点的安卓 WebView 不认识它会直接报错：报错就退回 “auto”（页面没有设平滑滚动，它也是一下子跳过去）
      try {
        scroller.scrollTo({ top: scroller.scrollHeight, behavior: "instant" });
      } catch {
        scroller.scrollTo({ top: scroller.scrollHeight });
      }
      return;
    }
    endRef.current?.scrollIntoView({ behavior, block: "end" });
  };
  // 接回来的旧对话很长。等页面画完再滚，人会先看见最上面那几句，再看着它一路滑到底；
  // 所以在浏览器画这一帧之前就直接跳到最新的那条（一打开就是这样，没有滚动的过程）
  useLayoutEffect(() => {
    if (!jumpToEnd.current) return;
    jumpToEnd.current = false;
    jumped.current = true;
    if (voiceStart === null) scrollToEnd("instant");
  }, [messages, voiceStart]);

  useEffect(() => {
    // 这一帧已经跳过底了，跟着的那个“平滑滚到底”就不再跑
    if (jumped.current) {
      jumped.current = false;
      return;
    }
    if (voiceStart === null) scrollToEnd();
  }, [messages, busy, voiceStart]);

  // 这一页是藏着而不是卸掉的：藏起来（display: none）时浏览器会把滚动位置清零，
  // 重新显示时同样在画出来之前就跳到最新的那条
  useLayoutEffect(() => {
    if (active) scrollToEnd("instant");
  }, [active]);

  /** 把一句话交给助手。它自己判断是排程、记账、查数据还是闲聊，过程中的进展实时显示。返回这一轮回答的文字 */
  const send = async (raw: string, direct = false): Promise<string> => {
    const text = raw.trim();
    if (!text || busy) return "";
    // 快捷示例、其他页面的请求和重新生成都不能使用日记授权。
    const diary = direct ? scope : undefined;
    if (scope) setScope(undefined);
    const userId = push({ kind: "user", text });
    const turnId = push({ kind: "turn", status: "正在理解你的意思", reasoning: "", answer: "", state: "working" });
    if (diary) {
      privateMessages.current.add(userId);
      privateMessages.current.add(turnId);
    }
    setInput("");
    setBusy(true);

    let reasoning = "";
    let produced = false;
    let failed = false;
    /** 这一轮回答的文字（有多段就接起来），语音对话读的就是它 */
    const answers: string[] = [];
    const patchTurn = (changes: Partial<TurnMessage>) => setMessages((prev) => prev.map((m) => (m.kind === "turn" && m.id === turnId ? { ...m, ...changes } : m)));

    try {
      await api.agent(text, (ev) => {
        if (ev.type === "status") patchTurn({ status: ev.text });
        else if (ev.type === "reasoning") {
          // 思考过程是一片一片来的，要接在后面
          reasoning += ev.delta;
          patchTurn({ reasoning });
        } else if (ev.type === "answer") {
          answers.push(ev.text);
          setMessages((prev) => {
            const turn = prev.find((m): m is TurnMessage => m.kind === "turn" && m.id === turnId);
            if (!turn) return prev;
            const next: TurnMessage = {
              ...turn,
              answer: turn.answer ? `${turn.answer}\n\n${ev.text}` : ev.text,
              mode: ev.aiMode,
              degraded: ev.degraded ?? turn.degraded,
              context: ev.context ?? turn.context,
            };
            // 回答可能在计划卡片之后才到：挪到最后，读起来才是"计划 → 回答 → 待确认"
            return [...prev.filter((m) => m.id !== turnId), next];
          });
        } else if (ev.type === "plan") {
          produced = true;
          push({ kind: "plan", input: text, reasoning, plan: ev.plan, mode: ev.aiMode, degraded: ev.degraded, state: "ready" });
        } else if (ev.type === "actions") {
          produced = true;
          push({ kind: "actions", actions: ev.actions, mode: ev.aiMode, degraded: ev.degraded, state: "ready" });
        } else if (ev.type === "confirmed" || ev.type === "cancelled") {
          // 用户在对话里说了“确认”：上一轮那张卡片已经真的写进去了，卡片换成“已保存”
          setMessages((prev) => {
            const index = [...prev].reverse().findIndex((m) => m.kind === "actions" && (m as ActionsMessage).state === "ready");
            if (index < 0) return prev;
            const at = prev.length - 1 - index;
            if (ev.type === "cancelled") return prev.map((m, i) => (i === at ? { ...m as ActionsMessage, state: "discarded" } : m));
            return prev.map((m, i) => (i === at ? ({ ...(m as ActionsMessage), state: "done", saved: { events: ev.events, transactions: ev.transactions, entries: ev.entries, timed: ev.timed, record: ev.record } } as Message) : m));
          });
        } else if (ev.type === "error") {
          failed = true;
          push({ kind: "error", text: ev.message });
        }
      }, diary);
    } catch (err) {
      failed = true;
      const message = err instanceof Error ? err.message : "出了点问题，请再试一次";
      if (diary) {
        if (privateMessages.current.has(turnId)) {
          privateMessages.current.add(push({ kind: "error", text: message }));
        }
      } else push({ kind: "error", text: message });
    } finally {
      setMessages((prev) =>
        prev.map((m) => {
          if (m.kind !== "turn" || m.id !== turnId) return m;
          if (m.answer) return { ...m, state: "ready" };
          // 没有文字回答，但给出了计划或待确认的操作：进展卡片功成身退；什么都没有时留一句提示
          return produced || failed ? { ...m, state: "discarded" } : { ...m, state: "ready", answer: "我没能处理这句话。可以换个说法，或者在设置里填入 AI Key，让真实模型来理解。" };
        }),
      );
      setBusy(false);
    }
    // 日记回答只显示字幕，避免交给系统朗读服务。
    return diary ? "" : answers.join("\n\n");
  };
  sendRef.current = send;

  const handleImages = async (files: FileList | File[]) => {
    const picked = Array.from(files).filter((f) => f.type.startsWith("image/")).slice(0, 4);
    if (!picked.length) return toast("请选择图片文件", "error");
    const id = push({ kind: "vision", uploads: [], state: "working" });
    try {
      const uploads: UploadRef[] = [];
      const images = [];
      for (const file of picked) {
        const compressed = await compressImage(file);
        images.push(await toSourceImage(compressed));
        const url = URL.createObjectURL(compressed);
        objectUrls.current.push(url);
        uploads.push({ id: `img-${id}-${images.length}`, url });
      }
      update<VisionMessage>(id, { uploads });
      const res = await api.analyzeImages(images);
      update<VisionMessage>(id, { result: res.result, mode: res.aiMode, degraded: res.degraded, state: "ready" });
    } catch (err) {
      update<VisionMessage>(id, { state: "discarded" });
      push({ kind: "error", text: err instanceof Error ? err.message : "图片识别失败" });
    }
  };

  // 响应别的页面带过来的意图
  useEffect(() => {
    if (!intent) return;
    if (intent.kind === "plan") {
      if (intent.text) void sendRef.current(intent.text);
      else if (intent.date && intent.date !== today) {
        // 从别的日子跳过来：把那天的日期先填进输入框，接着说要做什么就行
        setInput(`${fmtDateCN(intent.date)} `);
        inputRef.current?.focus();
      } else inputRef.current?.focus();
    } else if (intent.kind === "vision") {
      if (aiMode !== "device") fileRef.current?.click();
    }
    else setNoticeOpen(true);
    onIntentHandled();
  }, [intent, onIntentHandled, today, aiMode]);

  const regenerate = (m: PlanMessage) => {
    update<PlanMessage>(m.id, { state: "discarded" });
    void send(m.input);
  };

  const handleNoticeResult = (res: ExtractResponse) => {
    if (res.item.extraction?.isEvent) push({ kind: "notice", item: res.item, mode: res.aiMode });
    else push({ kind: "error", text: res.item.extraction?.reason || "这条通知里没有认出要做的事" });
  };

  /** 清掉这段对话和它的摘要。行程、账目这些数据不受影响；在“设置 → 助手记忆”里记下的事也留着 */
  const clearConversation = async () => {
    if (busy) return;
    if (!(await confirm({ title: "清空这段对话？", message: "对话记录和摘要会从这台设备上删除。行程、账目，以及“助手记忆”里记下的事不受影响。", confirmText: "清空", danger: true }))) return;
    try {
      await api.clearChat();
      setMessages([]);
      setScope(undefined);
      privateMessages.current.clear();
      toast("对话已清空", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没能清空", "error");
    }
  };

  /** 页头左边：助手此刻的状态，和它用的是哪一个模型 */
  const statusLabel = busy ? "正在回答" : aiMode === "live" ? "云端模型" : aiMode === "device" ? "本机模型" : "本机规则";
  const modelLabel = aiMode === "demo" ? "没有接模型" : modelName || (aiMode === "device" ? "Qwen3" : "已连接");
  /** 页头右边：开通了卡密就显示到期时间，没有卡密是“模型设置” */
  const plan = bootstrap.data?.plan;
  const [expiryDate, expiryTime] = plan?.expiresAt ? fmtPlanExpiry(plan.expiresAt).split(" ") : [];
  const expiryLabel = plan?.expired ? "已到期" : "到期";
  /** 消息样式（设置 → 对话主题）：页面根节点带上 chat-* ，CSS 按这个换气泡的样子 */
  const chatTheme = bootstrap.data?.settings.assistant.chatTheme ?? "wechat";

  /** 还显示着的那几条（丢掉的卡片不算），算时间和头像要用 */
  const shown = messages.filter((m) => !("state" in m && m.state === "discarded"));

  return (
    <div className={`flex flex-1 flex-col gap-3 chat-${chatTheme}`}>
      {/* 页头吸顶，不放大标题：左边是助手此刻的状态和用的模型，右边是卡密的到期时间（没有卡密时是“模型设置”），
          点哪一边都是在悬浮窗里打开模型设置，不离开这一页；聊天的内容从页头下面滚过去 */}
      <header className="page-head flex items-center justify-between gap-2">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={() => setSettingsOpen(true)}
          className="flex min-w-0 items-center gap-2 rounded-full bg-paper-deep py-1.5 pl-3 pr-3.5 text-left transition active:bg-paper"
        >
          <span
            aria-hidden="true"
            className={`size-2 shrink-0 rounded-full ${busy ? "animate-pulse" : ""}`}
            style={{ background: aiMode === "live" ? "var(--color-good)" : "var(--color-warn)" }}
          />
          <span className="flex min-w-0 flex-col gap-1 leading-none">
            <span className="truncate text-[13.5px] font-semibold text-ink">{statusLabel}</span>
            <span className="truncate text-[11.5px] text-ink-soft">{modelLabel}</span>
          </span>
        </button>
        <div className="flex shrink-0 items-center gap-2">
          {messages.length > 0 && (
            <button
              onClick={() => void clearConversation()}
              aria-label="清空对话"
              title="清空这段对话"
              className="grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card text-ink-soft transition active:bg-paper"
            >
              <Trash2 className="size-4" />
            </button>
          )}
          <button
            type="button"
            aria-haspopup="dialog"
            onClick={() => setSettingsOpen(true)}
            className={`min-h-10 shrink-0 rounded-full border border-line bg-card px-2.5 py-1 text-[12px] whitespace-nowrap ${expiryDate ? "text-accent-deep" : "text-ink-soft"}`}
          >
            {expiryDate ? <>{expiryDate}<br />{expiryTime}{expiryLabel}</> : "模型设置"}
          </button>
        </div>
      </header>

      {messages.length === 0 ? (
        restored ? (
          <div>
            <div className="chat-row chat-row-other animate-rise">
              <ChatAvatar />
              <div className="chat-body">
                <div className="bubble bubble-other">
                  想做什么，直接说。
                  <br />
                  排时间、记账、查安排都行。
                </div>
                <div className="mt-1.5 pl-1">
                  <HintText
                    className="text-[12px] text-ink-faint"
                    label="每次回答前会先看什么"
                    text="回答之前，我会先看一遍你在这台手机上的安排、没做完的事、身体数据和账目，建议照你自己的记录来给；要写入的内容会先给你确认。"
                  />
                </div>
              </div>
            </div>
            <div className="mt-5 grid grid-cols-2 gap-2.5">
              {EXAMPLES.map((example, i) => (
                <button
                  key={example.text}
                  onClick={() => void send(example.text)}
                  style={{ animationDelay: `${60 + i * 55}ms` }}
                  className="animate-card-in rounded-[16px] border border-line bg-card px-3.5 py-3 text-left shadow-card transition active:scale-[0.97]"
                >
                  <span className="text-[12px] font-medium text-accent">{example.tag}</span>
                  <span className="mt-0.5 block text-[13.5px] leading-snug text-ink">{example.text}</span>
                </button>
              ))}
            </div>
            <div className="mt-5 flex justify-center gap-9">
              {aiMode !== "device" && <Tool icon={<Camera />} label="上传截图" name="上传手表截图" onClick={() => fileRef.current?.click()} />}
              <Tool icon={<ClipboardPaste />} label="粘贴通知" name="粘贴一条通知" onClick={() => setNoticeOpen(true)} />
            </div>
          </div>
        ) : null
      ) : (
        <div className="flex flex-col gap-3.5">
          {shown.map((m, index) => {
            const previous = shown[index - 1];
            const time = m.at && (!previous?.at || m.at - previous.at > TIME_GAP) ? chatTime(m.at) : "";
            // 助手连着说几句时，只在第一句旁边放头像；空出来的位置留给气泡，和上一句对齐
            const firstOfGroup = m.kind === "user" || !previous || !ASSISTANT_KINDS.has(previous.kind);
            const row = m.kind === "user" ? "chat-row chat-row-me" : firstOfGroup ? "chat-row chat-row-other" : "chat-row chat-row-other pl-[47px]";
            let content: ReactNode = null;
            if (m.kind === "user") {
              content = (
                <>
                  <div className="bubble bubble-me animate-rise">{m.text}</div>
                  <ChatAvatar me />
                </>
              );
            } else if (m.kind === "turn") {
              content =
                m.state === "working" ? (
                  <div className="bubble bubble-other animate-rise">
                    <span className="typing" role="status" aria-label={m.status || "正在想"}>
                      <i />
                      <i />
                      <i />
                    </span>
                    {m.status && <span className="typing-status">{m.status}</span>}
                  </div>
                ) : (
                  <AnswerCard answer={m.answer} mode={m.mode} current={aiMode} degraded={m.degraded} reasoning={m.reasoning} context={m.context} />
                );
            } else if (m.kind === "plan") {
              content = (
                <PlanCard
                  plan={m.plan}
                  reasoning={m.reasoning}
                  mode={m.mode}
                  degraded={m.degraded}
                  working={false}
                  onRegenerate={() => regenerate(m)}
                  onDiscard={() => update<PlanMessage>(m.id, { state: "discarded" })}
                />
              );
            } else if (m.kind === "actions") {
              content = (
                <ActionsCard
                  actions={m.actions}
                  mode={m.mode}
                  degraded={m.degraded}
                  saved={m.state === "done" ? m.saved : undefined}
                  onDiscard={() => {
                    void api.discardPendingActions(m.actions);
                    update<ActionsMessage>(m.id, { state: "discarded" });
                  }}
                />
              );
            } else if (m.kind === "vision") {
              content = (
                <VisionCard
                  uploads={m.uploads}
                  result={m.result}
                  mode={m.mode}
                  degraded={m.degraded}
                  working={m.state === "working"}
                  onDiscard={() => {
                    releaseImages(m);
                    update<VisionMessage>(m.id, { state: "discarded" });
                  }}
                />
              );
            } else if (m.kind === "notice") {
              content = <NoticeCard item={m.item} mode={m.mode} />;
            } else {
              // 出错：居中的一行小字
              content = <div className="chat-system animate-rise">{m.text}</div>;
            }
            const body = m.kind === "user" || m.kind === "error" ? content : (
              <>
                {firstOfGroup && <ChatAvatar />}
                <div className="chat-body">{content}</div>
              </>
            );
            return (
              <div key={m.id} className={m.at ? undefined : "chat-restored"}>
                {time && <div className="chat-time">{time}</div>}
                <div className={row}>{body}</div>
              </div>
            );
          })}
        </div>
      )}
      <div ref={endRef} />

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => {
          // 先把文件取出来再清空，清空后原来的列表也会跟着变空
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          void handleImages(files);
        }}
      />

      {/* 聊天较长时输入区仍留在滚动区底部（主区域自己在滚，底部导航另占一行，不再用 tabbar 高度让位） */}
      <div className="sticky bottom-2 z-30 mt-auto pt-3">
        <div className="mb-1.5 flex justify-start">
          <div className="glass-surface inline-flex max-w-full items-center rounded-full border">
            <button aria-label="参考日记" aria-pressed={!!scope} disabled={busy} onClick={() => setPicker(true)}
              className="flex min-h-10 min-w-0 items-center gap-1.5 rounded-full px-3 text-[13px] text-ink-soft aria-pressed:text-accent-deep">
              <BookOpen size={15} className="shrink-0" />
              {scope ? `仅下一条 · ${aiMode === "live" ? "云端" : "本机"}参考 ${scope.entries.length} 篇` : "参考日记"}
            </button>
            {scope && <button aria-label="取消参考日记" onClick={() => setScope(undefined)} className="grid size-9 place-items-center text-ink-soft"><X size={16} /></button>}
          </div>
        </div>
        <div className="glass-surface flex items-end gap-1 rounded-[25px] border p-1.5">
          {aiMode !== "device" && <button onClick={() => fileRef.current?.click()} aria-label="上传截图" className="grid size-10 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-paper">
            <Camera className="size-5" />
          </button>}
          <TextArea
            ref={inputRef}
            rows={1}
            value={input}
            placeholder="想做什么、想问什么"
            className="chat-input resize-none! border-0 bg-transparent px-1 py-2 focus:bg-transparent"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // 输入法里按回车是选字，不是发送
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send(input, true);
              }
            }}
          />
          <button onClick={() => setNoticeOpen(true)} aria-label="粘贴一条通知" className="grid size-10 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-paper">
            <ClipboardPaste className="size-5" />
          </button>
          {aiMode === "device" && busy && messages.some((m) => m.kind === "turn" && m.status === "正在用本机模型回答" && m.state === "working") ? (
            <button type="button" aria-label="停止本机回答" className="grid size-10 shrink-0 place-items-center rounded-full bg-ink text-card"
              onClick={() => void cancelLocalModel().catch(() => toast("暂时无法停止", "error"))}>
              <Square className="size-4" />
            </button>
          ) : voice.enabled && !input.trim() ? (
            <button
              onClick={() => {
                setVoiceStart(seq.current);
                voice.begin();
              }}
              disabled={busy || !restored}
              aria-label="语音说一句话"
              title="语音对话"
              data-testid="voice-mic"
              className="grid size-10 shrink-0 place-items-center rounded-full bg-paper text-ink-soft transition active:scale-95 disabled:opacity-35"
            >
              <Mic className="size-[18px]" />
            </button>
          ) : (
            <button
              onClick={() => void send(input, true)}
              disabled={!input.trim() || busy}
              aria-label="发送"
              className="grid size-10 shrink-0 place-items-center rounded-full bg-chat-me text-chat-me-ink transition active:scale-95 disabled:opacity-35"
            >
              <Send className="size-[19px]" strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>

      {active && picker && bootstrap.data && (
        <DiaryPicker bootstrap={bootstrap.data} selection={scope} onClose={() => setPicker(false)}
          onChange={(next) => { setScope(next); setPicker(false); }}
          onWrite={() => { setSection("diary"); setTab("plan"); }} />
      )}
      {active && voiceStart !== null && (
        <VoiceConversation diaryCount={scope?.entries.length} voice={voice} captions={captions} device={aiMode === "device"} onEnd={closeVoice} />
      )}
      <NoticeSheet open={noticeOpen} onClose={() => setNoticeOpen(false)} onResult={handleNoticeResult} />
      {/* 模型设置放在悬浮窗里：不离开这一页，改完关掉就能接着聊 */}
      <Sheet open={settingsOpen} onClose={() => setSettingsOpen(false)} title="模型设置" hint={AI_SETTINGS_HINT}>
        <AiSettings sheet />
      </Sheet>
    </div>
  );
}

/** 粘贴通知的弹层 */
function NoticeSheet({ open, onClose, onResult }: { open: boolean; onClose: () => void; onResult: (res: ExtractResponse) => void }) {
  const ingest = useIngestNotification();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");

  const submit = async () => {
    if (!text.trim()) return toast("先把通知内容贴进来", "error");
    try {
      const res = await ingest.mutateAsync({ title: title.trim(), text: text.trim() });
      onResult(res);
      setTitle("");
      setText("");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "识别失败", "error");
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title="粘贴一条通知">
      <div className="space-y-4">
        <TextInput value={title} onChange={(e) => setTitle(e.target.value)} placeholder="通知标题或来源，可不填。例如：项目管理群" />
        <TextArea value={text} onChange={(e) => setText(e.target.value)} placeholder="把通知正文贴到这里，例如：明天下午 3 点在 3 楼会议室开项目周会" />
        <Button variant="accent" block onClick={submit} loading={ingest.isPending} disabled={!text.trim()}>
          识别里面要做的事
        </Button>
      </div>
    </Sheet>
  );
}
