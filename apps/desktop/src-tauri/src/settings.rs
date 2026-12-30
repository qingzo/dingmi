//! 设置。一部分几台电脑共用（开启同步后作为一条记录同步，见 `Shared`），快捷键、开机自启这类只属于这台电脑。

use crate::db;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

/// 只保存在本机。展开成独立字段，旧库缺少时保持 1.0.16 的显示方式。
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct WidgetPrefs {
    pub widget_today_limit: u32,
    pub widget_undated_limit: u32,
    pub widget_toread_limit: u32,
    pub widget_width: u32,
    pub widget_height: String,
    pub widget_font_size: String,
    pub widget_font: String,
}

/// 主窗口只提交用户刚改的字段。未提到的偏好沿用已提交值。
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WidgetPatch {
    widget_today_limit: Option<u32>,
    widget_undated_limit: Option<u32>,
    widget_toread_limit: Option<u32>,
    widget_width: Option<u32>,
    widget_height: Option<String>,
    widget_font_size: Option<String>,
    widget_font: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct WidgetSnapshot {
    #[serde(flatten)]
    prefs: WidgetPrefs,
    widget_revision: u64,
}

impl Default for WidgetPrefs {
    fn default() -> Self {
        Self {
            widget_today_limit: 6,
            widget_undated_limit: 3,
            widget_toread_limit: 3,
            widget_width: 300,
            widget_height: "auto".into(),
            widget_font_size: "m".into(),
            widget_font: "app".into(),
        }
    }
}

impl WidgetPrefs {
    pub fn normalize(&mut self) {
        self.widget_today_limit = self.widget_today_limit.clamp(1, 20);
        self.widget_undated_limit = self.widget_undated_limit.clamp(1, 20);
        self.widget_toread_limit = self.widget_toread_limit.clamp(1, 20);
        self.widget_width = (self.widget_width.clamp(280, 480) + 10) / 20 * 20;
        if !matches!(self.widget_height.as_str(), "auto" | "medium" | "compact") {
            self.widget_height = "auto".into();
        }
        if !matches!(self.widget_font_size.as_str(), "s" | "m" | "l" | "xl") {
            self.widget_font_size = "m".into();
        }
        if !matches!(self.widget_font.as_str(), "app" | "system") {
            self.widget_font = "app".into();
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub hk_flash: String,
    pub hk_qnote: String,
    pub hk_main: String,
    pub hk_focus: String,
    /// 打开 2FA（需求-1.x 第 46 节）：快捷框直接列出 2FA；空着是不用（只属于这台电脑）
    pub hk_otp: String,
    /// 有 2FA 以后第一次启动时看过 2FA 的默认快捷键能不能用（被占了悄悄换一个，见 lib.rs settle_otp_hotkey）
    pub hk_otp_ready: bool,
    /// 2FA 快捷键弹出来的框里回车后直接粘回原来的地方；默认关，只复制（只属于这台电脑）
    pub otp_paste: bool,
    pub ai_base: String,
    pub ai_model: String,
    pub ai_key: String,
    /// 每天第一次开机时显示开场白
    pub morning: bool,
    /// 全屏或演示时自动进入专注模式
    pub auto_focus: bool,
    pub snooze_min: u32,
    /// 提醒没处理时，每隔几分钟再响一次；0 表示不重复响
    pub ring_every_min: u32,
    pub sound: bool,
    /// 提示音（需求-1.x 第 42.5 节）：dingmi 叮咪 / bright 清脆 / marimba 木琴 / soft 柔和 / bell 铃铛 / alarm 闹钟 / custom 自己选的文件
    pub sound_kind: String,
    /// 紧急的用哪种；空着是和上面一样、响一点
    pub sound_urgent: String,
    /// 音量 0–100
    pub sound_volume: u32,
    /// 一直响到点了卡片为止（最多 1 分钟）；默认关，怕打扰（作者定）
    pub sound_loop: bool,
    /// 自己选的声音文件，复制到数据目录的 sounds/ 里（只属于这台电脑；别的电脑没有这个文件就用叮咪）
    pub sound_file: String,
    pub autostart: bool,
    /// 每天收尾：到了 wrap_time（"HH:MM"）弹一张卡片
    pub wrap: bool,
    pub wrap_time: String,
    /// 手机发来文字后自动「整理一下」（整理完仍然要确认）
    pub inbox_auto: bool,
    /// 开启同步后 AI Key 也同步到别的电脑（加密后上传）
    pub sync_ai_key: bool,
    /// 按闪念快捷键时，把别的程序里选中的文字带进输入框
    pub flash_selection: bool,
    /// 提醒的分类，可以自己增删改；提醒上存的是 id
    pub tags: Vec<TagDef>,
    /// 笔记的分类（v0.3 起和提醒的分开），笔记上存的是 id
    pub note_cats: Vec<TagDef>,
    /// 旧数据里笔记用的提醒分类已经搬进笔记分类了（见 upgrade_note_cats）
    pub note_cats_ready: bool,
    /// 自动检查更新（只属于这台电脑）：关了就只在「设置 → 关于」里点按钮时检查
    pub auto_update: bool,
    /// 桌面组件（只属于这台电脑）
    pub widget: bool,
    #[serde(flatten)]
    pub widget_prefs: WidgetPrefs,
    /// 本机显示偏好的写入序号，让窗口辨认晚到的旧设置通知。不同步。
    pub widget_revision: u64,
    /// 桌面组件里不显示的几块：next 下一条 / today 今天 / undated 没定时间 / toread 待看 / pins 常用 / input 输入框
    pub widget_hide: Vec<String>,
    /// 桌面组件用毛玻璃的底（只属于这台电脑）；默认不透明，壁纸再花字也清楚（UI设计.md U1）
    pub widget_glass: bool,
    /// 毛玻璃深浅 0–100：越大叠在上面的颜色越浓、越像磨砂，越小越透（Windows 的模糊程度改不了）；50 是原来的样子
    pub widget_glass_level: u32,
    /// 启动器：放在组件上的、别名、自己加的、不显示的（只属于这台电脑，每台电脑装的程序不一样）
    pub launcher: crate::launcher::Config,
    /// 快捷框空着时「最近用过」显示几排（1–3，一排 8 个；常用里放的另外在下面全显示；只属于这台电脑）
    pub pin_rows: u32,
    /// 空格启动（实验，需求-1.x 第 37 节）：快捷框里打了字以后按空格也能打开选中的程序；默认关，只属于这台电脑
    pub flash_space: bool,
    /// 外观（只属于这台电脑，需求-0.2 第 29 节）：风格 warm 暖云母 / simple 简洁 / calm 安静
    pub style: String,
    /// 深浅色：system 跟随系统 / light / dark
    pub theme: String,
    /// 字号：s / m / l，只影响主窗口和笔记窗口
    pub font_size: String,
    /// 团子猫：None 表示没手动改过，跟着风格走（简洁默认关，另外两种默认开）
    pub mascot: Option<bool>,
    /// 动画：on 启用动画（默认，不管 Windows 怎么设）/ system 跟随 Windows 的「动画效果」/ reduce 减少动画
    pub motion: String,
    /// 随手算：快捷框里打算式直接出结果（需求-0.3 第 10.1 节）
    pub calc: bool,
    /// 网页关键字：快捷框里打「bd 天气」用百度搜（需求-0.3 第 10.2 节），几台电脑共用
    pub web_keys: Vec<WebKey>,
    /// 网盘文件夹同步：没有改动时隔几小时更新一次「这台电脑最后出现的时间」，1 / 6 / 12，别的数当 6（只属于这台电脑）。
    /// 坚果云这类网盘每传一个文件弹一次通知，嫌烦的选长一点（2026-11-18 用户反馈后加的）
    pub folder_beat_hours: u32,
}

/// 一条网页关键字。url 里搜的内容用 {q} 代替
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct WebKey {
    pub name: String,
    pub key: String,
    pub url: String,
}

pub fn default_web_keys() -> Vec<WebKey> {
    [
        ("百度", "bd", "https://www.baidu.com/s?wd={q}"),
        ("必应", "by", "https://cn.bing.com/search?q={q}"),
        ("知乎", "zh", "https://www.zhihu.com/search?type=content&q={q}"),
        ("B 站", "bl", "https://search.bilibili.com/all?keyword={q}"),
        ("淘宝", "tb", "https://s.taobao.com/search?q={q}"),
        ("京东", "jd", "https://search.jd.com/Search?keyword={q}"),
        ("GitHub", "gh", "https://github.com/search?q={q}"),
        ("百度翻译", "fy", "https://fanyi.baidu.com/#auto/zh/{q}"),
    ]
    .iter()
    .map(|&(name, key, url)| WebKey { name: name.into(), key: key.into(), url: url.into() })
    .collect()
}

/// 一个分类。默认的 id 是 work / life / health / like / cycle（health 是 0.4 加的，之前装的没有），新加的是随机的
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TagDef {
    pub id: String,
    pub name: String,
    /// 色板里的名字（blue、orange……），见 base.css 的 --tc-*
    pub color: String,
    /// 这个分类的提示音（只有提醒分类用，需求-1.x 第 42.5 节）；空着跟默认。旧版本没有这一项
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub sound: String,
    /// 上一层（只有笔记分类用：笔记文件夹，需求-1.x 第 45.3 节）；None 是最外层。旧版本没有这一项，平着显示
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

/// 笔记文件夹最多几个、几层（需求-1.x 第 45.3 节）；提醒分类还是 12 个
pub const MAX_NOTE_CATS: usize = 60;
pub const MAX_NOTE_DEPTH: usize = 3;

/// 笔记文件夹从最外层到它自己的名字（需求-1.x 第 45.3 节）；上一层找不到的当最外层，绕成圈的最多走 MAX_NOTE_DEPTH 层
pub fn note_cat_path<'a>(list: &'a [TagDef], id: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut cur = list.iter().find(|t| t.id == id);
    while let Some(t) = cur {
        out.insert(0, t.name.as_str());
        if out.len() >= MAX_NOTE_DEPTH {
            break;
        }
        cur = t.parent.as_deref().and_then(|p| list.iter().find(|x| x.id == p));
    }
    out
}

/// 笔记文件夹删掉一个：里面的子文件夹放回上一层，回上一层的 id（None 是最外层）。没有这个文件夹回 Err(())
pub fn remove_note_cat(s: &mut Settings, id: &str) -> Result<Option<String>, ()> {
    let i = s.note_cats.iter().position(|t| t.id == id).ok_or(())?;
    let up = s.note_cats.remove(i).parent;
    for t in s.note_cats.iter_mut().filter(|t| t.parent.as_deref() == Some(id)) {
        t.parent = up.clone();
    }
    Ok(up)
}

fn defs(list: &[(&str, &str, &str)]) -> Vec<TagDef> {
    list.iter().map(|&(id, name, color)| TagDef { id: id.into(), name: name.into(), color: color.into(), sound: String::new(), parent: None }).collect()
}

pub fn default_tags() -> Vec<TagDef> {
    defs(&[("work", "工作", "blue"), ("life", "生活", "orange"), ("health", "健康", "green"), ("like", "喜好", "pink"), ("cycle", "周期", "purple")])
}

pub fn default_note_cats() -> Vec<TagDef> {
    defs(&[("toread", "待看", "orange"), ("idea", "灵感", "purple"), ("ref", "资料", "teal")])
}

/// 1.0.13 放提醒图片的笔记分类「提醒附图」（需求-1.x 第 45 节）。1.0.15 起图片挂在待办上（第 47.1 节），
/// 升级时搬回待办、空了就删掉（upgrade_todo_pics）；还留着的（自己往里放了笔记）就是普通的文件夹
pub const PIC_CAT: &str = "rpic";

impl Default for Settings {
    fn default() -> Self {
        Self {
            hk_flash: "Alt+Space".into(),
            hk_qnote: "Ctrl+Alt+N".into(),
            hk_main: "Ctrl+Alt+H".into(),
            hk_focus: "Ctrl+Alt+F".into(),
            hk_otp: "Ctrl+Alt+Y".into(),
            hk_otp_ready: false,
            otp_paste: false,
            ai_base: "https://api.deepseek.com".into(),
            ai_model: "deepseek-chat".into(),
            ai_key: String::new(),
            morning: true,
            auto_focus: true,
            snooze_min: 10,
            ring_every_min: 5,
            sound: true,
            sound_kind: "dingmi".into(),
            sound_urgent: String::new(),
            sound_volume: 70,
            sound_loop: false,
            sound_file: String::new(),
            autostart: true,
            wrap: true,
            wrap_time: "18:00".into(),
            inbox_auto: false,
            sync_ai_key: true,
            flash_selection: true,
            tags: default_tags(),
            note_cats: default_note_cats(),
            note_cats_ready: false,
            auto_update: true,
            widget: false,
            widget_prefs: WidgetPrefs::default(),
            widget_revision: 0,
            widget_hide: Vec::new(),
            widget_glass: false,
            widget_glass_level: 50,
            pin_rows: 1,
            flash_space: false,
            launcher: Default::default(),
            style: "warm".into(),
            theme: "system".into(),
            font_size: "m".into(),
            mascot: None,
            motion: "on".into(),
            calc: true,
            web_keys: default_web_keys(),
            folder_beat_hours: 6,
        }
    }
}

/// 几台电脑共用的设置，同步时是 uid 为 "settings" 的一条记录
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Shared {
    pub ai_base: String,
    pub ai_model: String,
    /// 关掉「同步 AI Key」或者没填时是 None，收到的电脑保留自己的
    pub ai_key: Option<String>,
    pub morning: bool,
    pub snooze_min: u32,
    pub ring_every_min: u32,
    pub sound: bool,
    pub wrap: bool,
    pub wrap_time: String,
    pub inbox_auto: bool,
    pub sync_ai_key: bool,
    /// 旧版本传来的没有这一项，收到的电脑保留自己的
    #[serde(default)]
    pub tags: Option<Vec<TagDef>>,
    /// 笔记分类（v0.3 加的），旧版本传来的没有，同上
    #[serde(default)]
    pub note_cats: Option<Vec<TagDef>>,
    /// 随手算、网页关键字（0.3 加的），旧版本传来的没有，同上
    #[serde(default)]
    pub calc: Option<bool>,
    #[serde(default)]
    pub web_keys: Option<Vec<WebKey>>,
    /// 提示音的几项（1.0.10 加的），旧版本传来的没有，同上
    #[serde(default)]
    pub sound_kind: Option<String>,
    #[serde(default)]
    pub sound_urgent: Option<String>,
    #[serde(default)]
    pub sound_volume: Option<u32>,
    #[serde(default)]
    pub sound_loop: Option<bool>,
}

pub const SHARED_UID: &str = "settings";

impl Settings {
    pub fn shared(&self) -> Shared {
        let key = self.ai_key.trim();
        Shared {
            ai_base: self.ai_base.clone(),
            ai_model: self.ai_model.clone(),
            ai_key: (self.sync_ai_key && !key.is_empty()).then(|| key.to_string()),
            morning: self.morning,
            snooze_min: self.snooze_min,
            ring_every_min: self.ring_every_min,
            sound: self.sound,
            wrap: self.wrap,
            wrap_time: self.wrap_time.clone(),
            inbox_auto: self.inbox_auto,
            sync_ai_key: self.sync_ai_key,
            tags: Some(self.tags.clone()),
            note_cats: Some(self.note_cats.clone()),
            calc: Some(self.calc),
            web_keys: Some(self.web_keys.clone()),
            sound_kind: Some(self.sound_kind.clone()),
            sound_urgent: Some(self.sound_urgent.clone()),
            sound_volume: Some(self.sound_volume),
            sound_loop: Some(self.sound_loop),
        }
    }

    pub fn merge_shared(&mut self, s: &Shared) {
        self.ai_base = s.ai_base.clone();
        self.ai_model = s.ai_model.clone();
        if let Some(k) = s.ai_key.as_deref().filter(|k| !k.is_empty()) {
            self.ai_key = k.to_string();
        }
        self.morning = s.morning;
        self.snooze_min = s.snooze_min;
        self.ring_every_min = s.ring_every_min;
        self.sound = s.sound;
        self.wrap = s.wrap;
        self.wrap_time = s.wrap_time.clone();
        self.inbox_auto = s.inbox_auto;
        self.sync_ai_key = s.sync_ai_key;
        if let Some(t) = &s.tags {
            self.tags = t.clone();
        }
        if let Some(t) = &s.note_cats {
            self.note_cats = t.clone();
        }
        if let Some(c) = s.calc {
            self.calc = c;
        }
        if let Some(k) = &s.web_keys {
            self.web_keys = k.clone();
        }
        if let Some(k) = &s.sound_kind {
            self.sound_kind = k.clone();
        }
        if let Some(k) = &s.sound_urgent {
            self.sound_urgent = k.clone();
        }
        if let Some(v) = s.sound_volume {
            self.sound_volume = v.min(100);
        }
        if let Some(l) = s.sound_loop {
            self.sound_loop = l;
        }
    }
}

pub fn load(c: &Connection) -> Option<Settings> {
    let mut s: Settings = serde_json::from_str(&db::kv_get(c, "settings")?).ok()?;
    s.widget_prefs.normalize();
    Some(s)
}

/// 持有数据库和内存设置两把锁时调用。同步可能已经提交新分类，仍在下载附件，
/// 此时必须保留库中的共用字段，也要让 reload_settings 稍后能发现与内存的差异。
pub fn save_widget_patch(c: &Connection, current: &mut Settings, patch: WidgetPatch) -> rusqlite::Result<WidgetSnapshot> {
    let mut stored = load(c).unwrap_or_else(|| current.clone());
    let p = &mut stored.widget_prefs;
    let previous = p.clone();
    if let Some(n) = patch.widget_today_limit { p.widget_today_limit = n; }
    if let Some(n) = patch.widget_undated_limit { p.widget_undated_limit = n; }
    if let Some(n) = patch.widget_toread_limit { p.widget_toread_limit = n; }
    if let Some(n) = patch.widget_width { p.widget_width = n; }
    if let Some(v) = patch.widget_height { p.widget_height = v; }
    if let Some(v) = patch.widget_font_size { p.widget_font_size = v; }
    if let Some(v) = patch.widget_font { p.widget_font = v; }
    p.normalize();
    if *p != previous {
        stored.widget_revision = stored.widget_revision.max(current.widget_revision).saturating_add(1);
        save_local(c, &stored)?;
    }
    current.widget_prefs = stored.widget_prefs.clone();
    current.widget_revision = stored.widget_revision;
    Ok(WidgetSnapshot { prefs: stored.widget_prefs, widget_revision: stored.widget_revision })
}

/// 显隐等本机设置使用整份表单，提交期间可能收到其它设备的分类更新。
/// 对未改动的共用设置保留库中最新值，同时发生编辑时要求先核对。
pub fn prepare_form(c: &Connection, current: &Settings, form: &mut Settings) -> Result<(), String> {
    form.launcher.dirs = current.launcher.dirs.clone();
    form.widget_prefs = current.widget_prefs.clone();
    form.widget_revision = current.widget_revision;
    if let Some(stored) = load(c) {
        let remote = stored.shared();
        let before = current.shared();
        if remote != before {
            let edit = form.shared();
            if edit != before && edit != remote {
                return Err("其他设备刚修改了共用设置，请核对后重新保存".into());
            }
            form.merge_shared(&remote);
        }
    }
    Ok(())
}

/// 只修改用户确认的待办分类，保留同步已落库的其他设置。提交失败时不更新内存。
pub fn delete_reminder_tag(c: &Connection, id: &str, expected: &[TagDef]) -> Result<(Settings, usize), String> {
    let tx = c.unchecked_transaction().map_err(crate::err)?;
    let mut next = load(&tx).ok_or("读取分类失败，请重新打开设置后再试")?;
    if next.tags != expected || id.is_empty() || next.tags.iter().filter(|t| t.id == id).count() != 1 {
        return Err("待办分类已变化，请核对后重新确认".into());
    }
    next.tags.retain(|t| t.id != id);
    save(&tx, &next).map_err(crate::err)?;
    let changed = db::clear_reminder_tag(&tx, id).map_err(crate::err)?;
    tx.commit().map_err(crate::err)?;
    Ok((next, changed))
}

/// 存本机设置；共用的那部分变了就记一笔，等着同步给别的电脑
pub fn save(c: &Connection, s: &Settings) -> rusqlite::Result<()> {
    let text = serde_json::to_string(s).unwrap_or_default();
    db::kv_set(c, "settings", &text)?;
    let shared = serde_json::to_string(&s.shared()).unwrap_or_default();
    db::shared_set(c, SHARED_UID, &shared)?;
    Ok(())
}

/// 只存本机（第一次运行自动换快捷键时用）：不算改了共用设置，免得新电脑的默认设置盖掉别的电脑上的
pub fn save_local(c: &Connection, s: &Settings) -> rusqlite::Result<()> {
    db::kv_set(c, "settings", &serde_json::to_string(s).unwrap_or_default())
}

/// 从没同步过设置的旧数据（改过设置、但还没有共用记录）：补建一条版本号最小的，
/// 别的电脑上真改过的会盖过它；和默认设置一样的不建，免得新装的电脑把默认值传出去
pub fn ensure_shared(c: &Connection, s: &Settings, device: &str) -> rusqlite::Result<()> {
    let shared = s.shared();
    if shared == Settings::default().shared() || db::shared_get(c, SHARED_UID).is_some() {
        return Ok(());
    }
    let text = serde_json::to_string(&shared).unwrap_or_default();
    db::shared_init(c, SHARED_UID, &text, &format!("0000000000000-0000-{device}"))
}

/// v0.3 起笔记有自己的一套分类。旧数据里笔记上存的还是提醒分类的 id：把用到的那些按同样的 id、名字、颜色
/// 加进笔记分类（几台电脑各自搬，结果一样），笔记本身不用改。只做一次。
/// 没有要搬的（比如新装的电脑）只存本机，免得把默认设置当成改动传给别的电脑
pub fn upgrade_note_cats(c: &Connection, s: &mut Settings) -> rusqlite::Result<()> {
    if s.note_cats_ready {
        return Ok(());
    }
    let used: Vec<String> = {
        let mut st = c.prepare("SELECT DISTINCT tag FROM notes WHERE tag IS NOT NULL AND purged=0 ORDER BY tag")?;
        let rows = st.query_map([], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut moved = false;
    for id in used {
        if s.note_cats.iter().any(|t| t.id == id) {
            continue;
        }
        if let Some(t) = s.tags.iter().find(|t| t.id == id) {
            s.note_cats.push(t.clone());
            moved = true;
        }
    }
    s.note_cats_ready = true;
    if moved {
        save(c, s)
    } else {
        save_local(c, s)
    }
}

/// 升级时已经把「提醒附图」里的图片搬回待办了（kv，只属于这台电脑）
const TODO_PICS_READY: &str = "todo_pics_ready";
/// 升级时搬了几篇，待办页顶上说一声，点了「知道了」清掉（kv，只属于这台电脑）
pub const TODO_PICS_MOVED: &str = "todo_pics_moved";

/// 1.0.15 起图片挂在待办上（需求-1.x 第 47.1 节）：以前提醒加图片时自动建的那篇笔记（关联了待办、正文只有图片，
/// 在放图片的那个分类里或者没分类），图片搬到那条待办上，笔记进回收站（关联和分类清掉，修改时间不变）。正文有字的不动，
/// 照旧是关联着待办的笔记。搬完那个分类空了（没有笔记、没有子文件夹）就从笔记分类里去掉。只做一次，回搬了几篇。
/// 要在别的升级存设置之前做：1.0.13 存的「放进哪个分类」（pic_cat）只在设置的原文里还看得到。
/// 几台电脑各自做，结果一样；分类只存本机（启动时还没收到别的电脑的共用设置，传出去会盖掉别人刚改的）
pub fn upgrade_todo_pics(c: &Connection, s: &mut Settings) -> rusqlite::Result<u32> {
    if db::kv_get(c, TODO_PICS_READY).is_some() {
        return Ok(0);
    }
    let cat: String = db::kv_get(c, "settings")
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("pic_cat").and_then(|x| x.as_str()).map(str::to_string))
        .unwrap_or_else(|| PIC_CAT.into());
    let rows: Vec<(i64, String, String)> = {
        let mut st = c.prepare(
            "SELECT n.id, n.body, r.uid FROM notes n JOIN reminders r ON r.id=n.reminder_id
             WHERE n.deleted_at IS NULL AND n.purged=0 AND r.purged=0 AND (n.tag IS NULL OR n.tag=?1)",
        )?;
        let rows = st.query_map([&cat], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let tx = c.unchecked_transaction()?;
    let mut moved = 0;
    for (id, body, r_uid) in rows {
        if !only_pics(&body) {
            continue;
        }
        let ver = crate::clock::next();
        for f in db::body_attachments(&body) {
            tx.execute(
                "UPDATE attachments SET reminder_uid=?2, note_uid=NULL, ver=?3, dirty=1 WHERE file=?1 AND purged=0",
                rusqlite::params![f, r_uid, ver],
            )?;
        }
        tx.execute(
            "UPDATE notes SET deleted_at=?2, reminder_id=NULL, reminder_uid=NULL, tag=NULL, ver=?3, dirty=1 WHERE id=?1",
            rusqlite::params![id, db::now_sec(), ver],
        )?;
        moved += 1;
    }
    if !cat.is_empty() && s.note_cats.iter().any(|t| t.id == cat) && !s.note_cats.iter().any(|t| t.parent.as_deref() == Some(cat.as_str())) {
        let used: i64 = tx.query_row("SELECT COUNT(*) FROM notes WHERE tag=?1 AND deleted_at IS NULL AND purged=0", [&cat], |r| r.get(0))?;
        if used == 0 {
            // 回收站里还有放在这里的笔记：恢复时是没分类
            db::move_note_tag(&tx, &cat, None)?;
            s.note_cats.retain(|t| t.id != cat);
        }
    }
    db::kv_set(&tx, TODO_PICS_READY, "1")?;
    if moved > 0 {
        db::kv_set(&tx, TODO_PICS_MOVED, &moved.to_string())?;
    }
    save_local(&tx, s)?;
    tx.commit()?;
    Ok(moved)
}

/// 正文只有图片（`![](att:文件名)` 一张接一张，中间只有空白）
fn only_pics(body: &str) -> bool {
    let mut rest = body.trim_start();
    if rest.is_empty() {
        return false;
    }
    while !rest.is_empty() {
        let Some(r) = rest.strip_prefix("![") else { return false };
        let Some(close) = r.find("](att:") else { return false };
        if r[..close].contains(']') {
            return false;
        }
        let r = &r[close + 6..];
        let Some(end) = r.find(')') else { return false };
        let name = &r[..end];
        if name.is_empty() || !name.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
            return false;
        }
        rest = r[end + 1..].trim_start();
    }
    true
}

/// 别的电脑传来了新的共用设置：合进本机设置并存好
pub fn apply_shared(c: &Connection, value: &str) -> rusqlite::Result<()> {
    let Ok(shared) = serde_json::from_str::<Shared>(value) else {
        return Ok(());
    };
    let mut s = load(c).unwrap_or_default();
    s.merge_shared(&shared);
    save_local(c, &s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deleting_a_changed_tag_does_not_clear_its_reminders() {
        let c = db::open(&crate::export::tests::temp("tag-conflict")).unwrap();
        let before = Settings::default();
        save(&c, &before).unwrap();
        let id = db::upsert_reminder(&c, &db::Reminder {
            title: "周报".into(), tag: Some("work".into()), due_at: db::NO_DATE.into(), ..Default::default()
        }).unwrap();
        let mut remote = before.clone();
        remote.tags[1].name = "家里".into();
        save(&c, &remote).unwrap();
        let shared = db::shared_get(&c, SHARED_UID);
        assert!(delete_reminder_tag(&c, "work", &before.tags).is_err());
        assert!(delete_reminder_tag(&c, "missing", &remote.tags).is_err());
        assert_eq!(db::shared_get(&c, SHARED_UID), shared);
        assert_eq!(load(&c).unwrap().tags, remote.tags);
        assert_eq!(db::get_reminder(&c, id).unwrap().unwrap().tag.as_deref(), Some("work"));
    }

    #[test]
    fn tag_delete_rolls_back_settings_and_links_then_can_retry() {
        let c = db::open(&crate::export::tests::temp("tag-rollback")).unwrap();
        let mut s = Settings::default();
        s.widget_prefs.widget_width = 420;
        save(&c, &s).unwrap();
        let original = db::kv_get(&c, "settings");
        let shared = db::shared_get(&c, SHARED_UID);
        let add = |tag: &str| db::upsert_reminder(&c, &db::Reminder {
            title: "打卡".into(), tag: Some(tag.into()), due_at: "2030-01-01 09:00".into(),
            repeat: db::Repeat { kind: "daily".into(), ..Default::default() },
            snoozed_until: Some(db::NO_DATE.into()), ..Default::default()
        }).unwrap();
        let (active, trashed, other) = (add("work"), add("work"), add("life"));
        db::delete_reminder(&c, trashed).unwrap();
        c.execute_batch("UPDATE reminders SET dirty=0; UPDATE shared SET dirty=0;
            CREATE TEMP TRIGGER fail_clear BEFORE UPDATE OF tag ON reminders WHEN NEW.tag IS NULL
            BEGIN SELECT RAISE(ABORT,'simulated failure'); END;").unwrap();
        assert!(delete_reminder_tag(&c, "work", &s.tags).is_err());
        assert_eq!(db::kv_get(&c, "settings"), original);
        assert_eq!(db::shared_get(&c, SHARED_UID), shared);
        assert_eq!(c.query_row("SELECT count(*) FROM reminders WHERE tag='work' AND dirty=0", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        assert_eq!(c.query_row("SELECT dirty FROM shared WHERE uid='settings'", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        c.execute_batch("DROP TRIGGER fail_clear").unwrap();
        let (saved, count) = delete_reminder_tag(&c, "work", &s.tags).unwrap();
        assert_eq!(count, 2);
        assert_eq!(saved.widget_prefs.widget_width, 420);
        assert!(!saved.tags.iter().any(|t| t.id == "work"));
        assert_eq!(db::shared_get(&c, SHARED_UID), Some(serde_json::to_string(&saved.shared()).unwrap()));
        assert_eq!(c.query_row("SELECT count(*) FROM reminders WHERE tag IS NULL AND dirty=1", [], |r| r.get::<_, i64>(0)).unwrap(), 2);
        assert!(db::get_reminder(&c, trashed).unwrap().is_none());
        db::restore_reminder(&c, trashed).unwrap();
        for id in [active, trashed] {
            let r = db::get_reminder(&c, id).unwrap().unwrap();
            assert!(r.tag.is_none() && r.paused());
        }
        assert_eq!(db::get_reminder(&c, other).unwrap().unwrap().tag.as_deref(), Some("life"));
    }

    #[test]
    fn widget_edits_preserve_a_pending_sync_notification() {
        let c = db::open(&crate::export::tests::temp("widget-sync-window")).unwrap();
        let mut cached = Settings::default();
        let mut old_form = cached.clone();
        save_local(&c, &cached).unwrap();
        let mut remote = cached.shared();
        remote.tags.as_mut().unwrap()[0].name = "新分类".into();
        remote.note_cats.as_mut().unwrap()[0].name = "新文件夹".into();
        let json = serde_json::to_string(&remote).unwrap();
        apply_shared(&c, &json).unwrap();
        let patch = WidgetPatch { widget_width: Some(360), ..Default::default() };
        save_widget_patch(&c, &mut cached, patch).unwrap();
        let disk = load(&c).unwrap();
        assert_eq!(disk.shared(), remote);
        assert_ne!(cached.shared(), disk.shared(), "仍需通知主窗口和笔记窗口");
        assert_eq!(cached.widget_prefs, disk.widget_prefs);
        assert!(db::shared_get(&c, SHARED_UID).is_none());
        // 附件还在下载时切换显隐，普通保存也不能用旧分类覆盖已同步的值。
        old_form.widget_hide.push("toread".into());
        let mut conflict = old_form.clone();
        conflict.morning = !conflict.morning;
        assert!(prepare_form(&c, &cached, &mut conflict).is_err());
        prepare_form(&c, &cached, &mut old_form).unwrap();
        assert_eq!(old_form.widget_revision, 1);
        assert_eq!(old_form.widget_prefs.widget_width, 360);
        assert_eq!(old_form.shared(), remote);
        save(&c, &old_form).unwrap();
        assert_eq!(db::shared_get(&c, SHARED_UID), Some(json));
    }

    #[test]
    fn widget_updates_only_patch_the_requested_fields() {
        let c = db::open(&crate::export::tests::temp("widget-patches")).unwrap();
        let mut current = Settings::default();
        let edit = |json| serde_json::from_str::<WidgetPatch>(json).unwrap();
        let a = save_widget_patch(&c, &mut current, edit(r#"{"widget_undated_limit":8}"#)).unwrap();
        let b = save_widget_patch(&c, &mut current, edit(r#"{"widget_font_size":"xl"}"#)).unwrap();
        assert_eq!((a.widget_revision, b.widget_revision), (1, 2));
        assert_eq!(b.prefs.widget_undated_limit, 8);
        assert_eq!(b.prefs.widget_font_size, "xl");
        assert_eq!(load(&c).unwrap().widget_revision, 2);
        assert!(serde_json::from_str::<WidgetPatch>(r#"{"tags":[]}"#).is_err());
        c.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(save_widget_patch(&c, &mut current, edit(r#"{"widget_width":400}"#)).is_err());
        assert_eq!(current.widget_revision, 2);
        assert_eq!(current.widget_prefs.widget_width, 300);
    }

    #[test]
    fn widget_prefs_upgrade_local_only() {
        let dir = std::env::temp_dir().join(format!("dingmi-widget-{}", uuid::Uuid::new_v4().simple()));
        let c = db::open(&dir).unwrap();
        db::kv_set(&c, "settings", r#"{"widget":true,"widget_hide":["toread"],"widget_glass":true,"hk_flash":"Alt+Q"}"#).unwrap();
        let mut old = load(&c).unwrap();
        assert_eq!(old.widget_prefs, WidgetPrefs::default());
        let shared = old.shared();
        old.widget_prefs = WidgetPrefs {
            widget_today_limit: 4, widget_undated_limit: 8, widget_toread_limit: 9, widget_width: 360,
            widget_height: "compact".into(), widget_font_size: "xl".into(), widget_font: "system".into(),
        };
        assert_eq!(old.shared(), shared);
        save_local(&c, &old).unwrap();
        let json = serde_json::to_value(&old).unwrap();
        assert_eq!(json["widget_undated_limit"], 8);
        assert!(db::shared_get(&c, SHARED_UID).is_none());
        apply_shared(&c, &serde_json::to_string(&shared).unwrap()).unwrap();
        let read = load(&c).unwrap();
        assert_eq!(read.widget_prefs, old.widget_prefs);
        assert!(read.widget && read.widget_glass);
        assert_eq!(read.widget_hide, ["toread"]);
        assert_eq!(read.hk_flash, "Alt+Q");
    }

    #[test]
    fn widget_prefs_limits() {
        let mut p = WidgetPrefs {
            widget_today_limit: 0, widget_undated_limit: 21, widget_toread_limit: 3, widget_width: u32::MAX,
            widget_height: "legacy".into(), widget_font_size: "xxl".into(), widget_font: String::new(),
        };
        p.normalize();
        assert_eq!(p, WidgetPrefs { widget_today_limit: 1, widget_undated_limit: 20, widget_width: 480, ..Default::default() });
        p.widget_width = 315;
        p.normalize();
        assert_eq!(p.widget_width, 320);
    }

    #[test]
    fn shared_part_and_merge() {
        let mut a = Settings { ai_key: "sk-a".into(), snooze_min: 15, hk_flash: "Alt+Q".into(), ..Default::default() };
        let mut b = Settings { hk_flash: "Ctrl+Space".into(), autostart: false, ..Default::default() };
        b.merge_shared(&a.shared());
        // 共用的过来了，快捷键、开机自启不动
        assert_eq!((b.ai_key.as_str(), b.snooze_min), ("sk-a", 15));
        assert_eq!((b.hk_flash.as_str(), b.autostart), ("Ctrl+Space", false));
        // 关掉同步 AI Key：不传 Key，对方保留自己的
        a.sync_ai_key = false;
        assert_eq!(a.shared().ai_key, None);
        let mut c = Settings { ai_key: "sk-c".into(), ..Default::default() };
        c.merge_shared(&a.shared());
        assert_eq!(c.ai_key, "sk-c");
        assert!(!c.sync_ai_key);
        // 分类跟着走；旧版本传来的没有分类，保留自己的
        a.tags.truncate(1);
        c.merge_shared(&a.shared());
        assert_eq!(c.tags.len(), 1);
        let old: Shared = serde_json::from_str(&serde_json::to_string(&Settings::default().shared()).unwrap().replace(r#","tags":"#, r#","x":"#)).unwrap();
        c.merge_shared(&old);
        assert_eq!(c.tags.len(), 1);
        // 笔记分类也跟着走；旧版本传来的没有笔记分类，保留自己的
        a.note_cats.truncate(1);
        c.merge_shared(&a.shared());
        assert_eq!(c.note_cats.len(), 1);
        let old: Shared = serde_json::from_str(&serde_json::to_string(&Settings::default().shared()).unwrap().replace(r#","note_cats":"#, r#","y":"#)).unwrap();
        c.merge_shared(&old);
        assert_eq!(c.note_cats.len(), 1);
        // 网页关键字、随手算也跟着走；旧版本传来的没有，保留自己的
        a.web_keys.truncate(2);
        a.calc = false;
        c.merge_shared(&a.shared());
        assert_eq!((c.web_keys.len(), c.calc), (2, false));
        let old: Shared = serde_json::from_str(r#"{"ai_base":"","ai_model":"","ai_key":null,"morning":true,"snooze_min":10,"ring_every_min":5,"sound":true,"wrap":true,"wrap_time":"18:00","inbox_auto":false,"sync_ai_key":true}"#).unwrap();
        c.merge_shared(&old);
        assert_eq!((c.web_keys.len(), c.calc), (2, false));
        // 提示音跟着走，自己选的声音文件不走；旧版本传来的没有，保留自己的（需求-1.x 第 42.5 节）
        a.sound_kind = "alarm".into();
        a.sound_urgent = "bell".into();
        a.sound_volume = 100;
        a.sound_loop = true;
        a.sound_file = r"C:\a\sounds\custom.mp3".into();
        c.merge_shared(&a.shared());
        assert_eq!((c.sound_kind.as_str(), c.sound_urgent.as_str(), c.sound_volume, c.sound_loop, c.sound_file.as_str()), ("alarm", "bell", 100, true, ""));
        c.merge_shared(&old);
        assert_eq!((c.sound_kind.as_str(), c.sound_volume, c.sound_loop), ("alarm", 100, true));
        // 分类上的提示音：旧版本存的没有这一项；没设的不写出去
        let t: TagDef = serde_json::from_str(r#"{"id":"work","name":"工作","color":"blue"}"#).unwrap();
        assert_eq!(t.sound, "");
        assert!(!serde_json::to_string(&t).unwrap().contains("sound"));
    }

    #[test]
    fn upgrade_moves_used_note_tags() {
        let dir = std::env::temp_dir().join(format!("dingmi-notecats-{}", uuid::Uuid::new_v4().simple()));
        let c = db::open(&dir).unwrap();
        let note = |tag: Option<&str>| db::Note { title: "x".into(), tag: tag.map(Into::into), ..Default::default() };
        for t in [Some("work"), Some("work"), Some("like"), Some("gone"), None] {
            db::upsert_note(&c, &note(t)).unwrap();
        }
        // 旧设置里没有笔记分类：用到的「工作」「喜好」原样搬过来，接在默认的后面；已经删掉的分类不搬
        let mut s: Settings = serde_json::from_str(r#"{"hk_flash":"Alt+Q"}"#).unwrap();
        upgrade_note_cats(&c, &mut s).unwrap();
        let ids: Vec<&str> = s.note_cats.iter().map(|t| t.id.as_str()).collect();
        assert_eq!(ids, ["toread", "idea", "ref", "like", "work"]);
        assert_eq!(s.note_cats[3].name, "喜好");
        assert!(load(&c).unwrap().note_cats_ready);
        // 有东西搬过来才算改了共用设置，要同步给别的电脑
        assert!(db::shared_get(&c, SHARED_UID).is_some());
        // 只做一次：之后删掉的笔记分类不会再被搬回来
        s.note_cats.truncate(3);
        upgrade_note_cats(&c, &mut s).unwrap();
        assert_eq!(s.note_cats.len(), 3);

        // 新装的电脑：没东西可搬，只存本机，不当成共用设置的改动
        let dir2 = std::env::temp_dir().join(format!("dingmi-notecats-{}", uuid::Uuid::new_v4().simple()));
        let c2 = db::open(&dir2).unwrap();
        let mut fresh = Settings::default();
        upgrade_note_cats(&c2, &mut fresh).unwrap();
        assert!(fresh.note_cats_ready && db::shared_get(&c2, SHARED_UID).is_none());
    }

    #[test]
    fn upgrade_moves_pics_to_todos() {
        let dir = std::env::temp_dir().join(format!("dingmi-todopics-{}", uuid::Uuid::new_v4().simple()));
        let c = db::open(&dir).unwrap();
        let rid = db::upsert_reminder(&c, &db::Reminder { title: "报表修改".into(), due_at: "2026-11-26 15:45".into(), ..Default::default() }).unwrap();
        let att = |n: &str| db::save_file(&c, &dir, "image/png", "", n.as_bytes(), None, None).unwrap();
        let (a1, a2, a3, a4) = (att("1"), att("2"), att("3"), att("4"));
        let add = |body: String, tag: Option<&str>, rem: bool| {
            let n = db::Note { title: "x".into(), body, tag: tag.map(Into::into), reminder_id: rem.then_some(rid), ..Default::default() };
            let id = db::upsert_note(&c, &n).unwrap();
            let uid = db::get_note(&c, id).unwrap().unwrap().uid;
            db::attach_to_note(&c, &db::body_attachments(&n.body), &uid).unwrap();
            id
        };
        let pics = add(format!("![](att:{a1})\n![](att:{a2})\n"), Some(PIC_CAT), true);
        let untagged = add(format!("![](att:{a3})"), None, true);
        let text = add(format!("交周报\n\n![](att:{a4})"), Some(PIC_CAT), true);
        let loose = add("![](att:zz.png)".into(), Some(PIC_CAT), false);
        // 1.0.13 的设置：「提醒附图」在笔记分类里，pic_cat 写在设置原文里
        db::kv_set(&c, "settings", r#"{"note_cats":[{"id":"toread","name":"待看","color":"orange"},{"id":"rpic","name":"提醒附图","color":"gray"}],"note_cats_ready":true,"pic_cat":"rpic","pic_cat_ready":true}"#).unwrap();
        let mut s = load(&c).unwrap();
        assert_eq!(upgrade_todo_pics(&c, &mut s).unwrap(), 2);
        // 只有图片的两篇：图片挂到待办上，笔记进回收站
        assert_eq!(db::get_reminder(&c, rid).unwrap().unwrap().pics, vec![a1.clone(), a2.clone(), a3.clone()]);
        assert!(db::get_note(&c, pics).unwrap().is_none() && db::get_note(&c, untagged).unwrap().is_none());
        assert!(db::list_trash(&c).unwrap().notes.iter().all(|n| n.tag.is_none() && n.reminder_id.is_none()));
        // 有字的、没关联待办的不动；「提醒附图」里还有笔记，分类留着
        assert!(db::get_note(&c, text).unwrap().is_some() && db::get_note(&c, loose).unwrap().is_some());
        assert!(s.note_cats.iter().any(|t| t.id == PIC_CAT));
        assert_eq!(db::kv_get(&c, TODO_PICS_MOVED).as_deref(), Some("2"));
        // 彻底删除回收站里的那两篇：图片已经不归它们，不跟着删
        db::purge_trash(&c, None).unwrap();
        assert_eq!(db::get_reminder(&c, rid).unwrap().unwrap().pics.len(), 3);
        // 只做一次
        assert_eq!(upgrade_todo_pics(&c, &mut s).unwrap(), 0);

        // 另一台电脑：「提醒附图」里只有图片笔记，搬完空了就去掉；存的设置里没有 pic_cat 了
        let dir2 = std::env::temp_dir().join(format!("dingmi-todopics-{}", uuid::Uuid::new_v4().simple()));
        let c2 = db::open(&dir2).unwrap();
        let rid2 = db::upsert_reminder(&c2, &db::Reminder { title: "填表".into(), due_at: db::NO_DATE.into(), ..Default::default() }).unwrap();
        let f = db::save_file(&c2, &dir2, "image/png", "", b"x", None, None).unwrap();
        db::upsert_note(&c2, &db::Note { title: "填表".into(), body: format!("![](att:{f})"), tag: Some(PIC_CAT.into()), reminder_id: Some(rid2), ..Default::default() }).unwrap();
        db::kv_set(&c2, "settings", r#"{"note_cats":[{"id":"rpic","name":"提醒附图","color":"gray"}],"pic_cat":"rpic"}"#).unwrap();
        let mut s2 = load(&c2).unwrap();
        assert_eq!(upgrade_todo_pics(&c2, &mut s2).unwrap(), 1);
        assert!(s2.note_cats.is_empty());
        let saved = db::kv_get(&c2, "settings").unwrap();
        assert!(!saved.contains("pic_cat") && !saved.contains("rpic"), "{saved}");
        // 分类只存本机，不当成共用设置的改动
        assert!(db::shared_get(&c2, SHARED_UID).is_none());

        assert!(only_pics(" ![图](att:x.png)  ![](att:y_1.webp) "));
        assert!(!only_pics("") && !only_pics("![](att:x.png) 说明") && !only_pics("![](https://a.com/x.png)") && !only_pics("[文件](att:x.pdf)"));
    }

    #[test]
    fn note_folders() {
        let f = |id: &str, name: &str, parent: Option<&str>| TagDef { id: id.into(), name: name.into(), color: "blue".into(), sound: String::new(), parent: parent.map(Into::into) };
        let mut s = Settings { note_cats: vec![f("work", "工作", None), f("cs", "长寿医院", Some("work")), f("rep", "月报", Some("cs")), f("ref", "资料", None)], ..Default::default() };
        assert_eq!(note_cat_path(&s.note_cats, "rep"), ["工作", "长寿医院", "月报"]);
        assert_eq!(note_cat_path(&s.note_cats, "ref"), ["资料"]);
        assert!(note_cat_path(&s.note_cats, "gone").is_empty());
        // 上一层找不到的当最外层；绕成圈的不会一直走下去
        s.note_cats.push(f("x", "孤儿", Some("nope")));
        assert_eq!(note_cat_path(&s.note_cats, "x"), ["孤儿"]);
        let lp = vec![f("a", "甲", Some("b")), f("b", "乙", Some("a"))];
        assert_eq!(note_cat_path(&lp, "a").len(), MAX_NOTE_DEPTH);
        // 删掉中间一层：子文件夹放回上一层，回上一层的 id
        assert_eq!(remove_note_cat(&mut s, "cs"), Ok(Some("work".into())));
        assert_eq!(s.note_cats.iter().find(|t| t.id == "rep").unwrap().parent.as_deref(), Some("work"));
        assert_eq!(remove_note_cat(&mut s, "work"), Ok(None));
        assert_eq!(s.note_cats.iter().find(|t| t.id == "rep").unwrap().parent, None);
        assert_eq!(remove_note_cat(&mut s, "work"), Err(()));
        // 旧版本存的没有 parent；没有上一层的不写出去
        let t: TagDef = serde_json::from_str(r#"{"id":"ref","name":"资料","color":"teal"}"#).unwrap();
        assert_eq!(t.parent, None);
        assert!(!serde_json::to_string(&t).unwrap().contains("parent"));
    }
}
