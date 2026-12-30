// 手机版的同步：和电脑端一样从服务器拉记录、推本机改过的，规则见同步方案第 14 节。
// 拉到的密文原样存进 IndexedDB（没网时也能看），打开时解开放进内存；手机上改的先进待上传队列。
import { fromB64, open, recordAad, seal, toB64 } from "./crypto";
import { Clock, nowSec, uuidv7, type Payload } from "./model";

interface Stored {
  uid: string;
  ver: string;
  blob: string;
}

interface Remote extends Stored {
  seq: number;
}

/** 服务器回 401：这部手机已经在电脑上作废了 */
export class Revoked extends Error {}

// ---------- IndexedDB ----------

const DB = "dingmi-mobile";
let dbp: Promise<IDBDatabase> | null = null;

function idb(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("items", { keyPath: "uid" });
      r.result.createObjectStore("pending", { keyPath: "uid" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function all(store: string): Promise<Stored[]> {
  return req((await idb()).transaction(store).objectStore(store).getAll());
}

// 比对版本和改记录放在同一个事务里。save 的数据可能已经入库，内存还没收到 oncomplete。
function get(store: IDBObjectStore, uid: string, use: (s: Stored | undefined) => void) {
  const r = store.get(uid);
  r.onsuccess = () => use(r.result);
}

async function write(run: (items: IDBObjectStore, pending: IDBObjectStore) => void) {
  const t = (await idb()).transaction(["items", "pending"], "readwrite");
  await new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = t.onabort = () => reject(t.error ?? new Error("手机上的修改没能保存，请稍后重试"));
    run(t.objectStore("items"), t.objectStore("pending"));
  });
}

/** 锁上时清掉缓存的全部数据 */
export async function wipe() {
  if (dbp) (await dbp).close();
  dbp = null;
  await new Promise<void>((resolve) => {
    const r = indexedDB.deleteDatabase(DB);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

// ---------- 本地存储的小东西 ----------

export const ls = {
  get: (k: string) => {
    try {
      return localStorage.getItem("dingmi-" + k);
    } catch {
      return null;
    }
  },
  set: (k: string, v: string | null) => {
    try {
      if (v === null) localStorage.removeItem("dingmi-" + k);
      else localStorage.setItem("dingmi-" + k, v);
    } catch {
      /* 存不了就算了，下次打开重新拉 */
    }
  },
};

/** 手机的设备编号，版本号的最后一段 */
function deviceId(): string {
  let d = ls.get("device");
  if (!d) {
    d = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(16).padStart(2, "0")).join("");
    ls.set("device", d);
  }
  return d;
}

// ---------- 引擎 ----------

export class Engine {
  /** 解开的全部记录：uid → {版本, 内容} */
  items = new Map<string, { ver: string; p: Payload }>();
  /** 手机上改了、还没推上去的 */
  pending = new Set<string>();
  lastSync = ls.get("last-sync");
  private clock = new Clock(deviceId());
  status: "idle" | "syncing" | "ok" | "offline" | "revoked" = "idle";
  error = "";
  private busy: Promise<void> | null = null;
  private again = false;

  constructor(
    private token: string,
    private key: Uint8Array,
    private onChange: () => void,
  ) {}

  private decrypt(s: Stored): Payload | null {
    try {
      const plain = open(this.key, recordAad(s.uid, s.ver), fromB64(s.blob));
      if (!plain) return null;
      const p = JSON.parse(new TextDecoder().decode(plain)) as Payload;
      if (p?.d?.uid !== s.uid) return null;
      if (p.k === "note" && (typeof p.d.title !== "string" || typeof p.d.body !== "string")) return null;
      return p;
    } catch {
      return null;
    }
  }

  /** 打开时：从 IndexedDB 里读出上次的内容 */
  async load() {
    const [items, pending] = await Promise.all([all("items"), all("pending")]);
    for (const s of items) {
      const p = this.decrypt(s);
      if (p) this.items.set(s.uid, { ver: s.ver, p });
      this.clock.observe(s.ver);
    }
    for (const s of pending) this.pending.add(s.uid);
  }

  private async api(path: string, init?: RequestInit) {
    const r = await fetch(path, { ...init, headers: { ...init?.headers, Authorization: "Bearer " + this.token } });
    if (r.status === 401) throw new Revoked(await r.text().catch(() => ""));
    if (!r.ok) throw new Error((await r.text().catch(() => "")) || "服务器回了 " + r.status);
    return r;
  }

  private encrypt(p: Payload): Stored {
    const uid = p.d.uid;
    const ver = this.clock.next();
    const blob = toB64(seal(this.key, recordAad(uid, ver), new TextEncoder().encode(JSON.stringify(p))));
    return { uid, ver, blob };
  }

  /** 改一条（新建、修改、删除都是这个）：给新版本号，加密存好，排进待上传 */
  async save(p: Payload) {
    const uid = p.d.uid;
    let s!: Stored;
    await write((items, pending) => {
      get(items, uid, (current) => {
        if (current) this.clock.observe(current.ver);
        s = this.encrypt(p);
        items.put(s);
        pending.put(s);
      });
    });
    this.items.set(uid, { ver: s.ver, p });
    this.pending.add(uid);
    this.onChange();
    void this.sync();
  }

  /** 推上去再拉下来。同时只跑一次，跑的时候又有人叫就再跑一遍。不会抛错，结果看 status */
  sync(): Promise<void> {
    if (this.busy) {
      this.again = true;
      return this.busy;
    }
    this.status = "syncing";
    this.onChange();
    this.busy = (async () => {
      try {
        do {
          this.again = false;
          const rejected = await this.push();
          await this.pull(rejected);
          // 旧服务器写入失败也会回 ok:false。原版本还在就留给下次重试，不能原地反复推。
          const left = await all("pending");
          if (left.length && (!this.again || left.some((s) => rejected.get(s.uid) === s.ver)))
            throw new Error("还有修改没能传上去，同步未完成，请稍后重试");
        } while (this.again);
        this.status = "ok";
        this.error = "";
        this.lastSync = nowSec();
        ls.set("last-sync", this.lastSync);
      } catch (e) {
        this.status = e instanceof Revoked ? "revoked" : "offline";
        this.error = e instanceof TypeError ? "连不上服务器" : e instanceof Error ? e.message : String(e);
      } finally {
        this.busy = null;
        this.onChange();
      }
    })();
    return this.busy;
  }

  private async acknowledge(sent: Stored[]) {
    if (!sent.length) return;
    const done: Stored[] = [];
    await write((_, pending) => {
      for (const s of sent) {
        get(pending, s.uid, (current) => {
          if (current?.ver !== s.ver) return;
          pending.delete(s.uid);
          done.push(s);
        });
      }
    });
    for (const s of done) {
      if (this.items.get(s.uid)?.ver === s.ver) this.pending.delete(s.uid);
    }
  }

  /** 把待上传的推上去，返回被服务器拒了的 uid 和当时发出的版本 */
  private async push(): Promise<Map<string, string>> {
    const rejected = new Map<string, string>();
    const list = await all("pending");
    for (let i = 0; i < list.length; ) {
      const batch: Stored[] = [];
      let size = 0;
      while (i < list.length && (batch.length === 0 || size + list[i].blob.length < 3_000_000)) {
        size += list[i].blob.length;
        batch.push(list[i++]);
      }
      const r = await this.api("/m/api/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: batch }),
      });
      const { acks } = (await r.json()) as { acks: { uid: string; ok: boolean }[] };
      const results = new Map(acks.map((a) => [a.uid, a.ok]));
      const done: Stored[] = [];
      for (const sent of batch) {
        const ok = results.get(sent.uid);
        if (acks.length !== batch.length || typeof ok !== "boolean") throw new Error("服务器确认不完整，请稍后重试");
        if (ok) done.push(sent);
        else rejected.set(sent.uid, sent.ver);
      }
      await this.acknowledge(done);
    }
    return rejected;
  }

  private conflictCopy(old: Payload, incoming: Payload): Payload | null {
    if (old.k !== "note" || incoming.k !== "note" || old.d.deleted_at) return null;
    const n = old.d;
    if (n.title === incoming.d.title && n.body === incoming.d.body) return null;
    const now = nowSec();
    return { k: "note", d: { ...n, uid: uuidv7(), title: `${n.title}（冲突副本）`, created_at: now, updated_at: now } };
  }

  /** 一页里的远端记录、冲突副本和待传队列一起提交。拉取途中又编辑过的，留到推过新版本再合并。 */
  private async merge(rows: Remote[], rejected: Map<string, string>): Promise<boolean> {
    if (!rows.length) return true;
    const changes: { s: Stored; p: Payload; queued: boolean }[] = [];
    let complete = true;
    await write((items, pending) => {
      for (const { uid, ver, blob } of rows) {
        get(items, uid, (local) => {
          if (local && local.ver >= ver) return;
          const s = { uid, ver, blob };
          const p = this.decrypt(s);
          if (!p) {
            if (rejected.has(uid)) complete = false;
            return;
          }
          this.clock.observe(ver);
          get(pending, uid, (dirty) => {
            if (dirty) {
              if (dirty.ver !== rejected.get(uid) || dirty.ver !== local?.ver) {
                complete = false;
                return;
              }
              const old = this.decrypt(dirty);
              if (!old || old.k !== p.k) {
                complete = false;
                return;
              }
              const copy = this.conflictCopy(old, p);
              if (copy) {
                const saved = this.encrypt(copy);
                items.put(saved);
                pending.put(saved);
                changes.push({ s: saved, p: copy, queued: true });
              }
              pending.delete(uid);
            }
            items.put(s);
            changes.push({ s, p, queued: false });
          });
        });
      }
    });
    for (const { s, p, queued } of changes) {
      this.items.set(s.uid, { ver: s.ver, p });
      if (queued) {
        this.pending.add(s.uid);
        this.again = true;
      } else this.pending.delete(s.uid);
    }
    if (changes.length) this.onChange();
    return complete;
  }

  private async pull(rejected: Map<string, string>) {
    let since = Number(ls.get("since") ?? 0);
    for (;;) {
      const r = await this.api(`/m/api/pull?since=${since}`);
      const { items, more, epoch } = (await r.json()) as { items: Remote[]; more: boolean; epoch?: string };
      // 服务器拿旧备份恢复过（epoch 变了）：这里记的拉取位置比服务器上的还靠后，从头拉一遍
      if (epoch) {
        const seen = ls.get("epoch");
        if (seen && seen !== epoch && since > 0) {
          // 先确保存下了 0，再记新 epoch。即使下一次请求中断，重开后也会从头拉。
          ls.set("since", "0");
          if (ls.get("since") !== "0") throw new Error("无法重置同步位置，请稍后重试");
          ls.set("epoch", epoch);
          since = 0;
          continue;
        }
        ls.set("epoch", epoch);
      }
      // 有并发修改或被拒版本解不开，不能越过这页，否则下次再被拒时拉不到对应内容。
      if (!(await this.merge(items, rejected))) return;
      const start = since;
      for (const it of items) since = Math.max(since, it.seq);
      if (more && since === start) throw new Error("同步位置没有前进，请稍后重试");
      ls.set("since", String(since));
      if (!more) break;
    }
  }
}
