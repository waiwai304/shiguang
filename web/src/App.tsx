// 应用外壳：底部导航、主题、到点横幅、返回键的处理；另外把今天的行程交给提醒调度器。
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BotMessageSquare, CalendarCheck, Settings as SettingsIcon, Wallet, type LucideIcon } from "lucide-react";
import { api } from "./api";
import { useBootstrap, useDay, useWallpaper } from "./hooks";
import { minimizeApp, onSharedText, setSystemBarsStyle, takeSharedText, watchSafeInsets } from "./native";
import { onReminder, syncReminders, type FiredReminder } from "./reminders";
import { applyTheme, applyWallpaper } from "./theme";
import { dataUrlToBlob } from "./wallpaper";
import { Button, ToastHost } from "./components/ui";
import { ShareSheet } from "./components/ShareSheet";
import { PlanPage } from "./pages/PlanPage";
import { LedgerPage } from "./pages/LedgerPage";
import { AssistantPage, type AssistantIntent, type AssistantRequest } from "./pages/AssistantPage";
import { SettingsPage, type SettingsModule } from "./pages/SettingsPage";

/** 底部导航的四个标签。助手是首页：一打开就是它 */
export type Tab = "assistant" | "plan" | "ledger" | "settings";
/** “计划”页里的二级页面：右上角的菜单和页面上的一块进去（安卓返回键退回计划页） */
export type PlanSection = "health" | "habits" | "diary" | "review" | "report" | "recall" | "countdown";

interface Nav {
  tab: Tab;
  setTab: (tab: Tab, module?: SettingsModule) => void;
  /** 跳到拾光AI（助手）并让它开始做一件事 */
  askAssistant: (intent: AssistantRequest) => void;
  /** “计划”页当前看的是哪一块；null 是计划页本身 */
  section: PlanSection | null;
  setSection: (section: PlanSection | null) => void;
}

const NavContext = createContext<Nav>({ tab: "assistant", setTab: () => {}, askAssistant: () => {}, section: null, setSection: () => {} });

export function useNav(): Nav {
  return useContext(NavContext);
}

const TABS: Array<{ id: Tab; label: string; icon: LucideIcon; name: string }> = [
  { id: "assistant", label: "拾光AI", icon: BotMessageSquare, name: "拾光AI" },
  { id: "plan", label: "计划", icon: CalendarCheck, name: "计划" },
  { id: "ledger", label: "记账", icon: Wallet, name: "记账" },
  { id: "settings", label: "设置", icon: SettingsIcon, name: "设置" },
];

function TabItem({ id, label, icon: Icon, name }: (typeof TABS)[number]) {
  const { tab, setTab } = useContext(NavContext);
  const active = tab === id;
  return (
    <button onClick={() => setTab(id)} aria-label={name} aria-current={active ? "page" : undefined} className={`nav-item ${id === "assistant" ? "nav-assistant" : ""}`}>
      <Icon className="size-5" strokeWidth={active ? 2.2 : 1.7} />
      <span>{label}</span>
    </button>
  );
}

function TabBar() {
  // 从左到右：拾光AI（首页）、计划、记账、设置
  return (
    <nav className="app-nav" aria-label="主导航">
      <div className="nav-tray glass-surface">
        {TABS.map((item) => (
          <TabItem key={item.id} {...item} />
        ))}
      </div>
    </nav>
  );
}

/** 到点后在顶部出现的横幅，一次只显示一条，其余排队 */
function ReminderBanner() {
  const [queue, setQueue] = useState<FiredReminder[]>([]);
  const [current, setCurrent] = useState<FiredReminder | null>(null);
  const { setTab } = useContext(NavContext);

  useEffect(() => onReminder((r) => setQueue((prev) => [...prev, r])), []);

  useEffect(() => {
    if (current) return;
    const [next, ...rest] = queue;
    if (!next) return;
    setQueue(rest);
    setCurrent(next);
  }, [queue, current]);

  useEffect(() => {
    if (!current) return;
    const timer = window.setTimeout(() => setCurrent(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [current]);

  if (!current) return null;
  return (
    <div className="fixed inset-x-0 top-[calc(var(--safe-top)+12px)] z-[80] flex justify-center px-3" role="alert">
      <div className="w-full max-w-[440px] animate-rise rounded-[18px] border border-line bg-card p-4 shadow-lift">
        <div className="mb-1 text-[12px] font-medium tracking-wide text-accent">到点了</div>
        <div className="font-display text-[18px] font-semibold text-ink">{current.title}</div>
        {current.body && <div className="mt-0.5 text-[13px] text-ink-soft">{current.body}</div>}
        <div className="mt-3 flex gap-2">
          <Button
            size="sm"
            onClick={() => {
              setTab("plan");
              setCurrent(null);
            }}
          >
            去看看
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setCurrent(null)}>
            知道了
          </Button>
        </div>
      </div>
    </div>
  );
}

/** 本地存储打不开时（比如浏览器的隐私模式限制）给出看得懂的说明，而不是一片空白 */
function StorageError({ message }: { message: string }) {
  return (
    <div className="app-shell grid min-h-dvh place-items-center px-8">
      <div className="text-center">
        <div className="font-display text-[28px] font-semibold tracking-[0.3em] text-ink">拾光</div>
        <p className="mt-4 text-[14px] leading-relaxed text-ink-soft">这台设备上的本地存储打不开，应用暂时没法用。你的数据都存在本机，不需要联网。</p>
        <p className="mt-2 text-[12px] leading-relaxed text-ink-faint">可以试试关掉浏览器的无痕模式，或者在系统设置里允许这个应用存储数据。</p>
        <p className="mt-2 break-all text-[12px] leading-relaxed text-ink-faint">{message}</p>
        <Button className="mt-5" onClick={() => window.location.reload()}>
          重新打开
        </Button>
      </div>
    </div>
  );
}

function LoadingScreen() {
  return (
    <div className="app-shell grid min-h-dvh place-items-center">
      <div className="text-center">
        <div className="font-display text-[28px] font-semibold tracking-[0.3em] text-ink">拾光</div>
        <div className="mt-2 text-[13px] text-ink-faint">正在打开</div>
      </div>
    </div>
  );
}

export function App() {
  const bootstrap = useBootstrap();
  // 一打开是拾光AI（助手）
  const [tab, changeTab] = useState<Tab>("assistant");
  const [settingsModule, setSettingsModule] = useState<SettingsModule | null>(null);
  const setTab = useCallback((next: Tab, module?: SettingsModule) => {
    setSettingsModule(next === "settings" ? module ?? null : null);
    changeTab(next);
  }, []);
  const [intent, setIntent] = useState<AssistantIntent | null>(null);
  const [section, setSection] = useState<PlanSection | null>(null);
  const askAssistant = useCallback((next: AssistantRequest) => {
    setIntent({ ...next, nonce: Date.now() });
    setTab("assistant");
  }, []);
  const nav = useMemo<Nav>(() => ({ tab, setTab, askAssistant, section, setSection }), [tab, setTab, askAssistant, section]);
  // 切到别的标签时，计划页里点开的二级页面收起；设置里的模块由 setTab 自己管
  useEffect(() => {
    if (tab !== "plan" && section) setSection(null);
  }, [tab, section, setSection]);
  // 换了标签、进了二级页面、从二级页面回来，都从顶上开始：计划页可能已经往下滚了不少，二级页面不能接着那个位置
  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [tab, settingsModule, section]);

  // 设置里的主题和背景：各套主题、跟随系统，或者自己配的那一套；背景图也是。装成应用后，系统栏的图标颜色跟着深浅换。
  // 设置还没读出来的时候先不碰：页面一打开时 index.html 已经按上次的主题上过色了，这里等读出来再校正，免得闪一下
  const appearance = bootstrap.data?.settings.appearance;
  const theme = appearance?.theme;
  const accent = appearance?.accent;
  const paper = appearance?.paper;
  const background = appearance?.background;
  useEffect(() => {
    if (!appearance) return;
    return applyTheme(appearance, (style) => void setSystemBarsStyle(style));
  }, [appearance, theme, accent, paper, background]);

  // 自己选的背景图：从数据库里读出来，转成一个本地的地址交给样式（只在背景选了“自己的图”时用得上）
  const wallpaperData = useWallpaper().data?.dataUrl;
  useEffect(() => {
    if (!wallpaperData) {
      applyWallpaper(null);
      return;
    }
    let url = "";
    try {
      url = URL.createObjectURL(dataUrlToBlob(wallpaperData));
    } catch {
      applyWallpaper(null);
      return;
    }
    applyWallpaper(url);
    // 换掉或关掉之后，老的那张图等页面不再用了再放开
    return () => {
      applyWallpaper(null);
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    };
  }, [wallpaperData]);

  // 状态栏和手势条的真实高度（应用是 edge-to-edge 的，一部分机型的 WebView 里 env() 是 0）：开应用问一次，转屏幕再问
  useEffect(() => {
    void watchSafeInsets();
  }, []);

  // 应用的返回键：先关掉最上面的弹层，再从二级页面退回一级（设置里的模块、计划页里的某一块），再回到拾光AI（首页），最后才退到后台
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const sectionRef = useRef(section);
  sectionRef.current = section;
  useEffect(() => {
    const onBack = () => {
      // 点开的说明和弹层都监听了 Escape，借用它来关：说明开着时先收起说明（它会先把这一下用掉，弹层不跟着关）
      if (document.querySelector('[role="tooltip"], [role="dialog"]')) {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        return;
      }
      if (tabRef.current === "settings" && settingsModule) setSettingsModule(null);
      else if (tabRef.current === "plan" && sectionRef.current) setSection(null);
      else if (tabRef.current !== "assistant") setTab("assistant");
      else void minimizeApp();
    };
    document.addEventListener("shiguang:back", onBack);
    return () => document.removeEventListener("shiguang:back", onBack);
  }, [settingsModule, setTab]);

  // 别的应用分享来的文字：应用是带着它打开的，或者开着的时候又分享了一次。先挂监听，再取启动时带着的那一段
  const [sharedText, setSharedText] = useState<string | null>(null);
  useEffect(() => {
    const listen = onSharedText(setSharedText);
    void listen.ready.then(async () => {
      const text = await takeSharedText();
      if (text) setSharedText(text);
    });
    return listen.remove;
  }, []);

  // 应用开着的时候，页内调度器负责弹出横幅；装成应用后，系统通知另有一套
  const today = bootstrap.data?.today ?? "";
  const todayDetail = useDay(today);
  const remindersOn = bootstrap.data?.settings.reminders.enabled ?? false;
  const todayEvents = todayDetail.data?.events;
  useEffect(() => {
    if (todayEvents) syncReminders(todayEvents, remindersOn);
  }, [todayEvents, remindersOn]);

  // 云端备份开了“每天自动备份”：应用打开、或者从后台回来时，到了时间就备份一次。
  // 失败不打扰，原因记在设置页里；没到时间、没开、正在做，都会立刻返回
  const cloudAuto = bootstrap.data?.cloud.auto ?? false;
  useEffect(() => {
    if (!cloudAuto) return;
    const tryBackup = () => void api.autoCloudBackup().catch(() => undefined);
    const onVisible = () => {
      if (document.visibilityState === "visible") tryBackup();
    };
    // 先让页面画出来，过一会儿再备份
    const timer = window.setTimeout(tryBackup, 8000);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [cloudAuto]);

  // 周期账单：应用打开、或者从后台回来的时候看一眼，今天该付的（和关着的时候错过的）记进账本。
  // 只在这两个时刻做，不跟着计划页每半分钟的刷新跑；记完的下一行提醒在计划页的“留意”里
  useEffect(() => {
    const post = () => void api.applyRecurringBills().catch(() => undefined);
    const onVisible = () => {
      if (document.visibilityState === "visible") post();
    };
    post();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  if (bootstrap.isPending) return <LoadingScreen />;
  if (bootstrap.isError) return <StorageError message={bootstrap.error instanceof Error ? bootstrap.error.message : String(bootstrap.error)} />;

  const showAssistant = tab === "assistant";
  return (
    <NavContext.Provider value={nav}>
      <div className="app-shell flex min-h-dvh flex-col">
        {/* 背景图：选了才显示，垫在页面底下（见 index.css 里 .app-backdrop） */}
        <div className="app-backdrop" aria-hidden="true" />
        {/* 拾光AI（助手）一直挂着（切走再回来，对话还在），不显示时整块藏起来，回来时直接显示最新消息 */}
        <main className={`page-scroll flex-col px-5 pb-2 ${showAssistant ? "flex flex-1" : "hidden"}`}>
          <AssistantPage active={showAssistant} intent={intent} onIntentHandled={() => setIntent(null)} />
        </main>
        {!showAssistant && (
          <main key={tab} className="stagger page-scroll flex-1 px-5 pb-4">
            {tab === "plan" && <PlanPage section={section} onSectionChange={setSection} />}
            {tab === "ledger" && <LedgerPage />}
            {tab === "settings" && <SettingsPage current={settingsModule} onSelect={setSettingsModule} />}
          </main>
        )}
        <TabBar />
      </div>
      <ReminderBanner />
      {sharedText !== null && <ShareSheet text={sharedText} onClose={() => setSharedText(null)} />}
      <ToastHost />
    </NavContext.Provider>
  );
}
