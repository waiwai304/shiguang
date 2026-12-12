// 用户对助手给过的计划做过什么取舍：哪些建议保留了、哪些去掉了。
// 记上几十次之后能看出这个人的口味：不爱在晚上做学习的事、上午的运动建议几乎都会照做。
// 之后排计划、给每日推荐时照着它来，助手才越用越贴合这个人。
import { planFeedbackSchema } from "../shared/schemas";
import { categoryLabel } from "../shared/schemas";
import type { Category, PlanFeedback } from "../shared/schemas";
import { newId, nowIso } from "./ids";
import { SLOT_LABELS, slotOf, type Slot } from "./insight";
import type { Store } from "./store";

const KEY = "planFeedback";
/** 最多留多少次反馈。太早的口味未必还是现在的 */
const KEEP = 200;

export interface TasteStat {
  total: number;
  kept: number;
  rate: number | null;
}

export interface PlanTaste {
  /** 一共反馈过几项建议 */
  samples: number;
  byCategory: Array<{ category: Category } & TasteStat>;
  bySlot: Array<{ slot: Slot } & TasteStat>;
  /** “这类事在这个时段”的取舍：至少看过 3 次、保留不到四成的，以后别再往这个时段排 */
  lowCombos: Array<{ category: Category; slot: Slot; total: number; kept: number }>;
}

/** 这一类事、这个时段的组合，用户是不是基本都不要 */
export function isDisliked(taste: PlanTaste | null | undefined, category: Category, slot: Slot): boolean {
  return Boolean(taste?.lowCombos.some((c) => c.category === category && c.slot === slot));
}

function stat(kept: number, total: number): TasteStat {
  return { total, kept, rate: total ? Math.round((kept / total) * 100) / 100 : null };
}

/** 把一串反馈算成口味 */
export function tasteOf(entries: PlanFeedback[]): PlanTaste {
  const items = entries.flatMap((e) => e.items);
  const categories: Category[] = ["study", "work", "exercise", "other"];
  const slots: Slot[] = ["morning", "afternoon", "evening"];
  const pick = (c: Category, s?: Slot) => items.filter((i) => i.category === c && (s === undefined || i.slot === s));
  const lowCombos: PlanTaste["lowCombos"] = [];
  for (const category of categories) {
    for (const slot of slots) {
      const list = pick(category, slot);
      const kept = list.filter((i) => i.kept).length;
      if (list.length >= 3 && kept / list.length < 0.4) lowCombos.push({ category, slot, total: list.length, kept });
    }
  }
  return {
    samples: items.length,
    byCategory: categories.map((category) => ({ category, ...stat(pick(category).filter((i) => i.kept).length, pick(category).length) })),
    bySlot: slots.map((slot) => ({ slot, ...stat(items.filter((i) => i.slot === slot && i.kept).length, items.filter((i) => i.slot === slot).length) })),
    lowCombos,
  };
}

export async function loadPlanFeedback(store: Store): Promise<PlanFeedback[]> {
  const raw = await store.kv.get(KEY);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const parsed = planFeedbackSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

export async function loadPlanTaste(store: Store): Promise<PlanTaste> {
  return tasteOf(await loadPlanFeedback(store));
}

/** 记下一次取舍：助手给了哪些建议（类别、时段），用户留下了哪些 */
export async function recordPlanFeedback(store: Store, source: PlanFeedback["source"], items: Array<{ category: Category; start?: string; kept: boolean }>): Promise<void> {
  const rows: PlanFeedback["items"] = items.map((i) => ({ category: i.category, slot: i.start ? slotOf(i.start) : "afternoon", kept: i.kept }));
  if (!rows.length) return;
  await store.kv.set(KEY, [...(await loadPlanFeedback(store)), { id: newId("fb"), at: nowIso(), source, items: rows }].slice(-KEEP));
}

/** 写给模型或人看的口味说明。保留/给出：比如“运动 2/5”是给了 5 次运动建议，用户留下了 2 次 */
export function describeTaste(t: PlanTaste): string {
  const pct = (s: TasteStat) => (s.rate === null ? "" : `${s.kept}/${s.total}`);
  const cats = t.byCategory.filter((c) => c.total).map((c) => `${categoryLabel(c.category)} ${pct(c)}`);
  const slots = t.bySlot.filter((s) => s.total).map((s) => `${SLOT_LABELS[s.slot]}开始的 ${pct(s)}`);
  const lines = [`助手之前给过的建议里，用户保留下来的一共 ${t.samples} 项。`];
  if (cats.length) lines.push(`按类别（保留/给出）：${cats.join("，")}。`);
  if (slots.length) lines.push(`按时段（保留/给出）：${slots.join("，")}。`);
  if (t.lowCombos.length) lines.push(`基本都会被去掉的：${t.lowCombos.map((c) => `${SLOT_LABELS[c.slot]}的${categoryLabel(c.category)}`).join("、")}。以后别再往这些时段排这类事，或者只放进 tips 让用户自己决定。`);
  return lines.join("\n");
}
