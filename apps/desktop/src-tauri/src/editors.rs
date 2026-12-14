//! 同步编辑器内容，等待期间不持有数据库或窗口锁。失败时释放所有窗口。
use std::collections::HashSet;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Listener, Manager};

pub struct Saved {
    app: AppHandle,
    token: String,
    listener: tauri::EventId,
}

impl Drop for Saved {
    fn drop(&mut self) {
        self.app.unlisten(self.listener);
        let _ = self.app.emit("editor-release", &self.token);
    }
}

pub async fn prepare(app: &AppHandle) -> Result<Saved, String> {
    let labels = app
        .webview_windows()
        .into_keys()
        .filter(|l| l == "main" || l.starts_with("note-"))
        .collect();
    flush(app, labels).await
}

pub async fn flush(app: &AppHandle, mut labels: HashSet<String>) -> Result<Saved, String> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let listener = app.listen(format!("editor-saved-{token}"), move |e| {
        if let Ok(result) = serde_json::from_str::<(String, bool)>(e.payload()) {
            let _ = tx.send(result);
        }
    });
    let guard = Saved {
        app: app.clone(),
        token,
        listener,
    };
    for label in &labels {
        let _ = app.emit_to(label.as_str(), "editor-flush", &guard.token);
    }
    let until = tokio::time::Instant::now() + Duration::from_secs(8);
    while !labels.is_empty() {
        match tokio::time::timeout_at(until, rx.recv()).await {
            Ok(Some((label, true))) => {
                labels.remove(&label);
            }
            _ => break,
        }
    }
    if labels
        .iter()
        .any(|label| app.get_webview_window(label).is_some())
    {
        return Err("有笔记尚未确认保存。请检查笔记窗口，处理保存失败或冲突提示后重试。".into());
    }
    Ok(guard)
}
