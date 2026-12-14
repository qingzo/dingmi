import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newNote } from "./api";
import { frozen, onConvert, onEditorFlush, withDetachedNote } from "./editor-flush";

const bus = vi.hoisted(() => {
  const handlers = new Map<string, (e: { payload: unknown }) => void>();
  const send = async (name: string, payload: unknown) => handlers.get(name)?.({ payload });
  return {
    handlers,
    emit: vi.fn(send),
    emitTo: vi.fn((_label: string, name: string, payload: unknown) => send(name, payload)),
    listen: async (name: string, callback: (e: { payload: unknown }) => void) => {
      handlers.set(name, callback);
      return () => handlers.delete(name);
    },
    destroy: vi.fn(),
  };
});
vi.mock("@tauri-apps/api/event", () => bus);
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "note-1", destroy: bus.destroy }),
}));
const n = newNote({ id: 1, uid: "abc", title: "原文" });
const token = "a".repeat(32);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { body: { inert: false } });
  vi.stubGlobal("window", globalThis);
  onEditorFlush(async () => true);
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(31000);
  vi.unstubAllGlobals();
  vi.useRealTimers();
  bus.handlers.clear();
  vi.clearAllMocks();
});

it("退出时只接受本轮的解锁指令，失败后可以再试", async () => {
  onEditorFlush(async () => false);
  await bus.emit("editor-flush", token);
  expect(bus.emit).toHaveBeenCalledWith("editor-saved-" + token, ["note-1", false]);
  expect(frozen()).toBe(false);
  onEditorFlush(async () => true);
  await bus.emit("editor-flush", token);
  await bus.emit("editor-release", "b".repeat(32));
  expect(frozen()).toBe(true);
  await bus.emit("editor-release", token);
  expect(document.body.inert).toBe(false);
});

it("使用独立窗口最后保存的内容，转换成功才关闭", async () => {
  onConvert(async () => ({ ...n, title: "新标题" }));
  const title = await withDetachedNote(n, async current => {
    expect(frozen()).toBe(true);
    expect(bus.destroy).not.toHaveBeenCalled();
    return current.title;
  });
  expect(title).toBe("新标题");
  expect(bus.destroy).toHaveBeenCalledOnce();
});

it("转换失败不关窗，原编辑器恢复可用", async () => {
  onConvert(async () => n);
  await expect(withDetachedNote(n, async () => { throw Error("冲突"); })).rejects.toThrow("冲突");
  expect(bus.destroy).not.toHaveBeenCalled();
  expect(frozen()).toBe(false);
});

it("独立窗口保存失败或回传了另一条笔记时拒绝转换", async () => {
  const convert = vi.fn();
  for (const value of [null, { ...n, uid: "other" }]) {
    onConvert(async () => value);
    await expect(withDetachedNote(n, convert)).rejects.toThrow("确认保存");
    expect(frozen()).toBe(false);
  }
  expect(convert).not.toHaveBeenCalled();
  expect(bus.destroy).not.toHaveBeenCalled();
});

it("无响应超时不执行转换且注销临时监听器", async () => {
  const convert = vi.fn();
  const check = expect(withDetachedNote(n, convert)).rejects.toThrow("确认保存");
  await vi.advanceTimersByTimeAsync(8001);
  await check;
  expect(convert).not.toHaveBeenCalled();
  expect([...bus.handlers.keys()].some(key => key.startsWith("note-ready-"))).toBe(false);
});
