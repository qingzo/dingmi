<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="96" alt="Dingmi">
</p>

<h1 align="center">Dingmi</h1>

<p align="center">
  <b>Free, open-source reminders, synced Markdown notes and an app launcher for Windows</b><br>
  Press Alt + Space to add a task or set a reminder. Start a note with 笔记, or type an app’s name to launch it.
</p>

<p align="center">
  <a href="https://github.com/qingzo/dingmi/releases/latest"><img src="https://img.shields.io/github/v/release/qingzo/dingmi?color=f26b1d" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4" alt="Windows 10 | 11">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/qingzo/dingmi" alt="License"></a>
  <a href="https://github.com/qingzo/dingmi/releases"><img src="https://img.shields.io/github/downloads/qingzo/dingmi/total" alt="Downloads"></a>
</p>

<p align="center">
  <a href="https://github.com/qingzo/dingmi/releases/latest"><b>Download</b></a> ·
  <a href="#recent-updates">Recent updates</a> ·
  <a href="https://dingmi.app">Website (Chinese)</a> ·
  <a href="README.md">中文</a>
</p>

> **Heads-up:** Dingmi's interface and its natural-language time parsing are **Chinese only** for now. It understands sentences like 「明天下午三点和小王开会」 ("meeting with Xiao Wang at 3 pm tomorrow"), not English ones yet.

<p align="center">
  <img src="docs/截图/demo.gif" width="720" alt="Type a sentence with a time and the reminder pops up in the corner when it's due; type 待办 (to-do) and it goes to the to-do list; type wx to find WeChat">
</p>

## Recent updates

| Version | Date | Highlights |
| --- | --- | --- |
| [1.0.16](https://github.com/qingzo/dingmi/releases/tag/v1.0.16) | 2026-12-14 | Try the local-only portable build, pause and resume recurring reminders, preview upcoming dates, and check off undated tasks in the widget. |
| [1.0.15](https://github.com/qingzo/dingmi/releases/tag/v1.0.15) | 2026-12-04 | Attach images to tasks, edit tasks in bulk, and copy two-factor authentication codes from the quick box. |
| [1.0.13](https://github.com/qingzo/dingmi/releases/tag/v1.0.13) | 2026-11-26 | Organize notes in nested folders and start a timer from a reminder card. |

[Full changelog (Chinese)](https://dingmi.app/changelog/)

## Why Dingmi

- **One hotkey, three jobs**: reminders, notes and launching apps all live in one box (`Alt + Space`), instead of three separate tools.
- **Set reminders by just saying it**: "every month on the 15th, pay the credit card, remind me 2 days early", "every year on the 15th day of the 8th lunar month", "weekdays at 8:55". Parsed locally, works offline.
- **Free, open source, no account**: install and go. No sign-up, no ads.
- **Your data stays on your PC**: stored locally in a folder you choose, exportable to Markdown at any time, backed up daily, with a recycle bin.
- **End-to-end encrypted sync**: across PCs and your phone via a cloud-drive folder, your own server, or the official paid service. Content is encrypted on your PC; servers only see ciphertext ([how it works, in Chinese](docs/加密和同步.md)).

## Features

- **Quick box** (`Alt + Space`) saves a short sentence as a task. Write `明天下午3点开会` for a 3 pm reminder tomorrow or `周五交报告` for a Friday task without a notification. Start with `笔记` to save a note. You can also bring in selected text or paste a screenshot.
- **Recurring reminders** let you preview the next three dates before saving. Pause a reminder for a holiday and resume it later. Missed occurrences are skipped.
- **Reminder cards** appear in the bottom-right corner with a chime. Mark a task complete, start a timer or snooze the reminder until a time you choose. Cards show attached images. You can set different sounds for each category or for urgent reminders.
- **Focus mode** turns on automatically when something is full-screen and holds non-urgent reminders until you're done.
- **To-dos** can include subtasks and images. Undated tasks appear at the bottom of the open list. You can convert a task into a note or a note into a task.
- **Notebook** supports Markdown, images, files, tables and checklists. Press `Ctrl + Alt + N` to open a quick note.
- **Launcher**: pinyin and initials (`wx` finds 微信 WeChat), recent apps and pinned apps, search your notes with `?`, find files on your PC with `f` + space (Windows Search index by default, or turn on whole-disk search with [Everything](https://www.voidtools.com/) in one click), a calculator, web keywords.
- **Desktop widget** shows the next reminder, today's list and up to three undated tasks. Check off tasks on the desktop or open the full list. Morning and evening summaries are optional.
- **Choose where your data lives**: move it off the C: drive from Settings → Data; Dingmi moves it for you on restart.
- **Phone** users can edit tasks and notes, copy 2FA codes and send files to a PC through the mobile web app. Editing a paused reminder keeps it paused. Notifications appear on the PC.
- **Optional AI**: add your own DeepSeek API key for better time parsing and one-click note tidying. Everything works without it.

| Today | Reminders | Notebook |
| --- | --- | --- |
| ![Today](docs/截图/main-today.png) | ![Reminders](docs/截图/main-reminders.png) | ![Notebook](docs/截图/main-notes.png) |

## Download

**Windows 10 / 11 x64 installer** · Download from [Releases](https://github.com/qingzo/dingmi/releases/latest) or [dingmi.app](https://dingmi.app/download/). Installs for the current user without admin rights and supports sync and automatic updates. Releases also include the self-hosted server for Linux (x86_64 and ARM64).

**[Portable ZIP for Windows x64 · 1.0.16 preview](https://github.com/qingzo/dingmi/releases/download/v1.0.16/dingmi_1.0.16_x64-portable-local-only.zip)** · Local use only. Sync, cloud backups and automatic installation of updates are unavailable. [Guide (Chinese)](https://dingmi.app/docs/portable/) · [SHA-256](https://github.com/qingzo/dingmi/releases/download/v1.0.16/dingmi_1.0.16_x64-portable-local-only.zip.sha256)

Exit Dingmi from the system tray, extract the entire ZIP and run `dingmi-portable.exe`. Keep `portable.ini` beside it. Exit before moving the whole folder to another PC. The database isn't fully encrypted. We're still testing transfers between PCs, so try a copy of your data and keep a separate backup.

**If you sync across PCs, upgrade every PC to 1.0.16 or later.** Older clients can clear a reminder's paused state when editing it. They pause sync once they receive the update notice. Local data stays available and sync resumes after the upgrade. Update your self-hosted server too for the new mobile web app.

The installer isn't code-signed yet, so Windows may show "Windows protected your PC": click "More info" → "Run anyway". Updates are signed separately and verified by the app.

## Open source and what isn't

- **Open source** (all in this repo): the Windows app, the phone web app, the sync server `dingmi-server` and the sync protocol. Build it and host your own server; nothing is missing.
- **Not open source**: the official paid sync service adds redeem codes, plans, connection logs and an admin panel on top of `dingmi-server` (hooked in via `apps/server/src/ext.rs`), plus the website.
- Encryption happens on your PC and your keys never leave your devices, so the official server only sees ciphertext. You can also self-host or use a cloud-drive folder for free.

## Building

Requires Node.js 20+, Rust (MSVC toolchain) and WebView2 (built into Windows 10/11). From the repo root:

```powershell
npm install
npm run tauri dev      # development
npm run tauri build    # installer in target/release/bundle/nsis/
npm run build:mobile   # rebuild apps/server/web/app.html after changing the phone web app
npm test               # front-end tests
cargo test --workspace # Rust tests (app, server, sync)
```

Set `DINGMI_DATA_DIR=<an empty folder>` before `npm run tauri dev` to keep the dev build away from your real data. Build the Linux server with `cargo zigbuild --profile server --target x86_64-unknown-linux-musl -p dingmi-server`; deployment guide (Chinese): [docs/自建服务器.md](docs/自建服务器.md).

Code comments mention internal requirement and design documents (「需求-1.0 第 x 节」, `docs/方案/`, `design/`); those aren't part of this repo. Comments and docs are in Chinese.

## How it was made

Dingmi is built by one person, 李青菜 (Li Qingcai), together with AI (Claude): the author decides the requirements, the interface and the trade-offs; most of the code and docs were written with AI; every release is used and tested by the author before it ships.

## Issues and feedback

Bug reports and ideas are welcome in [Issues](https://github.com/qingzo/dingmi/issues) (English is fine). Dingmi doesn't accept pull requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Report security issues privately, see [SECURITY.md](SECURITY.md). If you find it useful, a star helps others find it.

## License and name

Copyright © 2026 李青菜.

- Code is licensed under [AGPL-3.0](LICENSE): free to use, modify and self-host; if you distribute a modified version (including as an online service), you must publish your changes.
- Third-party code, fonts and icons: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
- The name "叮咪 / Dingmi", the app icon and the mascot are not licensed with the code: if you ship a modified version, please use a different name and icon. Personal use and self-hosting are fine. See [TRADEMARK.md](TRADEMARK.md).
