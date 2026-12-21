// 数据读写都走这里：查询带自动刷新；写操作完成后由 main.tsx 里的监听统一让查询失效。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { BootstrapResponse, CommitRecord, DayDetail, EventItem, MemoryInput, PlanDraft, ProposedAction, PublicSettings, ReportKind, SettingsUpdate, TransactionInput } from "./shared";

export const keys = {
  bootstrap: ["bootstrap"],
  day: (date: string) => ["day", date],
  health: (from: string, to: string) => ["health", from, to],
  trend: (days: number) => ["trend", days],
  inbox: ["inbox"],
  reviews: (days: number) => ["reviews", days],
  ledger: (from: string, to: string, months: number) => ["ledger", from, to, months],
  memories: ["memories"],
  habits: ["habits"],
  daily: (date: string) => ["daily", date],
  wallpaper: ["wallpaper"],
  budget: ["budget"],
  countdowns: ["countdowns"],
  notices: ["notices"],
};

export function useBootstrap() {
  return useQuery({
    queryKey: keys.bootstrap,
    queryFn: () => api.bootstrap(),
    // 跨过零点后"今天"要换一天
    refetchInterval: 30_000,
  });
}

export function useDay(date: string) {
  return useQuery({
    queryKey: keys.day(date),
    queryFn: () => api.day(date),
    refetchInterval: 30_000,
  });
}

export function useHealthRecords(from: string, to: string) {
  return useQuery({ queryKey: keys.health(from, to), queryFn: () => api.healthRecords(from, to) });
}

export function useTrend(days: number) {
  return useQuery({ queryKey: keys.trend(days), queryFn: () => api.trend(days) });
}

export function useInbox() {
  return useQuery({ queryKey: keys.inbox, queryFn: () => api.inbox() });
}

export function useReviews(days: number) {
  return useQuery({ queryKey: keys.reviews(days), queryFn: () => api.reviews(days) });
}

export function useLedger(from: string, to: string, months = 6) {
  return useQuery({ queryKey: keys.ledger(from, to, months), queryFn: () => api.ledger(from, to, months) });
}

// ───────────── 回忆 ─────────────

/** 在本机的日程、账目和总结里找关键词；withDiary 为真时连日记一起找 */
export function useSearch(query: string, withDiary: boolean) {
  return useQuery({ queryKey: ["search", query, withDiary], queryFn: () => api.search(query, { diary: withDiary }), enabled: query.length > 0 });
}

/** 某一天记下的东西，和往年的同一天 */
export function useTimeline(date: string) {
  return useQuery({ queryKey: ["timeline", date], queryFn: () => api.timeline(date) });
}

/** 周报或月报：anchor 所在的那一周或那一个月 */
export function useReport(kind: ReportKind, anchor: string) {
  return useQuery({ queryKey: ["report", kind, anchor], queryFn: () => api.report(kind, anchor) });
}

// ───────────── 行程 ─────────────

/** 用户确认草案后写入行程 */
export function useConfirmPlan() {
  return useMutation({ mutationFn: (draft: PlanDraft) => api.confirmPlan(draft) });
}

export function useToggleEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: { id: string; status: EventItem["status"] }) => api.updateEvent(variables.id, { status: variables.status }),
    onSuccess: (event) => {
      // 打勾后先把这一条换掉，进度等汇总数字随后的重新拉取里更新
      queryClient.setQueryData<DayDetail>(keys.day(event.date), (old) => (old ? { ...old, events: old.events.map((e) => (e.id === event.id ? event : e)) } : old));
    },
  });
}

export function useUpdateEvent() {
  return useMutation({
    mutationFn: (variables: { id: string } & Record<string, unknown>) => {
      const { id, ...patch } = variables;
      return api.updateEvent(id, patch);
    },
  });
}

export function useDeleteEvent() {
  return useMutation({ mutationFn: (id: string) => api.deleteEvent(id) });
}

export function useCreateEvent() {
  return useMutation({ mutationFn: (input: unknown) => api.createEvent(input) });
}

// ───────────── 身体数据 ─────────────

export function useSaveRecords() {
  return useMutation({
    mutationFn: (variables: { records: unknown[]; source?: "manual" | "vision" }) => api.saveRecords(variables.records, variables.source),
  });
}

export function useDeleteRecord() {
  return useMutation({ mutationFn: (id: string) => api.deleteRecord(id) });
}

// ───────────── 通知收件箱 ─────────────

export function useIngestNotification() {
  return useMutation({ mutationFn: (body: { title: string; text: string }) => api.ingestNotification(body) });
}

/** 确认后返回建好的行程；忽略返回 null */
export function useInboxAction() {
  return useMutation({
    mutationFn: async (variables: { id: string; action: "accept" | "dismiss"; overrides?: Record<string, unknown> }): Promise<EventItem | null> => {
      if (variables.action === "accept") return api.acceptInbox(variables.id, variables.overrides ?? {});
      await api.dismissInbox(variables.id);
      return null;
    },
  });
}

// ───────────── 总结、设置 ─────────────

export function useCreateReview() {
  return useMutation({ mutationFn: (date: string) => api.createReview(date) });
}

export function useSaveSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: SettingsUpdate) => api.updateSettings(patch),
    onSuccess: (settings: PublicSettings) => {
      queryClient.setQueryData<BootstrapResponse>(keys.bootstrap, (old) => (old ? { ...old, settings } : old));
      // 用没用上真实模型也可能跟着变了，重新读一次
      void queryClient.invalidateQueries({ queryKey: keys.bootstrap });
    },
  });
}

// ───────────── 记账 ─────────────

export function useCreateTransaction() {
  return useMutation({ mutationFn: (input: TransactionInput) => api.createTransaction(input) });
}

export function useUpdateTransaction() {
  return useMutation({
    mutationFn: (variables: { id: string; patch: Partial<TransactionInput> }) => api.updateTransaction(variables.id, variables.patch),
  });
}

export function useDeleteTransaction() {
  return useMutation({ mutationFn: (id: string) => api.deleteTransaction(id) });
}

/** 把助手给出、用户勾选保留的操作写进去 */
export function useCommitActions(original?: ProposedAction[]) {
  return useMutation({ mutationFn: (actions: ProposedAction[]) => api.commitActions(actions, original) });
}

// ───────────── 预算、周期账单、倒数日、本机的提醒 ─────────────

/** 每月预算和周期账单 */
export function useBudget() {
  return useQuery({ queryKey: keys.budget, queryFn: () => api.budget() });
}

export function useSetBudget() {
  return useMutation({ mutationFn: (monthlyCents: number) => api.setBudget(monthlyCents) });
}

export function useSaveBill() {
  return useMutation({ mutationFn: (variables: { input: unknown; id?: string }) => api.saveBill(variables.input, variables.id) });
}

export function useDeleteBill() {
  return useMutation({ mutationFn: (id: string) => api.deleteBill(id) });
}

/** 倒数日和纪念日，按远近排好 */
export function useCountdowns() {
  return useQuery({ queryKey: keys.countdowns, queryFn: () => api.countdowns() });
}

export function useSaveCountdown() {
  return useMutation({ mutationFn: (variables: { input: unknown; id?: string }) => api.saveCountdown(variables.input, variables.id) });
}

export function useDeleteCountdown() {
  return useMutation({ mutationFn: (id: string) => api.deleteCountdown(id) });
}

/** 今天值得留意的事。enabled 为假时不读（不在计划页的时候不白算）；每分钟再看一眼，过了零点、“刚记的”过了时限都要跟着变 */
export function useNotices(enabled = true) {
  return useQuery({ queryKey: keys.notices, queryFn: () => api.notices(), enabled, refetchInterval: enabled ? 60_000 : false });
}

/** 撤回刚由助手写进去的那几条；改过的不动，返回撤了几条、留了几条 */
export function useUndoCommit() {
  return useMutation({ mutationFn: (record: CommitRecord) => api.undoCommit(record) });
}

// ───────────── 助手记忆与每日推荐 ─────────────

export function useMemories() {
  return useQuery({ queryKey: keys.memories, queryFn: () => api.memories() });
}

export function useHabitLog() {
  return useQuery({ queryKey: ["habitLog"], queryFn: () => api.habitLog() });
}

export function useHabits() {
  return useQuery({ queryKey: keys.habits, queryFn: () => api.habits() });
}

export function useAddMemory() {
  return useMutation({ mutationFn: (input: MemoryInput) => api.addMemory(input) });
}

export function useForgetAllMemories() {
  return useMutation({ mutationFn: () => api.forgetAllMemories() });
}

/**
 * 每天第一次打开时排的那版建议。读的时候顺带生成（一天只生成一次）。
 * 用掉了、先不用了之后读到的是 null，卡片就不再出现。
 */
export function useDailyRecommendation(date: string, enabled: boolean) {
  return useQuery({ queryKey: keys.daily(date), queryFn: () => api.dailyRecommendation(), enabled });
}

/** “换一版”“今天不用”都只改那一份存着的建议：改完让计划页重新读一次 */
export function useDailyRecommendationActions(date: string) {
  const queryClient = useQueryClient();
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: keys.daily(date) });
  };
  return {
    regenerate: async () => {
      await api.regenerateDailyRecommendation();
      await refresh();
    },
    setStatus: async (status: "accepted" | "dismissed") => {
      await api.setDailyRecommendationStatus(status);
      await refresh();
    },
  };
}

// ───────────── 自己选的背景图 ─────────────

/** 存在本机的背景图；没选过是 null */
export function useWallpaper() {
  return useQuery({ queryKey: keys.wallpaper, queryFn: () => api.wallpaper() });
}
