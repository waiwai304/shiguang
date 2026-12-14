// "设置"页：AI 接入、助手记忆、个人画像、提醒、数据与备份。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bell, Brain, ChevronRight, CircleUserRound, Database, MessagesSquare, Moon, SlidersHorizontal, Download, Eye, EyeOff, FlaskConical, Mic, Trash2, Upload, X } from "lucide-react";
import { api } from "../api";
import { saveBackup } from "../backup";
import {
  allowMicrophone,
  hasVoice,
  isIOS,
  isNativeApp,
  notificationPower,
  openBatterySettings,
  voiceStatus,
  warmOfflineEngine,
} from "../native";
import { hearOnce, hearWithSystem, sayOnce } from "../voice";
import { normalizeAiEndpoint, sameAiEndpoint } from "../../../core/ai/endpoint";
import { defaultAsrModels, resolveVoiceInput, voiceUnavailableNote, type VoiceInput } from "../../../core/voice";
import type { ParsedBackup } from "../../../core/transfer";
import { useAddMemory, useBootstrap, useForgetAllMemories, useHabits, useMemories, useSaveSettings } from "../hooks";
import {
  BACKUP_GROUPS,
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  MEMORY_KINDS,
  MEMORY_KIND_LABELS,
  MEMORY_SOURCE_LABELS,
  WEEKDAYS,
  categoryMeta,
  fmtDateCN,
  type AiTestResponse,
  type AiProbeTarget,
  type BackupGroup,
  type ImportPreview,
  type MemoryKind,
  type SettingsUpdate,
  type ThemeOption,
} from "../shared";
import { toast, Button, Card, Field, Note, Select, Sheet, TextInput, TextArea, Toggle, useConfirm } from "../components/ui";
import { DeviceModelSettings } from "../components/DeviceModelSettings";
import { activePersona } from "../../../shared/personas";
import { PersonaSettings } from "../components/PersonaSettings";

/** 一个可以单独保存的设置区块，有改动时才出现保存按钮 */
function SettingsCard({ title, description, dirty, saving, onSave, children }: { title: string; description?: string; dirty: boolean; saving: boolean; onSave: () => void; children: ReactNode }) {
  return (
    <Card className="p-5">
      <h2 className="font-display text-[18px] font-semibold">{title}</h2>
      {description && <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">{description}</p>}
      <div className="mt-4 flex flex-col gap-4">{children}</div>
      {dirty && (
        <div className="mt-5 border-t border-line pt-4">
          <Button variant="accent" block onClick={onSave} loading={saving}>
            保存
          </Button>
        </div>
      )}
    </Card>
  );
}

/** 各区块通用的保存动作：成功后提示一句，失败时把原因弹出来 */
function usePersist() {
  const save = useSaveSettings();
  const persist = async (patch: SettingsUpdate, done = "已保存") => {
    try {
      await save.mutateAsync(patch);
      if (done) toast(done, "success");
      return true;
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
      return false;
    }
  };
  return { persist, saving: save.isPending };
}

/** 一行"说明 + 开关" */
function ToggleRow({ label, hint, checked, onChange, icon }: { label: string; hint: string; checked: boolean; onChange: (next: boolean) => void; icon?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3">
        {icon}
        <div className="min-w-0">
          <div className="text-[15px]">{label}</div>
          <div className="text-[12px] leading-snug text-ink-faint">{hint}</div>
        </div>
      </div>
      <Toggle checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

/** 只在应用里才有的状态（权限之类）：进入页面查一次，从系统设置回来时再查一次 */
function useSystemState<T>(read: () => Promise<T>, fallback: T): T {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    if (!isNativeApp) return;
    const check = async () => setValue(await read().catch(() => fallback));
    void check();
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, []);
  return value;
}

/** 系统里某项权限的状态和“去设置”按钮 */
function SystemStateRow({ ok, okText, badText, action, actionLabel = "去设置" }: { ok: boolean; okText: string; badText: string; action?: () => void; actionLabel?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-[14px] bg-paper px-4 py-3">
      <div className="min-w-0 text-[13px] leading-snug">{ok ? okText : badText}</div>
      {action && (
        <Button size="sm" variant="outline" onClick={action}>
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

// ───────────── AI 接入 ─────────────

function AiSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const ai = bootstrap.data?.settings.ai;
  const [provider, setProvider] = useState<"auto" | "demo" | "device">(ai?.provider ?? "auto");
  const [baseUrl, setBaseUrl] = useState(ai?.baseUrl ?? DEFAULT_AI_BASE_URL);
  const [visionModel, setVisionModel] = useState(ai?.visionModel ?? DEFAULT_AI_MODEL);
  const [textModel, setTextModel] = useState(ai?.textModel ?? DEFAULT_AI_MODEL);
  const [temperature, setTemperature] = useState(ai?.temperature?.toString() ?? "");
  const [topP, setTopP] = useState(ai?.topP?.toString() ?? "");
  const [maxTokens, setMaxTokens] = useState(ai?.maxTokens?.toString() ?? "");
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [testResult, setTestResult] = useState<AiTestResponse | null>(null);
  const [testing, setTesting] = useState<AiProbeTarget | null>(null);

  useEffect(() => {
    setTestResult(null);
    setProvider(ai?.provider ?? "auto");
    setBaseUrl(ai?.baseUrl ?? DEFAULT_AI_BASE_URL);
    setVisionModel(ai?.visionModel ?? DEFAULT_AI_MODEL);
    setTextModel(ai?.textModel ?? DEFAULT_AI_MODEL);
    setTemperature(ai?.temperature?.toString() ?? "");
    setTopP(ai?.topP?.toString() ?? "");
    setMaxTokens(ai?.maxTokens?.toString() ?? "");
    setApiKey("");
    setClearKey(false);
  }, [ai?.provider, ai?.baseUrl, ai?.visionModel, ai?.textModel, ai?.temperature, ai?.topP, ai?.maxTokens]);

  const keyTouched = apiKey.trim() !== "";
  const addressChanged = !sameAiEndpoint(baseUrl, ai?.baseUrl ?? DEFAULT_AI_BASE_URL);
  const dirty = provider !== ai?.provider || baseUrl !== ai?.baseUrl || visionModel !== ai?.visionModel || textModel !== ai?.textModel ||
    temperature !== (ai?.temperature?.toString() ?? "") || topP !== (ai?.topP?.toString() ?? "") || maxTokens !== (ai?.maxTokens?.toString() ?? "") || keyTouched || clearKey;

  const saveAll = async () => {
    let endpoint: string;
    try {
      endpoint = normalizeAiEndpoint(baseUrl || DEFAULT_AI_BASE_URL);
    } catch (error) {
      toast(error instanceof Error ? error.message : "接口地址无效", "error");
      return false;
    }
    const ok = await persist({
      ai: {
        provider,
        baseUrl: endpoint,
        visionModel: visionModel.trim() || DEFAULT_AI_MODEL,
        textModel: textModel.trim() || DEFAULT_AI_MODEL,
        temperature: temperature.trim() ? Number(temperature) : null,
        topP: topP.trim() ? Number(topP) : null,
        maxTokens: maxTokens.trim() ? Number(maxTokens) : null,
        // 没填新 Key 就不带这个字段；点了"清除"才传空字符串
        ...(keyTouched ? { apiKey: apiKey.trim() } : clearKey ? { apiKey: "" } : {}),
      },
    });
    if (ok) {
      setApiKey("");
      setClearKey(false);
    }
    return ok;
  };

  const test = async (target: AiProbeTarget) => {
    if (dirty && !(await saveAll())) return;
    setTesting(target);
    setTestResult(null);
    try {
      setTestResult(await api.testAi(target));
    } catch (err) {
      toast(err instanceof Error ? err.message : "测试失败", "error");
    } finally {
      setTesting(null);
    }
  };

  return (
    <SettingsCard title="AI 接入" description="选择适合你的方式。记录保存在手机上，使用云端时会发送本次请求所需的内容。" dirty={dirty} saving={saving} onSave={saveAll}>
      <Field label="使用方式" hint={provider === "device" ? "已保存的云端 Key 不会用于本机模式。" : "没有 Key 时，自动模式使用本机规则。"}>
        <Select
          value={provider}
          onChange={(v) => setProvider(v as "auto" | "demo" | "device")}
          options={[
            { value: "auto", label: "自动 · 有 Key 时使用云端" },
            ...(ai?.provider === "device" ? [{ value: "device", label: "本机模型 · Qwen3 0.6B" }] : []),
            { value: "demo", label: "只用本机的规则，不联网" },
          ]}
        />
      </Field>
      <DeviceModelSettings selected={ai?.provider === "device"} dirty={dirty || saving || testing !== null}
        switchTo={(next) => persist({ ai: { provider: next } }, next === "device" ? "已启用本机模型" : "已切换到本机规则")} />
      {provider === "auto" && <>
      <Field label="API Key" hint={ai?.apiKeySet
        ? addressChanged ? "接口地址已修改，保存时会清除原来的 Key。请填写新地址的 Key。" : `已保存一个 Key（${ai.apiKeyHint}）。这里留空表示继续用它。`
        : "Key 保存在本机，用于向你填写的模型接口验证身份。"}>
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <TextInput
              type={showKey ? "text" : "password"}
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setClearKey(false);
              }}
              placeholder={ai?.apiKeySet ? "••••••••（已保存）" : "例如智谱开放平台的 API Key"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="pr-11"
            />
            <button type="button" onClick={() => setShowKey(!showKey)} aria-label={showKey ? "隐藏 Key" : "显示 Key"} className="absolute right-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-faint">
              {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
          {ai?.apiKeySet && (
            <button
              type="button"
              onClick={() => setClearKey(!clearKey)}
              aria-pressed={clearKey}
              className={`h-11 shrink-0 rounded-[12px] border px-3.5 text-[13px] font-medium transition ${clearKey ? "border-accent bg-danger-soft text-accent-deep" : "border-line text-ink-soft"}`}
            >
              {clearKey ? "保存后清除" : "清除"}
            </button>
          )}
        </div>
      </Field>
      <Field label="接口地址" hint="任何兼容 OpenAI 对话接口的服务都可以。为了安全，只接受 https 地址。">
        <TextInput value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="识图模型">
          <TextInput value={visionModel} onChange={(e) => setVisionModel(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </Field>
        <Field label="文本模型">
          <TextInput value={textModel} onChange={(e) => setTextModel(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </Field>
      </div>

      </>}
      {provider !== "demo" && <details className="rounded-2xl border border-line bg-paper/65 px-3.5 py-2.5">
        <summary className="cursor-pointer text-[14px] font-medium">生成参数</summary>
        <p className="mb-3 mt-2 text-[12px] text-ink-soft">{provider === "device" ? "用于本机和云端对话。本机默认回复 256 Token，最多 512。" : "用于对话回复。留空使用应用默认值。"}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="温度（0–2）">
            <TextInput type="number" min="0" max="2" step="any" placeholder={provider === "device" ? "0.7" : "0.4"} value={temperature} onChange={(e) => setTemperature(e.target.value)} />
          </Field>
          <Field label="采样范围 Top P">
            <TextInput type="number" min="0.01" max="1" step="any" placeholder="模型默认" value={topP} onChange={(e) => setTopP(e.target.value)} />
          </Field>
          <Field label="最大输出 Token">
            <TextInput type="number" min="1" max="131072" step="1" placeholder={provider === "device" ? "256" : "6000"} value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} />
          </Field>
        </div>
      </details>}

      {provider === "auto" && <>
      <div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void test("vision")} disabled={testing !== null || saving} loading={testing === "vision"}>
            <FlaskConical className="size-4" />
            {dirty ? "保存并测试连接（识图）" : "测试连接（识图）"}
          </Button>
          <Button variant="outline" onClick={() => void test("text")} disabled={testing !== null || saving} loading={testing === "text"}>测试文本模型</Button>
        </div>
        <p className="mt-2 text-[12px] leading-relaxed text-ink-soft">测试会向接口发送固定短句。识图测试附带一张小测试图。</p>
        {testResult && (
          <div className="mt-3">
            <Note tone={testResult.ok ? "info" : "warn"}>
              <span className="font-medium text-ink">{testResult.ok ? "连接正常" : "没有连上"}</span>
              {" · "}
              {testResult.message}
              {testResult.ok && testResult.latencyMs > 0 && `，用时 ${testResult.latencyMs} 毫秒`}
            </Note>
          </div>
        )}
      </div>

      <Note>
        智谱编码套餐里的 Key 只能给编码工具用。这里需要到 bigmodel.cn 控制台另外创建一个 API Key；默认模型 {DEFAULT_AI_MODEL}
        支持识图。真实模型连不上时，应用会自动改用本机规则继续处理，不会卡住。
        <br />
        接入之后，每次和助手说话会发给模型接口三样东西：你说的这句话、最近几轮对话、以及从这台设备的数据里整理出的一份摘要（今天的安排、没做完的事、近
        7 天身体数据、本月账目、最近的总结和过去 28 天的完成规律）。不填 Key 时这些都不会离开手机。
      </Note>
      </> }
    </SettingsCard>
  );
}

// ───────────── 助手记忆 ─────────────

function AssistantSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const confirm = useConfirm();
  const memories = useMemories();
  const habits = useHabits();
  const addMemory = useAddMemory();
  const forgetAll = useForgetAllMemories();
  const assistant = bootstrap.data?.settings.assistant;
  const aiMode = bootstrap.data?.aiMode ?? "demo";
  const [kind, setKind] = useState<MemoryKind>("preference");
  const [text, setText] = useState("");

  const list = memories.data ?? [];
  const habitList = habits.data ?? [];

  const add = async () => {
    const content = text.trim();
    if (content.length < 2) return toast("先写一句要记的事", "error");
    try {
      await addMemory.mutateAsync({ kind, text: content });
      setText("");
      toast("记住了", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没记上", "error");
    }
  };

  const forget = async (id: string) => {
    try {
      await api.forgetMemory(id);
    } catch (err) {
      toast(err instanceof Error ? err.message : "没删掉", "error");
    }
  };

  const forgetEverything = async () => {
    if (!(await confirm({ title: "全部忘掉？", message: `助手记下的 ${list.length} 条都会删掉，之后再说到才会重新记。行程、总结、账目和对话记录不受影响。`, confirmText: "全部忘掉", danger: true }))) return;
    try {
      await forgetAll.mutateAsync();
      toast("已全部忘掉", "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没删掉", "error");
    }
  };

  return (
    <SettingsCard title="助手记忆" description="你在对话里说到的偏好、习惯、目标和固定安排，助手会记下来，之后的回答、排程和每天的建议都参考这些。" dirty={false} saving={saving} onSave={() => {}}>
      <ToggleRow
        label="记住对话里说的话"
        hint="只认说得很明确的：“我习惯……”“我不喜欢……”“我每周……”。关掉后不再自动记，已经记下的还在下面"
        checked={assistant?.memory ?? true}
        onChange={(next) => void persist({ assistant: { memory: next } }, next ? "会记住你说到的事" : "不再从对话里记")}
      />
      <ToggleRow
        label="每天推荐今天的安排"
        hint="每天第一次打开时，照着你没做完的事、惯常的节奏和说过的话，在“今天”页给一版建议；确认了才写进日程"
        checked={assistant?.dailyPlan ?? true}
        onChange={(next) => void persist({ assistant: { dailyPlan: next } }, next ? "已打开，今天就有一版" : "已关掉")}
      />

      <div className="flex items-center justify-between border-t border-line pt-4">
        <div className="text-[13px] font-medium text-ink-soft">已经记住的</div>
        <span className="text-[12px] text-ink-faint">{list.length} 条</span>
      </div>

      {memories.isLoading ? null : list.length === 0 ? (
        <p className="rounded-[14px] border border-dashed border-line px-4 py-3 text-[13px] leading-relaxed text-ink-soft" data-testid="memories-empty">
          还没有记下什么。跟助手说“记住我不吃香菜”，或者在下面自己添加一条。
        </p>
      ) : (
        <ul className="divide-y divide-line/70 rounded-[14px] border border-line bg-paper/60 px-3" data-testid="memory-list">
          {list.map((m) => (
            <li key={m.id} className="flex items-start gap-3 py-3" data-testid="memory-item">
              <span className="mt-0.5 shrink-0 rounded-full bg-paper-deep px-2 py-0.5 text-[11px] text-ink-soft">{MEMORY_KIND_LABELS[m.kind]}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[14px] leading-snug">{m.text}</div>
                <div className="mt-0.5 text-[11px] leading-snug text-ink-faint">
                  {MEMORY_SOURCE_LABELS[m.source]} · {fmtDateCN(m.updatedAt.slice(0, 10))}
                  {m.seen > 1 ? ` · 说过 ${m.seen} 次` : ""}
                </div>
                {m.evidence && <div className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-ink-soft">当时说的是：「{m.evidence}」</div>}
              </div>
              <button type="button" onClick={() => void forget(m.id)} aria-label="忘掉这条" className="-mr-1 grid size-8 shrink-0 place-items-center rounded-full text-ink-faint">
                <X className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="rounded-[14px] border border-line bg-paper/60 p-3">
        <Field label="自己添加一条">
          <TextInput
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="比如：周三晚上要去健身房"
            maxLength={120}
            onKeyDown={(e) => {
              if (e.key === "Enter") void add();
            }}
          />
        </Field>
        <div className="mt-2 flex items-center gap-2">
          <Select className="flex-1" value={kind} onChange={(v) => setKind(v as MemoryKind)} options={MEMORY_KINDS.map((k) => ({ value: k, label: MEMORY_KIND_LABELS[k] }))} />
          <Button variant="ink" onClick={() => void add()} loading={addMemory.isPending}>
            记住这条
          </Button>
        </div>
      </div>

      {list.length > 0 && (
        <Button variant="ghost" block onClick={forgetEverything} loading={forgetAll.isPending}>
          <Trash2 className="size-4" />
          全部忘掉
        </Button>
      )}

      {habitList.length > 0 && (
        <details className="rounded-[14px] border border-line px-4 py-3">
          <summary className="cursor-pointer text-[13px] font-medium text-ink-soft">从记录里看出来的习惯（{habitList.length} 项）</summary>
          <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">这些不是记下来的话，是从你过去的安排和完成情况里算出来的，记录变了它也跟着变。</p>
          <ul className="mt-2 flex flex-col gap-1.5 text-[13px]">
            {habitList.map((h) => (
              <li key={h.title} className="flex items-baseline gap-2">
                <span className="size-1.5 shrink-0 rounded-full" style={{ background: categoryMeta(h.category).color }} />
                <span className="min-w-0 truncate">{h.title}</span>
                <span className="min-w-0 flex-1 truncate text-[12px] text-ink-faint">
                  {h.count} 次
                  {h.weekdays?.length ? ` · 多在${h.weekdays.map((d) => WEEKDAYS[d]).join("、")}` : h.weekdays?.length === 0 ? " · 差不多每天" : ""}
                  {h.usualStart ? ` · 通常 ${h.usualStart}` : ""}
                  {h.rate !== null ? ` · 完成 ${Math.round(h.rate * 100)}%` : ""}
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Note>{aiMode !== "live" ? "这些只存在本机，不会离开这台设备。" : "这些只存在本机；和助手对话时，会连同上下文一起发给你自己填的模型接口。"}</Note>
    </SettingsCard>
  );
}

// ───────────── 个人画像 ─────────────

function ProfileSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const p = bootstrap.data?.settings.profile;
  const t = p?.targets;
  const [name, setName] = useState(p?.name ?? "");
  const [wakeTime, setWakeTime] = useState(p?.wakeTime ?? "07:00");
  const [sleepTime, setSleepTime] = useState(p?.sleepTime ?? "23:00");
  const [workStart, setWorkStart] = useState(p?.workStart ?? "09:00");
  const [workEnd, setWorkEnd] = useState(p?.workEnd ?? "18:00");
  const [fitnessLevel, setFitnessLevel] = useState<"beginner" | "intermediate" | "advanced">(p?.fitnessLevel ?? "beginner");
  const [goals, setGoals] = useState(p?.goals ?? "");
  const [habits, setHabits] = useState(p?.habits ?? "");
  const [stepsPerDay, setStepsPerDay] = useState(String(t?.stepsPerDay ?? 8000));
  const [sleepHours, setSleepHours] = useState(String(t?.sleepHours ?? 7.5));
  const [studyMinutesPerDay, setStudyMinutesPerDay] = useState(String(t?.studyMinutesPerDay ?? 120));
  const [workoutMinutesPerDay, setWorkoutMinutesPerDay] = useState(String(t?.workoutMinutesPerDay ?? 45));

  const current = [name, wakeTime, sleepTime, workStart, workEnd, fitnessLevel, goals, habits, stepsPerDay, sleepHours, studyMinutesPerDay, workoutMinutesPerDay];
  const original = [p?.name ?? "", p?.wakeTime ?? "07:00", p?.sleepTime ?? "23:00", p?.workStart ?? "09:00", p?.workEnd ?? "18:00", p?.fitnessLevel ?? "beginner", p?.goals ?? "", p?.habits ?? "", String(t?.stepsPerDay ?? 8000), String(t?.sleepHours ?? 7.5), String(t?.studyMinutesPerDay ?? 120), String(t?.workoutMinutesPerDay ?? 45)];

  const save = () =>
    persist({
      profile: {
        name: name.trim(),
        // 时间框被清空时保持原值
        wakeTime: wakeTime || p?.wakeTime || "07:00",
        sleepTime: sleepTime || p?.sleepTime || "23:00",
        workStart: workStart || p?.workStart || "09:00",
        workEnd: workEnd || p?.workEnd || "18:00",
        fitnessLevel,
        goals: goals.trim(),
        habits: habits.trim(),
        targets: {
          stepsPerDay: Math.round(Number(stepsPerDay) || 0),
          sleepHours: Math.min(16, Number(sleepHours) || 0),
          studyMinutesPerDay: Math.round(Number(studyMinutesPerDay) || 0),
          workoutMinutesPerDay: Math.round(Number(workoutMinutesPerDay) || 0),
        },
      },
    });

  return (
    <SettingsCard title="个人画像" description="排程、总结和助手都会参考这些：几点起床、目标是什么、身体情况如何。" dirty={JSON.stringify(current) !== JSON.stringify(original)} saving={saving} onSave={save}>
      <Field label="怎么称呼你">
        <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="可不填" maxLength={20} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="起床">
          <TextInput type="time" value={wakeTime} onChange={(e) => setWakeTime(e.target.value)} />
        </Field>
        <Field label="睡觉">
          <TextInput type="time" value={sleepTime} onChange={(e) => setSleepTime(e.target.value)} />
        </Field>
        <Field label="上班开始">
          <TextInput type="time" value={workStart} onChange={(e) => setWorkStart(e.target.value)} />
        </Field>
        <Field label="上班结束">
          <TextInput type="time" value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} />
        </Field>
      </div>
      <Field label="运动水平">
        <Select
          value={fitnessLevel}
          onChange={(v) => setFitnessLevel(v as typeof fitnessLevel)}
          options={[
            { value: "beginner", label: "入门：刚开始规律运动" },
            { value: "intermediate", label: "进阶：每周运动 3 次以上" },
            { value: "advanced", label: "高水平：长期训练" },
          ]}
        />
      </Field>
      <Field label="这段时间的目标">
        <TextArea value={goals} onChange={(e) => setGoals(e.target.value)} placeholder="例如：三个月后跑一次半马；年底前考过英语六级" maxLength={500} className="min-h-[64px]" />
      </Field>
      <Field label="身体情况与习惯" hint="旧伤、忌口、喜欢早上还是晚上运动，都可以写在这里。">
        <TextArea value={habits} onChange={(e) => setHabits(e.target.value)} placeholder="例如：膝盖有旧伤，跑步前一定要热身；喜欢傍晚跑步" maxLength={500} className="min-h-[64px]" />
      </Field>
      <div>
        <div className="mb-2 text-[13px] font-medium text-ink-soft">每天的目标</div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="步数">
            <TextInput type="number" inputMode="numeric" min={0} value={stepsPerDay} onChange={(e) => setStepsPerDay(e.target.value)} />
          </Field>
          <Field label="睡眠（小时）">
            <TextInput type="number" inputMode="decimal" min={0} max={16} step={0.5} value={sleepHours} onChange={(e) => setSleepHours(e.target.value)} />
          </Field>
          <Field label="学习（分钟）">
            <TextInput type="number" inputMode="numeric" min={0} value={studyMinutesPerDay} onChange={(e) => setStudyMinutesPerDay(e.target.value)} />
          </Field>
          <Field label="运动（分钟）">
            <TextInput type="number" inputMode="numeric" min={0} value={workoutMinutesPerDay} onChange={(e) => setWorkoutMinutesPerDay(e.target.value)} />
          </Field>
        </div>
      </div>
    </SettingsCard>
  );
}

// ───────────── 外观 ─────────────

/** 三个选项的小预览用的是固定的颜色，不跟着当前主题变：白底、黑底、一半一半 */
const THEME_CHOICES: Array<{ value: ThemeOption; label: string; hint: string; paper?: string }> = [
  { value: "light", label: "浅色", hint: "白底", paper: "#ffffff" },
  { value: "dark", label: "深色", hint: "黑底", paper: "#0e0e10" },
  { value: "system", label: "跟随系统", hint: "随手机的深浅设置" },
];

/** 预览里那几条“字”的横线 */
function PreviewLines({ ink }: { ink: string }) {
  return (
    <>
      <div className="h-[7px] w-9 rounded-full" style={{ background: ink }} />
      <div className="mt-2 h-[5px] w-14 rounded-full" style={{ background: ink, opacity: 0.3 }} />
      <div className="mt-1.5 h-[5px] w-6 rounded-full" style={{ background: ink, opacity: 0.3 }} />
    </>
  );
}

function ThemePreview({ option }: { option: (typeof THEME_CHOICES)[number] }) {
  return (
    <div className="flex h-[46px] overflow-hidden rounded-[8px] border border-ink/10">
      {option.paper ? (
        <div className="min-w-0 flex-1 p-1.5" style={{ background: option.paper }}>
          <PreviewLines ink={option.value === "dark" ? "#f1f1f3" : "#18181b"} />
        </div>
      ) : (
        <>
          <div className="min-w-0 flex-1 bg-white p-1.5">
            <PreviewLines ink="#18181b" />
          </div>
          <div className="min-w-0 flex-1 bg-[#0e0e10] p-1.5">
            <PreviewLines ink="#f1f1f3" />
          </div>
        </>
      )}
    </div>
  );
}

function AppearanceSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const saved = bootstrap.data?.settings.appearance.theme ?? "light";
  const [choice, setChoice] = useState<ThemeOption>(saved);

  return (
    <SettingsCard
      title="外观"
      description="浅色是白底，深色是黑底。选“跟随系统”时，跟着手机的深浅设置切换。"
      dirty={choice !== saved}
      saving={saving}
      onSave={() => persist({ appearance: { theme: choice } })}
    >
      <div role="radiogroup" aria-label="主题" className="grid grid-cols-3 items-stretch gap-2">
        {THEME_CHOICES.map((option) => {
          const on = choice === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setChoice(option.value)}
              className={`min-w-0 rounded-[16px] border p-2.5 text-left transition active:scale-[0.98] ${on ? "border-ink" : "border-line"}`}
            >
              <ThemePreview option={option} />
              <div className={`mt-2 text-[14px] ${on ? "font-semibold" : "font-medium"}`}>{option.label}</div>
              <div className="text-[12px] leading-snug text-ink-faint">{option.hint}</div>
            </button>
          );
        })}
      </div>
    </SettingsCard>
  );
}

// ───────────── 提醒 ─────────────

function ReminderSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const r = bootstrap.data?.settings.reminders;
  const [enabled, setEnabled] = useState(r?.enabled ?? true);
  const [lead, setLead] = useState(String(r?.defaultLeadMinutes ?? 10));
  const [morningBrief, setMorningBrief] = useState(r?.morningBrief ?? true);
  const [morningBriefTime, setMorningBriefTime] = useState(r?.morningBriefTime ?? "07:30");
  const [eveningReview, setEveningReview] = useState(r?.eveningReview ?? true);
  const [eveningReviewTime, setEveningReviewTime] = useState(r?.eveningReviewTime ?? "21:30");
  const battery = useSystemState(notificationPower, { ignoring: true });

  const current = [enabled, lead, morningBrief, morningBriefTime, eveningReview, eveningReviewTime];
  const original = [r?.enabled ?? true, String(r?.defaultLeadMinutes ?? 10), r?.morningBrief ?? true, r?.morningBriefTime ?? "07:30", r?.eveningReview ?? true, r?.eveningReviewTime ?? "21:30"];

  const save = () =>
    persist({
      reminders: {
        enabled,
        defaultLeadMinutes: Math.min(240, Math.round(Number(lead) || 0)),
        morningBrief,
        morningBriefTime: morningBriefTime || "07:30",
        eveningReview,
        eveningReviewTime: eveningReviewTime || "21:30",
      },
    });

  return (
    <SettingsCard title="提醒" dirty={JSON.stringify(current) !== JSON.stringify(original)} saving={saving} onSave={save}>
      <ToggleRow label="到点提醒我" hint="每项开始前在通知栏提醒，默认提前 10 分钟" checked={enabled} onChange={setEnabled} />
      <Field label="默认提前多少分钟">
        <TextInput type="number" inputMode="numeric" min={0} max={240} value={lead} onChange={(e) => setLead(e.target.value)} />
      </Field>
      {isNativeApp && !isIOS && (
        <SystemStateRow
          ok={battery.ignoring}
          okText="电池优化已关闭，提醒不会被系统省电推迟"
          badText="系统省电可能会推迟提醒。打开系统列表后，找到拾光，选“不限制”"
          action={battery.ignoring ? undefined : () => void openBatterySettings()}
        />
      )}
      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <ToggleRow label="早间简报" hint="早上提醒你看看今天的安排" checked={morningBrief} onChange={setMorningBrief} />
        {morningBrief && (
          <Field label="早间简报时间">
            <TextInput type="time" value={morningBriefTime} onChange={(e) => setMorningBriefTime(e.target.value)} />
          </Field>
        )}
        <ToggleRow label="晚间总结提醒" hint="晚上提醒你写当天的总结" checked={eveningReview} onChange={setEveningReview} />
        {eveningReview && (
          <Field label="晚间总结提醒时间">
            <TextInput type="time" value={eveningReviewTime} onChange={(e) => setEveningReviewTime(e.target.value)} />
          </Field>
        )}
      </div>
      <Note>
        {isNativeApp
          ? "提醒由系统通知栏发出，不用打开应用，关屏也会准时响。如果到点没响：确认系统允许拾光发通知，并且上面的电池优化已关闭。"
          : "在手机上安装成应用后，提醒由系统通知栏发出，不用打开应用、关屏也会准时响。在浏览器里打开时，只有页面开着才会提醒。"}
      </Note>
    </SettingsCard>
  );
}

// ───────────── 语音对话 ─────────────

/**
 * 点话筒直接和助手说话：应用自己录（不靠输入法），说的话换成文字有三条路——安装包里带的离线识别
 * （不用 Key、不联网）、手机自带的识别、你填的模型接口；回答用手机自带的语音引擎读出来。只在安卓应用里可用。
 */
function VoiceSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const assistant = bootstrap.data?.settings.assistant;
  const live = bootstrap.data?.aiMode === "live";
  const device = bootstrap.data?.aiMode === "device";
  const status = useSystemState(voiceStatus, null);
  const [mic, setMic] = useState("prompt");
  const [asrModel, setAsrModel] = useState("");
  const [trying, setTrying] = useState<null | "listening" | "transcribing" | "speaking">(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  /** 内置的离线识别引擎加载得怎么样了 */
  const [engine, setEngine] = useState<{ state: "idle" | "loading" | "ready" | "failed"; message?: string }>({ state: "idle" });

  useEffect(() => {
    if (status) setMic(status.mic);
  }, [status]);
  // 设置读出来之后再把听写模型填进输入框
  useEffect(() => {
    if (assistant) setAsrModel(assistant.asrModel);
  }, [assistant?.asrModel]);

  const baseUrl = bootstrap.data?.settings.ai.baseUrl ?? DEFAULT_AI_BASE_URL;
  const fallbackModels = defaultAsrModels(baseUrl);
  const saved = assistant?.asrModel ?? "";
  const voiceInput: VoiceInput = device ? "offline" : assistant?.voiceInput ?? "auto";
  const ttsText =
    status?.tts === "ready"
      ? "手机里有能读中文的语音引擎"
      : status?.tts === "loading"
        ? "语音引擎还在启动…"
        : status?.tts === "noChinese"
          ? "手机里的语音引擎读不了中文，回答只显示文字"
          : status?.tts === "unavailable"
            ? "这台手机的语音引擎用不了，回答只显示文字"
            : "还不知道语音引擎能不能用";
  const offlineBundled = status?.offline ?? hasVoice;
  const engineText = !offlineBundled
    ? "这个安装包里没有带离线识别模型"
    : engine.state === "failed"
      ? `加载不了：${engine.message ?? "不知道为什么"}`
      : engine.state === "loading"
        ? "正在加载…（第一次要先把模型解出来，慢一些）"
        : engine.state === "ready" || status?.offlineReady
          ? "已加载好，随时能用"
          : "装在安装包里，不用 Key、不联网；点话筒时才加载";
  /** 这台手机上，现在选的听写方式能不能用、“试一下”该走哪条路 */
  const machine = { offline: offlineBundled, system: status?.recognizer === true, live };
  const chosen = resolveVoiceInput(voiceInput, machine);

  // 重新看一眼引擎加载好没有
  const refreshEngine = async () => {
    const now = await voiceStatus();
    if (now?.offlineReady) setEngine({ state: "ready" });
    return now;
  };

  /** 把离线识别引擎加载起来看看它在这台手机上能不能用 */
  const tryEngine = async () => {
    setEngine({ state: "loading" });
    try {
      await warmOfflineEngine();
      setEngine({ state: "ready" });
      toast("内置的离线识别可以用", "success");
    } catch (err) {
      setEngine({ state: "failed", message: err instanceof Error && err.message ? err.message : "不知道为什么" });
    }
  };

  const askMic = async () => {
    const ok = await allowMicrophone();
    setMic(ok ? "granted" : "denied");
    toast(ok ? "已允许使用麦克风" : "还没有允许麦克风，点话筒时会再问一次", ok ? "success" : "error");
  };

  const tryVoice = async () => {
    setResult(null);
    setTrying("listening");
    try {
      if (!chosen) throw new Error(voiceUnavailableNote(voiceInput));
      const text =
        chosen === "system"
          ? await hearWithSystem((phase) => setTrying(phase))
          : await hearOnce({ autoStop: true, offline: chosen === "offline", allowFallback: voiceInput === "auto" }, (phase) => setTrying(phase));
      setResult({ ok: true, text });
      if (device) return;
      setTrying("speaking");
      await sayOnce(`我听到你说的是：${text}`, (message) => setResult({ ok: true, text: `${text}（${message}）` }));
    } catch (err) {
      setResult({ ok: false, text: err instanceof Error && err.message ? err.message : "没有听出来" });
    } finally {
      setTrying(null);
      void refreshEngine();
    }
  };

  // iPhone 上的语音对话还要另写一部分原生代码，这一版只有安卓有
  if (isIOS) {
    return (
      <Card className="p-5">
        <h2 className="font-display text-[18px] font-semibold">语音对话</h2>
        <Note tone="warn">iPhone 版的语音对话还没做：需要另写一部分原生代码。可以先打字；用系统输入法自带的语音输入也能说。</Note>
      </Card>
    );
  }

  return (
    <Card className="p-5" testId="voice-settings">
      <h2 className="font-display text-[18px] font-semibold">语音对话</h2>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">
        在 AI 助手点话筒进入全屏对话，不经过输入法。点「说完了」发送这一句，点「结束对话」退出并放弃还在录的内容。
      </p>

      {!hasVoice ? (
        <Note>装成安卓应用之后才有：录音和朗读要用手机的麦克风和语音引擎。</Note>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <SystemStateRow ok={mic === "granted"} okText="已允许使用麦克风" badText="还没有允许“麦克风”，点话筒时系统会先问一次" action={mic === "granted" ? undefined : () => void askMic()} />
            <div className="rounded-[14px] bg-paper px-4 py-3 text-[13px] leading-snug">{ttsText}</div>
            <SystemStateRow
              ok={offlineBundled && engine.state !== "failed"}
              okText={`内置的离线识别：${engineText}`}
              badText={engineText}
              action={offlineBundled && engine.state !== "loading" && engine.state !== "ready" ? () => void tryEngine() : undefined}
              actionLabel="加载一下"
            />
            <SystemStateRow
              ok={status?.recognizer === true}
              okText="这台手机有系统自带的语音识别（不用 Key，一般要联网）"
              badText="这台手机没有系统自带的语音识别（国行手机多半没有），不用它也行"
            />
          </div>

          {device ? <Note>使用本机模型时，只用内置离线听写，回答只显示文字。原来的听写和朗读偏好会保留。</Note> : <>
          <Field label="听写方式" hint="把说的话换成文字，用哪一边。“自动”会挑这台手机上最准的那个；没填 Key 时用内置的离线识别，不用任何设置。">
            <Select
              value={voiceInput}
              onChange={(next) => void persist({ assistant: { voiceInput: next as VoiceInput } }, "听写方式已更新")}
              options={[
                { value: "auto", label: "自动（推荐）" },
                { value: "offline", label: "离线识别（内置，不用 Key、不联网）" },
                { value: "system", label: "手机自带的识别" },
                { value: "model", label: "模型接口（要填 Key，最准）" },
              ]}
            />
            {chosen === null ? <p className="mt-1 text-[12px] leading-relaxed text-ink-soft">{voiceUnavailableNote(voiceInput)}</p> : null}
          </Field>

          <ToggleRow
            label="读出回答"
            hint="用语音说的话，助手的回答也读出来；打字的回答不读"
            checked={assistant?.voiceSpeak ?? true}
            onChange={(next) => void persist({ assistant: { voiceSpeak: next } }, next ? "会读出回答" : "回答只显示文字")}
          />
          </>}
          <ToggleRow
            label="说完停一下就发送"
            hint="停顿约一秒半就发送。关闭后可点「说完了」发送，手机自带识别由系统判断停顿。"
            checked={assistant?.voiceAutoStop ?? true}
            onChange={(next) => void persist({ assistant: { voiceAutoStop: next } }, next ? "停顿一下就发送" : "可以点「说完了」发送")}
          />
          {!device && <>
          <ToggleRow
            label="连续对话"
            hint="回答结束后自动接着听，朗读时点「打断并说话」可以直接说下一句"
            checked={assistant?.voiceContinuous ?? false}
            onChange={(next) => void persist({ assistant: { voiceContinuous: next } }, next ? "回答完会接着听" : "回答完就停")}
          />

          <Field label="听写模型" hint={`只有听写方式用到“模型接口”时才起作用。留空时按接口地址自动选：${fallbackModels.join("、")}。${live ? "" : "现在没有接入真实模型，这一项用不到。"}`}>
            <div className="flex gap-2">
              <TextInput value={asrModel} onChange={(e) => setAsrModel(e.target.value)} placeholder={fallbackModels[0]} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
              {asrModel.trim() !== saved ? (
                <Button size="sm" variant="outline" loading={saving} onClick={() => void persist({ assistant: { asrModel: asrModel.trim() } })}>
                  保存
                </Button>
              ) : null}
            </div>
          </Field>

          </>}
          <div>
            <Button variant="outline" onClick={() => void tryVoice()} loading={trying !== null}>
              <Mic className="size-4" />
              {trying === "listening" ? "正在听…说一句话" : trying === "transcribing" ? "正在听写…" : trying === "speaking" ? "正在读…" : "试一下：说一句话"}
            </Button>
            <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">
              {device ? "在手机上把录音转成文字。" : chosen === "offline" ? "用内置的离线识别试：会录一小段、在这台手机上认成文字，再把听到的读出来。" : chosen === "system" ? "用手机自带的识别试：会录一小段、交给手机的识别服务，再把听到的读出来。" : "会录一小段、听成文字，再把听到的读出来。"}
              离线识别只认得清短句，听不出来时会把原因写在这儿。
            </p>
            {result && (
              <div className="mt-3">
                <Note tone={result.ok ? "info" : "warn"}>
                  {result.ok ? "听到的是：" : "没能试成："}
                  {result.text}
                </Note>
              </div>
            )}
          </div>

          <Note>
            点话筒后才用麦克风，切到后台就会停止。录音不存盘，也不进备份。离线听写只在这台手机上处理。
            {!device && "手机识别和朗读可能联网。使用模型接口听写时，录音会发给你填写的接口。"}
          </Note>
        </div>
      )}
    </Card>
  );
}

// ───────────── 数据与备份 ─────────────

function backupTime(iso: string): string {
  const date = new Date(iso);
  return iso && !Number.isNaN(date.getTime()) ? date.toLocaleString("zh-CN", { hour12: false }) : "";
}

const BACKUP_LABELS: Record<BackupGroup, string> = {
  events: "行程与待办",
  records: "身体与运动数据",
  habits: "习惯与打卡记录",
  diary: "日记与分组",
  transactions: "账目",
  inbox: "通知收件箱",
  reviews: "每日回顾",
  chat: "对话与摘要",
  memories: "助手记忆",
  settings: "设置",
};

function BackupGroupChoices({
  available,
  selected,
  onChange,
  preview,
}: {
  available: readonly BackupGroup[];
  selected: readonly BackupGroup[];
  onChange: (groups: BackupGroup[]) => void;
  preview?: ImportPreview;
}) {
  const all = available.every((group) => selected.includes(group));
  return (
    <fieldset className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <span className="text-[13px] font-medium text-ink" id={preview ? "import-groups-label" : "export-groups-label"}>选择数据分类</span>
        <button type="button" className="px-2 py-1 text-[13px] text-accent-deep" onClick={() => onChange(all ? [] : [...available])}>
          {all ? "取消全选" : "全选"}
        </button>
      </div>
      <div role="group" aria-labelledby={preview ? "import-groups-label" : "export-groups-label"} className="grid grid-cols-2 gap-2">
        {available.map((group) => (
          <label key={group} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-2xl border border-line bg-card/70 px-2.5 py-2 text-[13px]">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-accent"
              checked={selected.includes(group)}
              onChange={(e) => onChange(e.target.checked ? [...selected, group] : selected.filter((entry) => entry !== group))}
            />
            <span className="min-w-0 flex-1">{BACKUP_LABELS[group]}</span>
            {preview && group !== "settings" && <span aria-hidden="true" className="font-num text-ink-soft">{preview[group]}</span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function DataTools() {
  const bootstrap = useBootstrap();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const hasSample = bootstrap.data?.hasSampleData ?? false;
  const [busy, setBusy] = useState<"seed" | "clear" | "export" | "import" | "wipe" | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [includeKey, setIncludeKey] = useState(false);
  const [exportGroups, setExportGroups] = useState<BackupGroup[]>([...BACKUP_GROUPS]);
  const [incoming, setIncoming] = useState<ParsedBackup | null>(null);
  const [importGroups, setImportGroups] = useState<BackupGroup[]>([]);
  const [mode, setMode] = useState<"merge" | "replace">("merge");

  const run = async (which: NonNullable<typeof busy>, fn: () => Promise<void>, done?: string) => {
    setBusy(which);
    try {
      await fn();
      if (done) toast(done, "success");
      await queryClient.invalidateQueries();
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setBusy(null);
    }
  };

  const clearSample = async () => {
    if (!(await confirm({ title: "清除示例数据？", message: "最近 7 天的示例行程、身体数据、账目和示例通知会被删除，你自己添加的内容不受影响。", confirmText: "清除", danger: true }))) return;
    await run("clear", () => api.clearSample(), "示例数据已清除");
  };

  const exportBackup = () =>
    run("export", async () => {
      const withKey = includeKey && exportGroups.includes("settings");
      const { bundle, fileName } = exportGroups.length === BACKUP_GROUPS.length
        ? await api.exportBundle(withKey)
        : await api.exportSelectedBundle(withKey, exportGroups);
      let how: "shared" | "downloaded";
      try {
        how = await saveBackup(fileName, JSON.stringify(bundle, null, 2));
      } catch (err) {
        // 在分享面板里点了取消：不算出错，照实说一句
        if (err instanceof Error && err.message === "已取消分享") {
          setExportOpen(false);
          toast("已取消，没有导出备份");
          return;
        }
        throw err;
      }
      setExportOpen(false);
      toast(how === "shared" ? "备份已生成，选择放到哪里" : "备份文件已下载", "success");
    });

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = await api.readBackup(await file.text());
      setMode("merge");
      setIncoming(parsed);
      setImportGroups(parsed.preview.groups);
    } catch (err) {
      toast(err instanceof Error ? err.message : "读不出这个文件", "error");
    }
  };

  const importBackup = () =>
    run("import", async () => {
      if (!incoming) return;
      await api.importBackup(incoming, mode, importGroups);
      setIncoming(null);
      toast(`已导入 ${importGroups.length} 类数据`, "success");
    });

  const wipeAll = async () => {
    if (!(await confirm({ title: "清空这台设备上的全部数据？", message: "日记、习惯、行程、身体数据、账目、通知、总结、对话记录、助手记忆和设置都会被删除，无法恢复。下载的模型可以在 AI 接入里单独删除。换手机请先导出备份。", confirmText: "全部清空", danger: true }))) return;
    await run("wipe", () => api.wipeAll(), "已清空");
  };

  const selectedInvalid = importGroups.reduce((count, group) => count + (incoming?.preview.invalidByGroup[group] ?? 0), 0);

  return (
    <>
      <Card className="p-5">
        <h2 className="font-display text-[18px] font-semibold">数据与备份</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-soft">记录存在这台设备上。启用云端模型时，相关内容会随请求发给你填写的接口。</p>
        <div className="mt-4 grid grid-cols-2 gap-2">
          <Button variant="ink" block onClick={() => { setIncludeKey(false); setExportOpen(true); }}>
            <Download className="size-4" />
            导出备份
          </Button>
          <Button variant="outline" block onClick={() => fileRef.current?.click()}>
            <Upload className="size-4" />
            导入备份
          </Button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            void pickFile(file);
          }}
        />
        <div className="mt-4">
          <Note>
            换手机：在旧手机上点“导出备份”，把那个 JSON 文件传到新手机（微信、网盘、数据线都可以），再在新手机的这里点“导入备份”。同一份内容两边都有时，保留较新的那一份。
            卸载应用或清除应用数据会删掉本机的内容，请先导出。
          </Note>
        </div>

        <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
          <div className="mb-1 text-[13px] font-medium text-ink-soft">示例数据</div>
          <Button variant="outline" block onClick={() => run("seed", () => api.seedSample(), hasSample ? "示例数据已重置" : "示例数据已载入")} loading={busy === "seed"}>
            {hasSample ? "重置示例数据" : "载入示例数据"}
          </Button>
          {hasSample && (
            <Button variant="ghost" block onClick={clearSample} loading={busy === "clear"}>
              <Trash2 className="size-4" />
              清除示例数据
            </Button>
          )}
        </div>
        <div className="mt-5 border-t border-line pt-4">
          <p className="mb-2 text-[13px] text-ink-soft">删除本机数据</p>
          <Button variant="danger" block onClick={wipeAll} loading={busy === "wipe"}>
            清空这台设备上的全部数据
          </Button>
        </div>
      </Card>

      <Sheet open={exportOpen} onClose={() => setExportOpen(false)} title="导出备份">
        <div className="space-y-4">
          <p className="text-[14px] leading-relaxed text-ink-soft">勾选要保存到 JSON 文件的数据。</p>
          <BackupGroupChoices available={BACKUP_GROUPS} selected={exportGroups} onChange={setExportGroups} />
          {exportGroups.includes("diary") && <Note tone="warn">备份中会包含日记全文，拿到文件的人可以直接阅读。</Note>}
          {exportGroups.includes("settings") && <ToggleRow label="把 AI Key 也放进去" hint="任何拿到这个文件的人都能看到你的 Key。" checked={includeKey} onChange={setIncludeKey} />}
          <Button variant="accent" block onClick={exportBackup} disabled={!exportGroups.length} loading={busy === "export"}>
            导出
          </Button>
        </div>
      </Sheet>

      <Sheet open={incoming !== null} onClose={() => setIncoming(null)} title="导入备份">
        {incoming && (
          <div className="space-y-4">
            <p className="text-[13px] leading-relaxed text-ink-soft">
              {incoming.preview.exportedAt ? `导出于 ${backupTime(incoming.preview.exportedAt)}` : "不知道是什么时候导出的"}
              {incoming.preview.profileName ? `，来自 ${incoming.preview.profileName}` : ""}。
            </p>
            <BackupGroupChoices available={incoming.preview.groups} selected={importGroups} onChange={setImportGroups} preview={incoming.preview} />
            {selectedInvalid > 0 && <Note tone="warn">所选分类中有 {selectedInvalid} 条损坏记录。可用合并导入跳过损坏项。</Note>}
            {importGroups.includes("settings") && (incoming.preview.hasApiKey
              ? <Note tone="warn">{mode === "replace" ? "覆盖设置会换成备份里的接口地址和 Key。" : "本机还没保存 Key 时，合并会导入备份里的 Key 和对应的地址。"}</Note>
              : mode === "replace" && <Note>备份的接口地址和本机不同时，需要为新地址重新填写 AI Key。</Note>)}

            <div className="flex flex-col gap-2">
              {(
                [
                  ["merge", "合并进来（推荐）", "保留这台设备上已有的内容，把备份里的并进来。同一条内容两边都有时，留下较新的那份。"],
                  ["replace", "覆盖所选分类", "所选分类中的本机记录会被备份里的内容替换。"],
                ] as const
              ).map(([value, title, detail]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setMode(value)}
                  aria-pressed={mode === value}
                  className={`rounded-[14px] border px-3.5 py-3 text-left transition ${mode === value ? "border-ink bg-paper" : "border-line"}`}
                >
                  <div className="text-[14px] font-medium">{title}</div>
                  <div className="mt-0.5 text-[12px] leading-relaxed text-ink-soft">{detail}</div>
                </button>
              ))}
            </div>

            <Button variant={mode === "merge" ? "accent" : "danger"} block onClick={importBackup} disabled={!importGroups.length || (mode === "replace" && selectedInvalid > 0)} loading={busy === "import"}>
              {mode === "merge" ? "合并导入" : "覆盖导入"}
            </Button>
          </div>
        )}
      </Sheet>
    </>
  );
}

const MODULES = {
  ai: { title: "AI 接入", icon: SlidersHorizontal, panel: AiSettings },
  persona: { title: "AI 角色卡", icon: MessagesSquare, panel: PersonaSettings },
  memory: { title: "助手记忆", icon: Brain, panel: AssistantSettings },
  voice: { title: "语音对话", icon: Mic, panel: VoiceSettings },
  profile: { title: "个人画像", icon: CircleUserRound, panel: ProfileSettings },
  appearance: { title: "外观", icon: Moon, panel: AppearanceSettings },
  reminders: { title: "提醒", icon: Bell, panel: ReminderSettings },
  data: { title: "数据与备份", icon: Database, panel: DataTools },
};
export type SettingsModule = keyof typeof MODULES;
const CATEGORIES: { title: string; modules: SettingsModule[] }[] = [
  { title: "我的偏好", modules: ["profile", "appearance", "reminders"] },
  { title: "AI 与对话", modules: ["ai", "persona", "memory", "voice"] },
  { title: "数据管理", modules: ["data"] },
];

export function SettingsPage({ current, onSelect }: { current: SettingsModule | null; onSelect: (next: SettingsModule | null) => void }) {
  const { data } = useBootstrap();
  if (!data) return null;
  if (current) {
    const Panel = MODULES[current].panel;
    return (
      <div className="flex flex-col gap-2" key={current}>
        <button onClick={() => onSelect(null)} aria-label="返回设置" className="-ml-2 flex min-h-11 w-fit items-center gap-1.5 px-2 text-[15px] font-medium text-accent-deep">
          <ArrowLeft size={18} />设置
        </button>
        <Panel />
      </div>
    );
  }
  const { profile, assistant, reminders, appearance } = data.settings;
  const detail: Record<SettingsModule, string> = {
    profile: profile.name || "作息与目标",
    appearance: { light: "浅色", dark: "深色", system: "跟随系统" }[appearance.theme],
    reminders: reminders.enabled ? "已开启" : "已关闭",
    ai: data.aiMode === "demo" ? "本机规则" : data.aiMode === "device" ? "本机模型" : data.aiModel,
    persona: activePersona(assistant).name,
    memory: assistant.memory ? "已开启" : "已关闭",
    voice: hasVoice ? "听写与朗读" : "使用说明",
    data: "导出与恢复",
  };
  return (
    <div className="flex flex-col gap-5" data-testid="settings-index">
      <h1 className="font-display text-[26px] font-semibold leading-tight">设置</h1>
      {CATEGORIES.map(({ title, modules }) => (
        <section key={title} aria-label={title}>
          <h2 className="mb-2 px-2 text-[13px] font-medium text-ink-soft">{title}</h2>
          <div className="glass-surface divide-y divide-line/70 overflow-hidden rounded-[20px] border">
            {modules.map((key) => {
              const { title: label, icon: Icon } = MODULES[key];
              return (
                <button key={key} aria-label={label} onClick={() => onSelect(key)}
                  className="flex min-h-[54px] w-full items-center gap-3 px-4 text-left transition active:bg-paper-deep">
                  <Icon size={19} strokeWidth={1.7} className="shrink-0 text-ink-soft" />
                  <span className="shrink-0 text-[15px] font-medium">{label}</span>
                  <span className="ml-auto min-w-0 truncate text-[13px] text-ink-soft">{detail[key]}</span>
                  <ChevronRight className="-ml-1 shrink-0 text-ink-faint" size={16} />
                </button>
              );
            })}
          </div>
        </section>
      ))}
      <p className="text-center text-xs text-ink-soft">拾光 1.4.1 · 数据保存在本机</p>
    </div>
  );
}
