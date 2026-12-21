// 主题：一套主题就是一组 CSS 变量的值（变量在 web/src/index.css 里）。这里只放“随主题变”的那一部分：
// 底色、卡片、文字、线条、主色，和两处环境光。分类颜色、便签纸、开关这些各套主题共用，沿用浅色主题的默认值；
// 深色主题那一整套是手写的，在 index.css 里。
//
// 内置主题（浅色那几套）和“自定义主题”用的是同一个推导函数 deriveTheme：给它主色和底色，它算出其余的颜色，
// 并保证字和底的对比度够。浅色主题的 CSS 由 vite.config.ts 在构建时从这里生成，所以这里改了，页面就跟着变。

/** #rrggbb（也接受 #rgb），别的不认 */
export function normalizeHex(value: string): string | null {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const hex = match[1].length === 3 ? [...match[1]].map((char) => char + char).join("") : match[1];
  return `#${hex.toLowerCase()}`;
}

type Rgb = [number, number, number];

function toRgb(hex: string): Rgb {
  const normalized = normalizeHex(hex) ?? "#000000";
  return [1, 3, 5].map((at) => parseInt(normalized.slice(at, at + 2), 16)) as Rgb;
}

function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")).join("")}`;
}

/** a 往 b 调 t（0 到 1）：0 还是 a，1 就是 b */
export function mix(a: string, b: string, t: number): string {
  const from = toRgb(a);
  const to = toRgb(b);
  return toHex(from.map((channel, index) => channel + (to[index] - channel) * t) as Rgb);
}

/** 带透明度的写法，给 CSS 用 */
export function rgba(hex: string, alpha: number): string {
  const [r, g, b] = toRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 相对亮度（WCAG 的算法），0 是黑，1 是白 */
export function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 两个颜色的对比度，1 到 21；正文要 4.5 以上，大字和图标 3 以上 */
export function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/** 把 color 一步步往 toward 调，调到和 bg 的对比度不低于 want 就停；调到头还不够，就返回路上对比度最高的那一个 */
function walkToward(color: string, toward: string, bg: string, want: number): { color: string; ratio: number } {
  let current = normalizeHex(color) ?? "#000000";
  const best = { color: current, ratio: contrast(current, bg) };
  for (let step = 0; step < 48 && best.ratio < want; step++) {
    current = mix(current, toward, 0.1);
    const ratio = contrast(current, bg);
    if (ratio > best.ratio) {
      best.color = current;
      best.ratio = ratio;
    }
  }
  return best;
}

/**
 * 把一个颜色加深或提亮，一直到它和 bg 的对比度不低于 want。加深、提亮两头都试，先用够了的那一个；
 * 两头都不够（底色不深不浅）就用对比度高的那一个。
 */
export function ensureContrast(fore: string, bg: string, want: number): string {
  const darker = walkToward(fore, "#000000", bg, want);
  if (darker.ratio >= want) return darker.color;
  const lighter = walkToward(fore, "#ffffff", bg, want);
  if (lighter.ratio >= want) return lighter.color;
  return darker.ratio >= lighter.ratio ? darker.color : lighter.color;
}

/** 这一套里随主题变的变量 */
export interface ThemeVars {
  "--color-paper": string;
  "--color-paper-deep": string;
  "--color-card": string;
  "--color-ink": string;
  "--color-ink-soft": string;
  "--color-ink-faint": string;
  "--color-line": string;
  "--color-accent": string;
  "--color-accent-deep": string;
  "--color-accent-soft": string;
  "--color-accent-ink": string;
  "--color-accent-deep-ink": string;
  "--color-desk": string;
  "--glass-tint": string;
  "--glass-warm-light": string;
  "--glass-cool-light": string;
}

/** 默认的浅色主题（纸白）的那一组值。index.css 的 @theme 里是同一组数：这里再写一份，是为了别的主题下预览它时能把颜色换回来 */
export const LIGHT_VARS: ThemeVars = {
  "--color-paper": "#f6f6f7",
  "--color-paper-deep": "#ebebee",
  "--color-card": "#ffffff",
  "--color-ink": "#18181b",
  "--color-ink-soft": "#64646d",
  "--color-ink-faint": "#a1a1ab",
  "--color-line": "#e5e5e9",
  "--color-accent": "#c8553d",
  "--color-accent-deep": "#a8432e",
  "--color-accent-soft": "rgba(200, 85, 61, 0.12)",
  "--color-accent-ink": "#ffffff",
  "--color-accent-deep-ink": "#ffffff",
  "--color-desk": "#ebebee",
  "--glass-tint": "rgba(200, 85, 61, 0.13)",
  "--glass-warm-light": "rgba(223, 166, 143, 0.23)",
  "--glass-cool-light": "rgba(153, 179, 206, 0.22)",
};

/** 底色偏暗（亮度不到 0.3）就按深色主题来推导：字是浅的，卡片比底色略亮 */
export function isDarkPaper(paper: string): boolean {
  return luminance(normalizeHex(paper) ?? "#ffffff") < 0.3;
}

/**
 * 压在主色上的字：白字够清楚（对比度 3.2 以上）就用白的，不够就在浅墨和深墨里挑对比度高的那个（总能到 4 以上）。
 * paper 只是让墨色带上一点底色的色相。
 */
function inkOn(fill: string, paper: string): string {
  if (contrast("#ffffff", fill) >= 3.2) return "#ffffff";
  const lightInk = mix("#f1f1f3", paper, 0.06);
  const darkInk = mix("#1b1b20", paper, 0.1);
  return contrast(lightInk, fill) >= contrast(darkInk, fill) ? lightInk : darkInk;
}

/**
 * 正文用的墨色：浅底上用深墨，深底上用近乎白的字，都带一点底色的色相；底色不深不浅时两头比一下取对比度高的。
 * 浅底上能到 12 以上；底色是灰的，两头都不够，就调到能到的那一点（也还有 4.5 以上）。
 */
function inkFor(paper: string): string {
  const darkInk = mix("#1b1b20", paper, 0.1);
  const lightInk = mix("#f1f1f3", paper, 0.06);
  return ensureContrast(contrast(darkInk, paper) >= contrast(lightInk, paper) ? darkInk : lightInk, paper, 12);
}

/**
 * 给主色和底色，算出一套主题。目标：正文和底色的对比度 12 以上（浅底；灰底上至少 4.5），次要的字 4.5 以上，
 * 最淡的字 2.6 以上，主色的字 3.2 以上（深一档的 4.6 以上），压在主色上的字 3.2 以上（深一档的主色上也是）。
 */
export function deriveTheme(accentInput: string, paperInput: string): ThemeVars {
  const accent = normalizeHex(accentInput) ?? "#c8553d";
  const paper = normalizeHex(paperInput) ?? "#f6f6f7";
  const dark = isDarkPaper(paper);
  const ink = inkFor(paper);
  const card = dark ? mix(paper, "#ffffff", 0.07) : mix(paper, "#ffffff", 0.55);
  const text = ensureContrast(accent, card, 3.2);
  const deep = ensureContrast(mix(accent, dark ? "#ffffff" : "#000000", 0.16), card, 4.6);
  return {
    "--color-paper": paper,
    "--color-paper-deep": dark ? mix(paper, "#ffffff", 0.1) : mix(paper, ink, 0.06),
    "--color-card": card,
    "--color-ink": ink,
    "--color-ink-soft": ensureContrast(mix(ink, paper, dark ? 0.3 : 0.36), card, 4.5),
    "--color-ink-faint": ensureContrast(mix(ink, paper, dark ? 0.5 : 0.56), card, 2.6),
    "--color-line": mix(paper, ink, dark ? 0.2 : 0.13),
    "--color-accent": text,
    "--color-accent-deep": deep,
    "--color-accent-soft": rgba(dark ? mix(accent, "#ffffff", 0.25) : accent, 0.14),
    "--color-accent-ink": inkOn(text, paper),
    "--color-accent-deep-ink": inkOn(deep, paper),
    "--color-desk": dark ? "#000000" : mix(paper, ink, 0.05),
    "--glass-tint": rgba(dark ? mix(accent, "#ffffff", 0.3) : accent, 0.13),
    "--glass-warm-light": rgba(mix(accent, "#ffffff", 0.3), dark ? 0.16 : 0.26),
    "--glass-cool-light": rgba(mix(accent, "#ffffff", 0.62), dark ? 0.13 : 0.2),
  };
}

/** 设置里能选的主题：纸白、几套浅色的、深色、跟随系统、自定义 */
export const THEME_OPTIONS = ["light", "cream", "mint", "sky", "sakura", "lavender", "ocean", "leaf", "dark", "system", "custom"] as const;
export type ThemeId = (typeof THEME_OPTIONS)[number];
/** 写在页面根节点上的主题名：custom 按底色深浅落到这两个之一（深色那一套其余的变量和深色主题共用） */
export type ResolvedTheme = Exclude<ThemeId, "system" | "custom"> | "custom-light" | "custom-dark";

/** 背景图。none 是不用；custom 是自己选的图 */
export const BACKGROUND_OPTIONS = ["none", "warm", "mint", "sky", "sakura", "lavender", "ocean", "leaf", "night", "custom"] as const;
export type BackgroundId = (typeof BACKGROUND_OPTIONS)[number];
/** 应用里自带的那些背景图 */
export type BuiltinBackground = Exclude<BackgroundId, "none" | "custom">;

export type PresetId = Exclude<ThemeId, "light" | "dark" | "system" | "custom">;

/** 内置的浅色主题（纸白除外，它用的是默认的那一组值）。background 是配好的背景，选这套主题时一起换上 */
export const PRESET_THEMES: ReadonlyArray<{ id: PresetId; accent: string; paper: string; background: BuiltinBackground }> = [
  { id: "cream", accent: "#b26a4c", paper: "#f8f2e9", background: "warm" },
  { id: "mint", accent: "#1f9d78", paper: "#edf7f1", background: "mint" },
  { id: "sky", accent: "#2f7ecb", paper: "#edf4fb", background: "sky" },
  { id: "sakura", accent: "#d4526e", paper: "#fbf0f2", background: "sakura" },
  { id: "lavender", accent: "#7659c7", paper: "#f2effa", background: "lavender" },
  { id: "ocean", accent: "#168ea6", paper: "#ebf6f7", background: "ocean" },
  { id: "leaf", accent: "#5f8f3e", paper: "#f2f6ea", background: "leaf" },
];

export const THEME_NAMES: Record<ThemeId, string> = {
  light: "纸白",
  cream: "奶杏",
  mint: "薄荷",
  sky: "晴空",
  sakura: "樱粉",
  lavender: "薰衣草",
  ocean: "海盐",
  leaf: "抹茶",
  dark: "深色",
  system: "跟随系统",
  custom: "自定义",
};

export const BACKGROUND_NAMES: Record<BackgroundId, string> = {
  none: "无",
  warm: "暖阳",
  mint: "薄荷汽水",
  sky: "晴空",
  sakura: "樱花",
  lavender: "薰衣草",
  ocean: "海边",
  leaf: "林间",
  night: "夜空",
  custom: "自己的图",
};

/** 自定义主题里可以直接点的颜色（也允许自己填） */
export const ACCENT_SWATCHES = ["#c8553d", "#b26a4c", "#d4526e", "#7659c7", "#3f6fd8", "#2f8fcf", "#168ea6", "#2a9d6f", "#5f8f3e", "#a08a1e", "#2b2b30"] as const;
export const PAPER_SWATCHES_LIGHT = ["#f6f6f7", "#faf5ec", "#edf7f1", "#edf4fb", "#fbf0f2", "#f2effa", "#ebf6f7", "#f2f6ea"] as const;
export const PAPER_SWATCHES_DARK = ["#0e0e10", "#141a2a", "#101d1a", "#1c1420", "#1a150f"] as const;

export const DEFAULT_ACCENT = "#c8553d";
export const DEFAULT_PAPER = "#f6f6f7";

/** 每套主题配好的背景；没有写的就不带背景 */
export function defaultBackground(theme: ThemeId): BackgroundId {
  return pairedBackground(theme) ?? "none";
}

/** 内置主题里配了背景图的那几套：是哪一张 */
export function pairedBackground(theme: ThemeId): BuiltinBackground | undefined {
  return PRESET_THEMES.find((preset) => preset.id === theme)?.background;
}

/** 设置首页那一行右边的小字 */
export function appearanceLabel(theme: ThemeId, background: BackgroundId): string {
  const name = THEME_NAMES[theme] ?? theme;
  if (background === "none") return name;
  return background === "custom" ? `${name} · 自己的图` : `${name} · 带背景`;
}

/** 把一套变量写成 CSS 的声明列表 */
export function themeVarsCss(vars: ThemeVars): string {
  return (Object.entries(vars) as Array<[string, string]>).map(([name, value]) => `${name}:${value};`).join("");
}

/**
 * 浅色主题的 CSS：根节点带 data-theme="哪一套" 时整页换色；外观设置里的小预览也是靠它（预览外面套一层同样的 data-theme）。
 * 由 vite.config.ts 注入到 index.html 里，所以页面一出来就是对的颜色。color-scheme: light 让输入框、滚动条这些
 * 控件按浅色画，不看系统是深是浅（页面本身已经是浅色的了）。
 */
export function presetThemesCss(): string {
  const blocks: Array<[string, ThemeVars]> = [["light", LIGHT_VARS], ...PRESET_THEMES.map((preset) => [preset.id, deriveTheme(preset.accent, preset.paper)] as [string, ThemeVars])];
  return blocks.map(([id, vars]) => `[data-theme="${id}"]{color-scheme:light;${themeVarsCss(vars)}}`).join("\n");
}
