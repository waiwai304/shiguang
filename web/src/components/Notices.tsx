// 计划页上“要留意的事”：本机规则从自己的记录里找出来的（预算快用完、账单要到期、打卡要断、今天排得满、倒数日），
// 和接下来最近的倒数日。每一行点进去就是相关的那一页。不读通知，不联网。
import { BellRing, Cake, ChevronRight, Hourglass } from "lucide-react";
import { useNav } from "../App";
import { useCountdowns, useNotices } from "../hooks";
import { countdownDays, countdownLabel, fmtDateCN, type CountdownView, type Notice } from "../shared";
import { Card } from "./ui";

/** 今天值得留意的事。一行一条，点进去就是相关的那一页；只在今天、而且有事的时候出现 */
export function NoticeCard() {
  const { setSection, setTab } = useNav();
  const notices = useNotices();
  const list = notices.data ?? [];
  if (!list.length) return null;
  const go = (where: Notice["where"]) => {
    if (where === "ledger") setTab("ledger");
    else if (where === "habits" || where === "countdown") setSection(where);
  };
  return (
    <Card className="px-4 py-3.5" testId="plan-notices">
      <div className="flex items-center gap-2 font-display text-[16px] font-semibold">
        <BellRing className="size-4 text-accent-deep" />
        留意
      </div>
      <div className="mt-1 divide-y divide-line/60">
        {list.map((notice) =>
          notice.where === "events" ? (
            // 安排就在这张卡的上面，不用再跳
            <p key={notice.id} className="py-2.5 text-[14px] leading-snug">
              {notice.text}
            </p>
          ) : (
            <button key={notice.id} onClick={() => go(notice.where)} aria-label={notice.text} className="flex w-full items-center gap-3 py-2.5 text-left transition active:bg-paper">
              <span className="min-w-0 flex-1 text-[14px] leading-snug">{notice.text}</span>
              <ChevronRight className="size-4 shrink-0 text-ink-faint" />
            </button>
          ),
        )}
      </div>
    </Card>
  );
}

/** 接下来最近的倒数日：一行概览，点进去看全部。这一天之前（含这一天）有日子要到了才出现 */
export function CountdownStrip({ date }: { date: string }) {
  const { setSection } = useNav();
  const list = useCountdowns();
  const until = (item: CountdownView) => countdownDays(item, date);
  const near = (list.data ?? []).filter((item) => until(item) >= 0).sort((a, b) => until(a) - until(b) || a.title.localeCompare(b.title, "zh-CN")).slice(0, 2);
  if (!near.length) return null;
  const [first, second] = near;
  const sub = second ? `之后：${second.title} · ${countdownLabel(second, date)}` : first.yearly ? "每年这一天" : fmtDateCN(first.next);
  return (
    <Card onClick={() => setSection("countdown")} label="倒数日" className="flex items-center gap-3 px-4 py-3.5" testId="day-countdowns">
      <span className="grid size-9 shrink-0 place-items-center rounded-full bg-paper-deep text-ink-soft">
        {first.yearly ? <Cake className="size-[18px]" /> : <Hourglass className="size-[18px]" />}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[15px] font-medium leading-snug">
          {first.title}
          <span className="font-num text-accent-deep"> · {countdownLabel(first, date)}</span>
        </div>
        <div className="mt-0.5 truncate text-[12px] leading-relaxed text-ink-soft">{sub}</div>
      </div>
      <ChevronRight className="size-4 shrink-0 text-ink-faint" />
    </Card>
  );
}
