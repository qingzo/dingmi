//! 便携版只认程序旁边的目录。模式在单实例检查前确定，建目录和开库在检查通过之后。
use crate::{db, location, AppState};
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    OnceLock,
};
use tauri::Manager;

const FRESH: &str = "dingmi-portable-v1";
const MARKER: &str = "portable.ini";
const ID: &str = ".dingmi-id";
const MISSING: &str =
    "便携数据不完整。请检查原来的 U 盘和 data 文件夹，或从完整备份恢复。没有新建数据库。";
static DIR: OnceLock<PathBuf> = OnceLock::new();
static FAILED: AtomicBool = AtomicBool::new(false);
static TEMP: OnceLock<PathBuf> = OnceLock::new();
static SESSION: OnceLock<Session> = OnceLock::new();

pub fn dir() -> Option<&'static PathBuf> {
    DIR.get()
}
pub fn active() -> bool {
    dir().is_some()
}
pub fn failed() -> bool {
    FAILED.load(Ordering::Relaxed)
}

pub fn alert(msg: &str) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING};
        let text: Vec<u16> = msg.encode_utf16().chain([0]).collect();
        let title: Vec<u16> = "叮咪".encode_utf16().chain([0]).collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_ICONWARNING,
            );
        }
    }
    #[cfg(not(windows))]
    eprintln!("{msg}");
}

fn detect(exe: &Path) -> Result<Option<PathBuf>, String> {
    let root = exe.parent().ok_or("找不到程序目录")?;
    let data = root.join("data");
    let named = exe
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case("dingmi-portable.exe"));
    let marked = root.join(MARKER).try_exists().map_err(io_error)?;
    if named && marked {
        Ok(Some(data))
    } else if named || marked || data.join(ID).exists() {
        Err("便携版需要同一目录下的 dingmi-portable.exe 和 portable.ini。请核对文件名，保留原有 data 文件夹。".into())
    } else {
        Ok(None)
    }
}

pub fn init() -> Result<(), String> {
    if let Some(data) = detect(&std::env::current_exe().map_err(io_error)?)? {
        #[cfg(windows)]
        if other_instance(&data) {
            return Err(
                "已有另一份叮咪在运行。请先在任务栏托盘中退出它，再打开这份便携版。".into(),
            );
        }
        DIR.set(data).map_err(|_| "便携版已初始化")?;
    }
    Ok(())
}

/// 1.0.15 的单实例回调会无条件打开安装版。向它转发之前先检查同一会话里的
/// Tauri 单实例窗口。只有当前目录也被占用时，才交给插件唤起原窗口。
#[cfg(windows)]
fn other_instance(data: &Path) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::FindWindowW;
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<_>>();
    let class = wide("app.dingmi-sic");
    let name = wide("app.dingmi-siw");
    if unsafe { FindWindowW(class.as_ptr(), name.as_ptr()) }.is_null() {
        return false;
    }
    !File::open(data.join(".lock"))
        .is_ok_and(|f| matches!(f.try_lock_shared(), Err(std::fs::TryLockError::WouldBlock)))
}

pub fn io_error(e: std::io::Error) -> String {
    if !active() {
        return format!("无法读写文件。请检查磁盘权限和可用空间。\n{e}");
    }
    if SESSION.get().is_some() {
        if matches!(
            e.kind(),
            std::io::ErrorKind::StorageFull | std::io::ErrorKind::ReadOnlyFilesystem
        ) || matches!(
            e.raw_os_error(),
            Some(19 | 21 | 23 | 29 | 39 | 112 | 1117 | 1167)
        ) {
            FAILED.store(true, Ordering::SeqCst);
        } else {
            let _ = check();
        }
    }
    format!("无法读写便携版文件夹。请确认已完整解压，磁盘可写、空间充足。\n{e}")
}

fn local(dir: &Path) -> bool {
    if location::cloud(dir) {
        return false;
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let path = dir.to_string_lossy();
        let path = path.strip_prefix(r"\\?\").unwrap_or(&path);
        if path.starts_with(r"\\") || path.starts_with("UNC\\") {
            return false;
        }
        let root: Vec<_> = path
            .chars()
            .take(3)
            .collect::<String>()
            .encode_utf16()
            .chain([0])
            .collect();
        if unsafe { GetDriveTypeW(root.as_ptr()) } == 4 {
            return false;
        }
    }
    true
}

struct Session {
    _lock: File,
    id: String,
    marker: PathBuf,
}

impl Session {
    fn acquire(dir: &Path, version: &str) -> Result<Self, String> {
        let root = dir.parent().ok_or(MISSING)?;
        let marker = root.join(MARKER);
        let raw = fs::read_to_string(&marker).map_err(io_error)?;
        let mut fields = raw.split_whitespace();
        if fields.next() != Some(FRESH) {
            return Err("portable.ini 不是支持的便携版标记，请恢复原文件。".into());
        }
        let expected = fields.next();
        let old = fields.next();
        if !local(root) {
            return Err(
                "请将便携版解压到本地磁盘或 U 盘，不能在网络共享和网盘同步目录直接运行。".into(),
            );
        }
        if location::free_space(root).is_some_and(|n| n < 1024 * 1024) {
            return Err("可用空间不足，请清理磁盘后重试。".into());
        }
        let new = !dir.try_exists().map_err(io_error)?;
        if new && expected.is_some() {
            return Err(MISSING.into());
        }
        if new {
            fs::create_dir(dir).map_err(io_error)?;
        }
        // 不跟随 data 或其关键子目录的目录联接，避免意外指到安装版。
        for p in [
            dir.to_owned(),
            dir.join("dingmi.db"),
            dir.join("attachments"),
            dir.join("sounds"),
            dir.join("backups"),
            dir.join("WebView2"),
            dir.join("icons"),
            dir.join("logs"),
            dir.join("temp"),
        ] {
            if p.try_exists().map_err(io_error)?
                && p.canonicalize().map_err(io_error)?
                    != p.parent()
                        .unwrap()
                        .canonicalize()
                        .map_err(io_error)?
                        .join(p.file_name().unwrap())
            {
                return Err("便携版的数据不能指向其他目录，请复制完整的 data 文件夹。".into());
            }
        }
        let db_path = dir.join("dingmi.db");
        let id = if new {
            uuid::Uuid::new_v4().to_string()
        } else {
            let id = fs::read_to_string(dir.join(ID)).map_err(|_| MISSING)?;
            if uuid::Uuid::parse_str(&id).is_err()
                || expected.is_some_and(|e| e != id)
                || !db_path.is_file()
            {
                return Err(MISSING.into());
            }
            id
        };
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join(".lock"))
            .map_err(io_error)?;
        lock.try_lock()
            .map_err(|_| "这份便携数据正在使用，或磁盘不支持文件锁。请先退出另一份叮咪。")?;
        lock.set_len(0).map_err(io_error)?;
        if !new {
            let c = rusqlite::Connection::open_with_flags(
                &db_path,
                rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
            )
            .map_err(|e| e.to_string())?;
            if db::kv_get(&c, "portable_id").as_deref() != Some(id.as_str()) {
                return Err(MISSING.into());
            }
            let previous = db::kv_get(&c, "portable_version");
            if let Some(v) = previous.as_deref().or(old).filter(|v| *v != version) {
                if crate::update::newer(v, version) {
                    return Err("这份数据由新版叮咪保存，请使用新版便携程序打开。".into());
                }
                let name = format!("便携版升级前-{}", uuid::Uuid::new_v4().simple());
                db::snapshot(&c, dir, &name)
                    .map_err(|e| format!("升级前备份失败，已停止升级。{e}"))?;
            }
        }
        if new {
            fs::write(dir.join(ID), &id).map_err(io_error)?;
        }
        Ok(Self {
            _lock: lock,
            id,
            marker,
        })
    }

    fn commit(&self, conn: &rusqlite::Connection, version: &str) -> Result<(), String> {
        let content = format!("{FRESH} {} {version}\n", self.id);
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        db::kv_set(&tx, "portable_id", &self.id).map_err(|e| e.to_string())?;
        db::kv_set(&tx, "portable_version", version).map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        if fs::read_to_string(&self.marker).ok().as_deref() != Some(&content) {
            let tmp = self.marker.with_extension("ini.tmp");
            fs::write(&tmp, content).map_err(io_error)?;
            fs::rename(tmp, &self.marker).map_err(io_error)?;
        }
        Ok(())
    }

    fn present(&self, data: &Path) -> bool {
        data.join("dingmi.db").is_file()
            && fs::read_to_string(data.join(ID)).is_ok_and(|v| v == self.id)
    }
}

pub fn open(data: &Path) -> Result<rusqlite::Connection, String> {
    let version = env!("CARGO_PKG_VERSION");
    let session = Session::acquire(data, version)?;
    let conn =
        db::open(data).map_err(|e| format!("无法打开便携数据库，请检查磁盘或恢复备份。\n{e}"))?;
    session.commit(&conn, version)?;
    SESSION.set(session).map_err(|_| "便携版已在运行")?;
    check()?;
    // 也覆盖后台任务和已经进入命令的事务。钩子中只检查文件系统，不再进入 SQLite。
    conn.commit_hook(Some(|| check().is_err()));
    let root = data.join("temp");
    fs::create_dir_all(&root).map_err(io_error)?;
    cleanup_sessions(&root);
    let temp = root.join(format!("dingmi-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&temp).map_err(io_error)?;
    TEMP.set(temp).map_err(|_| "临时目录已初始化")?;
    Ok(conn)
}

// 虚拟设备不写入 devices，防止导出时把便携实例当成另一台同步电脑。
pub fn include_device(devices: &mut Vec<db::Device>, id: &str) {
    devices.retain(|d| d.uid != id);
    devices.insert(
        0,
        db::Device {
            uid: id.into(),
            name: "这份便携版".into(),
            me: true,
        },
    );
}

pub fn temp(kind: &str) -> Option<PathBuf> {
    TEMP.get().map(|p| p.join(kind))
}

// 只认叮咪创建的会话名，其他文件夹不动。外部程序占用时下次再试。
fn cleanup_sessions(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        if !name
            .to_str()
            .and_then(|s| s.strip_prefix("dingmi-"))
            .is_some_and(|s| uuid::Uuid::parse_str(s).is_ok_and(|u| u.to_string() == s))
        {
            continue;
        }
        if check().is_err() {
            return;
        }
        if entry.file_type().is_ok_and(|k| k.is_dir()) {
            let _ = fs::remove_dir_all(entry.path());
        }
    }
}

const UNAVAILABLE: &str = "便携数据不可用，已停写。请复制未保存文字，检查原盘后重开叮咪。";

pub fn check() -> Result<(), String> {
    if failed() {
        return Err(UNAVAILABLE.into());
    }
    if let (Some(data), Some(session)) = (dir(), SESSION.get()) {
        if !session.present(data) || location::free_space(data).is_some_and(|n| n < 1024 * 1024) {
            FAILED.store(true, Ordering::SeqCst);
            return Err(UNAVAILABLE.into());
        }
    }
    Ok(())
}

pub fn sql_error(e: &rusqlite::Error) {
    use rusqlite::ErrorCode::{DiskFull, ReadOnly, SystemIoFailure};
    if active()
        && matches!(
            e.sqlite_error_code(),
            Some(DiskFull | ReadOnly | SystemIoFailure)
        )
    {
        FAILED.store(true, Ordering::SeqCst);
    }
}

pub fn watch(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        if check().is_err() {
            let st = app.state::<AppState>();
            let _ = st.db.lock().unwrap().execute_batch("PRAGMA query_only=ON");
            alert("便携数据目录已断开、数据发生变化或磁盘空间不足。已停止写入，最近修改可能未保存。请复制仍可见的文字，从托盘退出，检查原磁盘再重新打开。");
            break;
        }
    });
}

/// 安装版、便携版退出都要等候编辑器。异常拔盘时仅允许用户明确放弃。
pub fn exit(app: &tauri::AppHandle) {
    static EXITING: AtomicBool = AtomicBool::new(false);
    if EXITING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = crate::editors::prepare(&app).await;
        if let Err(msg) = &result {
            if failed() {
                if confirm_discard() {
                    app.exit(0);
                }
            } else {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                }
                alert(msg);
            }
            EXITING.store(false, Ordering::SeqCst);
            return;
        }
        if active() && !failed() {
            let st = app.state::<AppState>();
            if check().is_err() {
                EXITING.store(false, Ordering::SeqCst);
                return;
            }
            let saved = {
                let c = st.db.lock().unwrap();
                crate::conversion::recover(&c, &st.data_dir);
                c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
                    r.get::<_, i64>(0)
                })
            };
            if !matches!(saved, Ok(0)) {
                EXITING.store(false, Ordering::SeqCst);
                alert("写入还没有完成，请先不要拔盘。请检查磁盘或等备份结束后再退出。");
                return;
            }
        }
        if let Some(temp) = TEMP.get() {
            if check().is_ok() {
                let _ = fs::remove_dir_all(temp);
            }
        }
        app.exit(0);
    });
}

fn confirm_discard() -> bool {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MessageBoxW, IDYES, MB_DEFBUTTON2, MB_ICONWARNING, MB_YESNO,
        };
        let text: Vec<_> =
            "便携盘不可用，未保存的修改会丢失。已复制重要内容，仍要放弃修改并退出吗？"
                .encode_utf16()
                .chain([0])
                .collect();
        let title: Vec<_> = "叮咪".encode_utf16().chain([0]).collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                text.as_ptr(),
                title.as_ptr(),
                MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
            ) == IDYES
        }
    }
    #[cfg(not(windows))]
    {
        false
    }
}

type Invoke = tauri::ipc::Invoke<tauri::Wry>;

pub fn guard(dispatch: fn(Invoke) -> bool) -> impl Fn(Invoke) -> bool {
    move |invoke| {
        if let Some(msg) = blocked(invoke.message.command()) {
            invoke.resolver.reject(msg);
            true
        } else {
            dispatch(invoke)
        }
    }
}

fn blocked(cmd: &str) -> Option<&'static str> {
    if !active() {
        return None;
    }
    if failed() && !matches!(cmd, "portable_exit" | "copy_text") {
        return Some(UNAVAILABLE);
    }
    if cmd != "sync_status"
        && cmd != "backup_status"
        && (["sync_", "official_", "backup_", "phone_", "pc_"]
            .iter()
            .any(|p| cmd.starts_with(p))
            || matches!(
                cmd,
                "data_dir_move"
                    | "data_dir_home_check"
                    | "data_dir_pick"
                    | "everything_enable"
                    | "everything_disable"
            ))
    {
        return Some("便携试用版仅使用本地数据，不能更改此项。");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identity_changed_during_transaction_blocks_commit() {
        let root = crate::export::tests::temp("changed");
        fs::write(root.join(MARKER), FRESH).unwrap();
        let data = root.join("data");
        let session = Session::acquire(&data, "1.0.16").unwrap();
        let c = db::open(&data).unwrap();
        session.commit(&c, "1.0.16").unwrap();
        let path = data.clone();
        c.commit_hook(Some(move || !session.present(&path)));
        let tx = c.unchecked_transaction().unwrap();
        db::kv_set(&tx, "test_key", "no").unwrap();
        fs::write(data.join(ID), db::new_uid()).unwrap();
        assert!(tx.commit().is_err());
        assert!(db::kv_get(&c, "test_key").is_none());
        drop(c);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn cleanup_only_removes_old_sessions() {
        let root = crate::export::tests::temp("cleanup");
        let dir = root.join(format!("dingmi-{}", db::new_uid()));
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("private"), b"temp").unwrap();
        fs::create_dir(root.join("dingmi-mine")).unwrap();
        fs::write(root.join("other"), b"other").unwrap();
        cleanup_sessions(&root);
        assert!(!dir.exists());
        assert!(root.join("dingmi-mine").is_dir());
        assert!(root.join("other").is_file());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn virtual_device_is_unique_and_preserves_imported_ids() {
        let mut devices = vec![db::Device {
            uid: "original".into(),
            name: "电脑".into(),
            me: false,
        }];
        include_device(&mut devices, "portable");
        include_device(&mut devices, "portable");
        assert_eq!(devices.len(), 2);
        assert!(devices[0].me);
        assert_eq!(devices[1].uid, "original");
    }

    #[test]
    fn notes_and_files_follow_the_same_portable_database() {
        let root = crate::export::tests::temp("portable");
        let a = root.join("电脑 A");
        let b = root.join("电脑 B");
        fs::create_dir(&a).unwrap();
        fs::write(a.join(MARKER), FRESH).unwrap();
        let data = a.join("data");
        let session = Session::acquire(&data, "1.0.16").unwrap();
        let conn = db::open(&data).unwrap();
        session.commit(&conn, "1.0.16").unwrap();
        let device = db::device_id(&conn).unwrap();
        let file = db::save_file(&conn, &data, "image/png", "", b"test-pic", None, None).unwrap();
        let note = db::Note {
            title: "出差".into(),
            body: format!("![](att:{file})"),
            ..Default::default()
        };
        let id = db::upsert_note(&conn, &note).unwrap();
        let r = db::Reminder {
            title: "带相机".into(),
            due_at: "2099-01-01 09:00".into(),
            only_on: vec![device.clone()],
            repeat: db::Repeat {
                kind: "daily".into(),
                ..Default::default()
            },
            ..Default::default()
        };
        db::upsert_reminder(&conn, &r).unwrap();
        drop(conn);
        drop(session);
        fs::rename(&a, &b).unwrap();
        {
            let data = b.join("data");
            let _session = Session::acquire(&data, "1.0.16").unwrap();
            let conn = db::open(&data).unwrap();
            assert_eq!(db::device_id(&conn).unwrap(), device);
            assert_eq!(
                fs::read(db::attachment_dir(&data).join(&file)).unwrap(),
                b"test-pic"
            );
            let mut edit = db::get_note(&conn, id).unwrap().unwrap();
            edit.body.push_str("在 B 修改");
            db::upsert_note(&conn, &edit).unwrap();
            assert_eq!(
                db::due_now(&conn, "2099-01-01 09:00", &device)
                    .unwrap()
                    .len(),
                1
            );
        }
        fs::rename(&b, &a).unwrap();
        {
            let s = Session::acquire(&data, "1.0.16").unwrap();
            let conn = db::open(&data).unwrap();
            assert_eq!(
                db::get_note(&conn, id).unwrap().unwrap().body,
                format!("![](att:{file})在 B 修改")
            );
            assert!(s.present(&data));
            fs::write(data.join(ID), uuid::Uuid::new_v4().to_string()).unwrap();
            assert!(!s.present(&data));
        }
        assert!(Session::acquire(&data, "1.0.16").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn roundtrip_and_fail_closed() {
        let root = std::env::temp_dir().join(format!("dingmi-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let exe = root.join("dingmi-portable.exe");
        assert!(detect(&exe).is_err());
        assert!(detect(&root.join("dingmi.exe")).unwrap().is_none());
        fs::write(root.join(MARKER), FRESH).unwrap();
        let data = detect(&exe).unwrap().unwrap();
        let s = Session::acquire(&data, "1.0.16").unwrap();
        let db = db::open(&data).unwrap();
        s.commit(&db, "1.0.16").unwrap();
        assert!(Session::acquire(&data, "1.0.16").is_err());
        drop(db);
        drop(s);
        let moved = root.with_extension("换盘");
        fs::rename(&root, &moved).unwrap();
        let dir = moved.join("data");
        assert!(Session::acquire(&dir, "1.0.15").is_err());
        fs::write(moved.join(MARKER), FRESH).unwrap();
        let s = Session::acquire(&dir, "1.0.17").unwrap();
        assert!(dir.join("backups").read_dir().unwrap().next().is_some());
        assert!(s.present(&dir));
        drop(s);
        fs::remove_file(dir.join("dingmi.db")).unwrap();
        assert!(Session::acquire(&dir, "1.0.17").is_err());
        assert!(!dir.join("dingmi.db").exists());
        fs::remove_dir_all(moved).unwrap();
    }
}
