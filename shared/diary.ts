import { z } from "zod";
import type { AiMode } from "./api";

export const DIARY_LIMIT = 50_000;
export const DEFAULT_GROUP = "未分组";
const groupName = z.string().trim().min(1).max(24).regex(/^[^\r\n]+$/);
export const diaryInputSchema = z.object({
  date: z.iso.date(),
  group: groupName,
  title: z.string().trim().max(80).regex(/^[^\r\n]*$/),
  // 正文保留用户写下的缩进和换行，不解释 HTML 或 Markdown。
  text: z.string().max(DIARY_LIMIT).refine((s) => !!s.trim()),
});
export const diaryEntrySchema = diaryInputSchema.extend({
  id: z.string().regex(/^di_[a-f0-9]{16}$/),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type DiaryInput = z.infer<typeof diaryInputSchema>;
export type DiaryEntry = z.infer<typeof diaryEntrySchema>;
export const diaryIndexSchema = diaryEntrySchema.omit({ text: true }).extend({
  revision: z.string().min(1),
  length: z.number().int().positive(),
});
export type DiaryItem = z.infer<typeof diaryIndexSchema>;
export const diaryScopeSchema = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  groups: z.array(groupName).min(1),
  entries: z.array(diaryIndexSchema.pick({ id: true, revision: true })).min(1),
  target: z.string().min(1),
}).refine((s) => s.from <= s.to);
export type DiaryScope = z.infer<typeof diaryScopeSchema>;

export function diaryTarget(mode: AiMode, ai: { baseUrl: string; textModel: string }) {
  return mode === "live" ? JSON.stringify([mode, ai.baseUrl, ai.textModel]) : mode;
}

export function inDiaryRange(item: DiaryItem, scope: Pick<DiaryScope, "from" | "to" | "groups">) {
  return item.date >= scope.from && item.date <= scope.to && scope.groups.includes(item.group);
}
