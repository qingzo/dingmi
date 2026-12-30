import { describe, expect, it, vi } from "vitest";
import { mergeWidgetSnapshot, WIDGET_DEFAULTS, type WidgetPrefs } from "./widget-prefs";
import { parseWidgetLimit, widgetWrites } from "./widget-settings";

describe("桌面组件显示设置", () => {
  it("迟到的普通通知可以改显隐和分类，但不能撤回已确认的条数", () => {
    const delayed = { ...WIDGET_DEFAULTS, widget_revision: 0, widget_hide: ["toread"], tags: ["新分类"] };
    const saved = { ...WIDGET_DEFAULTS, widget_revision: 1, widget_undated_limit: 8 };
    const merged = mergeWidgetSnapshot(delayed, saved);
    expect(merged).toMatchObject({ widget_revision: 1, widget_hide: ["toread"], tags: ["新分类"], widget_undated_limit: 8 });
    const bigger = { ...saved, widget_revision: 2, widget_font_size: "xl" as const };
    expect(mergeWidgetSnapshot(saved, bigger)).toEqual(bigger);
    expect(mergeWidgetSnapshot(bigger, merged)).toBe(bigger);
  });

  it("条数只接受 1 到 20 的整数", () => {
    expect(["1", "08", "20"].map(parseWidgetLimit)).toEqual([1, 8, 20]);
    for (const raw of ["", "0", "-1", "21", "1.5", "1e1", "+5", "二"]) expect(parseWidgetLimit(raw)).toBeNull();
  });

  it("第一笔写完再合并提交后续改动，最后一笔失败回到上次保存的值", async () => {
    const saved = { ...WIDGET_DEFAULTS };
    let done!: () => void;
    const slow = new Promise<void>(resolve => { done = resolve; });
    const save = vi.fn(async (patch: Partial<WidgetPrefs>) => {
      if (patch.widget_width === 400) throw Error("写入失败");
      await slow;
      Object.assign(saved, patch);
    });
    const failed = vi.fn();
    const w = widgetWrites(save, vi.fn(), failed);
    w.change({ widget_width: 320 });
    w.change({ widget_width: 340 });
    w.change({ widget_undated_limit: 8 });
    w.change({ widget_width: 400 });
    expect(save).toHaveBeenCalledTimes(1);
    expect(w.displayed(saved)).toMatchObject({ widget_undated_limit: 8, widget_width: 400 });
    done();
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ widget_undated_limit: 8, widget_width: 400 });
    expect(w.displayed(saved)).toMatchObject({ widget_width: 320, widget_undated_limit: 3 });
  });

  it("上一笔失败后只写还在排队的字段，重置显示保留显隐和毛玻璃", async () => {
    const saved = { ...WIDGET_DEFAULTS, widget_hide: ["undated"], widget_glass: true };
    const save = vi.fn(async (patch: Partial<WidgetPrefs>) => {
      if (patch.widget_undated_limit === 9) throw Error("没有存好");
      Object.assign(saved, patch);
    });
    const w = widgetWrites(save, vi.fn(), vi.fn());
    w.change({ widget_undated_limit: 9 });
    w.change({ widget_height: "medium" });
    await vi.waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith({ widget_height: "medium" });
    expect(saved).toMatchObject({ widget_height: "medium", widget_undated_limit: 3 });
    w.change(WIDGET_DEFAULTS);
    await vi.waitFor(() => expect(saved).toEqual({ ...WIDGET_DEFAULTS, widget_hide: ["undated"], widget_glass: true }));
  });
});
