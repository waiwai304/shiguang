// 主题和背景。颜色都是 index.css 里的变量：页面根节点带上 data-theme（哪一套主题）和 data-bg（哪张背景）就整体换了。
// 另外几套主题的变量在 index.html 头部（构建时从 shared/themes.ts 生成）；自定义主题的变量在这里算出来，写在根节点的 style 上。
// 设置存在本机的数据库里；另外在 localStorage 里留一份，页面一打开就能先涂上，不会先白一下再变（index.html 里有一段同样的逻辑，在样式加载之前跑）。
import { deriveTheme, isDarkPaper, type AppearanceSettings, type BackgroundId, type ResolvedTheme, type ThemeVars } from "./shared";

/** localStorage 里的键：主题（已经算出来的那一套的名字）、自定义主题的那组变量、背景 */
const MIRROR_KEY = "shiguang-theme";
const VARS_KEY = "shiguang-theme-vars";
const BG_KEY = "shiguang-bg";

const darkQuery = (): MediaQueryList | null => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null);

/** “跟随系统”落到浅色还是深色；自定义主题按底色的深浅落到 custom-light / custom-dark；其余就是它自己 */
export function resolveTheme(appearance: Pick<AppearanceSettings, "theme" | "accent" | "paper">): ResolvedTheme {
  if (appearance.theme === "system") return darkQuery()?.matches ? "dark" : "light";
  if (appearance.theme === "custom") return isDarkPaper(appearance.paper) ? "custom-dark" : "custom-light";
  return appearance.theme;
}

/** 自定义主题的那一组变量；别的主题返回 null */
export function customVars(appearance: Pick<AppearanceSettings, "theme" | "accent" | "paper">): ThemeVars | null {
  return appearance.theme === "custom" ? deriveTheme(appearance.accent, appearance.paper) : null;
}

/** 自定义主题会写到根节点上的变量名（换回别的主题时照着这份名单擦掉） */
const CUSTOM_VAR_NAMES = Object.keys(deriveTheme("#000000", "#ffffff"));

/** 本机留的那份变量只认“变量名 → 颜色”这种形状的，别的一律不用 */
function sanitizeVars(raw: unknown): ThemeVars | null {
  if (!raw || typeof raw !== "object") return null;
  const vars = {} as ThemeVars;
  let count = 0;
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!CUSTOM_VAR_NAMES.includes(name) || typeof value !== "string" || !/^[#a-z0-9(),.%\s-]+$/i.test(value)) continue;
    vars[name as keyof ThemeVars] = value;
    count += 1;
  }
  return count ? vars : null;
}

function paint(resolved: ResolvedTheme, vars: ThemeVars | null): void {
  const root = document.documentElement;
  root.dataset.theme = resolved;
  for (const name of CUSTOM_VAR_NAMES) root.style.removeProperty(name);
  if (vars) for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
  // 打开时 index.html 里那段脚本给深色主题的根节点涂了底色：自定义的深色主题继续涂自己的底色，别的主题交还给样式表
  if (resolved === "custom-dark") root.style.backgroundColor = vars?.["--color-paper"] ?? "";
  else root.style.removeProperty("background-color");
  try {
    localStorage.setItem(MIRROR_KEY, resolved);
    localStorage.setItem(VARS_KEY, vars ? JSON.stringify(vars) : "");
  } catch {
    // 隐私模式下 localStorage 可能不让写：只是少了一层提前上色，不影响使用
  }
  // 浏览器的地址栏、多任务窗口按主题配色
  const paper = vars?.["--color-paper"];
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved.includes("dark") ? (paper ?? "#0e0e10") : (paper ?? "#ffffff"));
}

/** 背景图：根节点带 data-bg。none 是不用 */
export function applyBackground(id: BackgroundId): void {
  const root = document.documentElement;
  if (id === "none") delete root.dataset.bg;
  else root.dataset.bg = id;
  try {
    localStorage.setItem(BG_KEY, id);
  } catch {
    // 同上，写不进去就算了
  }
}

/** 自己选的背景图：转成一个地址交给 CSS（data-bg="custom" 时用的就是 --custom-bg） */
export function applyWallpaper(url: string | null): void {
  const root = document.documentElement;
  if (url) root.style.setProperty("--custom-bg", `url("${url}")`);
  else root.style.removeProperty("--custom-bg");
}

/** 启动时先用上次留下的主题和背景上色，等设置读出来之后再按设置校正 */
export function paintStoredTheme(): void {
  let resolved: ResolvedTheme = "light";
  let vars: ThemeVars | null = null;
  let background: BackgroundId = "none";
  try {
    const storedTheme = localStorage.getItem(MIRROR_KEY);
    if (storedTheme && /^[a-z-]+$/.test(storedTheme)) resolved = storedTheme as ResolvedTheme;
    if (resolved.startsWith("custom")) vars = sanitizeVars(JSON.parse(localStorage.getItem(VARS_KEY) ?? "null"));
    const storedBackground = localStorage.getItem(BG_KEY);
    if (storedBackground && /^[a-z-]+$/.test(storedBackground)) background = storedBackground as BackgroundId;
  } catch {
    // 读不出来就按默认的来
  }
  paint(resolved, vars);
  applyBackground(background);
}

/**
 * 按设置换主题和背景。返回一个函数，用来取消对系统的监听（“跟随系统”时系统换了主题，应用也跟着换）。
 * systemBars 由外面传进来：装成应用后要让安卓的状态栏图标跟着换颜色，浏览器里什么都不用做。
 */
export function applyTheme(appearance: AppearanceSettings, systemBars?: (style: "LIGHT" | "DARK" | "DEFAULT") => void): () => void {
  const set = () => {
    const resolved = resolveTheme(appearance);
    paint(resolved, customVars(appearance));
    applyBackground(appearance.background);
    systemBars?.(appearance.theme === "system" ? "DEFAULT" : resolved.includes("dark") ? "DARK" : "LIGHT");
  };
  set();
  const query = appearance.theme === "system" ? darkQuery() : null;
  query?.addEventListener("change", set);
  return () => query?.removeEventListener("change", set);
}
