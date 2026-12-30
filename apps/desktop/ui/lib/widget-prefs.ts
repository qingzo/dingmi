/** 桌面组件的本地显示偏好。与 settings.rs 的 WidgetPrefs 对应，不包含位置、显隐或毛玻璃。 */
export interface WidgetPrefs {
  widget_today_limit: number;
  widget_undated_limit: number;
  widget_toread_limit: number;
  widget_width: number;
  widget_height: "compact" | "medium" | "auto";
  widget_font_size: "s" | "m" | "l" | "xl";
  widget_font: "app" | "system";
}

export const WIDGET_DEFAULTS: Readonly<WidgetPrefs> = {
  widget_today_limit: 6,
  widget_undated_limit: 3,
  widget_toread_limit: 3,
  widget_width: 300,
  widget_height: "auto",
  widget_font_size: "m",
  widget_font: "app",
};

export interface WidgetSnapshot extends WidgetPrefs {
  widget_revision: number;
}

/** 普通设置的广播可能晚于组件保存。只保留更新的显示偏好，其他字段仍用广播中的新值。 */
export function mergeWidgetSnapshot<T extends WidgetSnapshot>(incoming: T, previous?: WidgetSnapshot | null): T {
  if (!previous || (incoming.widget_revision ?? 0) >= (previous.widget_revision ?? 0)) return incoming;
  return {
    ...incoming,
    widget_revision: previous.widget_revision,
    widget_today_limit: previous.widget_today_limit,
    widget_undated_limit: previous.widget_undated_limit,
    widget_toread_limit: previous.widget_toread_limit,
    widget_width: previous.widget_width,
    widget_height: previous.widget_height,
    widget_font_size: previous.widget_font_size,
    widget_font: previous.widget_font,
  };
}
