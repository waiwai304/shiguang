// 本地数据层的接口。业务代码只依赖这里写的接口：手机上用 IndexedDB 实现，测试时用内存实现。
import type { EventItem, HealthRecord, InboxItem, Review, Transaction } from "../shared/schemas";

/** 行程在原有字段之外，记着它属于哪一次确认的计划 */
export interface EventRow extends EventItem {
  planId: string | null;
}

export interface Table<T extends { id: string }> {
  all(): Promise<T[]>;
  get(id: string): Promise<T | undefined>;
  put(item: T): Promise<void>;
  putMany(items: T[]): Promise<void>;
  delete(id: string): Promise<boolean>;
  clear(): Promise<void>;
}

/** 设置这类"一个名字对应一份值"的数据 */
export interface KeyValue {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
}

export interface Store {
  kv: KeyValue;
  events: Table<EventRow>;
  healthRecords: Table<HealthRecord>;
  inbox: Table<InboxItem>;
  reviews: Table<Review>;
  ledger: Table<Transaction>;
  /** 回调只能等待事务内的读写，全部成功后一起提交。 */
  atomicWrite<T>(apply: (store: Store) => Promise<T>): Promise<T>;
}

/** 全部放在内存里的实现：测试和脚本用 */
export function createMemoryStore(): Store {
  let state = {
    kv: new Map<string, unknown>(),
    events: new Map<string, EventRow>(),
    healthRecords: new Map<string, HealthRecord>(),
    inbox: new Map<string, InboxItem>(),
    reviews: new Map<string, Review>(),
    ledger: new Map<string, Transaction>(),
  };
  type Run = <T>(operation: () => T | Promise<T>) => Promise<T>;
  let tail = Promise.resolve();
  const enqueue: Run = (operation) => {
    const result = tail.then(operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  };

  const make = <T extends { id: string }>(rows: () => Map<string, T>, run: Run): Table<T> => {
    const copy = (item: T): T => ({ ...item });
    return {
      all: () => run(() => [...rows().values()].map(copy)),
      get: (id) => run(() => {
        const row = rows().get(id);
        return row ? copy(row) : undefined;
      }),
      put: (item) => run(() => {
        rows().set(item.id, copy(item));
      }),
      putMany: (items) => run(() => {
        for (const item of items) rows().set(item.id, copy(item));
      }),
      delete: (id) => run(() => rows().delete(id)),
      clear: () => run(() => rows().clear()),
    };
  };

  const bind = (current: () => typeof state, run: Run): Omit<Store, "atomicWrite"> => ({
    kv: {
      clear: () => run(() => current().kv.clear()),
      get: (key) => run(() => current().kv.get(key)),
      delete: (key) => run(() => { current().kv.delete(key); }),
      set: (key, value) => run(() => {
        current().kv.set(key, value);
      }),
    },
    events: make(() => current().events, run),
    healthRecords: make(() => current().healthRecords, run),
    inbox: make(() => current().inbox, run),
    reviews: make(() => current().reviews, run),
    ledger: make(() => current().ledger, run),
  });

  return {
    ...bind(() => state, enqueue),
    atomicWrite: (apply) => enqueue(async () => {
      const draft = structuredClone(state);
      const scoped: Store = {
        ...bind(() => draft, async (operation) => operation()),
        atomicWrite: (nested) => nested(scoped),
      };
      const result = await apply(scoped);
      state = draft;
      return result;
    }),
  };
}
