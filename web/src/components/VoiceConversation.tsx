import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { AudioLines, LoaderCircle, Mic, PhoneOff, Repeat2, Square } from "lucide-react";
import { onRecordingLevel } from "../native";
import type { VoiceTalk } from "../voice";

export interface VoiceCaption {
  id: number;
  speaker: "你" | "拾光" | "提示" | "待确认" | "已保存" | "计划草案";
  text: string;
}

/** 外层响应真实音量，球体呼吸和内部波纹各自运动。 */
function VoiceOrb({ capturing }: { capturing: boolean }) {
  const orb = useRef<HTMLDivElement>(null);
  // 高频音量事件只更新这一层，避免整页聊天记录反复渲染。
  useLayoutEffect(() => {
    if (!capturing) return;
    const el = orb.current!;
    let active = true;
    const levels = onRecordingLevel(({ level }) => {
      if (active) el.style.transform = `scale(${1 + Math.min(1, Math.max(0, level)) * 0.115})`;
    });
    return () => {
      active = false;
      levels.remove();
      el.style.transform = "";
    };
  }, [capturing]);

  return (
    <div ref={orb} className="voice-orb" data-testid="voice-orb" aria-hidden="true">
      <div className="voice-pearl">
        <div className="voice-cloud" />
        <svg viewBox="0 0 300 300" className="voice-waves">
          <defs>
            <linearGradient id="voice-light" x1="0" y1="0" x2="0.15" y2="1">
              <stop stopColor="var(--voice-glint)" stopOpacity=".86" />
              <stop offset=".5" stopColor="var(--voice-sky)" stopOpacity=".45" />
              <stop offset="1" stopColor="var(--voice-iris)" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="voice-dusk" x1="0" y1="0" x2=".85" y2=".6">
              <stop stopColor="var(--voice-iris)" stopOpacity=".78" />
              <stop offset=".62" stopColor="var(--voice-rose)" stopOpacity=".72" />
              <stop offset="1" stopColor="var(--voice-glint)" stopOpacity=".82" />
            </linearGradient>
          </defs>
          <g className="voice-swell">
            <path fill="url(#voice-light)" d="M-50 172 C64 215 135 32 249 123 S350 147 365 88 V335 H-50Z" />
            <path fill="url(#voice-dusk)" d="M-60 136 C58 41 131 250 261 135 S328 94 365 98 V340 H-60Z" />
          </g>
          <g className="voice-swell voice-swell-front">
            <path fill="url(#voice-light)" d="M-54 139 C25 100 75 268 188 175 S285 110 370 152 V335 H-54Z" />
            <path fill="url(#voice-light)" opacity=".66" d="M-55 208 C40 242 88 117 182 172 S252 258 369 131 V335 H-55Z" />
          </g>
        </svg>
      </div>
    </div>
  );
}

interface Props {
  voice: VoiceTalk;
  captions: VoiceCaption[];
  device: boolean;
  diaryCount?: number;
  onEnd: () => void;
}

export function VoiceConversation({ voice, captions, device, diaryCount, onEnd }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const { phase, note } = voice.state;
  const { capturing, heard } = voice;
  const speaking = phase === "speaking";
  const waiting = !capturing && !speaking && phase !== "idle";
  const title = {
    listening: capturing ? "正在听…" : "正在准备话筒…",
    transcribing: "正在转文字…",
    thinking: "拾光在想…",
    speaking: "拾光正在说话",
    idle: note ? "已暂停" : "这一轮说完了",
  }[phase];
  const hint = note || voice.notice || (capturing
    ? voice.autoStop ? "停顿一下自动发送，也可以点「说完了」" : "说完后点「说完了」发送"
    : speaking && voice.continuous ? "读完后会接着听" : "");

  useLayoutEffect(() => {
    const panel = dialog.current!;
    const root = document.documentElement;
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    panel.showModal();
    return () => {
      panel.close();
      root.style.overflow = overflow;
    };
  }, []);

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onEnd();
      }
    };
    const visibility = () => {
      if (document.hidden) onEnd();
    };
    window.addEventListener("keydown", escape);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("keydown", escape);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [onEnd]);

  // 上滑回看时保持阅读位置，滚回末尾后再跟随新字幕。
  useLayoutEffect(() => {
    const el = transcript.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [captions, heard, phase]);

  return createPortal(
    <dialog ref={dialog} role="dialog" aria-label="语音对话" aria-modal="true" data-testid="voice-bar"
      className="voice-screen" data-phase={phase} onCancel={(event) => { event.preventDefault(); onEnd(); }}>
      <div className="voice-layout">
        <header className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold">
            <AudioLines aria-hidden="true" size={21} className="text-study" />语音对话
          </h2>
          {device ? <span className="text-sm text-ink-soft">本机对话</span> : (
            <button aria-pressed={voice.continuous} onClick={() => voice.setContinuous(!voice.continuous)}
              className="voice-repeat flex items-center gap-1.5 rounded-full border px-3 text-[13px]">
              <Repeat2 size={16} aria-hidden="true" />连续对话
            </button>
          )}
        </header>
        <div className="voice-stage">
          <VoiceOrb capturing={capturing} />
        </div>
        <div className="voice-status text-center" role="status">
          <p className="font-display text-[23px] font-semibold">{title}</p>
          <p className="mt-1 min-h-5 text-[13px] leading-5 text-ink-soft">{diaryCount ? `下一句参考 ${diaryCount} 篇日记，回答只显示字幕` : hint}</p>
        </div>
        <div className="voice-captions" ref={transcript} role="log" aria-label="对话字幕"
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.clientHeight - el.scrollTop < 32;
          }}>
          {captions.map(({ id, speaker, text }) => (
            <p key={id} data-speaker={speaker}><span>{speaker}</span>{text}</p>
          ))}
          {heard && <p data-speaker="你" data-testid="voice-partial"><span>你</span>{heard}<i aria-hidden="true" /></p>}
        </div>
        <footer className="voice-controls">
          <button className="voice-send" disabled={waiting} onClick={capturing ? voice.finish : voice.begin}>
            {capturing ? <Square size={15} fill="currentColor" /> : waiting ? <LoaderCircle size={19} className="motion-safe:animate-spin" /> : <Mic size={19} />}
            {capturing ? "说完了" : waiting ? "请稍候" : speaking ? "打断并说话" : "继续说话"}
          </button>
          <button className="voice-end" onClick={onEnd}><PhoneOff size={18} />结束对话</button>
        </footer>
      </div>
    </dialog>,
    document.body,
  );
}
