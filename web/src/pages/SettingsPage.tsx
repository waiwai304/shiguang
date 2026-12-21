// "设置"页：AI 接入、助手记忆、个人画像、外观（主题和背景）、提醒、数据与备份、云端备份。
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Bell, Brain, Check, CircleUserRound, CloudUpload, Database, ImagePlus, KeyRound, MessagesSquare, Moon, Paintbrush, Pipette, SlidersHorizontal, Download, Eye, EyeOff, FlaskConical, Mic, Trash2, Upload, X, BadgeCheck } from "lucide-react";
import { api } from "../api";
import { saveBackup } from "../backup";
import { BACKGROUND_URLS } from "../backgrounds";
import { shrinkWallpaper } from "../wallpaper";
import {
  allowMicrophone,
  hasVoice,
  isIOS,
  isNativeApp,
  notificationPower,
  openBatterySettings,
  openExternal,
  voiceStatus,
  warmOfflineEngine,
} from "../native";
import { hearOnce, hearWithSystem, sayOnce } from "../voice";
import { normalizeAiEndpoint, sameAiEndpoint } from "../../../core/ai/endpoint";
import { defaultAsrModels, resolveVoiceInput, voiceUnavailableNote, type VoiceInput } from "../../../core/voice";
import type { ParsedBackup } from "../../../core/transfer";
import { useAddMemory, useBootstrap, useForgetAllMemories, useHabits, useMemories, useSaveSettings, useWallpaper, keys } from "../hooks";
import type { BackupGroup, BootstrapResponse, ChatTheme, CloudBackupEntry, CloudVault, ImportPreview, MemoryKind, PlanPublic, SettingsUpdate, ThemeOption } from "../shared";
import {
  ACCENT_SWATCHES,
  BACKUP_GROUPS,
  BACKGROUND_NAMES,
  BACKGROUND_OPTIONS,
  DEFAULT_AI_BASE_URL,
  DEFAULT_AI_MODEL,
  DEFAULT_ACCENT,
  DEFAULT_PAPER,
  MEMORY_KINDS,
  MEMORY_KIND_LABELS,
  MEMORY_SOURCE_LABELS,
  PAPER_SWATCHES_DARK,
  PAPER_SWATCHES_LIGHT,
  PLAN_CATALOG,
  THEME_NAMES,
  THEME_OPTIONS,
  planBuyLink,
  WEEKDAYS,
  appearanceLabel,
  categoryMeta,
  defaultBackground,
  deriveTheme,
  fmtDateCN,
  fmtPlanExpiry,
  formatBackupKey,
  isDarkPaper,
  normalizeHex,
  pairedBackground,
  parseBackupKey,
  yuan,
  type AiTestResponse,
  type AiProbeTarget,
  type AppearanceSettings as AppearancePrefs,
  type BuiltinBackground,
  type ThemeVars,
} from "../shared";
import { GroupList, Hint, HintText, SubPageBack, toast, Button, Card, Field, Note, Select, Sheet, TextInput, TextArea, Toggle, useConfirm } from "../components/ui";
import { DeviceModelSettings } from "../components/DeviceModelSettings";
import { activePersona } from "../../../shared/personas";
import { PersonaSettings } from "../components/PersonaSettings";

/** 一个可以单独保存的设置区块，有改动时才出现保存按钮。这一块是干什么的写在问号里，不另起一行说明。
 *  untitled：放在弹层里用（弹层自己有标题），这里不再写一遍标题 */
function SettingsCard({ title, description, dirty, saving, onSave, untitled = false, children }: { title: string; description?: ReactNode; dirty: boolean; saving: boolean; onSave: () => void; untitled?: boolean; children: ReactNode }) {
  return (
    <Card className="p-5">
      {!untitled && (
        <div className="flex items-center gap-1.5">
          <h2 className="font-display text-[18px] font-semibold">{title}</h2>
          {description && <Hint text={description} about={title} />}
        </div>
      )}
      <div className={`${untitled ? "" : "mt-4"} flex flex-col gap-4`}>{children}</div>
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

/** 一行“名字 + 开关”。名字说清楚功能的不加问号；只有要解释的才传 hint */
function ToggleRow({ label, hint, checked, onChange, icon }: { label: string; hint?: ReactNode; checked: boolean; onChange: (next: boolean) => void; icon?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-3">
        {icon}
        <div className="flex min-w-0 items-center gap-1.5 text-[15px]">
          {label}
          {hint && <Hint text={hint} about={label} />}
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
function SystemStateRow({ ok, okText, badText, hint, action, actionLabel = "去设置" }: { ok: boolean; okText: string; badText: string; hint?: string; action?: () => void; actionLabel?: string }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-[14px] bg-paper px-4 py-3">
      <div className="flex min-w-0 items-center gap-1.5 text-[13px] leading-snug">
        <span className="min-w-0">{ok ? okText : badText}</span>
        {hint && <Hint text={hint} />}
      </div>
      {action && (
        <span className="shrink-0">
          <Button size="sm" variant="outline" onClick={action} className="whitespace-nowrap">
            {actionLabel}
          </Button>
        </span>
      )}
    </div>
  );
}

// ───────────── 拾光套餐 ─────────────

/**
 * 按月套餐：不用自己填 Key，也不用注册账号。买一张卡密，在这台手机上激活。
 * 卡密在服务端和设备绑定，换手机要另外开通。
 *
 * 套餐服务没配地址时（shared/plan.ts 里三项留空）这里显示“还没开通”的占位：
 * 入口先留着，配好地址、发版之后就能用，AI 接入的其它部分不受影响。
 */
function PlanSettings() {
  const bootstrap = useBootstrap();
  const queryClient = useQueryClient();
  const plan = bootstrap.data?.plan;
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState<"activate" | "refresh" | "pause" | "remove" | null>(null);
  const [shown, setShown] = useState(false);
  const [device, setDevice] = useState("");
  const confirm = useConfirm();

  useEffect(() => {
    if (!plan?.serviceReady) return;
    void api.planDeviceId().then(setDevice).catch(() => undefined);
  }, [plan?.serviceReady]);

  // 快到期（或者刚到期）时进来顺手问一次服务端：续上了就接着用，没续上也不影响别的
  useEffect(() => {
    if (!plan?.serviceReady || !plan.planId || plan.paused || plan.daysLeft > 1) return;
    void api.refreshPlan().then((next) => {
      queryClient.setQueryData<BootstrapResponse>(keys.bootstrap, (old) => (old ? { ...old, plan: next } : old));
    }).catch(() => undefined);
    // 只在进来时试一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan?.serviceReady, plan?.planId]);

  if (!plan) return null;

  if (!plan.serviceReady) {
    return (
      <div className="rounded-2xl border border-dashed border-line bg-paper/40 px-3.5 py-3">
        <div className="flex items-center gap-1.5 text-[14px] font-medium text-ink-soft">
          <BadgeCheck className="size-4" aria-hidden />
          拾光套餐
          <span className="rounded-full bg-line/60 px-2 py-0.5 text-[11.5px] font-normal">{plan.androidOnly ? "仅安卓应用" : "还没开通"}</span>
          <Hint
            about="拾光套餐"
            text={plan.androidOnly ? "拾光套餐要用这台手机系统密钥库里的密钥签名，网页版和 iPhone 上没有开通入口。装了安卓版，在设置里买卡密激活。" : "按月套餐，开通后不用自己填 Key。购买和激活要等套餐服务配好。"}
          />
        </div>
      </div>
    );
  }

  /** 每次改完套餐都重新读一遍引导数据：状态、具体用哪个模型都跟着变 */
  const after = async (next: PlanPublic) => {
    queryClient.setQueryData<BootstrapResponse>(keys.bootstrap, (old) => (old ? { ...old, plan: next } : old));
    await queryClient.invalidateQueries({ queryKey: keys.bootstrap });
  };

  const run = async (what: "activate" | "refresh" | "pause" | "remove", action: () => Promise<PlanPublic>, done: string) => {
    setBusy(what);
    try {
      await after(await action());
      toast(done, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : "没有完成，请稍后再试", "error");
    } finally {
      setBusy(null);
    }
  };

  const activate = () => run("activate", () => api.activatePlan(code), "已开通，现在用的是套餐的接口").then(() => setCode(""));
  const offer = PLAN_CATALOG[0];

  const status = plan.active
    ? `已开通，还有 ${plan.daysLeft} 天`
    : plan.expired
      ? "已到期"
      : plan.paused
        ? "已暂停"
        : "还没有开通";

  return (
    <div className="rounded-2xl border border-line bg-paper/65 px-3.5 py-3">
      {/* 标题和状态在一行，说明单独占满一行：挤在右侧会让说明变成一条窄条 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[14px] font-medium">
          <BadgeCheck className="size-4 shrink-0 text-accent" aria-hidden />
          拾光套餐
          <Hint about="拾光套餐" text="不用自己填 Key，也不用注册账号。买一张卡密，在这台手机上激活，直接用拾光配套的模型接口。卡密和这台手机绑定：应用重装后用原卡密重新激活就行；换新手机可以自助换绑，两次换机要隔开一段时间，急用联系卖家解绑。每天能调用的次数有上限。" />
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11.5px] ${plan.active ? "bg-accent-soft text-accent-deep" : "bg-line/60 text-ink-soft"}`}>{status}</span>
      </div>

      {plan.active && (
        <p className="mt-1.5 text-[12px] text-ink-soft">
          {plan.planName || "按月套餐"} · {fmtPlanExpiry(plan.expiresAt, true)} 到期{plan.codeHint ? ` · 卡密 ${plan.codeHint}` : ""}
          {" · "}今天已用 {plan.usedToday} 次{plan.dailyLimit > 0 ? ` / ${plan.dailyLimit} 次` : ""}
        </p>
      )}
      {plan.exhausted && <p className="mt-2 text-[12px] text-warn-ink">今天的次数用完了，北京时间 0 点恢复。</p>}
      {plan.lastError && <p className="mt-2 text-[12px] text-warn-ink">套餐暂时不能用：{plan.lastError}</p>}
      {plan.expired && <p className="mt-2 text-[12px] text-ink-soft">续一张卡密激活，就能接着用。</p>}

      <div className="mt-3 flex flex-col gap-2">
        {!plan.active && (
          <>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <TextInput
                  type={shown ? "text" : "password"}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={plan.expired ? "续费用：输入新卡密" : "输入卡密"}
                  aria-label="卡密"
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  className="pr-11"
                />
                <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? "隐藏卡密" : "显示卡密"} className="absolute right-1 top-1/2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-faint">
                  {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
              <Button variant="accent" onClick={() => void activate()} disabled={code.trim().length < 4 || busy !== null} loading={busy === "activate"}>
                激活
              </Button>
            </div>
            <Button
              variant="outline"
              block
              onClick={() => {
                const url = planBuyLink(device, offer.id);
                if (!url) return toast("购买页面还没配好", "error");
                if (!openExternal(url)) toast("没能打开浏览器", "error");
              }}
            >
              去购买卡密 · {yuan(offer.priceCents)} 元 / 月
            </Button>
          </>
        )}

        {plan.active && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void run("refresh", () => api.refreshPlan(), "已经是最新的状态")} loading={busy === "refresh"} disabled={busy !== null}>
              刷新状态
            </Button>
            <Button size="sm" variant="outline" onClick={() => void run("pause", () => api.setPlanPaused(true), "先不用套餐的接口了")} loading={busy === "pause"} disabled={busy !== null}>
              先不用
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                if (!(await confirm({ title: "在这台手机上移除套餐？", message: "套餐记录会从这台手机删掉。卡密本身仍然有效，重装或换手机后用原卡密重新激活就行。", confirmText: "移除", danger: true }))) return;
                await run("remove", () => api.removePlan(), "已经移除");
              }}
              loading={busy === "remove"}
              disabled={busy !== null}
            >
              移除
            </Button>
          </div>
        )}

        {plan.paused && !plan.expired && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="accent" onClick={() => void run("pause", () => api.setPlanPaused(false), "已重新用上套餐的接口")} loading={busy === "pause"} disabled={busy !== null}>
              重新用上
            </Button>
            <Button size="sm" variant="ghost" onClick={async () => {
              if (!(await confirm({ title: "在这台手机上移除套餐？", message: "套餐记录会从这台手机删掉，卡密本身仍然有效。", confirmText: "移除", danger: true }))) return;
              await run("remove", () => api.removePlan(), "已经移除");
            }} loading={busy === "remove"} disabled={busy !== null}>
              移除
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ───────────── AI 接入 ─────────────

/** 这一块的说明：设置页上在标题旁的问号里，助手页的弹层里在弹层标题旁 */
export const AI_SETTINGS_HINT = "选择适合你的方式。记录保存在手机上，使用云端时会发送本次请求所需的内容。";

/**
 * sheet：在助手页的弹层里显示（弹层自己有标题和问号），这里不再写一遍标题。
 * 助手页点页头的状态或“模型设置”打开的就是它，不用切到设置页。
 */
export function AiSettings({ sheet = false }: { sheet?: boolean }) {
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
    <SettingsCard title="AI 接入" description={sheet ? undefined : AI_SETTINGS_HINT} untitled={sheet} dirty={dirty} saving={saving} onSave={saveAll}>
      <PlanSettings />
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
      <Field
        label="API Key"
        hint={ai?.apiKeySet ? `已保存一个 Key（${ai.apiKeyHint}）。这里留空表示继续用它。` : "Key 保存在本机，用于向你填写的模型接口验证身份。"}
        note={ai?.apiKeySet && addressChanged ? "接口地址已修改，保存时会清除原来的 Key。请填写新地址的 Key。" : undefined}
      >
        <div className="flex gap-2">
          <div className="relative min-w-0 flex-1">
            <TextInput
              type={showKey ? "text" : "password"}
              aria-label="API Key"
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
        <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[14px] font-medium">
          生成参数
          <Hint about="生成参数" text={provider === "device" ? "用于本机和云端对话。本机默认回复 256 Token，最多 512。" : "用于对话回复。留空使用应用默认值。"} />
        </summary>
        <div className="mt-3 grid grid-cols-2 gap-3">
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
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-soft">
        <HintText label="Key 从哪来" text={`智谱编码套餐里的 Key 只能给编码工具用。这里需要到 bigmodel.cn 控制台另外创建一个 API Key；默认模型 ${DEFAULT_AI_MODEL} 支持识图。真实模型连不上时，应用会自动改用本机规则继续处理，不会卡住。`} />
        <HintText label="会发给模型什么" text="接入之后，每次和助手说话会发给模型接口三样东西：你说的这句话、最近几轮对话、以及从这台设备的数据里整理出的一份摘要（今天的安排、没做完的事、近 7 天身体数据、本月账目、最近的总结和过去 28 天的完成规律）。不填 Key 时这些都不会离开手机。" />
      </div>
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
        checked={assistant?.memory ?? true}
        onChange={(next) => void persist({ assistant: { memory: next } }, next ? "会记住你说到的事" : "不再从对话里记")}
      />
      <ToggleRow
        label="每天推荐今天的安排"
        checked={assistant?.dailyPlan ?? true}
        onChange={(next) => void persist({ assistant: { dailyPlan: next } }, next ? "已打开，今天就有一版" : "已关掉")}
      />

      <div className="flex items-center justify-between border-t border-line pt-4">
        <div className="text-[13px] font-medium text-ink-soft">已经记住的</div>
        <span className="text-[12px] text-ink-faint">{list.length} 条</span>
      </div>

      {memories.isLoading ? null : list.length === 0 ? (
        <p className="rounded-[14px] border border-dashed border-line px-4 py-3 text-[13px] text-ink-soft" data-testid="memories-empty">
          还没有记下什么。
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
          <summary className="flex cursor-pointer list-none items-center gap-1.5 text-[13px] font-medium text-ink-soft">
            从记录里看出来的习惯（{habitList.length} 项）
            <Hint about="看出来的习惯" text="这些不是记下来的话，是从你过去的安排和完成情况里算出来的，记录变了它也跟着变。" />
          </summary>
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

      <HintText className="text-[12.5px] text-ink-soft" label="这些记在哪里" text={aiMode !== "live" ? "这些只存在本机，不会离开这台设备。" : "这些只存在本机；和助手对话时，会连同上下文一起发给你自己填的模型接口。"} />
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
      <Field label="身体情况与习惯">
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

// ───────────── 外观：主题和背景 ─────────────

/** 每套主题下面的一句小字 */
const THEME_HINTS: Record<ThemeOption, string> = {
  light: "白底",
  cream: "带背景图",
  mint: "带背景图",
  sky: "带背景图",
  sakura: "带背景图",
  lavender: "带背景图",
  ocean: "带背景图",
  leaf: "带背景图",
  dark: "黑底",
  system: "跟着手机变",
  custom: "自己配色",
};

/**
 * 一套主题的小样：一小块页面（底色、一张卡片、一行字、一个主色圆点），配了背景的连背景一起画。
 * 外面套一层 data-theme，里面用的就是那套主题的变量，所以小样和真换上去的颜色一模一样
 */
function ThemeSwatch({ dataTheme, vars, background, className = "" }: { dataTheme: string; vars?: ThemeVars; background?: BuiltinBackground; className?: string }) {
  return (
    <div data-theme={dataTheme} style={vars as CSSProperties | undefined} className={`relative h-[58px] overflow-hidden rounded-[8px] bg-paper ${className}`}>
      {background && <img src={BACKGROUND_URLS[background]} alt="" className="absolute inset-0 size-full object-cover" />}
      {background && <div className="absolute inset-0 bg-paper/55" />}
      <div className="relative m-2 h-[42px] rounded-[7px] bg-card/90 p-2 shadow-card">
        <div className="h-[6px] w-8 rounded-full bg-ink" />
        <div className="mt-1.5 h-[4px] w-12 rounded-full bg-ink/30" />
        <div className="absolute bottom-2 right-2 size-3 rounded-full bg-accent" />
      </div>
    </div>
  );
}

/** 一排可以点的颜色，最后一个是“自己选”：点开系统给的取色器 */
function SwatchPicker({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<string>; onChange: (hex: string) => void }) {
  const current = value.toLowerCase();
  const inList = options.some((hex) => hex.toLowerCase() === current);
  return (
    <div>
      <div className="text-[13px] font-medium text-ink-soft">{label}</div>
      <div role="radiogroup" aria-label={label} className="mt-2 flex flex-wrap gap-2">
        {options.map((hex) => {
          const on = hex.toLowerCase() === current;
          return (
            <button
              key={hex}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={hex}
              onClick={() => onChange(hex)}
              className={`grid size-9 place-items-center rounded-full border-2 transition active:scale-95 ${on ? "border-ink" : "border-transparent"}`}
            >
              <span className="size-7 rounded-full" style={{ background: hex }} />
            </button>
          );
        })}
        <label className={`grid size-9 cursor-pointer place-items-center rounded-full border-2 ${inList ? "border-transparent" : "border-ink"}`}>
          <span className="relative grid size-7 place-items-center rounded-full text-white" style={{ background: value }}>
            <Pipette size={13} strokeWidth={2} />
            <input type="color" aria-label={`自己选${label}`} value={current} onChange={(event) => onChange(event.target.value)} className="sr-only" />
          </span>
        </label>
      </div>
    </div>
  );
}

function AppearanceSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const wallpaper = useWallpaper();
  const fileInput = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const saved = bootstrap.data?.settings.appearance ?? { theme: "light", accent: DEFAULT_ACCENT, paper: DEFAULT_PAPER, background: "none" };
  const [choice, setChoice] = useState<AppearancePrefs>(saved);
  const custom = deriveTheme(choice.accent, choice.paper);
  const dirty =
    choice.theme !== saved.theme ||
    choice.background !== saved.background ||
    (choice.theme === "custom" && (choice.accent !== saved.accent || choice.paper !== saved.paper));

  // 选一套主题：纸白和几套浅色主题是“一整套”，连配好的背景一起换；深色、跟随系统和自定义没有配背景，背景保持原样
  const pickTheme = (theme: ThemeOption) =>
    setChoice((current) => {
      const paired = defaultBackground(theme);
      return { ...current, theme, background: theme === "light" || paired !== "none" ? paired : current.background };
    });

  /** 选好的图在手机上缩小、压过，存进本机；背景换成“自己的图”（点保存才真正用上） */
  const readImage = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    try {
      await api.setWallpaper(await shrinkWallpaper(file));
      setChoice((current) => ({ ...current, background: "custom" }));
    } catch (err) {
      toast(err instanceof Error ? err.message : "这张图用不了", "error");
    } finally {
      setReading(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const save = async () => {
    // 选了“自己的图”却还没有图：图还没存进去，照实说一声，先按“无”保存
    const next = choice.background === "custom" && !wallpaper.data ? { ...choice, background: "none" as const } : choice;
    if (next !== choice) toast("还没有选图片，背景先按“无”保存");
    if (await persist({ appearance: next })) setChoice(next);
  };

  return (
    <SettingsCard title="外观" dirty={dirty} saving={saving} onSave={() => void save()} description="选一套主题，连它配好的背景一起换；背景也可以单独换成别的，或者用自己的一张图。">
      <input ref={fileInput} type="file" accept="image/*" aria-label="选择背景图片" className="sr-only" onChange={(event) => void readImage(event.target.files?.[0])} />
      <div role="radiogroup" aria-label="主题" className="grid grid-cols-3 items-stretch gap-2">
        {THEME_OPTIONS.map((theme) => {
          const on = choice.theme === theme;
          return (
            <button
              key={theme}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={THEME_NAMES[theme]}
              onClick={() => pickTheme(theme)}
              className={`min-w-0 rounded-[16px] border p-2 text-left transition active:scale-[0.98] ${on ? "border-ink" : "border-line"}`}
            >
              {theme === "system" ? (
                <div className="relative h-[58px] overflow-hidden rounded-[8px]">
                  <div className="absolute inset-y-0 left-0 w-1/2">
                    <ThemeSwatch dataTheme="light" className="h-full rounded-none" />
                  </div>
                  <div className="absolute inset-y-0 right-0 w-1/2">
                    <ThemeSwatch dataTheme="dark" className="h-full rounded-none" />
                  </div>
                </div>
              ) : (
                <ThemeSwatch
                  dataTheme={theme === "custom" ? (isDarkPaper(choice.paper) ? "custom-dark" : "custom-light") : theme}
                  vars={theme === "custom" ? custom : undefined}
                  background={theme === "custom" || theme === "dark" ? undefined : pairedBackground(theme)}
                />
              )}
              <div className={`mt-2 truncate text-[14px] ${on ? "font-semibold" : "font-medium"}`}>{THEME_NAMES[theme]}</div>
              <div className="text-[12px] leading-snug text-ink-faint">{THEME_HINTS[theme]}</div>
            </button>
          );
        })}
      </div>

      {choice.theme === "custom" && (
        <div className="flex flex-col gap-4 rounded-[16px] bg-paper p-4" data-testid="custom-theme">
          <SwatchPicker label="主色" value={choice.accent} options={ACCENT_SWATCHES} onChange={(accent) => setChoice((current) => ({ ...current, accent: normalizeHex(accent) ?? current.accent }))} />
          <SwatchPicker label="底色" value={choice.paper} options={[...PAPER_SWATCHES_LIGHT, ...PAPER_SWATCHES_DARK]} onChange={(paper) => setChoice((current) => ({ ...current, paper: normalizeHex(paper) ?? current.paper }))} />
        </div>
      )}

      <div className="text-[13px] font-medium text-ink-soft">背景</div>
      <div role="radiogroup" aria-label="背景" className="grid grid-cols-4 gap-2">
        {BACKGROUND_OPTIONS.map((background) => {
          const on = choice.background === background;
          const isCustom = background === "custom";
          return (
            <button
              key={background}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={BACKGROUND_NAMES[background]}
              onClick={() => {
                setChoice((current) => ({ ...current, background }));
                if (isCustom && !wallpaper.data) fileInput.current?.click();
              }}
              className={`min-w-0 rounded-[14px] border p-1.5 text-center transition active:scale-[0.98] ${on ? "border-ink" : "border-line"}`}
            >
              <div className="relative aspect-[3/4] overflow-hidden rounded-[9px] bg-paper">
                {isCustom ? (
                  wallpaper.data ? (
                    <img src={wallpaper.data.dataUrl} alt="" className="absolute inset-0 size-full object-cover" />
                  ) : (
                    <div className="grid size-full place-items-center text-ink-faint">
                      <ImagePlus size={20} strokeWidth={1.6} />
                    </div>
                  )
                ) : background === "none" ? (
                  <div className="grid size-full place-items-center text-ink-faint">
                    <Ban size={18} strokeWidth={1.6} />
                  </div>
                ) : (
                  <img src={BACKGROUND_URLS[background]} alt="" className="absolute inset-0 size-full object-cover" />
                )}
                {on && (
                  <span className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-ink text-card">
                    <Check size={12} strokeWidth={3} />
                  </span>
                )}
              </div>
              <div className={`mt-1 truncate text-[12px] ${on ? "font-semibold" : "font-medium"}`}>{BACKGROUND_NAMES[background]}</div>
            </button>
          );
        })}
      </div>
      {choice.background === "custom" && (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()} loading={reading}>
            {wallpaper.data ? "换一张图" : "选一张图"}
          </Button>
          {wallpaper.data && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                void api
                  .setWallpaper(null)
                  .then(() => setChoice((current) => ({ ...current, background: current.background === "custom" ? "none" : current.background })))
                  .catch((err: unknown) => toast(err instanceof Error ? err.message : "没删掉", "error"));
              }}
            >
              移除
            </Button>
          )}
          <span className="text-[12px] leading-relaxed text-ink-faint">自己选的图只存在这台手机上，不进备份。</span>
        </div>
      )}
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
      <ToggleRow label="到点提醒我" checked={enabled} onChange={setEnabled} />
      <Field label="默认提前多少分钟">
        <TextInput type="number" inputMode="numeric" min={0} max={240} value={lead} onChange={(e) => setLead(e.target.value)} />
      </Field>
      {isNativeApp && !isIOS && (
        <SystemStateRow
          ok={battery.ignoring}
          okText="电池优化已关闭"
          badText="省电可能推迟提醒"
          hint="打开系统列表后，找到拾光，选“不限制”。关掉后提醒不会被系统省电推迟。"
          action={battery.ignoring ? undefined : () => void openBatterySettings()}
        />
      )}
      <div className="flex flex-col gap-3 border-t border-line pt-4">
        <ToggleRow label="早间简报" checked={morningBrief} onChange={setMorningBrief} />
        {morningBrief && (
          <Field label="早间简报时间">
            <TextInput type="time" value={morningBriefTime} onChange={(e) => setMorningBriefTime(e.target.value)} />
          </Field>
        )}
        <ToggleRow label="晚间总结提醒" checked={eveningReview} onChange={setEveningReview} />
        {eveningReview && (
          <Field label="晚间总结提醒时间">
            <TextInput type="time" value={eveningReviewTime} onChange={(e) => setEveningReviewTime(e.target.value)} />
          </Field>
        )}
      </div>
      <HintText
        className="text-[12.5px] text-ink-soft"
        label="到点没响怎么办"
        text={isNativeApp
          ? "提醒由系统通知栏发出，不用打开应用，关屏也会准时响。确认系统允许拾光发通知，并且电池优化已关闭。"
          : "在手机上安装成应用后，提醒由系统通知栏发出，不用打开应用、关屏也会准时响。在浏览器里打开时，只有页面开着才会提醒。"}
      />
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
      ? "能读出中文回答"
      : status?.tts === "loading"
        ? "语音引擎还在启动…"
        : status?.tts === "noChinese"
          ? "语音引擎读不了中文，回答只显示文字"
          : status?.tts === "unavailable"
            ? "这台手机的语音引擎用不了，回答只显示文字"
            : "还不知道语音引擎能不能用";
  const offlineBundled = status?.offline ?? hasVoice;
  const engineText = !offlineBundled
    ? "这个安装包里没有带"
    : engine.state === "failed"
      ? `加载不了：${engine.message ?? "不知道为什么"}`
      : engine.state === "loading"
        ? "正在加载…"
        : engine.state === "ready" || status?.offlineReady
          ? "已加载好，随时能用"
          : "点话筒时才加载";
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
      <div className="flex items-center gap-1.5">
        <h2 className="font-display text-[18px] font-semibold">语音对话</h2>
        <Hint about="语音对话" text="在拾光AI页点话筒进入全屏对话，不经过输入法。点「说完了」发送这一句，点「结束对话」退出并放弃还在录的内容。" />
      </div>

      {!hasVoice ? (
        <p className="mt-3 text-[13px] leading-relaxed text-ink-soft">装成安卓应用之后才有：录音和朗读要用手机的麦克风和语音引擎。</p>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <SystemStateRow ok={mic === "granted"} okText="已允许使用麦克风" badText="还没允许麦克风" action={mic === "granted" ? undefined : () => void askMic()} />
            <div className="rounded-[14px] bg-paper px-4 py-3 text-[13px] leading-snug">{ttsText}</div>
            <SystemStateRow
              ok={offlineBundled && engine.state !== "failed"}
              okText={`离线识别：${engineText}`}
              badText={`离线识别：${engineText}`}
              hint="内置在安装包里，不用 Key、不联网。第一次要先把模型解出来，慢一些。"
              action={offlineBundled && engine.state !== "loading" && engine.state !== "ready" && !status?.offlineReady ? () => void tryEngine() : undefined}
              actionLabel="加载一下"
            />
            <SystemStateRow
              ok={status?.recognizer === true}
              okText="有系统自带的语音识别"
              badText="没有系统自带的语音识别"
              hint="系统识别不用 Key，一般要联网。国行手机多半没有，不用它也行。"
            />
          </div>

          {device ? <p className="text-[12.5px] leading-relaxed text-ink-soft">用本机模型时只用离线听写，回答只显示文字。原来的听写和朗读偏好会保留。</p> : <>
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
            checked={assistant?.voiceSpeak ?? true}
            onChange={(next) => void persist({ assistant: { voiceSpeak: next } }, next ? "会读出回答" : "回答只显示文字")}
          />
          </>}
          <ToggleRow
            label="说完停一下就发送"
            checked={assistant?.voiceAutoStop ?? true}
            onChange={(next) => void persist({ assistant: { voiceAutoStop: next } }, next ? "停顿一下就发送" : "可以点「说完了」发送")}
          />
          {!device && <>
          <ToggleRow
            label="连续对话"
            checked={assistant?.voiceContinuous ?? false}
            onChange={(next) => void persist({ assistant: { voiceContinuous: next } }, next ? "回答完会接着听" : "回答完就停")}
          />

          <Field label="听写模型" hint={`只有听写方式用到“模型接口”时才起作用。留空时按接口地址自动选：${fallbackModels.join("、")}。${live ? "" : "现在没有接入真实模型，这一项用不到。"}`}>
            <div className="flex gap-2">
              <TextInput aria-label="听写模型" value={asrModel} onChange={(e) => setAsrModel(e.target.value)} placeholder={fallbackModels[0]} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
              {asrModel.trim() !== saved ? (
                <Button size="sm" variant="outline" loading={saving} onClick={() => void persist({ assistant: { asrModel: asrModel.trim() } })}>
                  保存
                </Button>
              ) : null}
            </div>
          </Field>

          </>}
          <div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => void tryVoice()} loading={trying !== null}>
                <Mic className="size-4" />
                {trying === "listening" ? "正在听…说一句话" : trying === "transcribing" ? "正在听写…" : trying === "speaking" ? "正在读…" : "试一下：说一句话"}
              </Button>
              <Hint
                about="试一下"
                text={`${device ? "在手机上把录音转成文字。" : chosen === "offline" ? "用内置的离线识别试：会录一小段、在这台手机上认成文字，再把听到的读出来。" : chosen === "system" ? "用手机自带的识别试：会录一小段、交给手机的识别服务，再把听到的读出来。" : "会录一小段、听成文字，再把听到的读出来。"}离线识别只认得清短句，听不出来时会把原因写在这儿。`}
              />
            </div>
            {result && (
              <div className="mt-3">
                <Note tone={result.ok ? "info" : "warn"}>
                  {result.ok ? "听到的是：" : "没能试成："}
                  {result.text}
                </Note>
              </div>
            )}
          </div>

          <HintText
            className="text-[12.5px] text-ink-soft"
            label="录音怎么处理"
            text={<>点话筒后才用麦克风，切到后台就会停止。录音不存盘，也不进备份。离线听写只在这台手机上处理。{!device && "手机识别和朗读可能联网。使用模型接口听写时，录音会发给你填写的接口。"}</>}
          />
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

/**
 * 导入一份已经读好的备份：先给用户看里面有什么，再选合并还是覆盖。
 * 从文件导入和从云端恢复共用这一套。
 */
function ImportSheet({ parsed, onClose, onDone }: { parsed: ParsedBackup | null; onClose: () => void; onDone: (groups: BackupGroup[]) => Promise<void> }) {
  const [mode, setMode] = useState<"merge" | "replace">("merge");
  const [importGroups, setImportGroups] = useState<BackupGroup[]>([]);
  const [busy, setBusy] = useState(false);

  // 每换一份备份都从“合并、全选”开始
  useEffect(() => {
    setMode("merge");
    setImportGroups(parsed?.preview.groups ?? []);
  }, [parsed]);

  const selectedInvalid = importGroups.reduce((count, group) => count + (parsed?.preview.invalidByGroup[group] ?? 0), 0);

  const submit = async () => {
    if (!parsed) return;
    setBusy(true);
    try {
      await api.importBackup(parsed, mode, importGroups);
      await onDone(importGroups);
    } catch (err) {
      toast(err instanceof Error ? err.message : "导入失败", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={parsed !== null} onClose={onClose} title="导入备份">
      {parsed && (
        <div className="space-y-4">
          <p className="text-[13px] leading-relaxed text-ink-soft">
            {parsed.preview.exportedAt ? `导出于 ${backupTime(parsed.preview.exportedAt)}` : "不知道是什么时候导出的"}
            {parsed.preview.profileName ? `，来自 ${parsed.preview.profileName}` : ""}。
          </p>
          <BackupGroupChoices available={parsed.preview.groups} selected={importGroups} onChange={setImportGroups} preview={parsed.preview} />
          {selectedInvalid > 0 && <Note tone="warn">所选分类中有 {selectedInvalid} 条损坏记录。可用合并导入跳过损坏项。</Note>}
          {importGroups.includes("settings") && (parsed.preview.hasApiKey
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

          <Button variant={mode === "merge" ? "accent" : "danger"} block onClick={() => void submit()} disabled={!importGroups.length || (mode === "replace" && selectedInvalid > 0)} loading={busy}>
            {mode === "merge" ? "合并导入" : "覆盖导入"}
          </Button>
        </div>
      )}
    </Sheet>
  );
}

function DataTools() {
  const bootstrap = useBootstrap();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const fileRef = useRef<HTMLInputElement>(null);
  const hasSample = bootstrap.data?.hasSampleData ?? false;
  const [busy, setBusy] = useState<"seed" | "clear" | "export" | "wipe" | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [includeKey, setIncludeKey] = useState(false);
  const [exportGroups, setExportGroups] = useState<BackupGroup[]>([...BACKUP_GROUPS]);
  const [incoming, setIncoming] = useState<ParsedBackup | null>(null);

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
      setIncoming(await api.readBackup(await file.text()));
    } catch (err) {
      toast(err instanceof Error ? err.message : "读不出这个文件", "error");
    }
  };

  const wipeAll = async () => {
    if (!(await confirm({ title: "清空这台设备上的全部数据？", message: "日记、习惯、行程、身体数据、账目、通知、总结、对话记录、助手记忆和设置都会被删除，无法恢复。下载的模型可以在 AI 接入里单独删除。换手机请先导出备份；这台手机上的云端备份密钥也会一起删掉，请确认已经另行保存。", confirmText: "全部清空", danger: true }))) return;
    await run("wipe", () => api.wipeAll(), "已清空");
  };

  return (
    <>
      <Card className="p-5">
        <div className="flex items-center gap-1.5">
          <h2 className="font-display text-[18px] font-semibold">数据与备份</h2>
          <Hint about="数据与备份" text="记录存在这台设备上。启用云端模型时，相关内容会随请求发给你填写的接口；用了云端备份时，加密后的备份会存到发行方的服务器。" />
        </div>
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
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-soft">
          <HintText label="换手机怎么办" text="在旧手机上点“导出备份”，把那个 JSON 文件传到新手机（微信、网盘、数据线都可以），再在新手机的这里点“导入备份”。同一份内容两边都有时，保留较新的那一份。也可以用「云端备份」：数据加密后存到云端，换手机时输入备份密钥就能找回。" />
          <HintText label="卸载前注意" text="卸载应用或清除应用数据会删掉本机的内容，也会删掉这台手机上的备份密钥，请先导出，或者确认密钥已经另行保存。" />
        </div>

        <div className="mt-4 flex flex-col gap-2 border-t border-line pt-4">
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
          <Button variant="danger" block onClick={wipeAll} loading={busy === "wipe"}>
            清空这台设备上的全部数据
          </Button>
        </div>
      </Card>

      <Sheet open={exportOpen} onClose={() => setExportOpen(false)} title="导出备份">
        <div className="space-y-4">
          <BackupGroupChoices available={BACKUP_GROUPS} selected={exportGroups} onChange={setExportGroups} />
          {exportGroups.includes("diary") && <Note tone="warn">备份中会包含日记全文，拿到文件的人可以直接阅读。</Note>}
          {exportGroups.includes("settings") && (
            <div>
              <ToggleRow label="把 AI Key 也放进去" checked={includeKey} onChange={setIncludeKey} />
              {includeKey && <p className="mt-1.5 text-[12px] text-warn-ink">任何拿到这个文件的人都能看到你的 Key。</p>}
            </div>
          )}
          <Button variant="accent" block onClick={exportBackup} disabled={!exportGroups.length} loading={busy === "export"}>
            导出
          </Button>
        </div>
      </Sheet>

      <ImportSheet
        parsed={incoming}
        onClose={() => setIncoming(null)}
        onDone={async (groups) => {
          setIncoming(null);
          toast(`已导入 ${groups.length} 类数据`, "success");
          await queryClient.invalidateQueries();
        }}
      />
    </>
  );
}

// ───────────── 云端备份 ─────────────

/** 字节数写成给人看的大小 */
function sizeText(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** 复制一段文字。剪贴板接口用不了时退回到选中文字再复制 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 退到下面的办法
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  return ok;
}

/** 备份密钥的显示：四位一组、写在一行里，长按可以整段选中 */
function KeyDisplay({ value, testId }: { value: string; testId?: string }) {
  return (
    <div data-testid={testId} className="select-all overflow-x-auto whitespace-nowrap rounded-[14px] bg-paper px-3 py-3 text-center font-num text-[19px] tracking-[0.04em] text-ink">
      {formatBackupKey(value)}
    </div>
  );
}

/** 这台手机在备份列表里的名字 */
const deviceName = isNativeApp ? (isIOS ? "iPhone" : "安卓") : "网页";

/**
 * 云端备份：数据在这台手机上打包、加密后上传，换手机时输入备份密钥取回。
 * 服务器只看得到密文；密钥只存在本机，所以要提醒用户另行保存——丢了就找不回云端的备份。
 *
 * 服务没配地址时（shared/cloud.ts 里留空）显示“还没开通”的占位。
 */
function CloudBackupSettings() {
  const bootstrap = useBootstrap();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const cloud = bootstrap.data?.cloud;
  const [busy, setBusy] = useState<"create" | "adopt" | "bind" | "backup" | "download" | "forget" | null>(null);
  const [progress, setProgress] = useState("");
  /** 正在显示的密钥原文：刚生成的，或者用户点了“查看密钥” */
  const [shownKey, setShownKey] = useState("");
  const [adopting, setAdopting] = useState(false);
  const [input, setInput] = useState("");
  /** 上一次连上服务器时那边的情况 */
  const [vault, setVault] = useState<CloudVault | null>(null);
  const [list, setList] = useState<{ state: "loading" } | { state: "ready"; rows: CloudBackupEntry[] } | { state: "error"; message: string } | null>(null);
  const [picked, setPicked] = useState("");
  const [incoming, setIncoming] = useState<ParsedBackup | null>(null);
  const [forgetOpen, setForgetOpen] = useState(false);
  const [deleteRemote, setDeleteRemote] = useState(false);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: keys.bootstrap });
  };

  const run = async (which: NonNullable<typeof busy>, fn: () => Promise<void>, done?: string) => {
    setBusy(which);
    try {
      await fn();
      if (done) toast(done, "success");
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "操作失败", "error");
    } finally {
      setBusy(null);
      setProgress("");
    }
  };

  const saveOptions = async (patch: { auto?: boolean; includeKey?: boolean }) => {
    try {
      await api.setCloudBackupOptions(patch);
      await refresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : "保存失败", "error");
    }
  };

  /** 现在备份一次。done 给不出提示语时用默认的 */
  const backup = (done?: string) =>
    run("backup", async () => {
      const result = await api.runCloudBackup((p) =>
        setProgress(p.stage === "upload" ? `正在上传 ${sizeText(p.done)} / ${sizeText(p.total)}` : p.stage === "commit" ? "正在保存到云端…" : "正在打包…"),
      );
      toast(done ?? (result.skipped ? result.reason : `已备份到云端 · ${sizeText(result.size)}`), result.skipped ? "info" : "success");
    });

  const create = () =>
    run("create", async () => {
      setShownKey(await api.createCloudBackupKey(deviceName));
    });

  const adopt = () =>
    run("adopt", async () => {
      const { vault: info } = await api.adoptCloudBackupKey(input, deviceName);
      setInput("");
      setAdopting(false);
      setVault(info);
      toast(info.backups > 0 ? `已绑定，云端有 ${info.backups} 份备份` : "已绑定，云端还没有备份", "success");
    });

  const bind = () =>
    run("bind", async () => {
      const { vault: info } = await api.bindCloudBackup();
      setShownKey("");
      setVault(info);
      toast(info.backups > 0 ? `已连上，云端有 ${info.backups} 份备份` : "已开启云端备份", "success");
    });

  /** 复制密钥（带横线的写法，输入时不用管横线）。剪贴板接口用不了时退回到选中文字再复制 */
  const copy = async (value: string) => {
    const ok = await copyText(formatBackupKey(value));
    toast(ok ? "已复制" : "复制失败，请长按密钥手动复制", ok ? "success" : "error");
  };

  const openList = async () => {
    setPicked("");
    setList({ state: "loading" });
    try {
      setList({ state: "ready", rows: await api.listCloudBackups() });
    } catch (err) {
      setList({ state: "error", message: err instanceof Error ? err.message : "读取失败" });
    }
  };

  const restore = () =>
    run("download", async () => {
      const parsed = await api.downloadCloudBackup(picked);
      setList(null);
      setIncoming(parsed);
    });

  const forget = async () => {
    if (deleteRemote && !(await confirm({ title: "连云端的备份一起删除？", message: "云端的备份会全部删除，没有办法恢复。", confirmText: "全部删除", danger: true }))) return;
    await run("forget", async () => {
      await api.forgetCloudBackup(deleteRemote);
      setForgetOpen(false);
      setDeleteRemote(false);
      setVault(null);
    }, "已在这台手机上解除绑定");
  };

  if (!cloud) return null;

  // 云端备份是套餐专享：没有可用的套餐时不开通入口（已经存上去的备份不丢，套餐有效时随时取回）
  if (!cloud.planReady) {
    return (
      <Card className="p-5" testId="cloud-settings">
        <h2 className="font-display text-[18px] font-semibold">云端备份</h2>
        <div className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-soft">
          <span>需要拾光套餐，到「AI 接入」里开通。</span>
          <Hint text="已经存在云端的备份不会丢，套餐有效时随时可以取回。本机的导出、导入照常可用。" />
        </div>
        {cloud.hasKey && (
          <p className="mt-3 text-[12px] leading-relaxed text-ink-soft">
            这台手机的备份密钥{cloud.keyHint ? ` ${cloud.keyHint}` : ""} 一直有效，换套餐不影响它。
          </p>
        )}
      </Card>
    );
  }

  if (!cloud.serviceReady) {
    return (
      <Card className="p-5" testId="cloud-settings">
        <div className="flex items-center gap-1.5">
          <h2 className="font-display text-[18px] font-semibold">云端备份</h2>
          <Hint about="云端备份" text="开通后可以把数据加密存到云端，换手机时用备份密钥找回来。本机的导出、导入照常可用。" />
        </div>
        <div className="mt-4 rounded-2xl border border-dashed border-line bg-paper/40 px-3.5 py-3">
          <p className="text-[13px] text-ink-soft">还没有开通。</p>
        </div>
      </Card>
    );
  }

  // 还没有密钥：生成一把，或者输入以前保存过的
  if (!cloud.hasKey) {
    return (
      <Card className="p-5" testId="cloud-settings">
        <div className="flex items-center gap-1.5">
          <h2 className="font-display text-[18px] font-semibold">云端备份</h2>
          <Hint about="云端备份" text="把这台手机上的全部数据打成一个包、加密后存到云端，换手机或重装应用时用备份密钥找回来。数据先在这台手机上加密再上传，服务器看不到里面的内容。" />
        </div>
        <div className="mt-4 flex flex-col gap-2">
          {adopting ? (
            <>
              <Field label="备份密钥" hint="16 位字母或数字。不用区分大小写，横线和空格可以不填。">
                <TextInput
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="XXXX-XXXX-XXXX-XXXX"
                  aria-label="备份密钥"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                  className="font-num text-[16px] tracking-[0.08em]"
                />
              </Field>
              <Button variant="accent" block onClick={() => void adopt()} disabled={!parseBackupKey(input)} loading={busy === "adopt"}>
                验证并绑定
              </Button>
              <Button variant="ghost" block onClick={() => { setAdopting(false); setInput(""); }} disabled={busy !== null}>
                取消
              </Button>
            </>
          ) : (
            <>
              <Button variant="accent" block onClick={() => void create()} loading={busy === "create"} data-testid="cloud-create">
                <KeyRound className="size-4" />
                生成备份密钥并开启
              </Button>
              <Button variant="outline" block onClick={() => setAdopting(true)} data-testid="cloud-adopt">
                我有备份密钥（换手机恢复）
              </Button>
            </>
          )}
        </div>
      </Card>
    );
  }

  const lastLine = cloud.lastAt ? `上次备份 ${backupTime(cloud.lastAt)} · ${sizeText(cloud.lastSize)}` : "还没有备份过";
  const vaultLine = vault?.backups ? `云端现在有 ${vault.backups} 份备份，共 ${sizeText(vault.bytes)}。` : "";

  return (
    <>
      <Card className="p-5" testId="cloud-settings">
        <h2 className="font-display text-[18px] font-semibold">云端备份</h2>

        {/* 刚生成、还没确认保存：先把密钥交到用户手里 */}
        {!cloud.confirmed ? (
          <div className="mt-4 flex flex-col gap-2">
            <Note tone="warn">
              这是这台手机的备份密钥。换手机、重装应用时靠它取回云端的备份；服务器没有办法替你找回，请现在就抄下来或者截图保存。
            </Note>
            {shownKey ? (
              <KeyDisplay value={shownKey} testId="cloud-key" />
            ) : (
              <Button variant="outline" block onClick={() => void run("bind", async () => setShownKey(await api.revealCloudBackupKey()))}>
                显示密钥
              </Button>
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => void copy(shownKey)} disabled={!shownKey} data-testid="cloud-copy">
                复制
              </Button>
              <Button variant="accent" className="flex-1" onClick={() => void bind()} loading={busy === "bind"} data-testid="cloud-confirm">
                我已保存好
              </Button>
            </div>
            <Button
              variant="ghost"
              size="sm"
              block
              onClick={async () => {
                if (!(await confirm({ title: "不用这把密钥了？", message: "它还没有和云端绑定，删掉之后可以重新生成。", confirmText: "删掉", danger: true }))) return;
                await run("forget", async () => {
                  await api.forgetCloudBackup(false);
                  setShownKey("");
                }, "已删掉");
              }}
              disabled={busy !== null}
            >
              不用了，删掉这把密钥
            </Button>
          </div>
        ) : (
          <>
            <div className="mt-4 flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5 text-[14px] font-medium">
                <CloudUpload className="size-4 shrink-0 text-accent" aria-hidden />
                备份密钥
                <Hint about="备份密钥" text={`数据先在这台手机上加密再上传，服务器只保存密文。${cloud.keep ? `每个密钥在云端保留最近 ${cloud.keep} 份。` : "云端按时间留底，太旧的会自动让位。"}`} />
              </div>
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11.5px] ${cloud.bound ? "bg-accent-soft text-accent-deep" : "bg-line/60 text-ink-soft"}`}>
                {cloud.bound ? cloud.keyHint : "还没连上服务器"}
              </span>
            </div>
            <p className="mt-2 text-[13px]" data-testid="cloud-last">{lastLine}</p>
            {vaultLine && <p className="mt-1 text-[12px] text-ink-soft">{vaultLine}</p>}
            {cloud.lastError && <div className="mt-2"><Note tone="warn">上次自动备份没有成功：{cloud.lastError}</Note></div>}
            {!cloud.bound && (
              <div className="mt-2 flex items-center justify-between gap-2 rounded-[14px] bg-paper px-4 py-3">
                <div className="min-w-0 text-[13px] leading-snug">还没连上服务器</div>
                <Button size="sm" variant="outline" onClick={() => void bind()} loading={busy === "bind"} disabled={busy !== null}>重新连接</Button>
              </div>
            )}
            {progress && (
              <p className="mt-2 text-[12px] text-ink-soft" role="status" data-testid="cloud-progress">{progress}</p>
            )}

            <div className="mt-3 flex flex-col gap-2">
              <Button variant="accent" block onClick={() => void backup()} disabled={!cloud.bound || busy !== null} loading={busy === "backup"} data-testid="cloud-backup">
                <CloudUpload className="size-4" />
                立即备份
              </Button>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" onClick={() => void openList()} disabled={!cloud.bound || busy !== null} data-testid="cloud-restore">
                  从云端恢复
                </Button>
                <Button
                  variant="outline"
                  onClick={async () => {
                    if (!(await confirm({ title: "查看备份密钥？", message: "拿到这串密钥的人可以打开你云端的全部备份，不要给陌生人。", confirmText: "查看" }))) return;
                    setShownKey(await api.revealCloudBackupKey());
                  }}
                  data-testid="cloud-reveal"
                >
                  查看密钥
                </Button>
              </div>
            </div>

            <div className="mt-3 flex flex-col gap-2 border-t border-line pt-4">
              <ToggleRow label="每天自动备份一次" checked={cloud.auto} onChange={(next) => void saveOptions({ auto: next })} />
              <ToggleRow label="连 AI Key 一起备份" hint="加密后才上传。不勾的话，换手机后要重新填写 Key。" checked={cloud.includeKey} onChange={(next) => void saveOptions({ includeKey: next })} />
            </div>

            <div className="mt-4 border-t border-line pt-4">
              <Button variant="ghost" size="sm" block onClick={() => { setDeleteRemote(false); setForgetOpen(true); }} data-testid="cloud-forget">
                在这台手机上解除绑定
              </Button>
            </div>
          </>
        )}
      </Card>

      <Sheet open={shownKey !== "" && cloud.confirmed} onClose={() => setShownKey("")} title="备份密钥">
        <div className="space-y-4">
          <KeyDisplay value={shownKey} testId="cloud-key" />
          <p className="text-[13px] leading-relaxed text-ink-soft">换手机时点「我有备份密钥」，输入它就能取回。不要发给别人。</p>
          <Button variant="outline" block onClick={() => void copy(shownKey)}>
            复制
          </Button>
        </div>
      </Sheet>

      <Sheet open={list !== null} onClose={() => { setList(null); setPicked(""); }} title="从云端恢复">
        {list?.state === "loading" && <p className="text-[13px] text-ink-soft">正在读取云端的备份…</p>}
        {list?.state === "error" && (
          <div className="space-y-3">
            <Note tone="warn">{list.message}</Note>
            <Button variant="outline" block onClick={() => void openList()}>重试</Button>
          </div>
        )}
        {list?.state === "ready" &&
          (list.rows.length === 0 ? (
            <p className="text-[13px] leading-relaxed text-ink-soft">云端还没有备份。</p>
          ) : (
            <div className="space-y-4">
              <p className="text-[13px] leading-relaxed text-ink-soft">下载之后会先给你看里面有什么，再决定合并还是覆盖。</p>
              <div role="radiogroup" aria-label="云端的备份" className="flex flex-col gap-2">
                {list.rows.map((row) => (
                  <button
                    key={row.id}
                    type="button"
                    role="radio"
                    aria-checked={picked === row.id}
                    onClick={() => setPicked(row.id)}
                    className={`rounded-[14px] border px-3.5 py-3 text-left transition ${picked === row.id ? "border-ink bg-paper" : "border-line"}`}
                  >
                    <div className="text-[14px] font-medium">{backupTime(row.createdAt)}</div>
                    <div className="mt-0.5 text-[12px] text-ink-soft">
                      {sizeText(row.size)}
                      {row.device ? ` · 来自${row.device}` : ""}
                    </div>
                  </button>
                ))}
              </div>
              <Button variant="accent" block disabled={!picked} loading={busy === "download"} onClick={() => void restore()}>
                恢复这一份
              </Button>
            </div>
          ))}
      </Sheet>

      <Sheet open={forgetOpen} onClose={() => setForgetOpen(false)} title="解除绑定">
        <div className="space-y-4">
          <p className="text-[13px] leading-relaxed text-ink-soft">这台手机会忘掉备份密钥，不再自动备份。云端的备份不会因此删除，只要你还留着密钥，以后可以重新绑定。</p>
          {cloud.bound && <ToggleRow label="同时删除云端的全部备份" hint="删除后没有办法恢复。" checked={deleteRemote} onChange={setDeleteRemote} />}
          <Button variant="danger" block onClick={() => void forget()} loading={busy === "forget"}>
            解除绑定
          </Button>
        </div>
      </Sheet>

      <ImportSheet
        parsed={incoming}
        onClose={() => setIncoming(null)}
        onDone={async (groups) => {
          setIncoming(null);
          toast(`已从云端恢复 ${groups.length} 类数据`, "success");
          await queryClient.invalidateQueries();
        }}
      />
    </>
  );
}

// ───────────── 对话主题 ─────────────

/** AI 助手消息样式的四种选项。预览用固定的颜色，不跟着当前主题变（同外观那张卡的画法） */
const CHAT_THEME_LABELS = { wechat: "仿微信", classic: "经典", qq: "QQ", plain: "纯文字" } as const;

function ChatThemePreview({ theme }: { theme: ChatTheme }) {
  if (theme === "plain") {
    return (
      <div className="flex h-[46px] flex-col justify-center gap-1 rounded-[8px] border border-ink/10 bg-white px-2.5 py-1.5">
        <div className="text-[8px] leading-none text-zinc-400">我</div>
        <div className="h-[4px] w-16 rounded-full bg-zinc-800" />
        <div className="text-[8px] leading-none text-zinc-400">拾光</div>
        <div className="h-[4px] w-12 rounded-full bg-zinc-400" />
      </div>
    );
  }
  const me =
    theme === "wechat" ? "#95ec69" : theme === "qq" ? "#0b93ff" : "#f4f4f5";
  return (
    <div className="flex h-[46px] flex-col justify-center gap-1.5 rounded-[8px] border border-ink/10 bg-white px-2.5 py-1.5">
      <div className="flex justify-end">
        <div className={`h-[12px] w-[58%] ${theme === "qq" ? "rounded-[8px] rounded-ee-[3px]" : theme === "wechat" ? "rounded-[4px] rounded-ee-[2px]" : "rounded-[6px] border border-zinc-300"}`} style={{ background: me }} />
      </div>
      <div>
        <div className={`h-[12px] w-[72%] ${theme === "qq" ? "rounded-[8px] rounded-ss-[3px]" : theme === "wechat" ? "rounded-[4px] rounded-ss-[2px]" : "rounded-[6px] border border-zinc-300"}`} style={{ background: theme === "classic" ? "#fafafa" : "#ffffff", boxShadow: "0 0 0 1px rgba(0,0,0,0.06)" }} />
      </div>
    </div>
  );
}

/** AI 助手的消息样式。只换气泡、头像和尾巴；便签和待确认的卡片、提醒这些都不变 */
function ChatThemeSettings() {
  const bootstrap = useBootstrap();
  const { persist, saving } = usePersist();
  const saved = bootstrap.data?.settings.assistant.chatTheme ?? "wechat";
  const [choice, setChoice] = useState<ChatTheme>(saved);

  return (
    <SettingsCard title="对话主题" dirty={choice !== saved} saving={saving} onSave={() => persist({ assistant: { chatTheme: choice } })}>
      <div role="radiogroup" aria-label="对话主题" className="grid grid-cols-2 items-stretch gap-2">
        {(Object.keys(CHAT_THEME_LABELS) as ChatTheme[]).map((theme) => {
          const on = choice === theme;
          return (
            <button
              key={theme}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setChoice(theme)}
              className={`min-w-0 rounded-[16px] border p-2.5 text-left transition active:scale-[0.98] ${on ? "border-ink" : "border-line"}`}
            >
              <ChatThemePreview theme={theme} />
              <div className={`mt-2 text-[14px] ${on ? "font-semibold" : "font-medium"}`}>{CHAT_THEME_LABELS[theme]}</div>
              <div className="text-[12px] leading-snug text-ink-faint">
                {theme === "wechat" ? "绿气泡带头像" : theme === "classic" ? "整块的圆角卡片" : theme === "qq" ? "蓝气泡、圆头像" : "只有说话的人和内容"}
              </div>
            </button>
          );
        })}
      </div>
      <HintText
        className="text-[12.5px] text-ink-soft"
        label="换的是哪些东西"
        text="只换拾光AI里消息的样子（气泡、头像、尾巴）。推荐和建议的便签、待确认的卡片、提醒设置都不变；换完回到拾光AI就能看到。"
      />
    </SettingsCard>
  );
}

const MODULES = {
  ai: { title: "AI 接入", icon: SlidersHorizontal, panel: AiSettings },
  persona: { title: "AI 角色卡", icon: MessagesSquare, panel: PersonaSettings },
  chatTheme: { title: "对话主题", icon: Paintbrush, panel: ChatThemeSettings },
  memory: { title: "助手记忆", icon: Brain, panel: AssistantSettings },
  voice: { title: "语音对话", icon: Mic, panel: VoiceSettings },
  profile: { title: "个人画像", icon: CircleUserRound, panel: ProfileSettings },
  appearance: { title: "外观", icon: Moon, panel: AppearanceSettings },
  reminders: { title: "提醒", icon: Bell, panel: ReminderSettings },
  data: { title: "数据与备份", icon: Database, panel: DataTools },
  cloud: { title: "云端备份", icon: CloudUpload, panel: CloudBackupSettings },
};
export type SettingsModule = keyof typeof MODULES;
const CATEGORIES: { title: string; modules: SettingsModule[] }[] = [
  { title: "我的偏好", modules: ["profile", "appearance", "reminders"] },
  { title: "AI 与对话", modules: ["ai", "persona", "chatTheme", "memory", "voice"] },
  { title: "数据管理", modules: ["data", "cloud"] },
];

export function SettingsPage({ current, onSelect }: { current: SettingsModule | null; onSelect: (next: SettingsModule | null) => void }) {
  const { data } = useBootstrap();
  if (!data) return null;
  if (current) {
    const Panel = MODULES[current].panel;
    return (
      <div className="flex flex-col gap-2" key={current}>
        <SubPageBack label="设置" onClick={() => onSelect(null)} />
        <Panel />
      </div>
    );
  }
  const { profile, assistant, reminders, appearance } = data.settings;
  const detail: Record<SettingsModule, string> = {
    profile: profile.name || "作息与目标",
    appearance: appearanceLabel(appearance.theme, appearance.background),
    reminders: reminders.enabled ? "已开启" : "已关闭",
    // 套餐在用时先说套餐：这一栏显示的应该是此刻真正在用的那一个
    ai: data.plan?.active ? `套餐 · 还剩 ${data.plan.daysLeft} 天` : data.aiMode === "demo" ? "本机规则" : data.aiMode === "device" ? "本机模型" : data.aiModel,
    persona: activePersona(assistant).name,
    chatTheme: CHAT_THEME_LABELS[assistant.chatTheme ?? "wechat"],
    memory: assistant.memory ? "已开启" : "已关闭",
    voice: hasVoice ? "听写与朗读" : "使用说明",
    data: "导出与恢复",
    // 云端备份这一栏说最近一次备份是什么时候；没开启、开启后还没备份过各有一句
    cloud: !data.cloud?.hasKey ? "未开启" : data.cloud.lastAt ? `上次备份 ${data.cloud.lastAt.slice(5, 10).replace("-", "/")}` : "已开启",
  };
  return (
    <div className="flex flex-col gap-5" data-testid="settings-index">
      <div className="page-head">
        <h1 className="font-display text-[26px] font-semibold leading-tight">设置</h1>
      </div>
      {CATEGORIES.map(({ title, modules }) => (
        <GroupList
          key={title}
          title={title}
          items={modules.map((key) => {
            const { title: label, icon: Icon } = MODULES[key];
            return { label, icon: <Icon size={19} strokeWidth={1.7} />, detail: detail[key], onClick: () => onSelect(key) };
          })}
        />
      ))}
      <p className="text-center text-xs text-ink-soft">拾光 1.10.1 · 数据默认保存在本机</p>
    </div>
  );
}
