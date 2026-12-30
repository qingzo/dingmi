import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordAad, seal, toB64 } from "./crypto";
import type { Payload } from "./model";
import { Engine, ls } from "./sync";

type Stored = { uid: string; ver: string; blob: string };
const key = new Uint8Array(32);
const uid = "one-note";
const now = 1_798_000_000_000;
const create = () => new Engine("test", key, () => {});
const note = (body: string, id = uid): Payload => ({
  k: "note",
  d: { uid: id, title: "笔记", body, tag: null, reminder_uid: null, created_at: "", updated_at: "", deleted_at: null, purged: false },
});

function record(offset: number, p = note("电脑稿"), seq = 1) {
  const ver = `${now + offset}-0000-device`;
  const plain = new TextEncoder().encode(JSON.stringify(p));
  return { uid: p.d.uid, ver, blob: toB64(seal(key, recordAad(p.d.uid, ver), plain)), seq };
}

// 只模拟引擎用到的 IndexedDB 操作。请求依次执行，成功回调可以继续添加请求，中止时丢弃所有改动。
let disk = { items: new Map<string, Stored>(), pending: new Map<string, Stored>() };
let beforeWrite: (() => void) | undefined;
let abortWrite = false;
const db = {
  transaction(_: unknown, mode?: string) {
    const work: (() => void)[] = [];
    let draft: typeof disk;
    const request = <T>(read: () => T) => {
      const r = { result: undefined as T | undefined, onsuccess: () => {} };
      work.push(() => { r.result = structuredClone(read()); r.onsuccess(); });
      return r;
    };
    const tx = {
      oncomplete: () => {}, onabort: () => {},
      objectStore(name: keyof typeof disk) {
        return {
          getAll: () => request(() => [...draft[name].values()]),
          get: (id: string) => request(() => draft[name].get(id)),
          put: (s: Stored) => work.push(() => draft[name].set(s.uid, structuredClone(s))),
          delete: (id: string) => work.push(() => draft[name].delete(id)),
        };
      },
    };
    queueMicrotask(() => {
      if (mode === "readwrite") {
        beforeWrite?.();
        beforeWrite = undefined;
      }
      draft = structuredClone(disk);
      for (const run of work) run();
      if (mode === "readwrite" && abortWrite) return tx.onabort();
      disk = draft;
      tx.oncomplete();
    });
    return tx;
  },
};

const cache = new Map<string, string>();
beforeEach(() => {
  disk.items.clear();
  disk.pending.clear();
  beforeWrite = undefined;
  abortWrite = false;
  cache.clear();
  vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubGlobal("indexedDB", { open() {
    const r = { result: db, onsuccess: () => {} };
    queueMicrotask(() => r.onsuccess());
    return r;
  } });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => cache.get(k) ?? null,
    setItem: (k: string, v: string) => cache.set(k, v),
    removeItem: (k: string) => cache.delete(k),
  });
  vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function seed() {
  const app = create();
  await app.save(note("初稿"));
  await app.sync();
  expect(app.status).toBe("offline");
  expect(disk.pending.get(uid)).toEqual(disk.items.get(uid));
  return app;
}

const page = (items: Stored[] = []) => ({ items, more: false });
function server(push = (_s: Stored, _round: number) => true, pull: (round: number) => unknown = () => page()) {
  const sent: Stored[] = [];
  const pulls: string[] = [];
  let rounds = 0;
  vi.stubGlobal("fetch", async (url: string, opt: RequestInit) => {
    if (rounds + pulls.length > 10) throw new Error("同步循环未停止");
    if (url === "/m/api/push") {
      const batch: Stored[] = JSON.parse(String(opt.body)).items;
      sent.push(...batch);
      rounds++;
      return Response.json({ acks: batch.map((s) => ({ uid: s.uid, ok: push(s, rounds) })) });
    }
    pulls.push(url);
    return Response.json(await pull(pulls.length));
  });
  return { sent, pulls };
}

describe("手机端按实际上传版本确认", () => {
  it("断网后重开，非 2xx 保留修改，恢复后只上传一次", async () => {
    await seed();
    const app = create();
    await app.load();
    const draft = disk.pending.get(uid)!;
    vi.stubGlobal("fetch", async () => new Response("写入失败", { status: 503 }));
    await app.sync();
    expect(app.status).toBe("offline");
    expect(disk.pending.get(uid)).toEqual(draft);
    const { sent } = server();
    await app.sync();
    expect(sent).toEqual([draft]);
    expect(app.status).toBe("ok");
    expect([app.pending.size, disk.pending.size]).toEqual([0, 0]);
  });

  it("部分记录确认成功，另一些没能写入，只留下未确认的版本", async () => {
    const app = await seed();
    await app.save(note("能传的", "other"));
    await app.sync();
    const draft = disk.pending.get(uid)!;
    const { sent } = server((s) => s.uid !== uid);
    await app.sync();
    expect(sent).toHaveLength(2);
    expect(app.status).toBe("offline");
    expect([...app.pending]).toEqual([uid]);
    expect([...disk.pending.values()]).toEqual([draft]);
  });

  it("确认里只有别的 uid，原稿不出队", async () => {
    const app = await seed();
    const draft = disk.pending.get(uid)!;
    vi.stubGlobal("fetch", async () => Response.json({ acks: [{ uid: "other", ok: true }] }));
    await app.sync();
    expect(app.status).toBe("offline");
    expect([...disk.pending.values()]).toEqual([draft]);
  });

  it.each(["空页", "旧版本", "同版本", "别的记录", "解不开", "类型不符", "缺少正文"] as const)("旧服务器拒绝后拉到%s，保留原稿，重开再传", async (kind) => {
    const app = await seed();
    const draft = disk.pending.get(uid)!;
    const rows = {
      空页: [], 旧版本: [record(-1)], 同版本: [{ ...draft, seq: 1 }], 别的记录: [record(1, note("其它", "other"))],
      解不开: [{ ...record(1), blob: "AA==" }], 类型不符: [record(1, { k: "shared", d: { uid, value: "x" } })],
      缺少正文: [record(1, { k: "note", d: { uid, title: "无正文" } } as Payload)],
    }[kind];
    const { sent } = server((_, n) => n > 1, (n) => page(n === 1 ? rows : []));
    await Promise.all([app.sync(), app.sync()]);
    expect(sent).toEqual([draft]);
    expect(app.status).toBe("offline");
    expect(app.error).toContain("重试");
    expect(app.lastSync).toBeNull();
    expect(app.pending.has(uid)).toBe(true);
    expect(disk.pending.get(uid)).toEqual(draft);
    expect(disk.items.get(uid)).toEqual(draft);
    const restarted = create();
    await restarted.load();
    expect(restarted.items.get(uid)?.p).toEqual(note("初稿"));
    await restarted.sync();
    expect(sent).toEqual([draft, draft]);
    expect(disk.pending.size).toBe(0);
  });

  it.each([false, true])("拉取时又改了同一条，有中间版本=%s，新稿确实发给了服务器", async (intermediate) => {
    const app = await seed();
    const first = disk.items.get(uid)!;
    const { sent } = server((_, n) => n > 1, async (n) => {
      if (n !== 1) return page();
      vi.mocked(Date.now).mockReturnValue(now + 2);
      await app.save(note("新稿"));
      return page(intermediate ? [record(1)] : []);
    });
    await app.sync();
    const restarted = create();
    await restarted.load();
    expect(sent).toEqual([first, disk.items.get(uid)]);
    expect(restarted.items.size).toBe(1);
    expect(restarted.items.get(uid)?.p).toEqual(note("新稿"));
    expect([app.status, restarted.pending.size]).toEqual(["ok", 0]);
  });

  it.each(["成功确认", "拒绝后拉到中间版本", "拒绝后拉到更高版本"])("新稿刚入库，内存还没变，%s也不能删改新稿", async (kind) => {
    const app = await seed();
    const latest = record(2, note("刚入库"));
    beforeWrite = () => {
      disk.items.set(uid, latest);
      disk.pending.set(uid, latest);
    };
    const ok = kind === "成功确认";
    const higher = kind === "拒绝后拉到更高版本";
    server(() => ok, () => page(ok ? [] : [record(higher ? 3 : 1)]));
    await app.sync();
    expect(app.status).toBe("offline");
    expect(disk.items.get(uid)).toEqual(latest);
    expect(disk.pending.get(uid)).toEqual(latest);
    if (higher) expect(ls.get("since")).toBeNull();
    const restarted = create();
    await restarted.load();
    const { sent } = server();
    await restarted.sync();
    expect(sent).toEqual([latest]);
    expect(restarted.items.get(uid)?.p).toEqual(note("刚入库"));
  });

  it("新版仍低于电脑稿时，先上传新稿，被拒后再为新稿留副本", async () => {
    const app = await seed();
    const { sent, pulls } = server((s) => s.uid !== uid, async (n) => {
      if (n === 1) await app.save(note("新稿"));
      return page(n <= 2 ? [record(3)] : []);
    });
    await app.sync();
    expect(pulls.slice(0, 2)).toEqual(["/m/api/pull?since=0", "/m/api/pull?since=0"]);
    expect(sent).toHaveLength(3);
    expect(sent[1].uid).toBe(uid);
    expect(sent[1].ver).not.toBe(sent[0].ver);
    expect(app.items.get(sent[2].uid)?.p.d).toMatchObject({ title: "笔记（冲突副本）", body: "新稿" });
    expect(app.items.get(uid)?.p).toEqual(note("电脑稿"));
    expect(app.status).toBe("ok");
  });

  it("冲突事务中止时不改变原稿、队列和游标，再试能保存并上传唯一的冲突副本", async () => {
    const app = await seed();
    const first = disk.pending.get(uid)!;
    const { sent } = server((s) => s.uid !== uid, () => page([record(1)]));
    abortWrite = true;
    await app.sync();
    expect(app.status).toBe("offline");
    expect(app.items.get(uid)?.p).toEqual(note("初稿"));
    expect([...disk.items.values()]).toEqual([first]);
    expect([...disk.pending.values()]).toEqual([first]);
    expect(ls.get("since")).toBeNull();
    abortWrite = false;
    await app.sync();
    expect(app.status).toBe("ok");
    expect(sent).toHaveLength(3);
    const restarted = create();
    await restarted.load();
    expect(restarted.items.size).toBe(2);
    expect(restarted.items.get(sent[2].uid)?.p.d).toMatchObject({ title: "笔记（冲突副本）", body: "初稿" });
    expect(restarted.items.get(uid)?.p).toEqual(note("电脑稿"));
    expect(restarted.pending.size).toBe(0);
  });
});

describe("服务器从备份恢复后重拉", () => {
  it("写入新 epoch 前存好 0，重拉中断、重开后仍从 0 继续", async () => {
    ls.set("epoch", "before");
    ls.set("since", "900");
    const { pulls } = server(undefined, (n) => {
      if (n === 2) throw new TypeError("offline");
      return { ...page(), epoch: "after" };
    });
    const app = create();
    await app.sync();
    expect([app.status, ls.get("since"), ls.get("epoch")]).toEqual(["offline", "0", "after"]);
    const restarted = create();
    await restarted.sync();
    expect(restarted.status).toBe("ok");
    expect(pulls).toEqual(["/m/api/pull?since=900", "/m/api/pull?since=0", "/m/api/pull?since=0"]);
  });

  it("存不下新位置时不更新 epoch，保留下次检测恢复的机会", async () => {
    ls.set("epoch", "before");
    ls.set("since", "900");
    vi.spyOn(localStorage, "setItem").mockImplementation((k, v) => {
      if (k === "dingmi-since") throw new Error("存储已满");
      cache.set(k, v);
    });
    const { pulls } = server(undefined, () => ({ ...page(), epoch: "after" }));
    const app = create();
    await app.sync();
    expect([app.status, ls.get("since"), ls.get("epoch")]).toEqual(["offline", "900", "before"]);
    expect(pulls).toHaveLength(1);
  });
});
