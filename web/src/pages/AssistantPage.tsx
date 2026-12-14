// AI 助手：说几句话排一天、记一笔账、查这个月花了多少、问安排或身体数据；
// 也可以直接点话筒用语音说（安卓应用里），或者上传手表截图识别数据、粘贴通知生成行程。
// 要写入的内容一律先给出待确认的卡片。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { fmtDateCN, todayLocal, type AiMode, type ExtractResponse, type InboxItem, type PlanDraft, type ProposedAction, type UploadRef, type VisionResult } from "../shared";
import { toast, Button, Card, Note, Sheet, TextArea, TextInput, ThinkingDots, useConfirm } from "../components/ui";
import { ActionsCard, AnswerCard, NoticeCard, PlanCard, VisionCard } from "../components/AssistantCards";

/** 别的页面跳过来时想让助手直接开始做的事 */
export type AssistantRequest = { kind: "plan"; text?: string; date?: string } | { kind: "vision" } | { kind: "notice" };
export type AssistantIntent = AssistantRequest & { nonce: number };

interface UserMessage {
  kind: "user";
  id: number;
  text: string;
}

/** 助手的一次回应：先显示进展，最后变成一段回答 */
interface TurnMessage {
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

interface PlanMessage {
  kind: "plan";
  id: number;
  input: string;
  reasoning: string;
  plan: PlanDraft;
  mode: AiMode;
  degraded?: string;
  state: "ready" | "discarded";
}

interface ActionsMessage {
  kind: "actions";
  id: number;
  actions: ProposedAction[];
  mode: AiMode;
  degraded?: string;
  state: "ready" | "discarded" | "done";
  /** 在对话里说“确认”写进去的，或者卡片上报的保存结果 */
  saved?: { events: number; transactions: number; entries: number; timed: boolean };
}

interface VisionMessage {
  kind: "vision";
  id: number;
  state: "working" | "ready" | "discarded";
  uploads: UploadRef[];
  result?: VisionResult;
  mode?: AiMode;
  degraded?: string;
}

interface NoticeMessage {
  kind: "notice";
  id: number;
  item: InboxItem;
  mode?: AiMode;
}

interface ErrorMessage {
  kind: "error";
  id: number;
  text: string;
}

type Message = UserMessage | TurnMessage | PlanMessage | ActionsMessage | VisionMessage | NoticeMessage | ErrorMessage;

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
  const [scope, setScope] = useState<DiaryScope>();
  const privateMessages = useRef(new Set<number>());
  useEffect(() => {
    if (active) return;
    setPicker(false);
    setScope(undefined);
    const ids = privateMessages.current;
    privateMessages.current = new Set();
    if (ids.size) setMessages((prev) => prev.filter((m) => !ids.has(m.id)));
  }, [active]);
  const seq = useRef(1);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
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
    setMessages((prev) => [...prev, { ...draft, id } as Message]);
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
      if (saved.length) setMessages((prev) => [...saved, ...prev]);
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

  // 内容一有变化就跟着滚到底，进展、回答、卡片都是内容
  useEffect(() => {
    if (voiceStart === null) endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, busy, voiceStart]);

  // 这一页是藏着而不是卸掉的，重新显示时直接跳到最新的那条
  useEffect(() => {
    if (active) endRef.current?.scrollIntoView({ block: "end" });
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
            return prev.map((m, i) => (i === at ? ({ ...(m as ActionsMessage), state: "done", saved: { events: ev.events, transactions: ev.transactions, entries: ev.entries, timed: ev.timed } } as Message) : m));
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
    if (!(await confirm({ title: "清空这段对话？", message: "对话记录和它的摘要会从这台设备上删除，助手也就不再记得刚才聊过的内容。在“设置 → 助手记忆”里记下的事、行程和账目不受影响。", confirmText: "清空", danger: true }))) return;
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

  return (
    <div className="flex flex-1 flex-col gap-3">
      <header className="flex items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-[26px] font-semibold leading-tight">AI 助手</h1>
          <p className="mt-0.5 text-[13px] text-ink-soft">{aiMode === "demo" ? "现在由本机的规则理解你的话" : aiMode === "device" ? `本机对话 · ${modelName}` : `已连接 ${modelName}`}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {messages.length > 0 && (
            <button
              onClick={() => void clearConversation()}
              aria-label="清空对话"
              title="清空这段对话"
              className="grid size-9 place-items-center rounded-full border border-line bg-card text-ink-soft transition active:bg-paper"
            >
              <Trash2 className="size-4" />
            </button>
          )}
          <button onClick={() => setTab("settings", "ai")} className="shrink-0 rounded-full border border-line bg-card px-3 py-1.5 text-[12px] text-ink-soft">
            {aiMode === "demo" ? "接入真实 AI" : "模型设置"}
          </button>
        </div>
      </header>

      {messages.length === 0 ? (
        restored ? (
          <Card className="p-5">
            <div className="font-display text-[21px] font-semibold leading-snug">
              说说想做什么，
              <br />
              或者问我任何事。
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-soft">
              排时间、记一笔账、查这个月花了多少、问今天的安排或昨晚睡了多久，直接说就行。每次回答之前，我会先看一遍你在这台手机上的安排、身体数据和账目，建议照你自己的记录来给；要写入的内容会先给你确认。
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {EXAMPLES.map((example) => (
                <button key={example.text} onClick={() => void send(example.text)} className="flex items-center gap-2.5 rounded-[14px] border border-line bg-paper px-3.5 py-2.5 text-left transition active:bg-paper-deep">
                  <span className="shrink-0 rounded-full bg-card px-2 py-0.5 text-[11px] font-medium text-accent">{example.tag}</span>
                  <span className="text-[14px] leading-relaxed text-ink">{example.text}</span>
                </button>
              ))}
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              {aiMode !== "device" && <Button variant="outline" className="px-3" onClick={() => fileRef.current?.click()}>
                <Camera className="size-4" />
                上传手表截图
              </Button>}
              <Button variant="outline" className="px-3" onClick={() => setNoticeOpen(true)}>
                <ClipboardPaste className="size-4" />
                粘贴一条通知
              </Button>
            </div>
            {aiMode === "demo" && (
              <div className="mt-4">
                <Note tone="warn">
                  本机规则可以排程、记账、查安排和身体数据，识图仅展示示例。在设置里可以安装安卓本机文字模型，或接入支持识图的云端模型。
                </Note>
              </div>
            )}
          </Card>
        ) : null
      ) : (
        messages.map((m) => {
          if ("state" in m && m.state === "discarded") return null;
          switch (m.kind) {
            case "user":
              return (
                <div key={m.id} className="flex justify-end">
                  <div className="user-bubble max-w-[85%] animate-rise whitespace-pre-wrap break-words rounded-[22px] rounded-br-[7px] px-4 py-3 text-[14px] leading-relaxed text-ink">{m.text}</div>
                </div>
              );
            case "turn":
              if (m.state === "working") {
                return (
                  <Card key={m.id} className="flex items-center gap-3 px-4 py-4">
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent/10 text-accent">
                      <Sparkles className="size-[18px]" />
                    </span>
                    <ThinkingDots label={m.status || "正在想"} />
                  </Card>
                );
              }
              return <AnswerCard key={m.id} answer={m.answer} mode={m.mode} degraded={m.degraded} reasoning={m.reasoning} context={m.context} />;
            case "plan":
              return (
                <PlanCard
                  key={m.id}
                  plan={m.plan}
                  reasoning={m.reasoning}
                  mode={m.mode}
                  degraded={m.degraded}
                  working={false}
                  onRegenerate={() => regenerate(m)}
                  onDiscard={() => update<PlanMessage>(m.id, { state: "discarded" })}
                />
              );
            case "actions":
              return (
                <ActionsCard
                  key={m.id}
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
            case "vision":
              return (
                <VisionCard
                  key={m.id}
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
            case "notice":
              return <NoticeCard key={m.id} item={m.item} mode={m.mode} />;
            default:
              return (
                <Card key={m.id} className="px-4 py-3.5">
                  <p className="text-[14px] leading-relaxed text-accent-deep">{m.text}</p>
                </Card>
              );
          }
        })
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

      {/* 聊天较长时，输入区仍留在底部导航上方。 */}
      <div className="sticky bottom-[calc(var(--tabbar-h)+8px)] z-30 mt-auto pt-3">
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
              className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-white transition active:scale-95 disabled:opacity-35"
            >
              <Send className="size-[18px]" />
            </button>
          )}
        </div>
      </div>

      {active && picker && bootstrap.data && (
        <DiaryPicker bootstrap={bootstrap.data} selection={scope} onClose={() => setPicker(false)}
          onChange={(next) => { setScope(next); setPicker(false); }}
          onWrite={() => { setSection("diary"); setTab("health"); }} />
      )}
      {active && voiceStart !== null && (
        <VoiceConversation diaryCount={scope?.entries.length} voice={voice} captions={captions} device={aiMode === "device"} onEnd={closeVoice} />
      )}
      <NoticeSheet open={noticeOpen} onClose={() => setNoticeOpen(false)} onResult={handleNoticeResult} />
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
        <p className="text-[12px] leading-relaxed text-ink-faint">
          把别处看到的通知文字复制过来贴在这里就行，认出的事项会进“待确认”。
        </p>
      </div>
    </Sheet>
  );
}
