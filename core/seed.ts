// 可选的示例数据：设置页里一键载入，让空空的应用立刻有内容可看。全部标记为 sample，可以一键清除。
import { loadSettings } from "./settings";
import { addDays, toMinutes, todayLocal } from "../shared/dates";
import type { Category, EventStatus } from "../shared/schemas";
import { ingestNotification } from "./inbox";
import { insertEvent } from "./events";
import { insertRecords } from "./health";
import { createReview } from "./review";
import { insertTransaction } from "./ledger";
import type { Store } from "./store";

const SAMPLE_APP = "示例通知";

/** 一天的行程模板，时间互不重叠 */
const EVENT_POOL: Array<[title: string, category: Category, start: string, end: string]> = [
  ["晨间快走 20 分钟", "exercise", "07:40", "08:00"],
  ["需求评审会", "work", "10:00", "11:00"],
  ["背 50 个英语单词", "study", "12:40", "13:10"],
  ["整理项目周报", "work", "15:00", "16:00"],
  ["回复客户邮件", "work", "16:30", "17:00"],
  ["买菜做饭", "other", "18:00", "18:30"],
  ["户外跑步 5 公里", "exercise", "18:30", "19:10"],
  ["力量训练：上肢", "exercise", "19:30", "20:15"],
  ["英语听力 30 分钟", "study", "20:30", "21:00"],
  ["阅读《纳瓦尔宝典》", "study", "21:30", "22:00"],
  ["拉伸放松 15 分钟", "exercise", "22:00", "22:15"],
];

const TODAY_PLAN = ["晨间快走 20 分钟", "背 50 个英语单词", "整理项目周报", "力量训练：上肢"];

/** 确定性的伪随机数：每次生成的示例数据都一样 */
function seededRandom(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function sampleHealth(store: Store, date: string, rand: () => number, progressOfDay: number): Promise<void> {
  const between = (min: number, max: number) => min + rand() * (max - min);
  const steps = Math.round(between(5200, 11800) * (progressOfDay < 1 ? 0.35 + 0.65 * progressOfDay : 1));
  const sleep = Number(between(6.0, 8.2).toFixed(2));
  const records: Array<Record<string, unknown>> = [
    { date, kind: "steps", label: "步数", value: steps, unit: "步" },
    { date, kind: "distance_km", label: "行走距离", value: Number((steps * 0.00072).toFixed(2)), unit: "公里" },
    { date, kind: "calories", label: "总消耗", value: Math.round(between(1750, 2270)), unit: "千卡" },
    { date, kind: "active_calories", label: "活动消耗", value: Math.round(between(160, 420)), unit: "千卡" },
    { date, kind: "sleep_hours", label: "睡眠时长", value: sleep, unit: "小时", detail: { 入睡: "23:40", 醒来: "06:48" } },
    { date, kind: "deep_sleep_hours", label: "深睡", value: Number((sleep * between(0.2, 0.27)).toFixed(2)), unit: "小时" },
    { date, kind: "sleep_score", label: "睡眠得分", value: Math.round(between(60, 92)), unit: "分" },
    { date, kind: "resting_hr", label: "静息心率", value: Math.round(between(55, 64)), unit: "次/分" },
    { date, kind: "spo2", label: "血氧", value: Number(between(96, 99).toFixed(1)), unit: "%" },
  ];
  if (rand() < 0.4) records.push({ date, kind: "weight", label: "体重", value: Number(between(68.2, 69.4).toFixed(1)), unit: "公斤" });

  // 一多半的日子有一次运动记录
  if (rand() < 0.55) {
    if (rand() < 0.5) {
      const distanceKm = Number(between(3.8, 6.4).toFixed(2));
      const pace = between(6.5, 7.9);
      const minutes = Math.round(distanceKm * pace);
      records.push({
        date,
        kind: "workout",
        label: "户外跑步",
        value: minutes,
        unit: "分钟",
        workoutType: "户外跑步",
        detail: {
          distanceKm,
          avgHr: Math.round(between(138, 152)),
          maxHr: Math.round(between(165, 177)),
          calories: Math.round(minutes * 9.6),
          pace: `${Math.floor(pace)}分${String(Math.round((pace % 1) * 60)).padStart(2, "0")}秒/公里`,
          steps: Math.round(distanceKm * 1250),
        },
      });
    } else {
      const minutes = Math.round(between(35, 55));
      records.push({
        date,
        kind: "workout",
        label: "力量训练",
        value: minutes,
        unit: "分钟",
        workoutType: "力量训练",
        detail: { avgHr: Math.round(between(112, 124)), maxHr: Math.round(between(140, 154)), calories: Math.round(minutes * 5.2) },
      });
    }
  }
  await insertRecords(store, records, "sample");
}

async function sampleEvents(store: Store, date: string, rand: () => number, nowMin: number | null): Promise<void> {
  const picked = nowMin === null ? [...EVENT_POOL].sort(() => rand() - 0.5).slice(0, 4 + Math.round(rand())) : EVENT_POOL.filter((e) => TODAY_PLAN.includes(e[0]));
  const statusFor = (item: (typeof EVENT_POOL)[number]): EventStatus => {
    if (nowMin !== null) return toMinutes(item[3]) + 20 <= nowMin ? "done" : "pending";
    const roll = rand();
    return roll < 0.8 ? "done" : roll < 0.94 ? "pending" : "skipped";
  };
  for (const item of picked) {
    await insertEvent(store, { date, start: item[2], end: item[3], title: item[0], note: "", category: item[1], remindBeforeMin: 10, status: statusFor(item) }, "sample");
  }
}

/** 一天里几笔常见的开销，偶尔有一笔收入 */
async function sampleLedger(store: Store, date: string, rand: () => number, progressOfDay: number): Promise<void> {
  const between = (min: number, max: number) => Math.round((min + rand() * (max - min)) * 100) / 100;
  const items: Array<[category: string, note: string, amount: number]> = [
    ["餐饮", "午饭", between(22, 48)],
    ["交通", "地铁通勤", 6],
  ];
  if (rand() < 0.6) items.push(["餐饮", "咖啡", between(15, 32)]);
  if (rand() < 0.4) items.push(["购物", "日用品", between(30, 120)]);
  if (rand() < 0.25) items.push(["娱乐", "电影票", between(40, 80)]);
  // 今天还没过完的时间段里，后面的事还没发生
  const visible = Math.max(1, Math.round(items.length * progressOfDay));
  for (const [category, note, amount] of items.slice(0, progressOfDay < 1 ? visible : items.length)) {
    await insertTransaction(store, { type: "expense", amount, category, note, date, account: "微信" }, "sample");
  }
  if (date.endsWith("-10") || date.endsWith("-25")) await insertTransaction(store, { type: "income", amount: 12800, category: "工资", note: "本月工资", date, account: "银行卡" }, "sample");
}

export async function hasSample(store: Store): Promise<boolean> {
  const [events, records, transactions] = await Promise.all([store.events.all(), store.healthRecords.all(), store.ledger.all()]);
  return events.some((e) => e.source === "sample") || records.some((r) => r.source === "sample") || transactions.some((t) => t.source === "sample");
}

/** 删除所有示例内容。过去那些基于示例数据写出的演示总结也一并删掉 */
export async function clearSample(store: Store): Promise<void> {
  for (const row of await store.events.all()) if (row.source === "sample") await store.events.delete(row.id);
  for (const row of await store.healthRecords.all()) if (row.source === "sample") await store.healthRecords.delete(row.id);
  for (const row of await store.ledger.all()) if (row.source === "sample") await store.ledger.delete(row.id);
  for (const row of await store.inbox.all()) if (row.sourceApp === SAMPLE_APP) await store.inbox.delete(row.id);
  const today = todayLocal();
  for (const row of await store.reviews.all()) if (row.model === "demo" && row.date < today) await store.reviews.delete(row.id);
  await store.kv.set("seededAt", null);
}

/** 填入最近 7 天的示例健康数据、行程与账目，外加昨天的总结和两条待确认的通知 */
export async function seedSample(store: Store, force = false): Promise<boolean> {
  if (!force && (await store.kv.get("seededAt"))) return false;
  if (force) await clearSample(store);

  const today = todayLocal();
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  for (let offset = 6; offset >= 1; offset -= 1) {
    const date = addDays(today, -offset);
    const rand = seededRandom(20261200 + offset);
    await sampleHealth(store, date, rand, 1);
    await sampleEvents(store, date, rand, null);
    await sampleLedger(store, date, rand, 1);
  }
  const todayRand = seededRandom(20261206);
  await sampleHealth(store, today, todayRand, nowMin / 1440);
  await sampleEvents(store, today, todayRand, nowMin);
  await sampleLedger(store, today, todayRand, nowMin / 1440);

  const settings = await loadSettings(store);
  await createReview(store, settings, addDays(today, -1));
  await ingestNotification(store, settings, { title: "项目管理群", text: "【会议通知】明天下午 3 点在 3 楼会议室开项目周会，请各位准时参加。", sourceApp: SAMPLE_APP });
  await ingestNotification(
    store,
    settings,
    { title: "菜鸟驿站", text: "你的快递已到菜鸟驿站（科技园店），取件码 8-3-221，请在明天 20:00 前来领取。", sourceApp: SAMPLE_APP },
  );

  await store.kv.set("seededAt", new Date().toISOString());
  return true;
}
