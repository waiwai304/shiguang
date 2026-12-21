// 数据层的 IndexedDB 实现：应用装在哪台手机上，数据就存在哪台手机的浏览器存储里。
// 结构化数据都是小体量的个人记录，所以每张表整表读进内存再筛选，不建索引。
import { AppError } from "./errors";
import type { Store, Table } from "./store";

const DB_NAME = "shiguang";
const DB_VERSION = 1;
const STORES = { kv: "kv", events: "events", healthRecords: "health_records", inbox: "inbox", reviews: "reviews", ledger: "ledger" } as const;
type StoreName = (typeof STORES)[keyof typeof STORES];

interface KvRow {
  key: string;
  value: unknown;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new AppError("本机存储读写失败"));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new AppError("本机存储读写失败"));
    tx.onabort = () => reject(tx.error ?? new AppError("本机存储操作被中止"));
  });
}

export async function openIdbStore(name = DB_NAME): Promise<Store> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new AppError("当前环境没有本机存储，数据无处可放"));
      return;
    }
    const opening = indexedDB.open(name, DB_VERSION);
    opening.onupgradeneeded = () => {
      const database = opening.result;
      for (const storeName of Object.values(STORES)) {
        if (!database.objectStoreNames.contains(storeName)) database.createObjectStore(storeName, { keyPath: storeName === STORES.kv ? "key" : "id" });
      }
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error ?? new AppError("本机数据库打不开"));
    opening.onblocked = () => reject(new AppError("本机数据库被另一个打开的拾光页面占用，关掉其他页面后再试"));
  });

  type Run = <T>(mode: IDBTransactionMode, name: StoreName, op: (store: IDBObjectStore) => IDBRequest | void) => Promise<T>;
  const request = async <T>(tx: IDBTransaction, name: StoreName, op: (store: IDBObjectStore) => IDBRequest | void): Promise<T> => {
    const pending = op(tx.objectStore(name));
    return (pending ? await requestResult(pending) : undefined) as T;
  };

  /** 等事务真正提交后，再告诉调用者成功。 */
  const run: Run = async <T>(mode: IDBTransactionMode, storeName: StoreName, op: (store: IDBObjectStore) => IDBRequest | void) => {
    const tx = db.transaction(storeName, mode);
    const [result] = await Promise.all([request<T>(tx, storeName, op), finished(tx)]);
    return result;
  };

  const table = <T extends { id: string }>(storeName: StoreName, run: Run): Table<T> => ({
    all: () => run<T[]>("readonly", storeName, (s) => s.getAll()),
    get: async (id) => {
      const row = await run<T | undefined>("readonly", storeName, (s) => s.get(id));
      return row ?? undefined;
    },
    put: (item) => run<void>("readwrite", storeName, (s) => {
      s.put(item);
    }),
    putMany: (items) =>
      run<void>("readwrite", storeName, (s) => {
        for (const item of items) s.put(item);
      }),
    // 删除请求自己没有结果，原来这里拿它当“删没删到”，在手机上永远是 false。先读一次才知道这一行在不在；
    // 删除跟着读的回调发出去，还在同一个事务里
    delete: async (id) => {
      const row = await run<unknown>("readwrite", storeName, (s) => {
        const read = s.get(id);
        read.addEventListener("success", () => s.delete(id));
        return read;
      });
      return row !== undefined;
    },
    clear: () => run<void>("readwrite", storeName, (s) => {
      s.clear();
    }),
  });

  const bind = (run: Run, atomicWrite: Store["atomicWrite"]): Store => ({
    kv: {
      clear: () => run<void>("readwrite", STORES.kv, (s) => { s.clear(); }),
      get: async (key) => {
        const row = await run<KvRow | undefined>("readonly", STORES.kv, (s) => s.get(key));
        return row?.value;
      },
      delete: (key) => run<void>("readwrite", STORES.kv, (s) => { s.delete(key); }),
      set: (key, value) =>
        run<void>("readwrite", STORES.kv, (s) => {
          s.put({ key, value } satisfies KvRow);
        }),
    },
    events: table(STORES.events, run),
    healthRecords: table(STORES.healthRecords, run),
    inbox: table(STORES.inbox, run),
    reviews: table(STORES.reviews, run),
    ledger: table(STORES.ledger, run),
    atomicWrite,
  });
  return bind(run, async (apply) => {
    const tx = db.transaction(Object.values(STORES), "readwrite");
    const committed = finished(tx);
    // 请求出错也会中止事务，提前给完成 Promise 挂上处理以免漏报。
    void committed.catch(() => undefined);
    const scoped = bind((_mode, name, op) => request(tx, name, op), (nested) => nested(scoped));
    try {
      const result = await apply(scoped);
      await committed;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {
        // 事务可能已经因请求失败而中止。
      }
      await committed.catch(() => undefined);
      throw error;
    }
  });
}
