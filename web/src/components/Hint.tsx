// 问号提示：说明文字平时不占地方，点一下问号才在它旁边弹出来。
// 气泡挂在 body 上、按问号的位置固定定位，所以放在卡片、弹层、带入场动画的页面里都不会被裁掉。
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** 同一时间只开一个：开新的之前先把旧的关掉 */
let closeOpen: (() => void) | null = null;

interface Place {
  left: number;
  top: number;
  side: "bottom" | "top";
  /** 小尖角离气泡左边缘多远，正对问号 */
  arrow: number;
}

/** 几个字加一个问号：页面上只留这几个字，点问号看完整的说明 */
export function HintText({ label, text, about, tone = "info", className = "" }: { label: ReactNode; text: ReactNode; about?: string; tone?: "info" | "warn"; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      {label}
      <Hint text={text} about={about ?? (typeof label === "string" ? label : "")} tone={tone} />
    </span>
  );
}

export function Hint({ text, about = "", tone = "info", className = "" }: { text: ReactNode; about?: string; tone?: "info" | "warn"; className?: string }) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const mine = () => setOpen(false);
    closeOpen?.();
    closeOpen = mine;
    return () => {
      if (closeOpen === mine) closeOpen = null;
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const put = () => {
      const anchor = button.current?.getBoundingClientRect();
      const panel = bubble.current;
      if (!anchor || !panel) return;
      const width = panel.offsetWidth;
      const height = panel.offsetHeight;
      const margin = 10;
      const gap = 9;
      const viewWidth = document.documentElement.clientWidth;
      const viewHeight = window.innerHeight;
      const center = anchor.left + anchor.width / 2;
      const left = Math.max(margin, Math.min(center - width / 2, viewWidth - margin - width));
      // 默认开在问号下面；下面放不下、上面放得下才开在上面
      const side: Place["side"] = anchor.bottom + gap + height <= viewHeight - margin || anchor.top - gap - height < margin ? "bottom" : "top";
      setPlace({ left, top: side === "bottom" ? anchor.bottom + gap : anchor.top - gap - height, side, arrow: Math.max(16, Math.min(center - left, width - 16)) });
    };
    put();
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!button.current?.contains(target) && !bubble.current?.contains(target)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      // 这一下 Esc 只用来收起说明，不再往上交给弹层：否则说明开着时按 Esc，弹层会跟着一起关掉
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("resize", put);
    window.addEventListener("scroll", put, true);
    document.addEventListener("pointerdown", onDown, true);
    // 挂在 window 的捕获阶段：弹层们是在 window 上冒泡时才处理 Esc 的，这里先一步把这一下用掉
    window.addEventListener("keydown", onKey, true);
    const observer = typeof ResizeObserver !== "undefined" && bubble.current ? new ResizeObserver(put) : null;
    if (observer && bubble.current) observer.observe(bubble.current);
    return () => {
      window.removeEventListener("resize", put);
      window.removeEventListener("scroll", put, true);
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      observer?.disconnect();
    };
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={about ? `说明：${about}` : "说明"}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        data-testid="hint"
        onClick={(event) => {
          // 放在 label 里时别顺手把焦点交给旁边的输入框
          event.preventDefault();
          event.stopPropagation();
          setOpen((now) => !now);
        }}
        className={`hint-dot ${tone === "warn" ? "hint-dot-warn" : ""} ${className}`}
      >
        ?
      </button>
      {open &&
        createPortal(
          <div
            ref={bubble}
            id={id}
            role="tooltip"
            data-testid="hint-bubble"
            data-side={place?.side ?? "bottom"}
            className="hint-bubble animate-pop"
            style={{ position: "fixed", left: place?.left, top: place?.top, visibility: place ? "visible" : "hidden", "--arrow-x": `${place?.arrow ?? 16}px`, transformOrigin: place?.side === "top" ? `${place.arrow}px 100%` : `${place?.arrow ?? 16}px 0` } as CSSProperties}
          >
            {text}
          </div>,
          document.body,
        )}
    </>
  );
}
