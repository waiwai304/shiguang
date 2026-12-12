// 主题：浅色（白底）、深色（黑底），或者跟随系统。
// 颜色都是 index.css 里的变量，页面根节点带上 data-theme 就整体换了。
// 设置存在本机的数据库里；另外在 localStorage 里留一份，页面一打开就能先涂上底色，不会先白一下再变黑。
import type { ThemeOption } from "./shared";

/** localStorage 里的键：存的是已经算出来的 "light" 或 "dark" */
const MIRROR_KEY = "shiguang-theme";

type Resolved = "light" | "dark";

const darkQuery = (): MediaQueryList | null => (typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null);

/** “跟随系统”落到具体哪一个 */
export function resolveTheme(option: ThemeOption): Resolved {
  if (option === "system") return darkQuery()?.matches ? "dark" : "light";
  return option;
}

function paint(resolved: Resolved): void {
  document.documentElement.dataset.theme = resolved;
  try {
    localStorage.setItem(MIRROR_KEY, resolved);
  } catch {
    // 隐私模式下 localStorage 可能不让写：只是少了一层提前上色，不影响使用
  }
  // 浏览器的地址栏、多任务窗口按主题配色
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved === "dark" ? "#0e0e10" : "#ffffff");
}

/** 启动时先用上次留下的主题上色，等设置读出来之后再按设置校正 */
export function paintStoredTheme(): Resolved {
  let resolved: Resolved = "light";
  try {
    resolved = localStorage.getItem(MIRROR_KEY) === "dark" ? "dark" : "light";
  } catch {
    resolved = "light";
  }
  paint(resolved);
  return resolved;
}

/**
 * 按设置换主题。返回一个函数，用来取消对系统的监听（“跟随系统”时系统换了主题，应用也跟着换）。
 * systemBars 由外面传进来：装成应用后要让安卓的状态栏图标跟着换颜色，浏览器里什么都不用做。
 */
export function applyTheme(option: ThemeOption, systemBars?: (style: "LIGHT" | "DARK" | "DEFAULT") => void): () => void {
  const set = () => {
    const resolved = resolveTheme(option);
    paint(resolved);
    systemBars?.(option === "system" ? "DEFAULT" : resolved === "dark" ? "DARK" : "LIGHT");
  };
  set();
  const query = option === "system" ? darkQuery() : null;
  query?.addEventListener("change", set);
  return () => query?.removeEventListener("change", set);
}
