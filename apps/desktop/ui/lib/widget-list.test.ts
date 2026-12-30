import { describe, expect, it } from "vitest";
import { widgetLayout, widgetList } from "./widget-list";

describe("桌面组件的列表上限", () => {
  it("今天未完成优先，已完成只占剩余的行，余数包含两组", () => {
    expect(widgetList([1, 2], 3, [3, 4])).toEqual({ rows: [1, 2], completed: [3], more: 1 });
    expect(widgetList([1, 2], 1, [3, 4])).toEqual({ rows: [1], completed: [], more: 3 });
    expect(widgetList([], 3, [3])).toEqual({ rows: [], completed: [3], more: 0 });
  });

  it("没定时间的 12 件显示前 8 件，勾掉一件后补位且余数减一", () => {
    const input = Array.from({ length: 12 }, (_, i) => i + 1);
    expect(widgetList(input, 8)).toEqual({ rows: [1, 2, 3, 4, 5, 6, 7, 8], completed: [], more: 4 });
    expect(widgetList(input.filter(i => i !== 3), 8)).toEqual({ rows: [1, 2, 4, 5, 6, 7, 8, 9], completed: [], more: 3 });
    expect(input).toHaveLength(12);
  });

  it("空列表和恰好放满时都没有更多入口，超出上限一条就显示", () => {
    expect(widgetList([], 1).more).toBe(0);
    expect(widgetList([1, 2, 3], 3).more).toBe(0);
    expect(widgetList(Array(21).fill(0), 20).more).toBe(1);
  });
});

describe("桌面组件的高度", () => {
  it("窗口无论有没有截短，上报的自然高度相同，折叠后能缩短", () => {
    const full = { fixed: 180, height: 800, minHeight: 232 };
    expect(widgetLayout(300, 120, 620, 0, 52)).toEqual(full);
    expect(widgetLayout(800, 620, 620, 0, 52)).toEqual(full);
    expect(widgetLayout(225, 45, 45, 0, 22)).toEqual({ fixed: 180, height: 225, minHeight: 225 });
  });

  it("特大字保留完整标题和首行，首项变为正在做时按新高度重算", () => {
    expect(widgetLayout(262.5, 48, 620, 0, 61.25)).toEqual({ fixed: 214.5, height: 835, minHeight: 276 });
    expect(widgetLayout(262.5, 48, 620, 0, 134)).toEqual({ fixed: 214.5, height: 835, minHeight: 349 });
    expect(widgetLayout(262.5, 48, 620, 0, 22).minHeight).toBe(263);
  });

  it("毛玻璃去掉外边距，输入预览、移动工具条增高时仍给列表留一行", () => {
    const measured = (extra: number) => widgetLayout(262.5 + extra, 48, 620, 0, 61.25).minHeight;
    expect(measured(-68)).toBe(208);
    expect(measured(74)).toBe(350);
    expect(measured(80)).toBe(356);
  });

  it("隐藏列表时菜单仍有空间，含小数的高度向上取整", () => {
    expect(widgetLayout(125, 0, 0, 214, 0)).toEqual({ fixed: 125, height: 214, minHeight: 125 });
    expect(widgetLayout(300.5, 100, 150.25, 214, 150.25)).toEqual({ fixed: 200.5, height: 351, minHeight: 351 });
  });
});
