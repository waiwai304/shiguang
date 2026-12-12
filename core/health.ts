// 健康记录的存取与按日汇总。
import { AppError } from "./errors";
import { newId } from "./ids";
import type { Store } from "./store";
import { normalizeDateInput, todayLocal } from "../shared/dates";
import { normalizeKind, summarize } from "../shared/health";
import type { HealthRecord, HealthSummary } from "../shared/schemas";
import { healthRecordInputSchema } from "../shared/schemas";

type RecordSource = HealthRecord["source"];

const byTime = (a: HealthRecord, b: HealthRecord) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);

export async function listRecords(store: Store, from: string, to: string): Promise<HealthRecord[]> {
  return (await store.healthRecords.all()).filter((r) => r.date >= from && r.date <= to).sort(byTime);
}

/** 批量写入。单条不合法只跳过那一条，不让整批失败 */
export async function insertRecords(store: Store, inputs: unknown[], source: RecordSource): Promise<{ saved: HealthRecord[]; skipped: number }> {
  if (!Array.isArray(inputs) || inputs.length === 0) throw new AppError("没有可保存的健康数据");
  const saved: HealthRecord[] = [];
  let skipped = 0;
  const base = Date.now();
  for (const raw of inputs) {
    const parsed = healthRecordInputSchema.safeParse(raw);
    if (!parsed.success || !Number.isFinite(parsed.data.value)) {
      skipped += 1;
      continue;
    }
    const r = parsed.data;
    // 同一批里的记录时间依次错开一毫秒，之后"取最新的一条"才有稳定的先后
    const createdAt = new Date(base + saved.length).toISOString();
    saved.push({
      id: newId("hr"),
      date: normalizeDateInput(r.date, todayLocal()),
      kind: normalizeKind(r.kind),
      label: r.label.trim() || r.kind,
      value: r.value,
      unit: r.unit,
      workoutType: r.workoutType,
      detail: r.detail,
      source,
      createdAt,
    });
  }
  if (saved.length) await store.healthRecords.putMany(saved);
  return { saved, skipped };
}

export async function deleteRecord(store: Store, id: string): Promise<boolean> {
  return store.healthRecords.delete(id);
}

export async function summaryFor(store: Store, date: string): Promise<HealthSummary> {
  return summarize(await listRecords(store, date, date));
}
