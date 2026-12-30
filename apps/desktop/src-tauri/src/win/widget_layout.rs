//! 桌面组件用目标显示器的缩放计算尺寸。位置、工作区和返回的窗口矩形都是物理像素。

#[derive(Debug, PartialEq)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// 和 win::area_of 相同，依次是工作区左上角、宽高、屏幕缩放。
type Area = (f64, f64, f64, f64, f64);

pub struct Layout {
    /// 卡片本身的宽度、网页量到的完整自然高度（含留白），单位为 CSS 像素。
    pub width: u32,
    pub natural_height: f64,
    /// 固定区和可操作的首行所需高度，同样用 CSS 像素。
    pub min_height: f64,
    pub height_pct: u32,
    /// 左右阴影和顶部探头留白，毛玻璃时为零。
    pub pad: (f64, f64),
    /// 去掉屏幕 DPI 后 WebView2 的文字缩放。
    pub zoom: f64,
}

impl Layout {
    fn offset(&self, scale: f64) -> (f64, f64) {
        let dpr = scale * self.zoom;
        ((self.pad.0 * dpr).round(), (self.pad.1 * dpr).round())
    }

    /// 仍存旧版的卡片左上角。切换毛玻璃和团子猫时，窗口外沿变，卡片不动。
    pub fn card(&self, x: i32, y: i32, scale: f64) -> (i32, i32) {
        let (left, top) = self.offset(scale);
        ((x as f64 + left) as i32, (y as f64 + top) as i32)
    }

    pub fn fit(&self, (x, y, ww, wh, scale): Area, card: Option<(i32, i32)>) -> Rect {
        let dpr = scale * self.zoom;
        let width = ((self.width.clamp(280, 480) as f64 + self.pad.0 * 2.0) * dpr).round().min(ww).max(1.0);
        // 小屏放大文字后，先保住输入框和一行列表，最多用满工作区。
        let preferred = (wh * self.height_pct as f64 / 100.0).floor();
        let limit = preferred.max((self.min_height * dpr).ceil()).min(wh);
        let height = (self.natural_height * dpr).ceil().min(limit).max(1.0);
        let (left, top) = self.offset(scale);
        let right = (x + ww - width).max(x);
        let bottom = (y + wh - height).max(y);
        let (px, py) = match card {
            Some((cx, cy)) => (cx as f64 - left, cy as f64 - top),
            None => {
                // 和原来一样，窗口右上边缘距主屏工作区 24 逻辑像素。
                let gap = (24.0 * scale).round();
                (right - gap, y + gap)
            }
        };
        Rect {
            x: px.clamp(x, right) as i32,
            y: py.clamp(y, bottom) as i32,
            width: width as u32,
            height: height as u32,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NORMAL: Layout = Layout {
        width: 300, natural_height: 400.0, min_height: 0.0, height_pct: 85, pad: (16.0, 40.0), zoom: 1.0,
    };

    #[test]
    fn default_stays_top_right_when_widened() {
        let area = (48., 24., 1920., 1040., 1.);
        assert_eq!(NORMAL.fit(area, None), Rect { x: 1612, y: 48, width: 332, height: 400 });
        let wide = Layout { width: 480, ..NORMAL };
        assert_eq!(wide.fit(area, None), Rect { x: 1432, y: 48, width: 512, height: 400 });
    }

    #[test]
    fn height_caps_apply_to_work_area_after_scaling() {
        let area = (-1920., -80., 1920., 1001., 1.5);
        for (height_pct, limit) in [(45, 450), (65, 650), (85, 850)] {
            let tall = Layout { natural_height: 1800.0, height_pct, zoom: 1.2, ..NORMAL };
            let r = tall.fit(area, Some((-12, 870)));
            assert_eq!(r, Rect { x: -598, y: 921 - limit as i32, width: 598, height: limit });
            let short = Layout { natural_height: 123.0, ..tall };
            assert_eq!(short.fit(area, None).height, 222);
        }
    }

    #[test]
    fn scaled_widget_reserves_fixed_controls_and_one_row() {
        // 1366×768，扣去 60px 任务栏。150% 屏幕 × 120% 文字下，紧凑原本只有约 177 CSS px。
        let area = (0., 0., 1366., 708., 1.5);
        let tall = Layout { natural_height: 835., min_height: 276., zoom: 1.2, ..NORMAL };
        for (height_pct, expected) in [(45, 497), (65, 497), (85, 601)] {
            let layout = Layout { height_pct, ..tall };
            let r = layout.fit(area, Some((1100, 680)));
            assert_eq!(r.height, expected);
            assert_eq!(r.y + r.height as i32, 708);
        }
        let preview = Layout { min_height: 350., ..tall };
        assert_eq!(preview.fit(area, None).height, 630);
        let hidden = Layout { natural_height: 125., min_height: 125., height_pct: 45, ..tall };
        assert_eq!(hidden.fit(area, None).height, 225);
    }

    #[test]
    fn minimum_never_pushes_the_window_outside_the_work_area() {
        let area = (-1366., -720., 1366., 708., 1.5);
        let moving = Layout { natural_height: 960., min_height: 440., height_pct: 45, zoom: 1.2, ..NORMAL };
        let r = moving.fit(area, Some((-10, -100)));
        assert_eq!((r.y, r.height), (-720, 708));
        // 回到常规缩放的大屏幕，还按原来的紧凑比例显示。
        assert_eq!(moving.fit((0., 0., 2560., 1440., 1.), None).height, 648);
    }

    #[test]
    fn glass_and_mascot_keep_the_dragged_card_anchor() {
        let area = (1920., 40., 2560., 1392., 1.25);
        let anchor = NORMAL.card(2000, 100, area.4);
        assert_eq!(anchor, (2020, 150));
        for pad in [(16.0, 40.0), (16.0, 12.0), (0.0, 0.0)] {
            let layout = Layout { pad, ..NORMAL };
            let rect = layout.fit(area, Some(anchor));
            assert_eq!(layout.card(rect.x, rect.y, area.4), anchor);
        }
    }

    #[test]
    fn small_screen_clamps_without_overwriting_preferences() {
        let wide = Layout { width: 480, ..NORMAL };
        let anchor = Some((-100, -25));
        assert_eq!(wide.fit((-64., 16., 640., 480., 2.), anchor), Rect { x: -64, y: 16, width: 640, height: 408 });
        assert_eq!(wide.fit((-800., -120., 1920., 1040., 1.), anchor), Rect { x: -116, y: -65, width: 512, height: 400 });
    }
}
