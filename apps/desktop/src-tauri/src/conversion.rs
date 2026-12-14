//! 图片先暂存，不提前修改原待办。写入后遗留的标记用于在下次启动时对照数据库清理。
use crate::{clock, db, err, portable};
use rusqlite::{params, Connection, OptionalExtension};
use sha2::{Digest, Sha256};
use std::{fs, path::Path};
use uuid::Uuid;

#[derive(serde::Deserialize)]
pub struct Image {
    token: String,
    name: String,
    mime: String,
}

pub fn stage(data: &Path, bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() > db::MAX_ATTACHMENT {
        return Err("请选用 50 MB 以内的图片".into());
    }
    portable::check()?;
    let dir = db::attachment_dir(data);
    fs::create_dir_all(&dir).map_err(portable::io_error)?;
    let token = db::new_uid();
    fs::write(dir.join(format!(".convert-{token}.part")), bytes).map_err(portable::io_error)?;
    Ok(token)
}

fn valid(token: &str) -> bool {
    Uuid::parse_str(token).is_ok_and(|id| id.to_string() == token)
}

// 仅删除本程序命名的暂存文件。已提交但来不及清标记时，保留数据库引用的文件。
fn finish(c: &Connection, dir: &Path, file: &str) {
    if portable::check().is_err() {
        return;
    }
    let Ok(used) = c.query_row(
        "SELECT EXISTS(SELECT 1 FROM attachments WHERE file=?1)",
        [file],
        |r| r.get::<_, bool>(0),
    ) else {
        return;
    };
    if !used {
        if let Err(e) = fs::remove_file(dir.join(file)) {
            if e.kind() != std::io::ErrorKind::NotFound {
                return;
            }
        }
    }
    let _ = fs::remove_file(dir.join(format!(".convert-{file}.pending")));
}

pub fn recover(c: &Connection, data: &Path) {
    let dir = db::attachment_dir(data);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(rest) = name.to_str().and_then(|n| n.strip_prefix(".convert-")) else {
            continue;
        };
        if let Some(file) = rest.strip_suffix(".pending") {
            if db::valid_att_file(file) && file.split_once('.').is_some_and(|(uid, _)| valid(uid)) {
                finish(c, &dir, file);
            }
        } else if rest.strip_suffix(".part").is_some_and(valid) && portable::check().is_ok() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn convert(
    c: &Connection,
    data: &Path,
    expected: &db::Reminder,
    title: &str,
    body: &str,
    tag: Option<&str>,
    mut removed: Vec<String>,
    additions: &[Image],
) -> Result<db::Note, String> {
    let dir = db::attachment_dir(data);
    let mut moved = vec![];
    let result = (|| {
        portable::check()?;
        let tx = c.unchecked_transaction().map_err(err)?;
        let r = db::get_reminder(&tx, expected.id)
            .map_err(err)?
            .ok_or("找不到这条待办")?;
        if r.uid != expected.uid
            || r.title != expected.title
            || r.detail != expected.detail
            || r.pics != expected.pics
            || r.tag != expected.tag
            || r.updated_at != expected.updated_at
        {
            return Err("待办已在别处修改，请核对后再转换".into());
        }
        for img in additions {
            if !valid(&img.token) || !img.mime.starts_with("image/") {
                return Err("图片暂存信息无效".into());
            }
            let part = dir.join(format!(".convert-{}.part", img.token));
            let bytes = fs::read(&part).map_err(portable::io_error)?;
            if bytes.is_empty() || bytes.len() > db::MAX_ATTACHMENT {
                return Err("图片暂存文件不完整".into());
            }
            let sha = format!("{:x}", Sha256::digest(&bytes));
            let old = tx
                .query_row(
                    "SELECT file FROM attachments WHERE reminder_uid=?1 AND sha256=?2 AND purged=0",
                    params![r.uid, sha],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(err)?;
            if let Some(old) = old {
                removed.retain(|f| f != &old);
                continue;
            }
            let name = db::clean_file_name(&img.name);
            let uid = db::new_uid();
            let file = format!("{uid}.{}", db::ext_for(&img.mime, &name));
            portable::check()?;
            fs::write(dir.join(format!(".convert-{file}.pending")), [])
                .map_err(portable::io_error)?;
            moved.push(file.clone());
            fs::rename(&part, dir.join(&file)).map_err(portable::io_error)?;
            tx.execute("INSERT INTO attachments(uid,file,mime,size,sha256,reminder_uid,created_at,ver,name)
                VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)", params![uid,file,img.mime,bytes.len() as i64,sha,r.uid,db::now_sec(),clock::next(),name]).map_err(err)?;
        }
        let note = db::convert_reminder(&tx, r.id, title, body, tag, &removed)
            .map_err(err)?
            .ok_or("待办已删除")?;
        portable::check()?;
        tx.commit().map_err(err)?;
        Ok(note)
    })();
    for file in moved {
        finish(c, &dir, &file);
    }
    for img in additions.iter().filter(|img| valid(&img.token)) {
        if portable::check().is_err() {
            break;
        }
        let _ = fs::remove_file(dir.join(format!(".convert-{}.part", img.token)));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn add(root: &Path, bytes: &[u8]) -> Image {
        Image {
            token: stage(root, bytes).unwrap(),
            name: "图.png".into(),
            mime: "image/png".into(),
        }
    }

    #[test]
    fn failed_insert_rolls_back_original_pics_and_discards_staged_files() {
        let root = crate::export::tests::temp("rollback");
        let c = db::open(&root).unwrap();
        let id = db::upsert_reminder(
            &c,
            &db::Reminder {
                title: "原文".into(),
                due_at: db::NO_DATE.into(),
                ..Default::default()
            },
        )
        .unwrap();
        let uid = db::get_reminder(&c, id).unwrap().unwrap().uid;
        let file = db::save_reminder_pic(&c, &root, "image/png", "旧.png", b"old", &uid).unwrap();
        let r = db::get_reminder(&c, id).unwrap().unwrap();
        let dir = db::attachment_dir(&root);
        c.execute_batch("CREATE TEMP TRIGGER fail BEFORE INSERT ON notes BEGIN SELECT RAISE(ABORT, 'test rollback'); END").unwrap();
        let error = convert(
            &c,
            &root,
            &r,
            "标题",
            "改了",
            None,
            vec![file.clone()],
            &[add(&root, b"new")],
        )
        .unwrap_err();
        assert!(error.contains("test rollback"), "{error}");
        assert_eq!(
            db::get_reminder(&c, id).unwrap().unwrap().pics,
            vec![file.clone()]
        );
        assert_eq!(fs::read(dir.join(&file)).unwrap(), b"old");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        c.execute_batch("DROP TRIGGER fail").unwrap();
        let note = convert(
            &c,
            &root,
            &r,
            "标题",
            "最后一行",
            None,
            vec![file.clone()],
            &[add(&root, b"old"), add(&root, b"new"), add(&root, b"new")],
        )
        .unwrap();
        assert!(note.body.starts_with("最后一行") && note.body.contains(&file));
        assert_eq!(note.body.matches("att:").count(), 2);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        assert!(db::get_reminder(&c, id).unwrap().is_none());
        drop(c);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn recovery_checks_references_and_ignores_unrecognized_names() {
        let root = crate::export::tests::temp("recover");
        let c = db::open(&root).unwrap();
        let dir = db::attachment_dir(&root);
        let file = db::save_file(&c, &root, "image/png", "", b"kept", None, None).unwrap();
        let orphan = format!("{}.png", db::new_uid());
        fs::write(dir.join(&orphan), b"lost").unwrap();
        for f in [&file, &orphan] {
            fs::write(dir.join(format!(".convert-{f}.pending")), []).unwrap();
        }
        let _ = add(&root, b"part");
        fs::write(dir.join(".convert-mine.part"), b"mine").unwrap();
        assert!(!valid("../a"));
        recover(&c, &root);
        assert_eq!(fs::read(dir.join(&file)).unwrap(), b"kept");
        assert!(dir.join(".convert-mine.part").is_file());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);
        drop(c);
        fs::remove_dir_all(root).unwrap();
    }
}
