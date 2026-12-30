//! 按分类批量暂停、恢复周期提醒（需求-1.0.17 第 2 节）。只同步每条提醒自身的暂停状态。

use crate::{db, err};
use chrono::{Local, NaiveDateTime};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Serialize)]
pub(crate) struct Entry {
    pub id: i64,
    pub uid: String,
    pub ver: String,
    pub suggested: bool,
    pub next_at: Option<String>,
    pub reminder: db::Reminder,
}

#[derive(Deserialize)]
pub(crate) struct Selected {
    pub uid: String,
    pub ver: String,
    #[serde(default)]
    pub next_at: Option<String>,
}

const CHANGED: &str = "清单已变化，请重新确认";
const TIME_CHANGED: &str = "下次提醒时间已变化，请重新查看后确认";
const HINTS: &str = "batch_pause_hints";
// uid →（分类 id，暂停写入后的版本）。本机 kv 不参与同步，导出时也会被清掉。
type Hints = HashMap<String, (String, String)>;

fn hints(c: &Connection) -> Hints {
    db::kv_get(c, HINTS).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub(crate) fn clear_hints(c: &Connection) -> rusqlite::Result<()> {
    db::kv_del(c, HINTS)
}

pub(crate) fn preview(c: &Connection, tag: &str) -> Result<Vec<Entry>, String> {
    preview_at(c, tag, Local::now().naive_local())
}

fn preview_at(c: &Connection, tag: &str, now: NaiveDateTime) -> Result<Vec<Entry>, String> {
    let saved = hints(c);
    let mut entries = Vec::new();
    for (r, ver) in db::versioned_cycles(c, tag).map_err(err)? {
        // 与单条恢复使用同一规则。异常记录单独禁选，仍能处理同分类其他提醒。
        let next_at = if r.paused() && r.started_at.is_none() {
            let mut trial = r.clone();
            trial.set_paused(false, now).ok().map(|_| trial.due_at)
        } else {
            None
        };
        let suggested = next_at.is_some() && saved.get(&r.uid).is_some_and(|(t, v)| t == tag && v == &ver);
        entries.push(Entry { id: r.id, uid: r.uid.clone(), ver, suggested, next_at, reminder: r });
    }
    Ok(entries)
}

/// 调用方只在事务成功后移除这批 id 的专注暂存并通知其他窗口。
pub(crate) fn apply(c: &Connection, tag: &str, pause: bool, selected: &[Selected]) -> Result<Vec<i64>, String> {
    apply_with_clock(c, tag, pause, selected, || Local::now().naive_local())
}

fn apply_with_clock(
    c: &Connection, tag: &str, pause: bool, selected: &[Selected], clock: impl FnOnce() -> NaiveDateTime,
) -> Result<Vec<i64>, String> {
    if selected.is_empty() {
        return Err("请先选择周期提醒".into());
    }
    let tx = c.unchecked_transaction().map_err(err)?;
    let mut rows: HashMap<_, _> = db::versioned_cycles(&tx, tag).map_err(err)?.into_iter()
        .map(|(r, ver)| (r.uid.clone(), (r, ver))).collect();
    let mut saved = hints(&tx);
    // 清掉本分类已删除、已移走、单独操作或同步改过的预选。保留多次批量暂停的有效项。
    saved.retain(|uid, (t, v)| t.as_str() != tag || rows.get(uid).is_some_and(|(r, ver)| r.paused() && ver == v.as_str()));
    let mut updates = Vec::new();
    let now = clock();
    for item in selected {
        // remove 同时拒绝重复 uid。计时中的提醒不能因暂停而丢失计时。
        let (mut r, ver) = rows.remove(&item.uid).ok_or(CHANGED)?;
        if ver != item.ver || r.paused() == pause || r.started_at.is_some() {
            return Err(CHANGED.into());
        }
        r.set_paused(pause, now)?;
        // 记录版本没变也可能跨过了提醒时间。整批核对通过后才写入，不能静默跳到下一轮。
        if !pause && item.next_at.as_deref() != Some(r.due_at.as_str()) {
            return Err(TIME_CHANGED.into());
        }
        updates.push(r);
    }
    let mut ids = Vec::with_capacity(updates.len());
    for r in updates {
        let id = db::upsert_reminder(&tx, &r).map_err(err)?;
        if pause {
            let ver = tx.query_row("SELECT ver FROM reminders WHERE id=?1", [id], |row| row.get(0)).map_err(err)?;
            saved.insert(r.uid, (tag.to_owned(), ver));
        } else {
            saved.remove(&r.uid);
        }
        ids.push(id);
    }
    if saved.is_empty() {
        clear_hints(&tx).map_err(err)?;
    } else {
        db::kv_set(&tx, HINTS, &serde_json::to_string(&saved).map_err(err)?).map_err(err)?;
    }
    tx.commit().map_err(err)?;
    Ok(ids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::{get_reminder, upsert_reminder, Reminder, Repeat};
    use crate::export::tests::{export_to, temp};

    fn cycle(uid: &str) -> Reminder {
        Reminder {
            uid: uid.into(), title: uid.into(), tag: Some("work".into()), due_at: "2099-01-01 09:00".into(),
            repeat: Repeat { kind: "daily".into(), ..Default::default() }, ..Default::default()
        }
    }

    fn pick(c: &Connection, uid: &str) -> Selected {
        let ver = c.query_row("SELECT ver FROM reminders WHERE uid=?1", [uid], |r| r.get(0)).unwrap();
        Selected { uid: uid.into(), ver, next_at: None }
    }

    fn confirm(e: &Entry) -> Selected {
        Selected { uid: e.uid.clone(), ver: e.ver.clone(), next_at: e.next_at.clone() }
    }

    #[test]
    fn preview_and_commit_check_membership_and_version() {
        let c = db::open(&temp("batch-check")).unwrap();
        let id = upsert_reminder(&c, &cycle("ok")).unwrap();
        for r in [
            Reminder { tag: Some("life".into()), ..cycle("other") },
            Reminder { done: true, ..cycle("done") },
            Reminder { repeat: Repeat::default(), ..cycle("once") },
            Reminder { due_at: db::NO_DATE.into(), ..cycle("undated") },
            Reminder { started_at: Some("2026-12-29 07:00:00".into()), ..cycle("running") },
            Reminder { snoozed_until: Some(db::NO_DATE.into()), ..cycle("paused") },
        ] {
            upsert_reminder(&c, &r).unwrap();
        }
        let deleted = upsert_reminder(&c, &cycle("deleted")).unwrap();
        db::delete_reminder(&c, deleted).unwrap();
        let items = preview(&c, "work").unwrap();
        assert_eq!(items.len(), 3);
        assert!(items.iter().all(|e| !e.suggested && e.id == e.reminder.id && e.uid == e.reminder.uid));
        assert!(items.iter().any(|e| e.uid == "running" && e.next_at.is_none()));
        assert!(items.iter().any(|e| e.uid == "paused" && e.next_at.as_deref() == Some("2099-01-01 09:00")));
        assert!(apply(&c, "work", true, &[]).is_err());
        for uid in ["other", "done", "once", "undated", "running", "paused", "deleted", "ok"] {
            assert_eq!(apply(&c, "work", true, &[pick(&c, "ok"), pick(&c, uid)]).unwrap_err(), CHANGED);
        }
        let old = pick(&c, "ok");
        let mut r = get_reminder(&c, id).unwrap().unwrap();
        r.urgent = true;
        upsert_reminder(&c, &r).unwrap();
        assert_eq!(apply(&c, "work", true, &[old]).unwrap_err(), CHANGED);
        assert!(!get_reminder(&c, id).unwrap().unwrap().paused());
        assert!(hints(&c).is_empty());
    }

    #[test]
    fn resume_across_due_time_requires_fresh_confirmation_for_the_whole_batch() {
        let c = db::open(&temp("batch-expired")).unwrap();
        let before = db::parse_dt("2026-12-29 08:59").unwrap();
        let after = db::parse_dt("2026-12-29 09:01").unwrap();
        for (uid, due) in [("later", "2026-12-28 10:00"), ("nine", "2026-12-28 09:00")] {
            upsert_reminder(&c, &Reminder { due_at: due.into(), ..cycle(uid) }).unwrap();
        }
        apply(&c, "work", true, &[pick(&c, "later"), pick(&c, "nine")]).unwrap();
        let saved = hints(&c);
        let preview = preview_at(&c, "work", before).unwrap();
        let chosen: Vec<_> = preview.iter().map(confirm).collect();
        // 先核对未过期的 10 点，再遇到过期的 9 点，两条都不能写入。
        assert_eq!(chosen[0].next_at.as_deref(), Some("2026-12-29 10:00"));
        assert_eq!(chosen[1].next_at.as_deref(), Some("2026-12-29 09:00"));
        assert_eq!(apply_with_clock(&c, "work", false, &chosen, || after).unwrap_err(), TIME_CHANGED);
        assert_eq!(hints(&c), saved);
        let fresh = preview_at(&c, "work", after).unwrap();
        assert_eq!(fresh.len(), 2);
        for (old, new) in preview.iter().zip(&fresh) {
            assert!(new.reminder.paused() && new.suggested);
            assert_eq!(new.ver, old.ver);
            assert_eq!(new.reminder.due_at, old.reminder.due_at);
        }
        assert_eq!(fresh[0].next_at, preview[0].next_at);
        assert_eq!(fresh[1].next_at.as_deref(), Some("2026-12-30 09:00"));
        let confirmed: Vec<_> = fresh.iter().map(confirm).collect();
        let ids = apply_with_clock(&c, "work", false, &confirmed, || after).unwrap();
        assert_eq!(ids.len(), 2);
        for entry in fresh {
            let r = get_reminder(&c, entry.id).unwrap().unwrap();
            assert!(!r.paused());
            assert_eq!(Some(r.due_at), entry.next_at);
        }
        assert!(hints(&c).is_empty());
    }

    #[test]
    fn omitted_next_time_is_only_valid_for_pause() {
        let c = db::open(&temp("batch-missing-time")).unwrap();
        let id = upsert_reminder(&c, &cycle("a")).unwrap();
        let without_time = || serde_json::from_value::<Selected>(serde_json::json!({
            "uid": "a", "ver": pick(&c, "a").ver,
        })).unwrap();
        apply(&c, "work", true, &[without_time()]).unwrap();
        assert_eq!(apply(&c, "work", false, &[without_time()]).unwrap_err(), TIME_CHANGED);
        assert!(get_reminder(&c, id).unwrap().unwrap().paused());
        assert_eq!(hints(&c).len(), 1);
    }

    #[test]
    fn only_unchanged_local_batches_are_preselected_across_restarts() {
        let dir = temp("batch-restart");
        let c = db::open(&dir).unwrap();
        let a = upsert_reminder(&c, &Reminder {
            state: db::ST_SHOW, snooze_count: 1, snoozed_until: Some("2099-01-01 09:30".into()),
            only_on: vec!["office".into()], urgent: true, ..cycle("a")
        }).unwrap();
        let b = upsert_reminder(&c, &Reminder { state: db::ST_HELD, ..cycle("b") }).unwrap();
        upsert_reminder(&c, &Reminder { snoozed_until: Some(db::NO_DATE.into()), ..cycle("manual") }).unwrap();
        for (uid, id) in [("a", a), ("b", b)] {
            assert_eq!(apply(&c, "work", true, &[pick(&c, uid)]).unwrap(), vec![id]);
        }
        assert!(db::held(&c).unwrap().is_empty() && db::queue(&c).unwrap().is_empty());
        drop(c);
        let c = db::open(&dir).unwrap();
        let items = preview(&c, "work").unwrap();
        assert_eq!(items.iter().filter(|e| e.suggested).count(), 2);
        assert!(items.iter().any(|e| e.uid == "manual" && !e.suggested));
        // 同步来的修改仍保留暂停状态，只是版本变了。
        c.execute("UPDATE reminders SET ver='changed-on-phone' WHERE uid='b'", []).unwrap();
        let eligible: Vec<_> = preview(&c, "work").unwrap().into_iter().filter(|e| e.suggested).collect();
        assert_eq!(eligible.len(), 1);
        assert_eq!(eligible[0].uid, "a");
        apply(&c, "work", false, &[confirm(&eligible[0])]).unwrap();
        let r = get_reminder(&c, a).unwrap().unwrap();
        assert!(!r.paused() && r.urgent && r.snooze_count == 0);
        assert_eq!(r.only_on, ["office"]);
        assert_eq!(r.due_at, "2099-01-01 09:00");
        assert!(get_reminder(&c, b).unwrap().unwrap().paused());
        assert!(hints(&c).is_empty());
    }

    #[test]
    fn one_failed_write_rolls_back_the_queue_and_hints() {
        let c = db::open(&temp("batch-fail")).unwrap();
        upsert_reminder(&c, &Reminder { state: db::ST_SHOW, ..cycle("a") }).unwrap();
        upsert_reminder(&c, &cycle("b")).unwrap();
        c.execute_batch("CREATE TEMP TRIGGER fail_b BEFORE UPDATE ON reminders WHEN OLD.uid='b'
                         BEGIN SELECT RAISE(ABORT, 'write failed'); END;").unwrap();
        let chosen = [pick(&c, "a"), pick(&c, "b")];
        assert!(apply(&c, "work", true, &chosen).is_err());
        assert_eq!(db::queue(&c).unwrap().len(), 1);
        assert!(hints(&c).is_empty());
        c.execute_batch("DROP TRIGGER fail_b").unwrap();
        apply(&c, "work", true, &chosen).unwrap();
        assert_eq!(hints(&c).len(), 2);
    }

    #[test]
    fn invalid_next_time_does_not_block_other_previews() {
        let c = db::open(&temp("batch-invalid")).unwrap();
        let now = db::parse_dt("2026-12-29 08:59").unwrap();
        for (uid, due) in [("ok", "2000-01-01 08:00"), ("bad", "bad date")] {
            upsert_reminder(&c, &Reminder { due_at: due.into(), snoozed_until: Some(db::NO_DATE.into()), ..cycle(uid) }).unwrap();
        }
        let items = preview_at(&c, "work", now).unwrap();
        let ok = items.iter().find(|e| e.uid == "ok").unwrap();
        let bad = items.iter().find(|e| e.uid == "bad").unwrap();
        assert_eq!(ok.next_at.as_deref(), Some("2026-12-30 08:00"));
        assert!(bad.next_at.is_none() && !bad.suggested);
        assert!(apply_with_clock(&c, "work", false, &[confirm(ok), confirm(bad)], || now).is_err());
        assert!(preview(&c, "work").unwrap().iter().all(|e| e.reminder.paused()));
        apply_with_clock(&c, "work", false, &[confirm(ok)], || now).unwrap();
        let r = get_reminder(&c, ok.id).unwrap().unwrap();
        assert!(!r.paused() && r.due_at == "2026-12-30 08:00");
    }

    #[test]
    fn imports_and_replacing_synced_data_drop_local_suggestions() {
        let dir = temp("batch-restore");
        let c = db::open(&dir).unwrap();
        upsert_reminder(&c, &cycle("a")).unwrap();
        let zip = dir.join("paused.zip");
        for replace in [false, true] {
            apply(&c, "work", true, &[pick(&c, "a")]).unwrap();
            assert!(preview(&c, "work").unwrap()[0].suggested);
            export_to(&c, &dir, &zip);
            crate::restore::restore(&c, &dir, &zip, replace).unwrap();
            let item = preview(&c, "work").unwrap().remove(0);
            assert!(item.reminder.paused() && !item.suggested);
            apply(&c, "work", false, &[confirm(&item)]).unwrap();
        }
    }
}
