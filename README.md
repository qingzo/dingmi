<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="96" alt="叮咪">
</p>

<h1 align="center">叮咪（Dingmi）</h1>

<p align="center">
  <b>免费、开源的电脑提醒、Markdown 笔记同步和快速启动软件</b><br>
  按 Alt + Space 写一句话，记成待办。有钟点的事到点提醒，以「笔记」开头的存进笔记本。打程序名就能打开。
</p>

<p align="center">
  <a href="https://github.com/qingzo/dingmi/releases/latest"><img src="https://img.shields.io/github/v/release/qingzo/dingmi?label=%E6%9C%80%E6%96%B0%E7%89%88&color=f26b1d" alt="最新版"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078d4" alt="Windows 10 | 11">
  <a href="LICENSE"><img src="https://img.shields.io/github/license/qingzo/dingmi?label=%E8%AE%B8%E5%8F%AF%E8%AF%81" alt="许可证"></a>
  <a href="https://github.com/qingzo/dingmi/releases"><img src="https://img.shields.io/github/downloads/qingzo/dingmi/total?label=%E4%B8%8B%E8%BD%BD" alt="下载"></a>
</p>

<p align="center">
  <a href="https://dingmi.app"><b>官网下载</b></a> ·
  <a href="https://github.com/qingzo/dingmi/releases/latest">GitHub 下载</a> ·
  <a href="#最近更新">最近更新</a> ·
  <a href="https://dingmi.app/docs/">使用说明</a> ·
  <a href="README.en.md">English</a>
</p>

<p align="center">
  <img src="docs/截图/demo.gif" width="720" alt="写一句「明天下午三点和小王开会」，到点右下角弹出提醒；写「待办 整理今年的发票」放进待办；打 wx 找到微信">
</p>

## 最近更新

| 版本 | 日期 | 更新内容 |
| --- | --- | --- |
| [1.0.16](https://github.com/qingzo/dingmi/releases/tag/v1.0.16) | 2026-12-14 | [免安装便携版开放本地试用](https://dingmi.app/docs/portable/)。周期提醒能暂停、恢复和预览，桌面组件能勾选没定时间的待办。 |
| [1.0.15](https://github.com/qingzo/dingmi/releases/tag/v1.0.15) | 2026-12-04 | 待办可以附图、批量处理。快捷框能复制两步验证码（2FA）。 |
| [1.0.13](https://github.com/qingzo/dingmi/releases/tag/v1.0.13) | 2026-11-26 | 笔记能按多级文件夹整理。在提醒卡片上点「开始做」就能计时。 |

[查看完整更新日志](https://dingmi.app/changelog/)

## 为什么用叮咪

- **一个快捷键管三件事**：提醒、笔记、打开程序，平时可能要装三个软件，叮咪用 `Alt + Space` 一个框就够了。
- **一句话就设好**：「每月 15 号还信用卡，提前 2 天提醒我」「每年农历八月十五妈妈生日」「工作日早上 8 点 55 打卡」，不联网也认得，不用一个个点日期。
- **免费、开源，不用注册**：打开就能用，没有账号、没有广告。代码都在这个仓库里。
- **数据在你自己电脑上**：提醒和笔记存在本机，放在哪个盘自己选，随时导出成 Markdown；每天自动备份，删错了回收站里找回。
- **同步也看不到你的内容**：几台电脑、手机同步时，内容先在电脑上加密，网盘和服务器上只有密文（[怎么做的](docs/加密和同步.md)）。

## 用起来是这样

### 上班

写「每周五下午 4 点写周报」或「明天下午 3 点开会，提前 10 分钟提醒我」，回车就记好了。到点右下角会弹出提醒卡片，可以直接完成、开始计时，或点「推迟到…」选个新时间。放假前到「待办 → 周期」点「暂停」，上班再恢复，假期里错过的周报不会补响。

| 今天要做的 | 提醒卡片 |
| --- | --- |
| ![今天](docs/截图/main-today.png) | ![提醒卡片](docs/截图/win-remind.png) |

### 有空再做的事

写「有空把书房收拾一下」，会出现在「没定时间」里。想好什么时候做，再补上日期和钟点。只写了日期的事，比如「周五交报告」，周五会列在「今天」里，不弹窗。

![待办](docs/截图/main-todo.png)

### 记笔记

在快捷框写「笔记 读书清单」，或按 `Ctrl + Alt + N` 打开快速笔记。笔记支持 Markdown、表格、图片和文件，可以直接粘贴截图。笔记里的 `- [ ]` 用来勾选清单，整篇笔记也可以转成待办。填入自己的 DeepSeek Key 后，还能让 AI 把零散的文字整理成列表或表格。

![笔记本](docs/截图/main-notes.png)

### 打开程序

快捷框里打 `wx` 找到微信，拼音、首字母都认得；空着时上面是最近用过的程序，下面是你放进常用的，`Alt + 数字` 直接打开。`?周报` 搜以前记的提醒和笔记，`f 合同` 搜电脑上的文件，打算式直接出结果，`bd 天气` 用百度搜。

![快捷框](docs/截图/flash-empty.png)

<details>
<summary><b>更多截图</b></summary>

| | |
| --- | --- |
| ![提醒](docs/截图/main-reminders.png) | ![桌面组件](docs/截图/win-widget.png) |
| 待办按日期分组，周期提醒可以暂停和恢复 | 桌面组件能勾选今天的事和没定时间的待办 |
| ![早上的开场白](docs/截图/win-morning.png) | ![每天收尾](docs/截图/win-wrap.png) |
| 早上告诉你今天有几件事 | 傍晚看看做完了什么，没做完的挪到明天 |
| ![快速记笔记](docs/截图/win-qnote.png) | ![同步设置](docs/截图/settings-sync.png) |
| `Ctrl + Alt + N` 快速记笔记 | 网盘文件夹、自建服务器或叮咪同步 |

</details>

## 全部功能

- **快捷框**（`Alt + Space`）　写「明天下午3点开会」到点提醒，写「周五交报告」只记日期，写「给王总回邮件」先存为没定时间的待办。选中文字再按快捷键能带入原文，也能粘贴截图。更多例子见[时间的说法](https://dingmi.app/docs/time/)。
- **周期提醒**　在「待办 → 周期」点「新建周期提醒」，或写「每周五下午5点交周报」。保存前可以预览接下来三次的时间。放假时点「暂停」，恢复后跳过错过的几次。
- **提醒卡片**　点「完成」结束这一次，点「开始做」计时，点「推迟到…」换个时间。卡片能显示待办的图片，提示音可按分类自定义，也能指定只在哪台电脑上提醒。
- **专注**：全屏看视频、演示时自动开，不紧急的提醒先攒着。
- **每日开场白和每天收尾**：早上说今天有几件事，傍晚看看做完了什么。
- **待办**　在「还没做的」底部能找到没定时间的事。点一行看详情，可以加图片、拆子项、转成笔记，也可以按住 `Ctrl` 或 `Shift` 多选。
- **笔记本**　支持 Markdown、图片、附件、表格和勾选清单。输入「笔记 读书清单」就能新建一篇，笔记也可以转成待办。
- **打开程序、搜索、搜文件、随手算、网页关键字**：搜文件默认用 Windows 搜索索引，也可以一键开启全盘搜索（用 [Everything](https://www.voidtools.com/)，整台电脑打字就出结果）。
- **桌面组件**　在桌面看下一条提醒的倒计时，勾掉今天的事和没定时间的待办，打开待看的笔记和常用程序。
- **同步**：网盘文件夹、自建服务器，或者官方的叮咪同步（收费）；端到端加密。
- **手机**　使用叮咪同步或自建服务器时，可在手机浏览器查看和编辑待办、笔记，复制 2FA 验证码，也能给电脑发文件。到点由电脑提醒。
- **数据放在哪自己选**（C 盘紧张就搬到别的盘），**回收站、导出全部、每天自动备份、深色模式、三种外观**。
- **让 AI 整理**（可选）：填上 DeepSeek 的 API Key，认时间更准，还能整理笔记的格式。不填也能用。

## 下载

**Windows 10 / 11 x64 安装版**　从[官网](https://dingmi.app/download/)或 [GitHub Releases](https://github.com/qingzo/dingmi/releases/latest) 下载，安装到当前用户，无需管理员权限。支持同步和自动更新。Release 另附 Linux x86_64 和 ARM64 自建服务器程序。

**[Windows x64 便携版 ZIP · 1.0.16 试用](https://github.com/qingzo/dingmi/releases/download/v1.0.16/dingmi_1.0.16_x64-portable-local-only.zip)**　免安装，仅限本地使用，暂不支持同步、云备份和自动安装更新。[使用说明](https://dingmi.app/docs/portable/) · [SHA-256](https://github.com/qingzo/dingmi/releases/download/v1.0.16/dingmi_1.0.16_x64-portable-local-only.zip.sha256)

先从托盘退出安装版，完整解压 ZIP，运行 `dingmi-portable.exe`。保留同目录的 `portable.ini`。换电脑时先退出，再带走整个文件夹。数据没有整库加密，跨电脑往返迁移仍在验证，请先用副本试用并另存备份。

**多台电脑同步时，请全部升级至 1.0.16 或更高版本。** 旧版编辑周期提醒可能清除暂停状态，收到更新提示后会暂停同步，本地数据仍可用。升级后同步自动恢复。自建用户请同时更新服务器，让手机网页也能保留暂停状态。

安装包还没有代码签名，Windows 可能弹出「Windows 已保护你的电脑」：点「更多信息」→「仍要运行」。详细见 [快速上手](https://dingmi.app/docs/quick-start/)。

## 怎么做出来的

叮咪是李青菜（一个人）和 AI（Claude）一起做的：需求、界面、取舍由作者定，大部分代码和文档是和 AI 一起写的，每一版都由作者自己用、自己测过再发。

接下来在想的：Mac 版、桌面组件更好用。想要什么、哪里不好用，欢迎到 [Issues](https://github.com/qingzo/dingmi/issues) 说，好的想法会排进去（比如 1.0.9 的快捷框三排常用、搜到笔记跳到那一段，1.0.10 的子项，1.0.11 的数据放在哪，就是 Issues 里提的）。觉得有用的话，点个 Star 让更多人看到。

## 使用说明

全部的使用说明在官网 [dingmi.app/docs](https://dingmi.app/docs/)：

- [快速上手](https://dingmi.app/docs/quick-start/)：下载安装、第一次打开、卸载
- [快捷框](https://dingmi.app/docs/quickbox/)、[时间的说法](https://dingmi.app/docs/time/)、[待办和周期提醒](https://dingmi.app/docs/reminders/)、[常用提醒怎么写](https://dingmi.app/docs/everyday/)、[笔记](https://dingmi.app/docs/notes/)、[桌面组件](https://dingmi.app/docs/widget/)
- [同步](https://dingmi.app/docs/sync/)：网盘文件夹、自建服务器；同步密码和恢复码
- [手机收件箱](https://dingmi.app/docs/mobile/)、[导出和恢复](https://dingmi.app/docs/export/)、[2FA 验证码](https://dingmi.app/docs/2fa/)
- [隐私说明](https://dingmi.app/privacy/)：叮咪在电脑上存了什么、什么时候联网、服务器能看到什么；[用户协议](https://dingmi.app/terms/)

自己搭同步服务器（dingmi-server）的部署和命令行在仓库里：[自建同步服务器](docs/自建服务器.md)。同步的内容怎么加密、服务器能看到什么、防不住什么：[加密和同步是怎么做的](docs/加密和同步.md)。

## 哪些开源，哪些不开源

- **开源**（都在这个仓库里）：电脑端叮咪、手机网页、同步服务器 dingmi-server、同步协议。自己编、自己搭服务器，功能是全的。
- **不开源**：官方的叮咪同步在 dingmi-server 上加了兑换码、套餐和到期、连接记录、管理后台（接进来的地方见 `apps/server/src/ext.rs`），还有官网。这部分是收费服务的运营，不放出来。
- **为什么不影响你判断安全**：加密都在电脑上做，钥匙不离开你的设备；叮咪同步的服务器跑的就是这里的 dingmi-server 加上面那些，拿到的也只有密文。不放心的话，可以看代码，也可以自己搭服务器、用网盘文件夹，一分钱不花。手机网页是服务器发的，这一点要信任服务器，[加密和同步是怎么做的](docs/加密和同步.md) 最后一节说清楚了。

## 自己编译

需要 Node.js 20+、Rust（MSVC 工具链）、WebView2（Windows 10/11 自带）。在仓库根目录：

```powershell
npm install
npm run tauri dev      # 开发模式
npm run tauri build    # 打包，安装包在 target/release/bundle/nsis/
npm run build:mobile   # 改了手机网页后，重新生成 apps/server/web/app.html
npm test               # 前端的测试
cargo test --workspace # Rust 的测试（电脑端、服务器、同步）
```

开发时不想碰正在用的叮咪：设置环境变量 `DINGMI_DATA_DIR=<一个空目录>` 再运行 `npm run tauri dev`，调试版会把数据放在那里，也可以和装好的叮咪同时开着。

同步服务器 dingmi-server 编译成 Linux 程序：`cargo zigbuild --profile server --target x86_64-unknown-linux-musl -p dingmi-server`（要装 zig 和 cargo-zigbuild），部署见 [自建同步服务器](docs/自建服务器.md)。

```
apps/
  desktop/          电脑端：ui/ 是界面（TypeScript + Vite），src-tauri/ 是 Rust 那一半
  mobile/           手机网页，打包进 apps/server/web/app.html
  server/           同步服务器 dingmi-server：自己搭、自己同步（叮咪同步的兑换码、到期这些不在开源版里，见 src/ext.rs）
crates/sync/        电脑端和服务器共用的同步协议
shared/             电脑端和手机网页共用的界面代码
docs/自建服务器.md  自建同步服务器：部署和命令行
docs/加密和同步.md  钥匙、盒子、服务器能看到什么
docs/截图/          README 和使用说明用的截图（scripts/docs-shots 截的）
scripts/            打包、发版签名、生成图标和许可证清单的脚本
```

代码注释里常见的「需求-1.0 第 x 节」「同步方案第 x 节」「UI设计 U6」「安全审查第 x 条」，以及 `docs/方案/`、`design/` 这些路径，指的是作者自己的需求、设计文档和设计稿，没有放进这个仓库。

## 问题和建议

发现问题、有想法，欢迎在 GitHub 上开 Issue。叮咪只接受问题和建议，不接受代码合并请求，原因见 [CONTRIBUTING.md](CONTRIBUTING.md)。发现安全问题请私下告诉作者，见 [SECURITY.md](SECURITY.md)。

## 许可证和名字

版权所有 © 2026 李青菜（作者）。

- 代码用 [AGPL-3.0](LICENSE) 许可证：可以免费用、改、自己搭服务器；改了以后拿去给别人用（包括做成在线服务），要把改过的代码也公开。
- 用到的别人的代码、字体、图标见 [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md)。
- 「叮咪」「Dingmi」这个名字、程序图标和团子猫形象不随代码开放：改了代码另发一版，请换名字和图标。只是自己用、或者自建服务器，不受影响。见 [TRADEMARK.md](TRADEMARK.md)。
