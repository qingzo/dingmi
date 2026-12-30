// 设置页里写数字、连续点加减或拖动宽度时的本地输入。见需求-1.0.17 第 1 节。
import type { WidgetPrefs } from "./widget-prefs";

export function parseWidgetLimit(text: string): number | null {
  const value = Number(text);
  return /^\d+$/.test(text) && value >= 1 && value <= 20 ? value : null;
}

/** 一次只写一份。等待中同一字段只保留最后一次修改，上一份失败也不会把旧值带进下一份。 */
export function widgetWrites(
  save: (patch: Partial<WidgetPrefs>) => Promise<void>,
  refresh: () => void,
  failed: (error: unknown) => void,
) {
  let writing: Partial<WidgetPrefs> | null = null;
  let next: Partial<WidgetPrefs> | null = null;

  async function flush() {
    while (next) {
      writing = next;
      next = null;
      try {
        await save(writing);
      } catch (error) {
        failed(error);
      } finally {
        writing = null;
        refresh();
      }
    }
  }

  return {
    // 保存成功的值由设置页维护。收到较早的 settings-changed 也要继续显示手上还在改的值。
    displayed: (saved: WidgetPrefs): WidgetPrefs => ({ ...saved, ...writing, ...next }),
    change(patch: Partial<WidgetPrefs>) {
      next = { ...next, ...patch };
      refresh();
      if (!writing) void flush();
    },
  };
}
