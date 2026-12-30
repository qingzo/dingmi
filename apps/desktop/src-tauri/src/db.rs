//! SQLite 存储：提醒、笔记和键值设置。时间统一存成本地时间字符串 "YYYY-MM-DD HH:MM"，可以直接按字符串比较大小。
//!
//! 为多设备同步做准备：提醒和笔记都有跨设备唯一的 uid、版本号 ver（见 clock.rs）和 dirty（本机改过还没上传）。
//! 删除先进回收站（deleted_at），彻底删除时清空内容、只留 purged 标记，好让以后别的电脑也跟着删。

use crate::clock;
use chrono::{Local, NaiveDateTime};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const FMT: &str = "%Y-%m-%d %H:%M";

/// 待办（没定时间的提醒）存的时间：旧版本按字符串比大小判断到点，存这个永远不会到点（需求-1.x 第 40 节）
pub const NO_DATE: &str = "9999-12-31 23:59";

pub fn is_undated(due_at: &str) -> bool {
    due_at.starts_with("9999-")
}

pub fn now_min() -> String {
    Local::now().format(FMT).to_string()
}

pub fn now_sec() -> String {
    Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}

pub fn parse_dt(s: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(s.trim(), FMT).ok()
}

pub(crate) fn new_uid() -> String {
    Uuid::now_v7().to_string()
}

/// 提醒状态：0 等待到点；1 正在弹窗；2 专注模式下攒着；3 已看过（取消完成后不再立刻弹出）。只属于这台电脑，不同步。
pub const ST_WAIT: i64 = 0;
pub const ST_SHOW: i64 = 1;
pub const ST_HELD: i64 = 2;
pub const ST_SEEN: i64 = 3;

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Repeat {
    /// none / daily / weekdays / weekly / monthly / interval / yearly / month_last / month_nth / lunar_yearly，
    /// 格式见 docs/方案/同步方案.md 4.2
    pub kind: String,
    /// 每周的哪几天，1=周一 … 7=周日；month_nth 只用第一个
    pub days: Vec<u32>,
    /// 每月几号（农历时是农历的几日），0 表示沿用开始日期
    pub monthday: u32,
    /// 每几天一次；weekly 时是每几周（0、1 每周，2 每两周）
    pub every: u32,
    /// 几月（农历时是农历的几月），0 表示沿用开始日期（0.2 加）
    pub month: u32,
    /// 每月第几个周几：1–5，-1 最后一个，0 表示沿用开始日期（0.2 加）
    pub nth: i32,
    /// monthly 选了好几天：1–31，32 是最后一天，从小到大（1.0.15 加，需求-1.x 第 47.4 节）。
    /// 只选一天时空着、用 monthday；选了好几天时 monthday 是第一天（32 写 31），旧版只在那天响。
    /// 不放在 days 里：以前 AI 偶尔给 monthly 也填了周几，存下来的旧数据里有
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub monthdays: Vec<u32>,
}

impl Repeat {
    pub fn is_recurring(&self) -> bool {
        !matches!(self.kind.as_str(), "" | "none")
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Reminder {
    pub id: i64,
    pub uid: String,
    pub title: String,
    pub detail: String,
    pub tag: Option<String>,
    pub urgent: bool,
    pub due_at: String,
    pub repeat: Repeat,
    pub snoozed_until: Option<String>,
    pub done: bool,
    pub state: i64,
    pub snooze_count: i64,
    pub last_done_at: Option<String>,
    pub completed_at: Option<String>,
    /// 只在这几台电脑上提醒（设备 ID），空表示所有电脑
    pub only_on: Vec<String>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    /// 从笔记里的待办设的提醒：哪条笔记、哪一行待办。完成时把那一行勾上
    pub note_uid: Option<String>,
    pub todo: Option<String>,
    /// 一句话说得含糊（"改天""过几天"），时间是先定的；改过时间后变回 false
    pub vague: bool,
    /// 只说了哪天、没说几点：那天出现在「今天」里，不弹窗。时间照旧存那天 09:00（旧版本照旧 9 点弹）
    pub allday: bool,
    /// 点了「开始做」的时间（"YYYY-MM-DD HH:MM:SS"，需求-1.x 第 45.2 节）：有就是正在做；完成、放下时清掉
    pub started_at: Option<String>,
    /// 上次完成时从「开始做」到完成用了几秒（完成的那一行写「用了 25 分钟」）；没点过开始做是 None
    pub used_sec: Option<i64>,
    /// 这条待办自己带的图片（附件的文件名，按加的先后，需求-1.x 第 47.1 节）。从 attachments 查出来给界面看，
    /// 存提醒时不看它：加、删图片走 save_reminder_pic / drop_reminder_pic
    pub pics: Vec<String>,
}

impl Reminder {
    /// 周期提醒用“无限期推迟”表示暂停。due_at 保留原规则的基准，旧版的
    /// COALESCE(snoozed_until,due_at) 和现有同步/导出也能正确保留不响的语义。
    pub fn paused(&self) -> bool {
        self.repeat.is_recurring() && self.snoozed_until.as_deref() == Some(NO_DATE)
    }

    pub fn set_paused(&mut self, pause: bool, now: chrono::NaiveDateTime) -> Result<(), String> {
        if self.done || !self.repeat.is_recurring() || is_undated(&self.due_at) {
            return Err("只能暂停或恢复周期提醒".into());
        }
        if pause == self.paused() { return Ok(()); }
        if pause {
            self.snoozed_until = Some(NO_DATE.into());
            self.started_at = None;
        } else {
            let due = parse_dt(&self.due_at).ok_or("提醒时间格式不对")?;
            let next = if due > now { due } else {
                crate::recur::next_after(&self.repeat, due, now).ok_or("没有找到下一次提醒，请检查重复规则")?
            };
            self.due_at = next.format(FMT).to_string();
            self.snoozed_until = None;
        }
        self.state = ST_WAIT;
        self.snooze_count = 0;
        Ok(())
    }

    pub fn fire_at(&self) -> &str {
        self.snoozed_until.as_deref().unwrap_or(&self.due_at)
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Note {
    pub id: i64,
    pub uid: String,
    pub title: String,
    pub body: String,
    pub tag: Option<String>,
    pub reminder_id: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    /// 置顶的时间；没置顶是 None。置顶的排在最前面，后置顶的在上面
    pub pinned_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Trash {
    pub reminders: Vec<Reminder>,
    pub notes: Vec<Note>,
    /// 删掉的 2FA（需求-1.x 第 46 节）
    pub otps: Vec<crate::otp::OtpTrash>,
}

pub fn open(dir: &Path) -> rusqlite::Result<Connection> {
    std::fs::create_dir_all(dir).ok();
    let old = set_aside_v0(dir)?;
    let conn = Connection::open(dir.join("dingmi.db"))?;
    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         PRAGMA foreign_keys=ON;
         CREATE TABLE IF NOT EXISTS reminders(
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            detail TEXT NOT NULL DEFAULT '',
            tag TEXT,
            urgent INTEGER NOT NULL DEFAULT 0,
            due_at TEXT NOT NULL,
            repeat TEXT NOT NULL DEFAULT '{}',
            snoozed_until TEXT,
            done INTEGER NOT NULL DEFAULT 0,
            state INTEGER NOT NULL DEFAULT 0,
            snooze_count INTEGER NOT NULL DEFAULT 0,
            last_done_at TEXT,
            completed_at TEXT,
            only_on TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            deleted_at TEXT,
            purged INTEGER NOT NULL DEFAULT 0,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1
         );
         CREATE TABLE IF NOT EXISTS notes(
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            body TEXT NOT NULL DEFAULT '',
            tag TEXT,
            reminder_id INTEGER,
            reminder_uid TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            deleted_at TEXT,
            purged INTEGER NOT NULL DEFAULT 0,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1
         );
         CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS attachments(
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            file TEXT NOT NULL,
            mime TEXT NOT NULL,
            size INTEGER NOT NULL,
            sha256 TEXT NOT NULL,
            note_uid TEXT,
            created_at TEXT NOT NULL,
            deleted_at TEXT,
            purged INTEGER NOT NULL DEFAULT 0,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1,
            local_ok INTEGER NOT NULL DEFAULT 1
         );
         CREATE TABLE IF NOT EXISTS inbox(
            id INTEGER PRIMARY KEY,
            uid TEXT NOT NULL UNIQUE,
            phone TEXT NOT NULL DEFAULT '',
            received_at TEXT NOT NULL,
            sent_at TEXT,
            text TEXT NOT NULL DEFAULT '',
            images TEXT NOT NULL DEFAULT '[]',
            status INTEGER NOT NULL DEFAULT 0,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1
         );
         CREATE TABLE IF NOT EXISTS devices(
            uid TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1
         );
         CREATE TABLE IF NOT EXISTS shared(
            uid TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            ver TEXT NOT NULL,
            dirty INTEGER NOT NULL DEFAULT 1
         );",
    )?;
    add_new_columns(&conn)?;
    if let Some(old) = old {
        // 设置（快捷键、AI Key 等）的格式没变，搬过来；搬不成也不影响启动
        if conn.execute("ATTACH DATABASE ?1 AS old", [old.to_string_lossy().to_string()]).is_ok() {
            let _ = conn.execute_batch("INSERT OR IGNORE INTO kv SELECT key, value FROM old.kv");
            let _ = conn.execute_batch("DETACH DATABASE old");
        }
    }
    clock::init(&device_id(&conn)?);
    let seen: Option<String> = conn.query_row(
        "SELECT MAX(v) FROM (SELECT MAX(ver) AS v FROM reminders UNION ALL SELECT MAX(ver) FROM notes)",
        [],
        |r| r.get(0),
    )?;
    if let Some(v) = seen {
        clock::observe(&v);
    }
    Ok(conn)
}

/// 后来加的列：已经装过的库补上。从旧版导出包恢复时，包里的库也用它补齐
pub fn add_new_columns(conn: &Connection) -> rusqlite::Result<()> {
    // v0.2 开发中加的列
    add_column(conn, "reminders", "note_uid", "TEXT")?;
    add_column(conn, "reminders", "todo", "TEXT")?;
    // 文件附件的原文件名（图片没有）
    add_column(conn, "attachments", "name", "TEXT NOT NULL DEFAULT ''")?;
    // 笔记置顶（v0.3.5）
    add_column(conn, "notes", "pinned_at", "TEXT")?;
    // 说得含糊、时间是先定的提醒（0.2）
    add_column(conn, "reminders", "vague", "INTEGER NOT NULL DEFAULT 0")?;
    // 叮咪同步的套餐不传、原文件只在哪台设备上（1.0，需求-1.0 第 32.1 节第 5 条）
    add_column(conn, "attachments", "only_on", "TEXT")?;
    // 只说了哪天、没说几点的提醒，不弹窗（需求-1.x 第 40 节）
    add_column(conn, "reminders", "allday", "INTEGER NOT NULL DEFAULT 0")?;
    // 开始做、用了多久（需求-1.x 第 45.2 节）
    add_column(conn, "reminders", "started_at", "TEXT")?;
    add_column(conn, "reminders", "used_sec", "INTEGER")?;
    // 待办自己带的图片：挂在哪条待办上（需求-1.x 第 47.1 节，1.0.15）。和 note_uid 只会有一个
    add_column(conn, "attachments", "reminder_uid", "TEXT")?;
    // 列表每条待办都要找自己的图片，旧库先补列再建索引。
    conn.execute_batch("CREATE INDEX IF NOT EXISTS attachments_reminder ON attachments(reminder_uid) WHERE purged=0")?;
    // 2FA（需求-1.x 第 46 节）。放在这里建：旧的导出包里没有这张表，恢复时也要有
    crate::otp::create_table(conn)?;
    Ok(())
}

fn add_column(c: &Connection, table: &str, col: &str, ty: &str) -> rusqlite::Result<()> {
    let has: i64 = c.query_row(
        &format!("SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name=?1"),
        [col],
        |r| r.get(0),
    )?;
    if has == 0 {
        c.execute_batch(&format!("ALTER TABLE {table} ADD COLUMN {col} {ty}"))?;
    }
    Ok(())
}

/// v0.1 的数据库没有 uid 等同步用的列，也没人正式用过，不做升级：
/// 把它改名成 dingmi-v0.1-<时间>.db 留在原地（想找回内容还能找），返回改名后的路径，由调用方新建一个。
fn set_aside_v0(dir: &Path) -> rusqlite::Result<Option<PathBuf>> {
    let path = dir.join("dingmi.db");
    if !path.exists() {
        return Ok(None);
    }
    let is_v0 = {
        let c = Connection::open(&path)?;
        let count = |sql: &str| c.query_row(sql, [], |r| r.get::<_, i64>(0));
        count("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='reminders'")? > 0
            && count("SELECT COUNT(*) FROM pragma_table_info('reminders') WHERE name='uid'")? == 0
    };
    if !is_v0 {
        return Ok(None);
    }
    // 上面的连接已经关掉，WAL 里的内容会合并回主文件；万一还有残留，-wal / -shm 一起改名
    let stem = format!("dingmi-v0.1-{}", Local::now().format("%Y%m%d-%H%M%S"));
    for suffix in ["", "-wal", "-shm"] {
        let from = dir.join(format!("dingmi.db{suffix}"));
        if from.exists() {
            std::fs::rename(&from, dir.join(format!("{stem}.db{suffix}")))
                .map_err(|_| rusqlite::Error::InvalidPath(from.clone()))?;
        }
    }
    Ok(Some(dir.join(format!("{stem}.db"))))
}

/// 这台电脑的设备 ID，第一次打开时生成
pub fn device_id(c: &Connection) -> rusqlite::Result<String> {
    if let Some(d) = kv_get(c, "device_id") {
        return Ok(d);
    }
    let d = Uuid::new_v4().simple().to_string()[..12].to_string();
    kv_set(c, "device_id", &d)?;
    Ok(d)
}

const R_COLS: &str = "id,title,detail,tag,urgent,due_at,repeat,snoozed_until,done,state,snooze_count,last_done_at,completed_at,created_at,uid,only_on,updated_at,deleted_at,note_uid,todo,vague,allday,started_at,used_sec,
    (SELECT group_concat(a.file, '|' ORDER BY a.created_at, a.id) FROM attachments a WHERE a.reminder_uid=reminders.uid AND a.purged=0 AND a.mime LIKE 'image/%')";

fn row_reminder(r: &Row) -> rusqlite::Result<Reminder> {
    let repeat: String = r.get(6)?;
    let only_on: String = r.get(15)?;
    Ok(Reminder {
        id: r.get(0)?,
        title: r.get(1)?,
        detail: r.get(2)?,
        tag: r.get(3)?,
        urgent: r.get::<_, i64>(4)? != 0,
        due_at: r.get(5)?,
        repeat: serde_json::from_str(&repeat).unwrap_or_default(),
        snoozed_until: r.get(7)?,
        done: r.get::<_, i64>(8)? != 0,
        state: r.get(9)?,
        snooze_count: r.get(10)?,
        last_done_at: r.get(11)?,
        completed_at: r.get(12)?,
        created_at: r.get(13)?,
        uid: r.get(14)?,
        only_on: serde_json::from_str(&only_on).unwrap_or_default(),
        updated_at: r.get(16)?,
        deleted_at: r.get(17)?,
        note_uid: r.get(18)?,
        todo: r.get(19)?,
        vague: r.get::<_, i64>(20)? != 0,
        allday: r.get::<_, i64>(21)? != 0,
        started_at: r.get(22)?,
        used_sec: r.get(23)?,
        pics: r.get::<_, Option<String>>(24)?.map(|s| s.split('|').map(str::to_string).collect()).unwrap_or_default(),
    })
}

fn query_reminders(c: &Connection, sql_tail: &str, p: impl rusqlite::Params) -> rusqlite::Result<Vec<Reminder>> {
    let mut st = c.prepare(&format!("SELECT {R_COLS} FROM reminders {sql_tail}"))?;
    let rows = st.query_map(p, row_reminder)?;
    rows.collect()
}

pub fn list_reminders(c: &Connection) -> rusqlite::Result<Vec<Reminder>> {
    query_reminders(c, "WHERE deleted_at IS NULL ORDER BY COALESCE(snoozed_until, due_at)", [])
}

/// 批量操作的预览和复核都按实际分类取，显示内容和版本来自同一行。
pub(crate) fn versioned_cycles(c: &Connection, tag: &str) -> rusqlite::Result<Vec<(Reminder, String)>> {
    let mut st = c.prepare(&format!(
        "SELECT {R_COLS},ver FROM reminders WHERE tag=?1 AND deleted_at IS NULL AND purged=0 AND done=0
         ORDER BY COALESCE(snoozed_until, due_at),id"
    ))?;
    let rows = st.query_map([tag], |row| Ok((row_reminder(row)?, row.get("ver")?)))?;
    let mut cycles = Vec::new();
    for row in rows {
        let (r, ver) = row?;
        if r.repeat.is_recurring() && !is_undated(&r.due_at) {
            cycles.push((r, ver));
        }
    }
    Ok(cycles)
}

pub fn get_reminder(c: &Connection, id: i64) -> rusqlite::Result<Option<Reminder>> {
    c.query_row(
        &format!("SELECT {R_COLS} FROM reminders WHERE id=?1 AND deleted_at IS NULL"),
        [id],
        row_reminder,
    )
    .optional()
}

pub fn queue(c: &Connection) -> rusqlite::Result<Vec<Reminder>> {
    query_reminders(
        c,
        "WHERE state=?1 AND done=0 AND deleted_at IS NULL ORDER BY COALESCE(snoozed_until, due_at)",
        [ST_SHOW],
    )
}

pub fn held(c: &Connection) -> rusqlite::Result<Vec<Reminder>> {
    query_reminders(
        c,
        "WHERE state=?1 AND done=0 AND deleted_at IS NULL ORDER BY COALESCE(snoozed_until, due_at)",
        [ST_HELD],
    )
}

/// 到点但还没处理的提醒：(id, urgent)。指定了设备的，只在那几台电脑上算到点。只有日期的不弹（待办的时间永远不会到）
pub fn due_now(c: &Connection, now: &str, device: &str) -> rusqlite::Result<Vec<(i64, bool)>> {
    let mut st = c.prepare(
        "SELECT id, urgent FROM reminders
         WHERE done=0 AND state=0 AND deleted_at IS NULL AND allday=0 AND COALESCE(snoozed_until, due_at) <= ?1
           AND (only_on='[]' OR EXISTS(SELECT 1 FROM json_each(only_on) WHERE value=?2))",
    )?;
    let rows = st.query_map(params![now, device], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? != 0)))?;
    rows.collect()
}

pub fn set_state(c: &Connection, id: i64, state: i64) -> rusqlite::Result<()> {
    c.execute("UPDATE reminders SET state=?2 WHERE id=?1", params![id, state])?;
    Ok(())
}

/// 这条提醒最后是在哪台电脑上改的（看版本号里的设备 ID）：别的电脑改的回那台的名字，不知道名字时是空字符串；
/// 这台电脑改的、或者找不到这条时回 None
pub fn reminder_changed_on(c: &Connection, id: i64, me: &str) -> rusqlite::Result<Option<String>> {
    let ver: Option<String> = c.query_row("SELECT ver FROM reminders WHERE id=?1", [id], |r| r.get(0)).optional()?;
    let Some(dev) = ver.as_deref().and_then(|v| v.splitn(3, '-').nth(2)).filter(|d| !d.is_empty() && *d != me) else {
        return Ok(None);
    };
    let name: Option<String> = c.query_row("SELECT name FROM devices WHERE uid=?1", [dev], |r| r.get(0)).optional()?;
    Ok(Some(name.unwrap_or_default()))
}

pub fn release_held(c: &Connection) -> rusqlite::Result<usize> {
    c.execute(
        "UPDATE reminders SET state=?1 WHERE state=?2",
        params![ST_SHOW, ST_HELD],
    )
}

pub fn upsert_reminder(c: &Connection, r: &Reminder) -> rusqlite::Result<i64> {
    let repeat = serde_json::to_string(&r.repeat).unwrap_or_else(|_| "{}".into());
    let only_on = serde_json::to_string(&r.only_on).unwrap_or_else(|_| "[]".into());
    let now = now_sec();
    if r.id > 0 {
        c.execute(
            "UPDATE reminders SET title=?2, detail=?3, tag=?4, urgent=?5, due_at=?6, repeat=?7,
                snoozed_until=?8, done=?9, state=?10, snooze_count=?11, last_done_at=?12, completed_at=?13,
                only_on=?14, updated_at=?15, ver=?16, note_uid=?17, todo=?18, vague=?19, allday=?20,
                started_at=?21, used_sec=?22, dirty=1
             WHERE id=?1",
            params![
                r.id,
                r.title,
                r.detail,
                r.tag,
                r.urgent as i64,
                r.due_at,
                repeat,
                r.snoozed_until,
                r.done as i64,
                r.state,
                r.snooze_count,
                r.last_done_at,
                r.completed_at,
                only_on,
                now,
                clock::next(),
                r.note_uid,
                r.todo,
                r.vague as i64,
                r.allday as i64,
                r.started_at,
                r.used_sec
            ],
        )?;
        Ok(r.id)
    } else {
        let uid = if r.uid.is_empty() { new_uid() } else { r.uid.clone() };
        c.execute(
            "INSERT INTO reminders(title,detail,tag,urgent,due_at,repeat,snoozed_until,done,state,snooze_count,last_done_at,completed_at,
                only_on,created_at,updated_at,uid,ver,note_uid,todo,vague,allday,started_at,used_sec,dirty)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?14,?15,?16,?17,?18,?19,?20,?21,?22,1)",
            params![
                r.title,
                r.detail,
                r.tag,
                r.urgent as i64,
                r.due_at,
                repeat,
                r.snoozed_until,
                r.done as i64,
                r.state,
                r.snooze_count,
                r.last_done_at,
                r.completed_at,
                only_on,
                now,
                uid,
                clock::next(),
                r.note_uid,
                r.todo,
                r.vague as i64,
                r.allday as i64,
                r.started_at,
                r.used_sec
            ],
        )?;
        Ok(c.last_insert_rowid())
    }
}

/// 移到回收站。关联的笔记不动：提醒恢复后关联还在。
pub fn delete_reminder(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE reminders SET deleted_at=?2, state=?3, ver=?4, dirty=1 WHERE id=?1 AND deleted_at IS NULL",
        params![id, now_sec(), ST_WAIT, clock::next()],
    )?;
    Ok(())
}

pub fn restore_reminder(c: &Connection, id: i64) -> rusqlite::Result<()> {
    let r = c
        .query_row(
            &format!("SELECT {R_COLS} FROM reminders WHERE id=?1 AND deleted_at IS NOT NULL AND purged=0"),
            [id],
            row_reminder,
        )
        .optional()?;
    let Some(r) = r else { return Ok(()) };
    // 已经过点的一次性提醒恢复后不立刻弹出，跟"取消完成"一样；周期提醒照常补弹
    let past = r.fire_at() <= now_min().as_str();
    let state = if !r.done && past && !r.repeat.is_recurring() { ST_SEEN } else { ST_WAIT };
    c.execute(
        "UPDATE reminders SET deleted_at=NULL, state=?2, ver=?3, dirty=1 WHERE id=?1",
        params![id, state, clock::next()],
    )?;
    Ok(())
}

/// 彻底删除：清空内容，只留删除标记；关联它的笔记解除关联
pub fn purge_reminder(c: &Connection, id: i64) -> rusqlite::Result<()> {
    let ver = clock::next();
    let n = c.execute(
        "UPDATE reminders SET purged=1, title='', detail='', tag=NULL, repeat='{}', snoozed_until=NULL, ver=?2, dirty=1
         WHERE id=?1 AND deleted_at IS NOT NULL AND purged=0",
        params![id, ver],
    )?;
    if n > 0 {
        c.execute(
            "UPDATE notes SET reminder_id=NULL, reminder_uid=NULL, ver=?2, dirty=1 WHERE reminder_id=?1",
            params![id, ver],
        )?;
        // 待办自己带的图片一起删；文件由每天的清理删掉
        c.execute(
            "UPDATE attachments SET purged=1, deleted_at=?2, ver=?3, dirty=1
             WHERE purged=0 AND reminder_uid=(SELECT uid FROM reminders WHERE id=?1)",
            params![id, now_sec(), clock::next()],
        )?;
    }
    Ok(())
}

/// 只能和删除待办分类一起提交。回收站里的待办恢复后也不应带有已删除的分类。
pub fn clear_reminder_tag(c: &rusqlite::Transaction<'_>, tag: &str) -> rusqlite::Result<usize> {
    c.execute(
        "UPDATE reminders SET tag=NULL, ver=?2, dirty=1 WHERE tag=?1 AND purged=0",
        params![tag, clock::next()],
    )
}

/// 换一篇笔记的分类（升级时把提醒的图片笔记搬进「提醒附图」、把笔记拖进文件夹用）：和置顶一样不算改过内容，修改时间不变
pub fn set_note_tag(c: &Connection, id: i64, tag: Option<&str>) -> rusqlite::Result<()> {
    c.execute("UPDATE notes SET tag=?2, ver=?3, dirty=1 WHERE id=?1", params![id, tag, clock::next()])?;
    Ok(())
}

/// 笔记文件夹删掉了：里面的笔记（包括回收站里的）放到上一层（None 是没分类），返回改了几条
pub fn move_note_tag(c: &Connection, from: &str, to: Option<&str>) -> rusqlite::Result<usize> {
    c.execute(
        "UPDATE notes SET tag=?2, ver=?3, dirty=1 WHERE tag=?1 AND purged=0",
        params![from, to, clock::next()],
    )
}

const N_COLS: &str = "id,title,body,tag,reminder_id,created_at,updated_at,uid,deleted_at,pinned_at";

fn row_note(r: &Row) -> rusqlite::Result<Note> {
    Ok(Note {
        id: r.get(0)?,
        title: r.get(1)?,
        body: r.get(2)?,
        tag: r.get(3)?,
        reminder_id: r.get(4)?,
        created_at: r.get(5)?,
        updated_at: r.get(6)?,
        uid: r.get(7)?,
        deleted_at: r.get(8)?,
        pinned_at: r.get(9)?,
    })
}

pub fn list_notes(c: &Connection) -> rusqlite::Result<Vec<Note>> {
    let mut st = c.prepare(&format!(
        "SELECT {N_COLS} FROM notes WHERE deleted_at IS NULL ORDER BY pinned_at IS NULL, pinned_at DESC, updated_at DESC, id DESC"
    ))?;
    let rows = st.query_map([], row_note)?;
    rows.collect()
}

pub fn get_note(c: &Connection, id: i64) -> rusqlite::Result<Option<Note>> {
    c.query_row(
        &format!("SELECT {N_COLS} FROM notes WHERE id=?1 AND deleted_at IS NULL"),
        [id],
        row_note,
    )
    .optional()
}

pub fn upsert_note(c: &Connection, n: &Note) -> rusqlite::Result<i64> {
    let now = now_sec();
    if n.id > 0 {
        c.execute(
            "UPDATE notes SET title=?2, body=?3, tag=?4, reminder_id=?5,
                reminder_uid=(SELECT uid FROM reminders WHERE id=?5), updated_at=?6, ver=?7, dirty=1
             WHERE id=?1",
            params![n.id, n.title, n.body, n.tag, n.reminder_id, now, clock::next()],
        )?;
        Ok(n.id)
    } else {
        let uid = if n.uid.is_empty() { new_uid() } else { n.uid.clone() };
        c.execute(
            "INSERT INTO notes(title,body,tag,reminder_id,reminder_uid,created_at,updated_at,uid,ver,dirty)
             VALUES(?1,?2,?3,?4,(SELECT uid FROM reminders WHERE id=?4),?5,?5,?6,?7,1)",
            params![n.title, n.body, n.tag, n.reminder_id, now, uid, clock::next()],
        )?;
        Ok(c.last_insert_rowid())
    }
}

/// 置顶 / 取消置顶：不算改了内容，修改时间不变，只记一笔等着同步
pub fn pin_note(c: &Connection, id: i64, on: bool) -> rusqlite::Result<()> {
    let at = on.then(now_sec);
    c.execute(
        "UPDATE notes SET pinned_at=?2, ver=?3, dirty=1 WHERE id=?1 AND deleted_at IS NULL",
        params![id, at, clock::next()],
    )?;
    Ok(())
}

/// 笔记关联一条提醒（笔记「⋯ → 设提醒 / 加待办」，需求-1.x 第 42.2 节）：和置顶一样不算改过笔记，
/// 正在改这篇笔记的编辑器不会当成「别处改过了」
pub fn link_note_reminder(c: &Connection, id: i64, reminder_id: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE notes SET reminder_id=?2, reminder_uid=(SELECT uid FROM reminders WHERE id=?2), ver=?3, dirty=1
         WHERE id=?1 AND deleted_at IS NULL AND EXISTS(SELECT 1 FROM reminders WHERE id=?2)",
        params![id, reminder_id, clock::next()],
    )?;
    Ok(())
}

pub fn delete_note(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE notes SET deleted_at=?2, ver=?3, dirty=1 WHERE id=?1 AND deleted_at IS NULL",
        params![id, now_sec(), clock::next()],
    )?;
    Ok(())
}

pub fn restore_note(c: &Connection, id: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE notes SET deleted_at=NULL, ver=?2, dirty=1 WHERE id=?1 AND deleted_at IS NOT NULL AND purged=0",
        params![id, clock::next()],
    )?;
    Ok(())
}

pub fn purge_note(c: &Connection, id: i64) -> rusqlite::Result<()> {
    // 笔记里的图片一起删；文件由每天的清理删掉
    c.execute(
        "UPDATE attachments SET purged=1, deleted_at=?2, ver=?3, dirty=1
         WHERE purged=0 AND note_uid=(SELECT uid FROM notes WHERE id=?1 AND deleted_at IS NOT NULL AND purged=0)",
        params![id, now_sec(), clock::next()],
    )?;
    c.execute(
        "UPDATE notes SET purged=1, title='', body='', tag=NULL, reminder_id=NULL, reminder_uid=NULL, ver=?2, dirty=1
         WHERE id=?1 AND deleted_at IS NOT NULL AND purged=0",
        params![id, clock::next()],
    )?;
    Ok(())
}

// ---------- 回收站 ----------

pub fn list_trash(c: &Connection) -> rusqlite::Result<Trash> {
    let reminders = query_reminders(
        c,
        "WHERE deleted_at IS NOT NULL AND purged=0 ORDER BY deleted_at DESC",
        [],
    )?;
    let mut st = c.prepare(&format!(
        "SELECT {N_COLS} FROM notes WHERE deleted_at IS NOT NULL AND purged=0 ORDER BY deleted_at DESC"
    ))?;
    let notes = st.query_map([], row_note)?.collect::<rusqlite::Result<_>>()?;
    Ok(Trash { reminders, notes, otps: crate::otp::trash_list(c)? })
}

/// 彻底删除回收站里在 `before` 之前删掉的东西；`before` 为 None 时清空整个回收站。返回删了几条。
pub fn purge_trash(c: &Connection, before: Option<&str>) -> rusqlite::Result<usize> {
    let before = before.unwrap_or("9999");
    let ids = |table: &str| -> rusqlite::Result<Vec<i64>> {
        let mut st = c.prepare(&format!(
            "SELECT id FROM {table} WHERE deleted_at IS NOT NULL AND purged=0 AND deleted_at < ?1"
        ))?;
        let rows = st.query_map([before], |r| r.get(0))?;
        rows.collect()
    };
    let (rs, ns, os) = (ids("reminders")?, ids("notes")?, ids("otps")?);
    let tx = c.unchecked_transaction()?;
    for id in &rs {
        purge_reminder(&tx, *id)?;
    }
    for id in &ns {
        purge_note(&tx, *id)?;
    }
    for id in &os {
        crate::otp::purge(&tx, *id)?;
    }
    tx.commit()?;
    Ok(rs.len() + ns.len() + os.len())
}

// ---------- 图片（附件） ----------

/// 重复的提醒完成一次：备注里的子项（`- [x] …`）都变回没勾，下一次重新做（需求-1.x 第 42.1 节）
pub fn reset_subs(detail: &str) -> String {
    detail
        .split('\n')
        .map(|line| {
            let t = line.trim_start();
            let pad = &line[..line.len() - t.len()];
            match t.get(..5) {
                Some("- [x]" | "- [X]" | "* [x]" | "* [X]") => format!("{pad}{} {}", &t[..3], &t[4..]),
                _ => line.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// 自己选的提示音放在数据目录的 sounds/ 下（需求-1.x 第 42.5 节），只在这台电脑上
pub fn sound_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("sounds")
}

/// 附件文件放在数据目录的 attachments/ 下，文件名是 <uid>.<扩展名>
pub fn attachment_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("attachments")
}

/// 图片和文件附件单个最大多大（和手机网页、服务器的限制一致）
pub const MAX_ATTACHMENT: usize = 50 * 1024 * 1024;

/// 附件的编号会拼进文件名：本机生成的是 UUID（36 位带 -），手机发来的是「服务器上那一条的编号（32 位十六进制）-序号」。
/// 只认字母数字和 -，不长于 64
pub fn valid_att_uid(uid: &str) -> bool {
    (1..=64).contains(&uid.len()) && uid.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// 附件存在本机的文件名 `<编号>.<扩展名>` 会拼进路径（别的电脑、网盘文件夹、导出包传来的也是）：
/// 只认字母数字 . - _，开头是字母数字，要有扩展名，不能有 ..，也不能是 Windows 的设备名（CON、NUL、COM1……）
pub fn valid_att_file(f: &str) -> bool {
    let Some((stem, _)) = f.split_once('.') else { return false };
    let device = |s: &str| {
        let s = s.to_ascii_uppercase();
        matches!(s.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
            || ((s.starts_with("COM") || s.starts_with("LPT")) && s.len() == 4 && s.as_bytes()[3].is_ascii_digit())
    };
    f.len() <= 120
        && f.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !f.ends_with('.')
        && !f.contains("..")
        && f.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        && !device(stem)
}

/// 附件文件在本机的完整路径：文件名不合规矩、拼出来不是正好在附件文件夹里面的，回 None
pub fn att_path(att_dir: &Path, file: &str) -> Option<PathBuf> {
    if !valid_att_file(file) {
        return None;
    }
    let p = att_dir.join(file);
    (p.parent() == Some(att_dir) && p.file_name().and_then(|n| n.to_str()) == Some(file)).then_some(p)
}

/// 从别处来的文件（手机发来的、别的电脑同步来的、导出包里的）写好后标上「来自网络」（Zone.Identifier 备用数据流，ZoneId=3），
/// 双击打开时 Windows 的 SmartScreen、Office 的受保护视图会把它当下载的文件看。不是 NTFS（U 盘、网盘的特殊文件夹）标不上就算了
pub fn mark_from_web(path: &Path) {
    if cfg!(windows) {
        let mut ads = path.as_os_str().to_owned();
        ads.push(":Zone.Identifier");
        let _ = std::fs::write(PathBuf::from(ads), "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
}

/// 这个文件标着「来自网络」吗（复制一份用原文件名打开时，副本也要标上）
pub fn from_web(path: &Path) -> bool {
    let mut ads = path.as_os_str().to_owned();
    ads.push(":Zone.Identifier");
    cfg!(windows) && std::fs::metadata(PathBuf::from(ads)).is_ok()
}

/// 存在本机的文件名用的扩展名：图片按类型，别的文件沿用原文件名的扩展名（只留字母数字）
pub(crate) fn ext_for(mime: &str, name: &str) -> String {
    let known = match mime {
        "image/png" => "png",
        "image/jpeg" | "image/jpg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/heic" => "heic",
        "image/bmp" => "bmp",
        _ => "",
    };
    if !known.is_empty() {
        return known.into();
    }
    let ext: String = name
        .rsplit_once('.')
        .map(|(_, e)| e.chars().filter(|c| c.is_ascii_alphanumeric()).take(10).collect::<String>())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ext.is_empty() { "bin".into() } else { ext }
}

/// 存一个附件（图片或文件），返回存在本机的文件名 `<编号>.<扩展名>`。
/// 文件在笔记里写成 `[原文件名](att:<文件名>)`，图片写成 `![](att:<文件名>)`。
/// `uid` 一般不填；手机发来的用固定的编号，几台电脑同时取到也只会是同一个
pub fn save_file(
    c: &Connection,
    data_dir: &Path,
    mime: &str,
    name: &str,
    bytes: &[u8],
    note_uid: Option<&str>,
    uid: Option<&str>,
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    if bytes.len() > MAX_ATTACHMENT {
        return Err("文件不能超过 50 MB".into());
    }
    let name = clean_file_name(name);
    let uid = match uid {
        Some(u) if valid_att_uid(u) => u.to_string(),
        Some(_) => return Err("附件的编号不对，没有存".into()),
        None => new_uid(),
    };
    let file = format!("{uid}.{}", ext_for(mime, &name));
    crate::portable::check()?;
    let dir = attachment_dir(data_dir);
    let path = att_path(&dir, &file).ok_or("附件的文件名不对，没有存")?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, bytes).map_err(crate::portable::io_error)?;
    let sha: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    c.execute(
        "INSERT OR IGNORE INTO attachments(uid, file, mime, size, sha256, note_uid, created_at, ver, name)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![uid, file, mime, bytes.len() as i64, sha, note_uid, now_sec(), clock::next(), name],
    )
    .map_err(|e| e.to_string())?;
    Ok(file)
}

/// 原文件名只留最后一段，去掉 Windows 文件名里不能用的字符和 Markdown 会误会的方括号
pub fn clean_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let s: String = base
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*[]".contains(c) { '_' } else { c })
        .collect();
    let s = s.trim().trim_end_matches('.').to_string();
    s.chars().take(120).collect()
}

/// 一个附件的情况，给界面显示文件卡片、决定点开时要不要先下载
#[derive(Serialize, Clone, Debug)]
pub struct AttachmentInfo {
    pub uid: String,
    pub file: String,
    pub name: String,
    pub mime: String,
    pub size: i64,
    /// 原文件在不在本机
    pub local: bool,
    /// 叮咪同步的套餐不传它（太大）：原文件只在这台设备上（设备编号）；是这台电脑自己的话界面说「只在这台电脑上」
    pub only_on: Option<String>,
}

pub fn list_attachments(c: &Connection) -> rusqlite::Result<Vec<AttachmentInfo>> {
    let mut st = c.prepare("SELECT uid, file, name, mime, size, local_ok, only_on FROM attachments WHERE purged=0")?;
    let rows = st.query_map([], |r| {
        Ok(AttachmentInfo {
            uid: r.get(0)?,
            file: r.get(1)?,
            name: r.get(2)?,
            mime: r.get(3)?,
            size: r.get(4)?,
            local: r.get::<_, i64>(5)? != 0,
            only_on: r.get(6)?,
        })
    })?;
    rows.collect()
}

pub fn get_attachment(c: &Connection, file: &str) -> rusqlite::Result<Option<AttachmentInfo>> {
    Ok(list_attachments(c)?.into_iter().find(|a| a.file == file))
}

/// 把这些图片归到一条笔记下（彻底删除笔记时会一起删掉）
pub fn attach_to_note(c: &Connection, files: &[String], note_uid: &str) -> rusqlite::Result<()> {
    for f in files {
        c.execute(
            "UPDATE attachments SET note_uid=?2, reminder_uid=NULL, ver=?3, dirty=1 WHERE file=?1",
            params![f, note_uid, clock::next()],
        )?;
    }
    Ok(())
}

/// 给待办加一张图片（需求-1.x 第 47.1 节）：图片挂在待办上，不再另建笔记。这条待办已经有一样的（内容的 SHA-256 相同），
/// 不重复存，回已经有的那个文件名
pub fn save_reminder_pic(c: &Connection, data_dir: &Path, mime: &str, name: &str, bytes: &[u8], reminder_uid: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    if reminder_uid.is_empty() {
        return Err("还没存好这条待办，先存一下再加图片".into());
    }
    let sha: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
    let same: Option<String> = c
        .query_row(
            "SELECT file FROM attachments WHERE reminder_uid=?1 AND sha256=?2 AND purged=0",
            params![reminder_uid, sha],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(f) = same {
        return Ok(f);
    }
    let file = save_file(c, data_dir, mime, name, bytes, None, None)?;
    c.execute("UPDATE attachments SET reminder_uid=?2 WHERE file=?1", params![file, reminder_uid]).map_err(|e| e.to_string())?;
    Ok(file)
}

/// 先存好的图片（快捷框粘的、手机发来的）挂到一条待办上
pub fn attach_to_reminder(c: &Connection, files: &[String], reminder_uid: &str) -> rusqlite::Result<()> {
    for f in files {
        c.execute(
            "UPDATE attachments SET reminder_uid=?2, note_uid=NULL, ver=?3, dirty=1 WHERE file=?1 AND purged=0",
            params![f, reminder_uid, clock::next()],
        )?;
    }
    Ok(())
}

/// 待办上去掉一张图片：直接彻底删除（待办自己能删、恢复，单张图片不进回收站）
pub fn drop_reminder_pic(c: &Connection, file: &str) -> rusqlite::Result<usize> {
    c.execute(
        "UPDATE attachments SET purged=1, deleted_at=?2, ver=?3, dirty=1 WHERE file=?1 AND reminder_uid IS NOT NULL AND purged=0",
        params![file, now_sec(), clock::next()],
    )
}

/// 正文里的附件（`](att:文件名)`），照出现的先后，不重复
pub fn body_attachments(body: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = body;
    while let Some(i) = rest.find("](att:") {
        let after = &rest[i + 6..];
        let len = after.find(|ch: char| !(ch.is_ascii_alphanumeric() || ch == '.' || ch == '-' || ch == '_')).unwrap_or(after.len());
        let f = &after[..len];
        if len > 0 && after[len..].starts_with(')') && !out.iter().any(|x| x == f) {
            out.push(f.to_string());
        }
        rest = &after[len..];
    }
    out
}

/// 正文去掉图片那几行里的图片（`![…](att:…)`），剩下的文字；空出来的行也去掉
pub fn strip_images(body: &str) -> String {
    let mut out = String::with_capacity(body.len());
    let mut rest = body;
    while let Some(i) = rest.find("![") {
        let tail = &rest[i + 2..];
        let pic = tail.find("](att:").filter(|&c| !tail[..c].contains(']')).and_then(|c| {
            let after = &tail[c + 6..];
            after.find(')').filter(|&e| after[..e].chars().all(|ch| ch.is_ascii_alphanumeric() || "._-".contains(ch))).map(|e| i + 2 + c + 6 + e + 1)
        });
        match pic {
            Some(end) => {
                out.push_str(&rest[..i]);
                rest = &rest[end..];
            }
            None => {
                out.push_str(&rest[..i + 2]);
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    let lines: Vec<&str> = out.lines().map(str::trim_end).collect();
    let mut kept: Vec<&str> = Vec::new();
    for l in lines {
        // 连着的空行留一个
        if l.trim().is_empty() && kept.last().is_none_or(|p| p.trim().is_empty()) {
            continue;
        }
        kept.push(l);
    }
    kept.join("\n").trim().to_string()
}

/// 提醒转成笔记（需求-1.x 第 42.2、47.1 节）：新建一篇笔记（标题、正文、分类由界面给），待办上的图片搬进笔记、
/// 接在正文最后，待办进回收站。回新笔记
#[cfg(test)]
pub fn reminder_to_note(c: &Connection, id: i64, title: &str, body: &str, tag: Option<&str>, drop_pics: &[String]) -> rusqlite::Result<Option<Note>> {
    let tx = c.unchecked_transaction()?;
    let n = convert_reminder(&tx, id, title, body, tag, drop_pics)?;
    tx.commit()?;
    Ok(n)
}

pub(crate) fn convert_reminder(tx: &Connection, id: i64, title: &str, body: &str, tag: Option<&str>, drop_pics: &[String]) -> rusqlite::Result<Option<Note>> {
    let Some(mut r) = get_reminder(tx, id)? else { return Ok(None) };
    // 只删这条待办上勾掉的图。建笔记失败会一起回滚。
    for f in r.pics.iter().filter(|f| drop_pics.contains(f)) {
        drop_reminder_pic(tx, f)?;
    }
    r.pics.retain(|f| !drop_pics.contains(f));
    let pics: String = r.pics.iter().map(|f| format!("![](att:{f})")).collect::<Vec<_>>().join("\n");
    let body = [body.trim_end(), pics.as_str()].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join("\n\n");
    let nid = upsert_note(tx, &Note { title: title.into(), body, tag: tag.map(Into::into), ..Default::default() })?;
    let note = get_note(tx, nid)?.expect("刚存的笔记");
    tx.execute(
        "UPDATE attachments SET note_uid=?2, reminder_uid=NULL, ver=?3, dirty=1 WHERE reminder_uid=?1 AND purged=0",
        params![r.uid, note.uid, clock::next()],
    )?;
    delete_reminder(tx, id)?;
    Ok(Some(note))
}

/// 笔记转成待办（需求-1.x 第 47.1 节第 4 条）：标题是待办的标题，正文去掉图片后是补充说明，没定时间；笔记里的附件
/// （图片、文件）搬到待办上，笔记进回收站（正文不动，撤销时原样回来）。分类由界面给（同名的笔记分类、待办分类对上）。回新待办
pub fn note_to_reminder(c: &Connection, expected: &Note, tag: Option<&str>) -> rusqlite::Result<Option<Reminder>> {
    let tx = c.unchecked_transaction()?;
    let id = expected.id;
    let Some(n) = get_note(&tx, id)? else { return Ok(None) };
    // 界面保存完到这里之间，其他窗口或同步也可能改过。不能把没看过的那一版搬走。
    if n.uid != expected.uid || n.title != expected.title || n.body != expected.body || n.tag != expected.tag || n.reminder_id != expected.reminder_id {
        return Ok(None);
    }
    let title = if n.title.trim().is_empty() { n.body.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("").chars().take(40).collect() } else { n.title.trim().to_string() };
    let r = Reminder { title, detail: strip_images(&n.body), tag: tag.map(Into::into), due_at: NO_DATE.into(), ..Default::default() };
    let rid = upsert_reminder(&tx, &r)?;
    let uid: String = tx.query_row("SELECT uid FROM reminders WHERE id=?1", [rid], |x| x.get(0))?;
    let ver = clock::next();
    tx.execute(
        "UPDATE attachments SET reminder_uid=?2, note_uid=NULL, ver=?3, dirty=1 WHERE note_uid=?1 AND purged=0",
        params![n.uid, uid, ver],
    )?;
    // 正文里引用了、却挂在别处（快速记笔记先存的、没归到这篇的）的图片也带上
    for f in body_attachments(&n.body) {
        tx.execute(
            "UPDATE attachments SET reminder_uid=?2, ver=?3, dirty=1 WHERE file=?1 AND note_uid IS NULL AND reminder_uid IS NULL AND purged=0",
            params![f, uid, ver],
        )?;
    }
    delete_note(&tx, id)?;
    tx.commit()?;
    get_reminder(c, rid)
}

/// 撤销上面两种转换：`to_note` 是「提醒转成笔记」撤销（图片搬回待办、笔记彻底删掉、待办从回收站回来），
/// 否则是「笔记转成待办」撤销（附件搬回笔记、待办彻底删掉、笔记从回收站回来）
pub fn undo_convert(c: &Connection, to_note: bool, reminder_id: i64, note_id: i64) -> rusqlite::Result<()> {
    let tx = c.unchecked_transaction()?;
    let r_uid: Option<String> = tx.query_row("SELECT uid FROM reminders WHERE id=?1 AND purged=0", [reminder_id], |x| x.get(0)).optional()?;
    let n_uid: Option<String> = tx.query_row("SELECT uid FROM notes WHERE id=?1 AND purged=0", [note_id], |x| x.get(0)).optional()?;
    let (Some(r_uid), Some(n_uid)) = (r_uid, n_uid) else { return Ok(()) };
    let ver = clock::next();
    if to_note {
        tx.execute(
            "UPDATE attachments SET reminder_uid=?2, note_uid=NULL, ver=?3, dirty=1 WHERE note_uid=?1 AND purged=0",
            params![n_uid, r_uid, ver],
        )?;
        delete_note(&tx, note_id)?;
        purge_note(&tx, note_id)?;
        restore_reminder(&tx, reminder_id)?;
    } else {
        tx.execute(
            "UPDATE attachments SET note_uid=?2, reminder_uid=NULL, ver=?3, dirty=1 WHERE reminder_uid=?1 AND purged=0",
            params![r_uid, n_uid, ver],
        )?;
        delete_reminder(&tx, reminder_id)?;
        purge_reminder(&tx, reminder_id)?;
        restore_note(&tx, note_id)?;
    }
    tx.commit()
}

/// 不属于任何笔记、也不挂在待办上的这些图片标记为彻底删除
fn drop_loose_attachments(c: &Connection, files: &[String]) -> rusqlite::Result<()> {
    for f in files {
        c.execute(
            "UPDATE attachments SET purged=1, deleted_at=?2, ver=?3, dirty=1 WHERE file=?1 AND note_uid IS NULL AND reminder_uid IS NULL AND purged=0",
            params![f, now_sec(), clock::next()],
        )?;
    }
    Ok(())
}

/// 删掉已经彻底删除的图片文件，返回删了几个
pub fn clean_attachments(c: &Connection, data_dir: &Path) -> rusqlite::Result<usize> {
    let files: Vec<String> = {
        let mut st = c.prepare("SELECT file FROM attachments WHERE purged=1 AND local_ok=1")?;
        let rows = st.query_map([], |r| r.get(0))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let dir = attachment_dir(data_dir);
    for f in &files {
        if crate::portable::check().is_err() { break; }
        let _ = std::fs::remove_file(dir.join(f));
        c.execute("UPDATE attachments SET local_ok=0 WHERE file=?1", [f])?;
    }
    Ok(files.len())
}

// ---------- 手机收件箱 ----------

pub const INBOX_PENDING: i64 = 0;
pub const INBOX_DONE: i64 = 1;
pub const INBOX_DELETED: i64 = 2;

#[derive(Serialize, Clone, Debug)]
pub struct InboxEntry {
    pub id: i64,
    pub uid: String,
    pub phone: String,
    pub received_at: String,
    pub sent_at: Option<String>,
    pub text: String,
    /// 图片的文件名
    pub images: Vec<String>,
}

fn row_inbox(r: &Row) -> rusqlite::Result<InboxEntry> {
    let images: String = r.get(6)?;
    Ok(InboxEntry {
        id: r.get(0)?,
        uid: r.get(1)?,
        phone: r.get(2)?,
        received_at: r.get(3)?,
        sent_at: r.get(4)?,
        text: r.get(5)?,
        images: serde_json::from_str(&images).unwrap_or_default(),
    })
}

const I_COLS: &str = "id, uid, phone, received_at, sent_at, text, images";

pub fn has_inbox(c: &Connection, uid: &str) -> bool {
    c.query_row("SELECT 1 FROM inbox WHERE uid=?1", [uid], |_| Ok(())).is_ok()
}

pub fn add_inbox(
    c: &Connection,
    uid: &str,
    phone: &str,
    sent_at: Option<&str>,
    text: &str,
    images: &[String],
) -> rusqlite::Result<()> {
    let images = serde_json::to_string(images).unwrap_or_else(|_| "[]".into());
    c.execute(
        "INSERT OR IGNORE INTO inbox(uid, phone, received_at, sent_at, text, images, ver)
         VALUES(?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![uid, phone, now_sec(), sent_at, text, images, clock::next()],
    )?;
    Ok(())
}

/// 还没处理的
pub fn list_inbox(c: &Connection) -> rusqlite::Result<Vec<InboxEntry>> {
    let mut st = c.prepare(&format!("SELECT {I_COLS} FROM inbox WHERE status=?1 ORDER BY received_at, id"))?;
    let rows = st.query_map([INBOX_PENDING], row_inbox)?;
    rows.collect()
}

pub fn get_inbox(c: &Connection, id: i64) -> rusqlite::Result<Option<InboxEntry>> {
    c.query_row(&format!("SELECT {I_COLS} FROM inbox WHERE id=?1"), [id], row_inbox).optional()
}

pub fn set_inbox_status(c: &Connection, id: i64, status: i64) -> rusqlite::Result<()> {
    c.execute(
        "UPDATE inbox SET status=?2, ver=?3, dirty=1 WHERE id=?1",
        params![id, status, clock::next()],
    )?;
    Ok(())
}

/// 删掉一条：没存进笔记的图片也一起删
pub fn delete_inbox(c: &Connection, id: i64) -> rusqlite::Result<()> {
    if let Some(e) = get_inbox(c, id)? {
        drop_loose_attachments(c, &e.images)?;
    }
    set_inbox_status(c, id, INBOX_DELETED)
}

// ---------- 设备 ----------

#[derive(Serialize, Clone, Debug)]
pub struct Device {
    pub uid: String,
    pub name: String,
    /// 是不是这台电脑
    pub me: bool,
}

/// 记下这台电脑的名字（同步给别的电脑，指定设备提醒时显示）；名字没变就不动
pub fn set_own_device(c: &Connection, device: &str, name: &str) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO devices(uid, name, ver) VALUES(?1, ?2, ?3)
         ON CONFLICT(uid) DO UPDATE SET name=excluded.name, ver=excluded.ver, dirty=1 WHERE devices.name != excluded.name",
        params![device, name, clock::next()],
    )?;
    Ok(())
}

/// 一台设备的名字（同步过来的设备列表里有的话）
pub fn device_name(c: &Connection, uid: &str) -> Option<String> {
    c.query_row("SELECT name FROM devices WHERE uid=?1", [uid], |r| r.get(0)).ok()
}

pub fn list_devices(c: &Connection, me: &str) -> rusqlite::Result<Vec<Device>> {
    let mut st = c.prepare("SELECT uid, name FROM devices ORDER BY name")?;
    let rows = st.query_map([], |r| {
        let uid: String = r.get(0)?;
        Ok(Device { me: uid == me, uid, name: r.get(1)? })
    })?;
    rows.collect()
}

/// 刚配对到一个空间时，本机所有数据都要传上去（和服务器上已有的合在一起）
pub fn mark_all_dirty(c: &Connection) -> rusqlite::Result<()> {
    c.execute_batch(
        "UPDATE reminders SET dirty=1; UPDATE notes SET dirty=1; UPDATE attachments SET dirty=1;
         UPDATE inbox SET dirty=1; UPDATE devices SET dirty=1; UPDATE shared SET dirty=1; UPDATE otps SET dirty=1;",
    )
}

/// 用服务器上的数据替换本机：清空所有同步的内容（调用前先备份）。只属于本机的设置、配对信息不动
pub fn wipe_synced(c: &Connection) -> rusqlite::Result<()> {
    // 换库后即使再收到同一版本，也不能沿用以前批量暂停的预选。
    crate::batch::clear_hints(c)?;
    c.execute_batch(
        "DELETE FROM reminders; DELETE FROM notes; DELETE FROM attachments; DELETE FROM inbox;
         DELETE FROM devices; DELETE FROM shared; DELETE FROM otps;",
    )
}

// ---------- 几台电脑共用的单条记录（设置、今天收尾过没有） ----------

pub fn shared_get(c: &Connection, uid: &str) -> Option<String> {
    c.query_row("SELECT value FROM shared WHERE uid=?1", [uid], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

/// 本机改了一条共用记录；内容没变就不动。返回有没有改
pub fn shared_set(c: &Connection, uid: &str, value: &str) -> rusqlite::Result<bool> {
    let n = c.execute(
        "INSERT INTO shared(uid, value, ver) VALUES(?1, ?2, ?3)
         ON CONFLICT(uid) DO UPDATE SET value=excluded.value, ver=excluded.ver, dirty=1 WHERE shared.value != excluded.value",
        params![uid, value, clock::next()],
    )?;
    Ok(n > 0)
}

/// 还没有这条时用指定的版本号建一条（升级时补建用，版本号很小，别的电脑上真改过的会盖过它）
pub fn shared_init(c: &Connection, uid: &str, value: &str, ver: &str) -> rusqlite::Result<()> {
    c.execute(
        "INSERT OR IGNORE INTO shared(uid, value, ver) VALUES(?1, ?2, ?3)",
        params![uid, value, ver],
    )?;
    Ok(())
}

// ---------- 托盘提示、每天收尾 ----------

/// 这台电脑上接下来要提醒的一条：(时间, 标题)。只有日期的、待办不弹，不算；正在做的（隔 4 小时问一声还在不在做）也不算
pub fn next_reminder(c: &Connection, now: &str, device: &str) -> Option<(String, String)> {
    c.query_row(
        "SELECT COALESCE(snoozed_until, due_at) AS f, title FROM reminders
         WHERE done=0 AND deleted_at IS NULL AND allday=0 AND started_at IS NULL AND f > ?1 AND f < '9999'
           AND (only_on='[]' OR EXISTS(SELECT 1 FROM json_each(only_on) WHERE value=?2))
         ORDER BY f LIMIT 1",
        params![now, device],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .ok()
    .flatten()
}

/// 今天完成了几件、还剩几件（今天和之前没处理完的）
pub fn today_summary(c: &Connection, day: &str) -> (i64, i64) {
    let count = |sql: &str| c.query_row(sql, [day], |r| r.get::<_, i64>(0)).unwrap_or(0);
    let done = count(
        "SELECT COUNT(*) FROM reminders WHERE deleted_at IS NULL
           AND ((done=1 AND substr(completed_at,1,10)=?1) OR substr(last_done_at,1,10)=?1)",
    );
    let left = count(
        "SELECT COUNT(*) FROM reminders WHERE deleted_at IS NULL AND done=0
           AND substr(COALESCE(snoozed_until, due_at),1,10) <= ?1",
    );
    (done, left)
}

// ---------- 笔记里的待办 ----------

/// 把正文里第一行文字是 `todo` 的待办勾上（done）或取消勾选，返回改好的正文；找不到就是 None
pub fn toggle_todo_line(body: &str, todo: &str, done: bool) -> Option<String> {
    let want = todo.trim();
    let mut lines: Vec<String> = body.split('\n').map(str::to_string).collect();
    for line in lines.iter_mut() {
        let lead = line.len() - line.trim_start().len();
        let rest = &line[lead..];
        if !(rest.starts_with("- ") || rest.starts_with("* ")) {
            continue;
        }
        let after_dash = rest[2..].trim_start();
        let mark_at = lead + (rest.len() - after_dash.len());
        let checked = after_dash.starts_with("[x]") || after_dash.starts_with("[X]");
        let open = after_dash.starts_with("[ ]");
        if !(checked || open) || after_dash[3..].trim() != want {
            continue;
        }
        if checked == done {
            return None;
        }
        line.replace_range(mark_at..mark_at + 3, if done { "[x]" } else { "[ ]" });
        return Some(lines.join("\n"));
    }
    None
}

/// 提醒完成（或取消完成）时，把它来自的那条笔记里的待办跟着勾上（或取消）。返回笔记有没有变
pub fn tick_todo(c: &Connection, note_uid: &str, todo: &str, done: bool) -> rusqlite::Result<bool> {
    let row: Option<(i64, String)> = c
        .query_row("SELECT id, body FROM notes WHERE uid=?1 AND deleted_at IS NULL", [note_uid], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    let Some((id, body)) = row else { return Ok(false) };
    let Some(body) = toggle_todo_line(&body, todo, done) else { return Ok(false) };
    c.execute(
        "UPDATE notes SET body=?2, updated_at=?3, ver=?4, dirty=1 WHERE id=?1",
        params![id, body, now_sec(), clock::next()],
    )?;
    Ok(true)
}

// ---------- 备份 ----------

/// 做一次性的整库备份 backups/<name>.db（比如用服务器上的数据替换本机之前）
pub fn snapshot(c: &Connection, dir: &Path, name: &str) -> Result<PathBuf, String> {
    crate::portable::check()?;
    let bdir = dir.join("backups");
    std::fs::create_dir_all(&bdir).map_err(|e| e.to_string())?;
    let file = bdir.join(format!("{name}.db"));
    let _ = std::fs::remove_file(&file);
    c.execute("VACUUM INTO ?1", [file.to_string_lossy().to_string()]).map_err(|e| e.to_string())?;
    Ok(file)
}

/// 把整个数据库备份成 backups/dingmi-<day>.db，只留最近 `keep` 份
pub fn backup(c: &Connection, dir: &Path, day: &str, keep: usize) -> Result<(), String> {
    crate::portable::check()?;
    let bdir = dir.join("backups");
    std::fs::create_dir_all(&bdir).map_err(|e| e.to_string())?;
    let file = bdir.join(format!("dingmi-{day}.db"));
    // 写到一半失败时保留原备份，设置里也不会把残缺的文件当成最近一次备份。
    let tmp = bdir.join("dingmi-daily.tmp");
    if tmp.exists() {
        std::fs::remove_file(&tmp).map_err(|e| e.to_string())?;
    }
    if let Err(e) = c.execute("VACUUM INTO ?1", [tmp.to_string_lossy().to_string()]).map_err(|e| e.to_string())
        .and_then(|_| crate::portable::check())
        .and_then(|_| std::fs::rename(&tmp, &file).map_err(crate::portable::io_error))
    {
        if crate::portable::check().is_ok() { let _ = std::fs::remove_file(&tmp); }
        return Err(e);
    }
    let mut old: Vec<_> = std::fs::read_dir(&bdir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.starts_with("dingmi-") && n.ends_with(".db"))
                .unwrap_or(false)
        })
        .collect();
    // 文件名里带日期，按名字排就是按时间排
    old.sort();
    let extra = old.len().saturating_sub(keep);
    for p in old.into_iter().take(extra) {
        crate::portable::check()?;
        let _ = std::fs::remove_file(p);
    }
    Ok(())
}

pub fn kv_get(c: &Connection, key: &str) -> Option<String> {
    c.query_row("SELECT value FROM kv WHERE key=?1", [key], |r| r.get(0))
        .optional()
        .ok()
        .flatten()
}

pub fn kv_set(c: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    c.execute(
        "INSERT INTO kv(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )?;
    Ok(())
}

pub fn kv_del(c: &Connection, key: &str) -> rusqlite::Result<()> {
    c.execute("DELETE FROM kv WHERE key=?1", [key])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("dingmi-test-{name}-{}", Uuid::new_v4().simple()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn reminder(title: &str, due: &str) -> Reminder {
        Reminder { title: title.into(), due_at: due.into(), ..Default::default() }
    }

    #[test]
    fn todo_and_allday_never_pop() {
        let c = open(&temp_dir("todo")).unwrap();
        upsert_reminder(&c, &reminder("整理资料", NO_DATE)).unwrap();
        upsert_reminder(&c, &Reminder { allday: true, ..reminder("交报告", "2000-01-01 09:00") }).unwrap();
        let pop = upsert_reminder(&c, &reminder("开会", "2000-01-01 09:00")).unwrap();
        upsert_reminder(&c, &Reminder { allday: true, ..reminder("取快递", "2099-01-01 09:00") }).unwrap();
        // 到点只弹写了钟点的；托盘的「下一条」也不算待办和只有日期的
        let due: Vec<i64> = due_now(&c, "2500-01-01 00:00", "me").unwrap().into_iter().map(|x| x.0).collect();
        assert_eq!(due, vec![pop]);
        assert_eq!(next_reminder(&c, "2000-01-02 00:00", "me"), None);
        // 只有日期的那天还算今天要做的
        assert_eq!(today_summary(&c, "2000-01-01").1, 2);
    }

    #[test]
    fn sets_aside_v0_database() {
        let dir = temp_dir("v0");
        {
            let c = Connection::open(dir.join("dingmi.db")).unwrap();
            c.execute_batch(
                "PRAGMA journal_mode=WAL;
                 CREATE TABLE reminders(id INTEGER PRIMARY KEY, title TEXT NOT NULL, due_at TEXT NOT NULL, created_at TEXT NOT NULL);
                 CREATE TABLE kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO reminders(title, due_at, created_at) VALUES('试用时记的', '2026-01-01 10:00', '2026-01-01 09:00:00');
                 INSERT INTO kv VALUES('settings', '{\"ai_key\":\"sk-test\"}');",
            )
            .unwrap();
        }
        let c = open(&dir).unwrap();
        assert!(list_reminders(&c).unwrap().is_empty());
        assert_eq!(kv_get(&c, "settings").as_deref(), Some("{\"ai_key\":\"sk-test\"}"));
        upsert_reminder(&c, &reminder("新的", "2099-01-01 09:00")).unwrap();
        let kept: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .filter(|n| n.starts_with("dingmi-v0.1-") && n.ends_with(".db"))
            .collect();
        assert_eq!(kept.len(), 1);
        drop(c);
        // 新库再打开不会被当成旧版挪走
        let c = open(&dir).unwrap();
        assert_eq!(list_reminders(&c).unwrap().len(), 1);
    }

    #[test]
    fn new_records_get_uid_and_version() {
        let dir = temp_dir("uid");
        let c = open(&dir).unwrap();
        let rid = upsert_reminder(&c, &reminder("喝水", "2099-01-01 10:00")).unwrap();
        let nid = upsert_note(&c, &Note { title: "预算".into(), reminder_id: Some(rid), ..Default::default() }).unwrap();
        let r = get_reminder(&c, rid).unwrap().unwrap();
        assert_eq!(r.uid.len(), 36);
        assert!(r.only_on.is_empty());
        assert_eq!(r.updated_at, r.created_at);
        let (note_uid, rem_uid, ver): (String, String, String) = c
            .query_row("SELECT uid, reminder_uid, ver FROM notes WHERE id=?1", [nid], |x| {
                Ok((x.get(0)?, x.get(1)?, x.get(2)?))
            })
            .unwrap();
        assert_eq!(note_uid.len(), 36);
        assert_eq!(rem_uid, r.uid);
        drop(c);
        // 重新打开后，新的版本号仍然比库里已有的大
        let c = open(&dir).unwrap();
        upsert_note(&c, &get_note(&c, nid).unwrap().unwrap()).unwrap();
        let ver2: String = c.query_row("SELECT ver FROM notes WHERE id=?1", [nid], |x| x.get(0)).unwrap();
        assert!(ver2 > ver);
    }

    /// 附件编号、文件名拼路径前的白名单；拼出来不在附件文件夹里的不认
    #[test]
    fn attachment_names() {
        for ok in ["019a2b3c-0000-7000-8000-000000000001.png", "0123456789abcdef0123456789abcdef-00.pdf", "a_b.tar.gz"] {
            assert!(valid_att_file(ok), "{ok}");
        }
        for bad in [
            "",
            "noext",
            r"..\..\Start Menu\Programs\Startup\x.exe",
            "../x.png",
            r"C:\x.png",
            "a..png",
            ".hidden.png",
            "a.png.",
            "a.png:Zone.Identifier",
            "CON.txt",
            "nul.png",
            "COM1.pdf",
            "a b.png",
            "图片.png",
        ] {
            assert!(!valid_att_file(bad), "{bad}");
        }
        assert!(valid_att_uid("0123456789abcdef0123456789abcdef-00") && valid_att_uid("019a2b3c-0000-7000-8000-000000000001"));
        for bad in ["", r"..\x", "a/b", "a.b", &"a".repeat(65)] {
            assert!(!valid_att_uid(bad), "{bad}");
        }
        let dir = Path::new(r"C:\data\attachments");
        assert_eq!(att_path(dir, "a.png"), Some(dir.join("a.png")));
        assert_eq!(att_path(dir, r"..\a.png"), None);
    }

    /// 攻击：拿带 ..\ 的编号存附件（修之前收件箱就是这样把服务器给的编号交给 save_file 的），文件会写到附件文件夹外面。
    /// 现在编号不对直接不存
    #[test]
    fn save_file_refuses_escaping_uid() {
        let dir = temp_dir("escape");
        let c = open(&dir).unwrap();
        for uid in [r"..\..\escaped", "../escaped", r"C:\escaped", "x.exe:ads"] {
            assert!(save_file(&c, &dir, "application/octet-stream", "x.exe", b"MZ", None, Some(uid)).is_err(), "{uid}");
        }
        assert!(!dir.join("escaped.exe").exists() && !dir.parent().unwrap().join("escaped.exe").exists());
        let n: i64 = c.query_row("SELECT COUNT(*) FROM attachments", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
        // 正常的编号照常存
        let f = save_file(&c, &dir, "image/png", "", b"png", None, Some("0123456789abcdef0123456789abcdef-00")).unwrap();
        assert_eq!(f, "0123456789abcdef0123456789abcdef-00.png");
    }

    #[test]
    fn inbox_and_attachments() {
        let dir = temp_dir("inbox");
        let c = open(&dir).unwrap();
        let a = save_file(&c, &dir, "image/png", "", b"png-bytes", None, None).unwrap();
        let b = save_file(&c, &dir, "image/jpeg", "", b"jpg-bytes", None, None).unwrap();
        assert!(a.ends_with(".png") && b.ends_with(".jpg"));
        assert!(attachment_dir(&dir).join(&a).exists());
        // 文件：扩展名沿用原文件名，原文件名去掉路径和不能用的字符；超过 50 MB 不收
        let f = save_file(&c, &dir, "application/pdf", r"C:\x\报价 v2.PDF", b"%PDF", None, None).unwrap();
        assert!(f.ends_with(".pdf"));
        let info = get_attachment(&c, &f).unwrap().unwrap();
        assert_eq!((info.name.as_str(), info.size, info.local), ("报价 v2.PDF", 4, true));
        assert!(save_file(&c, &dir, "", "没有扩展名", b"x", None, None).unwrap().ends_with(".bin"));
        assert!(save_file(&c, &dir, "", "坏.e x/e", b"x", None, None).unwrap().ends_with(".bin"));
        assert!(save_file(&c, &dir, "", "a.zip", &vec![0u8; MAX_ATTACHMENT + 1], None, None).is_err());
        assert_eq!(clean_file_name("a<b>:c?.txt."), "a_b__c_.txt");

        add_inbox(&c, "srv1", "iPhone", Some("2026-10-31 10:00:00"), "看看这个", &[a.clone(), b.clone()]).unwrap();
        // 同一条取两次只存一份
        add_inbox(&c, "srv1", "iPhone", None, "看看这个", &[]).unwrap();
        let list = list_inbox(&c).unwrap();
        assert_eq!(list.len(), 1);
        assert!(has_inbox(&c, "srv1"));
        assert_eq!(list[0].images, vec![a.clone(), b.clone()]);

        // 第一张存进笔记，删掉这条后，只有没进笔记的第二张被清掉
        let nid = upsert_note(&c, &Note { title: "截图".into(), ..Default::default() }).unwrap();
        let note_uid = get_note(&c, nid).unwrap().unwrap().uid;
        attach_to_note(&c, std::slice::from_ref(&a), &note_uid).unwrap();
        delete_inbox(&c, list[0].id).unwrap();
        assert!(list_inbox(&c).unwrap().is_empty());
        assert_eq!(clean_attachments(&c, &dir).unwrap(), 1);
        assert!(attachment_dir(&dir).join(&a).exists());
        assert!(!attachment_dir(&dir).join(&b).exists());

        // 彻底删除笔记时，它的图片也跟着删
        delete_note(&c, nid).unwrap();
        purge_note(&c, nid).unwrap();
        assert_eq!(clean_attachments(&c, &dir).unwrap(), 1);
        assert!(!attachment_dir(&dir).join(&a).exists());
    }

    #[test]
    fn pinned_notes_first() {
        let dir = temp_dir("pin");
        let c = open(&dir).unwrap();
        let a = upsert_note(&c, &Note { title: "早的".into(), ..Default::default() }).unwrap();
        upsert_note(&c, &Note { title: "新的".into(), ..Default::default() }).unwrap();
        c.execute("UPDATE notes SET updated_at='2000-01-01 00:00:00', dirty=0 WHERE id=?1", [a]).unwrap();
        assert_eq!(list_notes(&c).unwrap()[0].title, "新的");
        // 置顶：排到最前面，修改时间不变，等着同步
        pin_note(&c, a, true).unwrap();
        let first = &list_notes(&c).unwrap()[0];
        assert_eq!((first.title.as_str(), first.updated_at.as_str()), ("早的", "2000-01-01 00:00:00"));
        assert!(first.pinned_at.is_some());
        let dirty: i64 = c.query_row("SELECT dirty FROM notes WHERE id=?1", [a], |r| r.get(0)).unwrap();
        assert_eq!(dirty, 1);
        // 改内容不会把置顶弄丢
        upsert_note(&c, &Note { id: a, title: "早的".into(), body: "改了".into(), ..Default::default() }).unwrap();
        assert!(get_note(&c, a).unwrap().unwrap().pinned_at.is_some());
        pin_note(&c, a, false).unwrap();
        assert!(get_note(&c, a).unwrap().unwrap().pinned_at.is_none());
    }

    #[test]
    fn trash_roundtrip() {
        let dir = temp_dir("trash");
        let c = open(&dir).unwrap();
        let rid = upsert_reminder(&c, &reminder("交报销", "2099-01-01 09:00")).unwrap();
        let nid = upsert_note(&c, &Note { title: "发票".into(), reminder_id: Some(rid), ..Default::default() }).unwrap();
        let ver_before: String = c.query_row("SELECT ver FROM reminders WHERE id=?1", [rid], |x| x.get(0)).unwrap();

        delete_reminder(&c, rid).unwrap();
        delete_note(&c, nid).unwrap();
        assert!(list_reminders(&c).unwrap().is_empty());
        assert!(list_notes(&c).unwrap().is_empty());
        assert!(get_reminder(&c, rid).unwrap().is_none());
        let t = list_trash(&c).unwrap();
        assert_eq!((t.reminders.len(), t.notes.len()), (1, 1));
        let ver_after: String = c.query_row("SELECT ver FROM reminders WHERE id=?1", [rid], |x| x.get(0)).unwrap();
        assert!(ver_after > ver_before);

        restore_reminder(&c, rid).unwrap();
        restore_note(&c, nid).unwrap();
        assert_eq!(list_reminders(&c).unwrap().len(), 1);
        assert_eq!(get_note(&c, nid).unwrap().unwrap().reminder_id, Some(rid));

        delete_reminder(&c, rid).unwrap();
        assert_eq!(purge_trash(&c, None).unwrap(), 1);
        assert!(list_trash(&c).unwrap().reminders.is_empty());
        let note = get_note(&c, nid).unwrap().unwrap();
        assert_eq!(note.reminder_id, None);
        let title: String = c.query_row("SELECT title FROM reminders WHERE id=?1", [rid], |x| x.get(0)).unwrap();
        assert_eq!(title, "");
    }

    #[test]
    fn restore_past_one_off_does_not_pop() {
        let dir = temp_dir("restore");
        let c = open(&dir).unwrap();
        let id = upsert_reminder(&c, &reminder("过期的", "2000-01-01 09:00")).unwrap();
        delete_reminder(&c, id).unwrap();
        restore_reminder(&c, id).unwrap();
        assert_eq!(get_reminder(&c, id).unwrap().unwrap().state, ST_SEEN);
        assert!(due_now(&c, &now_min(), "any").unwrap().is_empty());
    }

    #[test]
    fn only_on_limits_devices() {
        let dir = temp_dir("only-on");
        let c = open(&dir).unwrap();
        let mut r = reminder("到公司交报销", "2000-01-01 09:00");
        r.only_on = vec!["office".into()];
        upsert_reminder(&c, &r).unwrap();
        upsert_reminder(&c, &reminder("喝水", "2000-01-01 09:00")).unwrap();
        assert_eq!(due_now(&c, &now_min(), "office").unwrap().len(), 2);
        assert_eq!(due_now(&c, &now_min(), "home").unwrap().len(), 1);
    }

    #[test]
    fn changed_on_other_device() {
        let dir = temp_dir("changed-on");
        let c = open(&dir).unwrap();
        let me = device_id(&c).unwrap();
        let id = upsert_reminder(&c, &reminder("交周报", "2099-01-01 09:00")).unwrap();
        // 版本号里的设备直接写好：版本时钟是全局的，别的测试同时打开别的库会把它换掉
        c.execute("UPDATE reminders SET ver=?2 WHERE id=?1", params![id, format!("9999999999999-0000-{me}")]).unwrap();
        assert_eq!(reminder_changed_on(&c, id, &me).unwrap(), None);
        c.execute("UPDATE reminders SET ver='9999999999999-0000-office' WHERE id=?1", [id]).unwrap();
        assert_eq!(reminder_changed_on(&c, id, &me).unwrap(), Some(String::new()));
        c.execute("INSERT INTO devices(uid, name, ver) VALUES('office', '公司电脑', '1')", []).unwrap();
        assert_eq!(reminder_changed_on(&c, id, &me).unwrap().as_deref(), Some("公司电脑"));
        assert_eq!(reminder_changed_on(&c, id + 99, &me).unwrap(), None);
    }

    #[test]
    fn purge_trash_respects_cutoff() {
        let dir = temp_dir("cutoff");
        let c = open(&dir).unwrap();
        let old = upsert_reminder(&c, &reminder("旧的", "2099-01-01 09:00")).unwrap();
        let new = upsert_reminder(&c, &reminder("新的", "2099-01-01 09:00")).unwrap();
        delete_reminder(&c, old).unwrap();
        delete_reminder(&c, new).unwrap();
        c.execute("UPDATE reminders SET deleted_at='2000-01-01 00:00:00' WHERE id=?1", [old]).unwrap();
        assert_eq!(purge_trash(&c, Some("2020-01-01 00:00:00")).unwrap(), 1);
        let left = list_trash(&c).unwrap().reminders;
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].id, new);
    }

    #[test]
    fn todo_lines() {
        let body = "# 周末\n- [ ] 买菜\n  - [ ] 交电费 \n- [x] 洗车\n* [ ] 买菜";
        let ticked = toggle_todo_line(body, "交电费", true).unwrap();
        assert_eq!(ticked, "# 周末\n- [ ] 买菜\n  - [x] 交电费 \n- [x] 洗车\n* [ ] 买菜");
        // 同名的只改第一行；已经是这个状态、找不到的都不动
        assert!(toggle_todo_line(&ticked, "买菜", true).unwrap().starts_with("# 周末\n- [x] 买菜"));
        assert_eq!(toggle_todo_line(&ticked, "交电费", true), None);
        assert_eq!(toggle_todo_line(body, "不存在", true), None);
        assert_eq!(toggle_todo_line(body, "洗车", false).unwrap().lines().nth(3), Some("- [ ] 洗车"));
    }

    #[test]
    fn reset_subs_unticks_only_subs() {
        let d = "带上身份证\n- [x] 订票\n  - [X] 收拾行李\n- [ ] 叫车\n[x] 不是子项";
        assert_eq!(reset_subs(d), "带上身份证\n- [ ] 订票\n  - [ ] 收拾行李\n- [ ] 叫车\n[x] 不是子项");
        assert_eq!(reset_subs("- [x]"), "- [ ]");
        assert_eq!(reset_subs(""), "");
    }

    #[test]
    fn done_reminder_ticks_its_todo() {
        let dir = temp_dir("todo");
        let c = open(&dir).unwrap();
        let nid = upsert_note(&c, &Note { title: "周末".into(), body: "- [ ] 交电费\n- [ ] 买菜".into(), ..Default::default() }).unwrap();
        let note_uid = get_note(&c, nid).unwrap().unwrap().uid;
        c.execute("UPDATE notes SET dirty=0", []).unwrap();
        assert!(tick_todo(&c, &note_uid, "交电费", true).unwrap());
        let n = get_note(&c, nid).unwrap().unwrap();
        assert_eq!(n.body, "- [x] 交电费\n- [ ] 买菜");
        let dirty: i64 = c.query_row("SELECT dirty FROM notes WHERE id=?1", [nid], |r| r.get(0)).unwrap();
        assert_eq!(dirty, 1);
        assert!(tick_todo(&c, &note_uid, "交电费", false).unwrap());
        assert!(!tick_todo(&c, "没有这条", "交电费", true).unwrap());
        // 提醒上记着来自哪条待办
        let mut r = reminder("交电费", "2099-01-01 09:00");
        r.note_uid = Some(note_uid.clone());
        r.todo = Some("交电费".into());
        let rid = upsert_reminder(&c, &r).unwrap();
        let got = get_reminder(&c, rid).unwrap().unwrap();
        assert_eq!((got.note_uid.as_deref(), got.todo.as_deref()), (Some(note_uid.as_str()), Some("交电费")));
    }

    #[test]
    fn summary_and_next() {
        let dir = temp_dir("summary");
        let c = open(&dir).unwrap();
        let day = "2026-10-31";
        upsert_reminder(&c, &reminder("早上的", "2026-10-31 09:00")).unwrap();
        upsert_reminder(&c, &reminder("昨天没做", "2026-10-30 09:00")).unwrap();
        upsert_reminder(&c, &reminder("明天的", "2026-11-01 09:00")).unwrap();
        let mut d = reminder("做完了", "2026-10-31 08:00");
        d.done = true;
        d.completed_at = Some("2026-10-31 08:05".into());
        upsert_reminder(&c, &d).unwrap();
        assert_eq!(today_summary(&c, day), (1, 2));
        assert_eq!(next_reminder(&c, "2026-10-31 10:00", "me"), Some(("2026-11-01 09:00".into(), "明天的".into())));
        let mut other = reminder("只在公司", "2026-10-31 11:00");
        other.only_on = vec!["office".into()];
        upsert_reminder(&c, &other).unwrap();
        assert_eq!(next_reminder(&c, "2026-10-31 10:00", "home").unwrap().1, "明天的");
        assert_eq!(next_reminder(&c, "2026-10-31 10:00", "office").unwrap().1, "只在公司");
    }

    #[test]
    fn adds_new_columns_to_existing_db() {
        let dir = temp_dir("cols");
        drop(open(&dir).unwrap());
        {
            // 模拟加列之前装的版本建的库
            let c = Connection::open(dir.join("dingmi.db")).unwrap();
            c.execute_batch("ALTER TABLE reminders DROP COLUMN note_uid; ALTER TABLE reminders DROP COLUMN todo;").unwrap();
        }
        let c = open(&dir).unwrap();
        let id = upsert_reminder(&c, &reminder("喝水", "2099-01-01 09:00")).unwrap();
        assert_eq!(get_reminder(&c, id).unwrap().unwrap().note_uid, None);
    }

    #[test]
    fn backup_keeps_latest() {
        let dir = temp_dir("backup");
        let c = open(&dir).unwrap();
        for d in ["2026-01-01", "2026-01-02", "2026-01-03"] {
            backup(&c, &dir, d, 2).unwrap();
        }
        let mut names: Vec<String> = std::fs::read_dir(dir.join("backups"))
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
            .collect();
        names.sort();
        assert_eq!(names, ["dingmi-2026-01-02.db", "dingmi-2026-01-03.db"]);
    }

    #[test]
    fn old_database_indexes_reminder_pics() {
        let dir = temp_dir("pic-index");
        let c = open(&dir).unwrap();
        c.execute_batch("DROP INDEX attachments_reminder; ALTER TABLE attachments DROP COLUMN reminder_uid").unwrap();
        drop(c);
        let c = open(&dir).unwrap();
        add_new_columns(&c).unwrap();
        let mut plan = c.prepare(&format!("EXPLAIN QUERY PLAN SELECT {R_COLS} FROM reminders WHERE deleted_at IS NULL")).unwrap();
        let steps = plan.query_map([], |r| r.get::<_, String>(3)).unwrap().collect::<rusqlite::Result<Vec<_>>>().unwrap();
        assert!(steps.iter().any(|s| s.contains("attachments_reminder")), "{steps:?}");
    }

    /// 待办自己带的图片（需求-1.x 第 47.1 节）：提醒转成笔记、笔记转成待办，图片跟着走；撤销能回去
    #[test]
    fn convert_with_pics() {
        let dir = temp_dir("convert");
        let c = open(&dir).unwrap();
        let rid = upsert_reminder(&c, &Reminder { title: "万有汽车流程问题".into(), detail: "卡在财务审批".into(), due_at: NO_DATE.into(), ..Default::default() }).unwrap();
        let ruid = get_reminder(&c, rid).unwrap().unwrap().uid;
        let f1 = save_reminder_pic(&c, &dir, "image/png", "", b"a", &ruid).unwrap();
        let f2 = save_reminder_pic(&c, &dir, "image/png", "", b"b", &ruid).unwrap();
        assert!(save_reminder_pic(&c, &dir, "image/png", "", b"c", "").is_err());

        // 待办转成笔记：图片接在正文后面，归到笔记下；待办进回收站
        let n = reminder_to_note(&c, rid, "万有汽车流程问题", "卡在财务审批", Some("work"), &[]).unwrap().unwrap();
        assert_eq!(n.body, format!("卡在财务审批\n\n![](att:{f1})\n![](att:{f2})"));
        assert!(get_reminder(&c, rid).unwrap().is_none());
        // 回收站里的待办彻底删掉，图片不跟着删（已经归笔记了）
        purge_reminder(&c, rid).unwrap();
        assert_eq!(list_attachments(&c).unwrap().len(), 2);

        // 笔记转成待办：正文去掉图片做补充说明，图片挂到待办上，笔记进回收站（正文不动）
        let r = note_to_reminder(&c, &n, Some("work")).unwrap().unwrap();
        assert_eq!((r.title.as_str(), r.detail.as_str(), r.due_at.as_str(), r.tag.as_deref()), ("万有汽车流程问题", "卡在财务审批", NO_DATE, Some("work")));
        assert_eq!(r.pics, vec![f1.clone(), f2.clone()]);
        assert!(get_note(&c, n.id).unwrap().is_none());
        // 回收站里的笔记彻底删掉：图片已经归待办，不跟着删
        purge_note(&c, n.id).unwrap();
        assert_eq!(get_reminder(&c, r.id).unwrap().unwrap().pics.len(), 2);

        // 撤销「笔记转成待办」：附件回笔记、待办彻底删掉、笔记回来
        let n2 = upsert_note(&c, &Note { title: "".into(), body: format!("舒婷的问题\n![](att:{f1})"), ..Default::default() }).unwrap();
        let n2uid = get_note(&c, n2).unwrap().unwrap().uid;
        let r2 = save_reminder_pic(&c, &dir, "image/png", "", b"d", &get_reminder(&c, r.id).unwrap().unwrap().uid).unwrap();
        // 归到笔记下就不再挂在待办上
        attach_to_note(&c, std::slice::from_ref(&r2), &n2uid).unwrap();
        assert!(get_reminder(&c, r.id).unwrap().unwrap().pics.iter().all(|f| f != &r2));
        let t = note_to_reminder(&c, &get_note(&c, n2).unwrap().unwrap(), None).unwrap().unwrap();
        // 没标题的用正文第一行
        assert_eq!((t.title.as_str(), t.detail.as_str()), ("舒婷的问题", "舒婷的问题"));
        assert_eq!(t.pics, vec![r2.clone()]);
        undo_convert(&c, false, t.id, n2).unwrap();
        assert!(get_note(&c, n2).unwrap().is_some());
        assert!(list_trash(&c).unwrap().reminders.iter().all(|x| x.id != t.id));
        let owner: Option<String> = c.query_row("SELECT note_uid FROM attachments WHERE file=?1 AND purged=0", [&r2], |x| x.get(0)).unwrap();
        assert_eq!(owner.as_deref(), Some(n2uid.as_str()));

        // 撤销「提醒转成笔记」：图片回待办、笔记彻底删掉、待办回来
        let keep = get_reminder(&c, r.id).unwrap().unwrap();
        let n3 = reminder_to_note(&c, keep.id, &keep.title, &keep.detail, None, &[]).unwrap().unwrap();
        undo_convert(&c, true, keep.id, n3.id).unwrap();
        assert_eq!(get_reminder(&c, keep.id).unwrap().unwrap().pics, vec![f1.clone(), f2.clone()]);
        assert!(list_trash(&c).unwrap().notes.iter().all(|x| x.id != n3.id));
        assert_eq!(list_attachments(&c).unwrap().iter().filter(|a| a.file == f1).count(), 1);

        // 去掉一张
        drop_reminder_pic(&c, &f1).unwrap();
        assert_eq!(get_reminder(&c, keep.id).unwrap().unwrap().pics, vec![f2.clone()]);
    }

    #[test]
    fn conversion_rejects_concurrent_edits() {
        let dir = temp_dir("convert-changed");
        let c = open(&dir).unwrap();
        let id = upsert_note(&c, &Note { title: "工作".into(), body: "之前".into(), ..Default::default() }).unwrap();
        let before = get_note(&c, id).unwrap().unwrap();
        upsert_note(&c, &Note { body: "别处改了".into(), ..before.clone() }).unwrap();
        assert!(note_to_reminder(&c, &before, None).unwrap().is_none());
        assert!(list_reminders(&c).unwrap().is_empty());
        let latest = get_note(&c, id).unwrap().unwrap();
        assert_eq!(note_to_reminder(&c, &latest, None).unwrap().unwrap().detail, "别处改了");
    }

    #[test]
    fn convert_edited_pictures() {
        let dir = temp_dir("edited-pics");
        let c = open(&dir).unwrap();
        let id = upsert_reminder(&c, &reminder("资料", NO_DATE)).unwrap();
        let uid = get_reminder(&c, id).unwrap().unwrap().uid;
        let old = save_reminder_pic(&c, &dir, "image/png", "", b"old", &uid).unwrap();
        let new = save_reminder_pic(&c, &dir, "image/png", "", b"new", &uid).unwrap();
        let other = save_reminder_pic(&c, &dir, "image/png", "", b"other", "another").unwrap();
        let removed = vec![old.clone(), other.clone()];
        c.execute_batch("CREATE TEMP TRIGGER fail BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT, 'failed'); END").unwrap();
        assert!(reminder_to_note(&c, id, "资料", "", None, &removed).is_err());
        assert_eq!(get_reminder(&c, id).unwrap().unwrap().pics, [old, new.clone()]);
        c.execute_batch("DROP TRIGGER fail").unwrap();
        let n = reminder_to_note(&c, id, "资料", "", None, &removed).unwrap().unwrap();
        assert_eq!(n.body, format!("![](att:{new})"));
        assert!(get_attachment(&c, &other).unwrap().is_some());
        undo_convert(&c, true, id, n.id).unwrap();
        assert_eq!(get_reminder(&c, id).unwrap().unwrap().pics, [new]);
    }

    #[test]
    fn strip_and_find_images() {
        assert_eq!(strip_images("看这两张\n![](att:a.png)\n![说明](att:b-1.jpg)\n\n\n后面\n[合同.pdf](att:c.pdf)\n![](https://x/y.png)"), "看这两张\n\n后面\n[合同.pdf](att:c.pdf)\n![](https://x/y.png)");
        assert_eq!(strip_images("![](att:a.png)"), "");
        assert_eq!(body_attachments("![](att:a.png) [x](att:c.pdf) ![](att:a.png) [坏](att:)"), vec!["a.png", "c.pdf"]);
    }
}
