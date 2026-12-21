// 通用界面组件：卡片、按钮、标签、进度环、底部弹层、提示条、表单控件，以及轻量的 toast 和确认框。
// 说明性的文字不直接摆在页面上：放在 <Hint text="…" /> 的问号里，点一下才显示。
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type Ref,
  type TextareaHTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronDown, ChevronRight, X } from "lucide-react";
import { CATEGORY_META, categoryLabel, type Category } from "../shared";
import { Hint, HintText } from "./Hint";

export { Hint, HintText };

// ───────────── 卡片与分区 ─────────────

/** testId：走查脚本靠它找到某一张卡片 */
export function Card({ className = "", children, onClick, label, testId }: { className?: string; children: ReactNode; onClick?: () => void; label?: string; testId?: string }) {
  return (
    <div data-testid={testId} onClick={onClick} role={onClick ? "button" : undefined} aria-label={label} className={`rounded-[20px] border border-line bg-card shadow-card ${onClick ? "cursor-pointer transition active:scale-[0.99]" : ""} ${className}`}>
      {children}
    </div>
  );
}

/** 分区标题。这一块是干什么的写在 hint 里，不另起一行小字 */
export function SectionTitle({ children, extra, hint, about }: { children: ReactNode; extra?: ReactNode; hint?: ReactNode; about?: string }) {
  return (
    <div className="mb-3 mt-7 flex items-baseline justify-between gap-3 first:mt-0">
      <h2 className="flex items-center gap-1.5 font-display text-[17px] font-semibold tracking-wide text-ink">
        {children}
        {hint && <Hint text={hint} about={about ?? (typeof children === "string" ? children : "")} />}
      </h2>
      {extra}
    </div>
  );
}

/** 带类别色点的小标签 */
export function CategoryTag({ category, className = "" }: { category: Category | string; className?: string }) {
  const meta = CATEGORY_META[category as Category];
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${className}`}
      style={{ background: meta?.soft ?? "var(--color-other-soft)", color: meta?.color ?? "var(--color-other)" }}
    >
      <span className="size-1.5 rounded-full" style={{ background: meta?.color ?? "var(--color-other)" }} />
      {categoryLabel(category)}
    </span>
  );
}

/**
 * 二级页面（设置里的模块、“计划”页里的某一块）的页头：只有“返回”一件事，吸在顶上。
 * label 是要回去的那一页；读屏和走查用“返回 + label”这个名字找到它
 */
export function SubPageBack({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <div className="page-head">
      <button onClick={onClick} aria-label={`返回${label}`} className="-ml-2 flex min-h-11 w-fit items-center gap-1.5 px-2 text-[15px] font-medium text-accent-deep">
        <ArrowLeft size={18} />
        {label}
      </button>
    </div>
  );
}

/** 二级页面自己的标题行：左边是这一块叫什么，右边放这一块最常用的那一个（组）操作 */
export function SectionHead({ title, hint, about, action }: { title: string; hint?: ReactNode; about?: string; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <h2 className="flex items-center gap-1.5 font-display text-[20px] font-semibold leading-tight tracking-wide">
        {title}
        {hint && <Hint text={hint} about={about ?? title} />}
      </h2>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

/**
 * 分组列表（照系统设置的样子）：相关的几项排在一组，一行是“图标 + 名字 + 现在的情况 ›”。
 * 一级页面用它列出下面的二级页面：先看到每一块现在是什么情况，点进去才是细节
 */
export interface GroupItem {
  label: string;
  detail?: ReactNode;
  icon?: ReactNode;
  onClick: () => void;
}

export function GroupList({ title, items, testId }: { title: string; items: GroupItem[]; testId?: string }) {
  return (
    <section aria-label={title} data-testid={testId}>
      <h2 className="mb-2 px-2 text-[13px] font-medium text-ink-soft">{title}</h2>
      <div className="glass-surface divide-y divide-line/70 overflow-hidden rounded-[20px] border">
        {items.map((item) => (
          <button key={item.label} aria-label={item.label} onClick={item.onClick} className="flex min-h-[54px] w-full items-center gap-3 px-4 text-left transition active:bg-paper-deep">
            {item.icon && <span className="shrink-0 text-ink-soft">{item.icon}</span>}
            <span className="shrink-0 text-[15px] font-medium">{item.label}</span>
            <span className="ml-auto min-w-0 truncate text-[13px] text-ink-soft">{item.detail}</span>
            <ChevronRight className="-ml-1 shrink-0 text-ink-faint" size={16} />
          </button>
        ))}
      </div>
    </section>
  );
}

/** 提示条：info 是普通说明，warn 是提醒 */
export function Note({ tone = "info", icon, children }: { tone?: "info" | "warn"; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className={`flex gap-2.5 rounded-[14px] border px-3.5 py-3 text-[13px] leading-relaxed ${tone === "warn" ? "border-warn-line bg-warn-soft text-warn-ink" : "border-line bg-paper text-ink-soft"}`}>
      {icon && <span className={`mt-0.5 shrink-0 ${tone === "warn" ? "text-warn" : "text-ink-faint"}`}>{icon}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** 分段切换：几个选项里选一个。窄屏上放不下时整条可以横向滑动，不把字挤出去 */
export function Segmented<T extends string | number>({ value, onChange, options, label }: { value: T; onChange: (next: T) => void; options: Array<{ value: T; label: string }>; label?: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex overflow-x-auto rounded-full border border-line bg-paper p-0.5 [scrollbar-width:none]">
      {options.map((option) => (
        <button
          key={option.value}
          role="tab"
          aria-selected={value === option.value}
          onClick={() => onChange(option.value)}
          className={`min-h-10 shrink-0 grow whitespace-nowrap rounded-full px-1.5 py-1.5 text-[13px] transition ${value === option.value ? "bg-card font-medium text-ink shadow-card" : "text-ink-soft"}`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Empty({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      {icon && <div className="mb-1 text-ink-faint [&>svg]:size-8">{icon}</div>}
      <p className="font-display text-[16px] text-ink">{title}</p>
      {hint && <p className="max-w-[280px] text-[13px] leading-relaxed text-ink-soft">{hint}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

// ───────────── 按钮 ─────────────

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** note / noteGhost：放在便签上的两种，字用便签自己的墨色——深色主题下 text-ink 是浅的，在便签上看不清 */
  variant?: "ink" | "accent" | "outline" | "ghost" | "danger" | "note" | "noteGhost";
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  block?: boolean;
};

export function Button({ variant = "ink", size = "md", loading = false, block = false, className = "", children, disabled, ...rest }: ButtonProps) {
  const tones: Record<string, string> = {
    ink: "bg-ink text-card hover:bg-ink-deep active:bg-ink-press",
    accent: "bg-accent text-accent-ink hover:bg-accent-deep active:bg-accent-deep",
    outline: "border border-ink/20 bg-transparent text-ink active:bg-paper-deep",
    ghost: "bg-transparent text-ink-soft hover:bg-paper-deep hover:text-ink",
    danger: "bg-danger-soft text-accent-deep active:bg-danger-soft-deep",
    note: "border border-note-ink/30 bg-transparent text-note-ink active:bg-note-ink/10",
    noteGhost: "bg-transparent text-note-soft hover:bg-note-ink/10 hover:text-note-ink",
  };
  const sizes: Record<string, string> = { sm: "h-9 px-3.5 text-[13px]", md: "h-11 px-5 text-[15px]", lg: "h-[52px] px-6 text-[16px]" };
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-full font-medium transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-45 ${tones[variant]} ${sizes[size]} ${block ? "w-full" : ""} ${className}`}
    >
      {loading && (
        <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />
      )}
      {children}
    </button>
  );
}

// ───────────── 进度环 ─────────────

export function ProgressRing({ percent, size = 96, stroke = 8, color = "var(--color-ink)", track = "var(--color-line)", children }: { percent: number; size?: number; stroke?: number; color?: string; track?: string; children?: ReactNode }) {
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <div className="relative inline-grid place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={track} strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - clamped / 100)}
          style={{ transition: "stroke-dashoffset 0.7s cubic-bezier(0.2, 0.7, 0.2, 1)" }}
        />
      </svg>
      <div className="absolute inset-0 grid place-items-center">{children}</div>
    </div>
  );
}

// ───────────── 底部弹层 ─────────────

/** bare：里面的内容自带标题时，这里不再重复一遍，只留关闭按钮。hint：标题旁那个问号里的说明 */
export function Sheet({ open, onClose, title, hint, bare = false, children }: { open: boolean; onClose: () => void; title: string; hint?: string; bare?: boolean; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      // 已经被问号的说明用掉的 Esc（只收起说明）不再关弹层
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (panel.current === [...document.querySelectorAll('[role="dialog"]')].at(-1)) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;
  // 挂到 body 上：页面根节点带着入场动画，弹层留在里面会被吸底的导航栏盖住
  return createPortal(
    <div ref={panel} className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-backdrop backdrop-blur-xs" onClick={onClose} />
      <div className="glass-surface relative w-full max-w-[460px] animate-slide-up rounded-t-[28px] border px-5 pt-3 pb-safe sm:rounded-[28px]">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" />
        <div className="mb-4 flex items-center justify-between">
          {bare ? <span /> : (
            <div className="flex min-w-0 items-center gap-1.5">
              <h3 className="font-display text-[18px] font-semibold">{title}</h3>
              {hint && <Hint text={hint} about={title} />}
            </div>
          )}
          <button onClick={onClose} aria-label="关闭" className="-mr-2 grid size-9 shrink-0 place-items-center rounded-full text-ink-soft hover:bg-paper-deep">
            <X className="size-5" />
          </button>
        </div>
        <div className="max-h-[72dvh] overflow-y-auto pb-4">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

// ───────────── toast ─────────────

interface Toast {
  id: number;
  message: string;
  kind: "info" | "success" | "error";
}
type ToastListener = (toast: Toast) => void;
const toastListeners = new Set<ToastListener>();
let toastSeq = 0;

export function toast(message: string, kind: Toast["kind"] = "info"): void {
  toastListeners.forEach((fn) => fn({ id: ++toastSeq, message, kind }));
}

export function ToastHost() {
  const [items, setItems] = useState<Toast[]>([]);
  useEffect(() => {
    const listener: ToastListener = (t) => {
      setItems((prev) => [...prev.slice(-2), t]);
      window.setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== t.id)), 3200);
    };
    toastListeners.add(listener);
    return () => {
      toastListeners.delete(listener);
    };
  }, []);
  if (!items.length) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(var(--safe-top)+12px)] z-[90] flex flex-col items-center gap-2 px-4">
      {items.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto animate-rise rounded-full px-4 py-2.5 text-[13px] font-medium shadow-lift ${
            t.kind === "error" ? "bg-accent-deep text-accent-deep-ink" : t.kind === "success" ? "bg-ink text-card" : "bg-ink/90 text-card"
          }`}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}

// ───────────── 确认框 ─────────────

interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  danger?: boolean;
}

const ConfirmContext = createContext<(options: ConfirmOptions) => Promise<boolean>>(async () => false);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback((next: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
      setOptions(next);
    });
  }, []);
  const settle = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOptions(null);
  };

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      <Sheet open={options !== null} onClose={() => settle(false)} title={options?.title ?? ""}>
        {options?.message && <p className="text-[14px] leading-relaxed text-ink-soft">{options.message}</p>}
        <div className="mt-5 flex gap-3">
          <Button variant="outline" className="flex-1" onClick={() => settle(false)}>
            取消
          </Button>
          <Button variant={options?.danger ? "danger" : "ink"} className="flex-1" onClick={() => settle(true)}>
            {options?.confirmText ?? "确定"}
          </Button>
        </div>
      </Sheet>
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  return useContext(ConfirmContext);
}

// ───────────── 表单控件 ─────────────

const NOTE_PAPERS = ["", "note-blue", "note-green"] as const;

/** 便签用哪种浅色纸（浅黄 / 浅蓝 / 浅绿，见 index.css 的 .note-blue / .note-green）：按内容散出来，同一张便签每次都是同一种 */
export function noteVariant(seed: string): string {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return NOTE_PAPERS[hash % NOTE_PAPERS.length];
}

const controlClass =
  "h-11 w-full rounded-[12px] border border-line bg-paper px-3.5 text-[15px] text-ink outline-none transition placeholder:text-ink-faint focus:border-ink/40 focus:bg-card";

/**
 * 表单的一行。hint 是解释性的话，收在标签旁边的问号里；
 * note 是和当前状态有关、必须让人看到的话（比如“保存时会清除原来的 Key”），照常显示在输入框下面。
 *
 * 标签用 for 连到输入框上，问号放在 label 外面：问号是个按钮，包在 label 里的话 label 会连到按钮上，输入框就没有名字了。
 * 输入框外面又包了一层 div 的（比如带“清除”按钮的那种），id 给不到输入框，要在输入框上自己写 aria-label。
 */
export function Field({ label, hint, note, children }: { label: string; hint?: ReactNode; note?: ReactNode; children: ReactNode }) {
  const id = useId();
  const only = Children.toArray(children).length === 1 ? Children.toArray(children)[0] : null;
  const control = isValidElement<Record<string, unknown>>(only) && only.type !== "div" ? cloneElement(only, { id }) : children;
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5 text-[13px] font-medium text-ink-soft">
        <label htmlFor={id}>{label}</label>
        {hint && <Hint text={hint} about={label} />}
      </div>
      {control}
      {note && <span className="mt-1.5 block text-[12px] leading-relaxed text-ink-faint">{note}</span>}
    </div>
  );
}

export function TextInput({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={`${controlClass} ${className}`} />;
}

export function TextArea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: Ref<HTMLTextAreaElement> }) {
  return <textarea {...rest} className={`${controlClass} h-auto min-h-[88px] resize-y py-2.5 leading-relaxed ${className}`} />;
}

/** 开关，照 iOS 的样子：打开是绿的 */
export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (next: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors duration-200 ${checked ? "bg-switch" : "bg-switch-off"}`}
    >
      <span className={`absolute top-[2px] size-[27px] rounded-full bg-card shadow-[0_3px_8px_rgba(0,0,0,0.15),0_1px_1px_rgba(0,0,0,0.16)] transition-all duration-200 ${checked ? "left-[22px]" : "left-[2px]"}`} />
    </button>
  );
}

export function Select({ value, onChange, options, disabled, className = "", id }: { value: string; onChange: (next: string) => void; options: Array<{ value: string; label: string }>; disabled?: boolean; className?: string; id?: string }) {
  return (
    <div className={`relative ${className}`}>
      <select id={id} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${controlClass} appearance-none pr-9 disabled:opacity-50`}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-ink-faint" />
    </div>
  );
}

/** 行内可勾选的小圆圈 */
export function CheckCircle({ checked, onToggle, size = 26 }: { checked: boolean; onToggle: () => void; size?: number }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      role="checkbox"
      aria-checked={checked}
      aria-label={checked ? "标记为未完成" : "标记为完成"}
      className="grid shrink-0 place-items-center rounded-full border-[1.5px] transition-all active:scale-90"
      style={{ width: size, height: size, borderColor: checked ? "var(--color-good)" : "var(--color-ink-faint)", background: checked ? "var(--color-good)" : "transparent" }}
    >
      {checked && <Check className="animate-pop text-white" style={{ width: size * 0.6, height: size * 0.6 }} strokeWidth={3} />}
    </button>
  );
}

/** 状态点：good / ok / poor */
export function StatusDot({ status }: { status: "good" | "ok" | "poor" }) {
  const color = { good: "var(--color-good)", ok: "var(--color-warn)", poor: "var(--color-accent)" }[status];
  const text = { good: "不错", ok: "一般", poor: "要加油" }[status];
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-soft">
      <span className="size-2 rounded-full" style={{ background: color }} />
      {text}
    </span>
  );
}

/** 加载中的三个点 */
const DOTS = [0, 1, 2];

export function ThinkingDots({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-[13px] text-ink-soft">
      <span className="inline-flex gap-1">
        {DOTS.map((i) => (
          <span key={i} className="size-1.5 animate-pulse-dot rounded-full bg-ink-soft" style={{ animationDelay: `${i * 0.2}s` }} />
        ))}
      </span>
      {label}
    </span>
  );
}
