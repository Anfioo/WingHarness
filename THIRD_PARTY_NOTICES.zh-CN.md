# 第三方声明

WingHarness — 版权所有 (C) 2026 Anfioo

WingHarness 以 GNU Affero 通用公共许可证第 3 版（仅此版本，AGPL-3.0-only）发布，
见 [LICENSE](./LICENSE)。本文件记录随程序一同分发的第三方作品，以及各部分各自
保留的条款。它不改变本项目自身代码的许可证。

本文件是 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) 的中文译本；两者如有
出入，以英文版为准。

上游项目的完整清单——包括代码**没有**进入本仓库的那些——见
[docs/UPSTREAM_PROJECTS.zh-CN.md](./docs/UPSTREAM_PROJECTS.zh-CN.md)。

---

## 1. 来源项目

### Argus

- 项目：[Argus](https://github.com/Ray-lea/Argus)
- 版本：0.3.4
- 许可证：AGPL-3.0-or-later
- 许可证文本：[LICENSE](./LICENSE)——与本项目使用的 AGPL-3.0 文本相同

Argus
Copyright (c) Argus contributors
Licensed under the GNU Affero General Public License v3.0.
Portions of argus-core and argus-service are adapted from Argus.

`src-tauri/argus-core` 是任务管理器页面背后的采样与进程控制引擎；
`src-tauri/argus-service` 是它可选的特权 Windows 服务。移植部分保留 Argus 的
AGPL-3.0-or-later 条款，合并作品以 AGPL-3.0-only 分发。PawnIO 驱动、传感器服务、
任务管理器替换、管理员助手、句柄查询，以及历史、规则、启动项与连接模块均未移植。
移植记录见 `src-tauri/argus-core/UPSTREAM.md` 与
`src-tauri/argus-service/UPSTREAM.md`。

### angkorgit

- 项目：[angkorgit](https://github.com/cheat2001/angkorgit)
- 许可证：MIT
- 许可证文本：[licenses/AngKorGit-LICENSE.txt](./licenses/AngKorGit-LICENSE.txt)

`src-tauri/git-core`（Git 仓库窗口的引擎）改编自 angkorgit。导入时有 16 个文件
逐字节一致；该 crate 现在由本仓库作为自有代码维护。

### cc-switch

- 项目：[cc-switch](https://github.com/farion1231/cc-switch)
- 许可证：MIT
- 许可证文本：[licenses/cc-switch-LICENSE.txt](./licenses/cc-switch-LICENSE.txt)

`src-tauri/src/ccs` 与 CC Switch 页面实现了相同的供应商模型，并读取 cc-switch 的
SQLite 数据库（`~/.cc-switch/cc-switch.db`）。`hermes.png` 图标复制自上游项目。

### devdeck

- 项目：[n0t4u404/tauri-plugin-devdeck](https://github.com/n0t4u404/tauri-plugin-devdeck)
- 版本：1.0.0
- 许可证：MIT
- 许可证文本：[licenses/devdeck-LICENSE.txt](./licenses/devdeck-LICENSE.txt)

`src-tauri/vendor/tauri-plugin-devdeck` 是已发布的 1.0.0 crate；在该 crate 及其仓库
被撤下后原样内置。它是仅在调试构建中注册的资源监视器。见
`src-tauri/vendor/tauri-plugin-devdeck/UPSTREAM.md`。

### Frpilot

- 项目：[Frpilot](https://github.com/leapfu/frpilot)
- 版本：1.0.0
- 许可证：MIT
- 许可证文本：[licenses/Frpilot-LICENSE.txt](./licenses/Frpilot-LICENSE.txt)

Copyright (c) leapfu。frpc 进程管理、TOML 生成、运行时发现与日志处理的一部分改编
自 Frpilot。上游的 SQLite 持久化、keyring 凭据存储与官方运行时下载器未移植。

### jetbrains-cc-gui

- 项目：[jetbrains-cc-gui](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui)
- 许可证：MIT
- 许可证文本：[licenses/jetbrains-cc-gui-LICENSE.txt](./licenses/jetbrains-cc-gui-LICENSE.txt)

Claude 聊天页与 `src-tauri/src/commands/claude_history.rs` 是 jetbrains-cc-gui 的
行为移植；复制了一个通用辅助文件（`cn.ts`）。

### MangoDisk

- 项目：[MangoDisk](https://github.com/harry0703/MangoDisk)
- 版本：1.2.2
- 许可证：GPL-3.0-only
- 许可证文本：[licenses/GPL-3.0.txt](./licenses/GPL-3.0.txt)
- 版权：MangoDisk 贡献者。

系统工具模块（`src-tauri/systools-core` 与 systools 页面）派生自 MangoDisk：
磁盘分析、重复文件、大文件、启动项、应用卸载 / 残留清理与系统设置。导入时有
10 个文件逐字节一致。这些部分仍适用 GPL-3.0-only，完整 GPL 文本见
[licenses/GPL-3.0.txt](./licenses/GPL-3.0.txt)；组合作品以 AGPL-3.0-only 分发。
移植的子系统仅支持 Windows；未携带 macOS 与 Linux 代码。

### McpHub

- 项目：[McpHub](https://github.com/Soflutionltd/McpHub)
- 许可证：MIT
- 许可证文本：[licenses/McpHub-LICENSE.txt](./licenses/McpHub-LICENSE.txt)

`src-tauri/src/mcphub` 改编自 McpHub；每个源文件都保留了归属声明。

### mise_gui

- 项目：[mise_gui](https://github.com/likaia/mise_gui)
- 版本：1.0.8（提交 `db111d7`）
- 许可证：MIT
- 许可证文本：[licenses/mise_gui-LICENSE.txt](./licenses/mise_gui-LICENSE.txt)

mise_gui (https://github.com/likaia/mise_gui)
Copyright (c) 2026 likai
Licensed under the MIT License.
mise CLI 探测、工具／版本查询、项目覆盖扫描、配置解析，以及总览／工具／项目／配置
界面均改编自 mise_gui。

`src-tauri/mise-core` 是环境管理页面背后的引擎。上游实现为 Dart（Flutter 服务与
页面）；本移植把服务层重写为 Rust、界面重写为 React，通过十六条 Tauri 命令驱动，
不保留任何 Dart 代码。GUI 自更新、应用自更新、窗口 chrome、托盘、Mock 服务、
Dart 测试、配置监听、登录 shell 探测与旧数据迁移均未移植。配置写入增加了预览／
白名单／备份／原子写路径。移植记录见 `src-tauri/mise-core/UPSTREAM.md`。

### moin

- 项目：[moin](https://github.com/exxvius/moin)
- 版本：0.4.0
- 许可证：MIT
- 许可证文本：[licenses/moin-LICENSE.txt](./licenses/moin-LICENSE.txt)

moin (https://github.com/exxvius/moin)
Copyright (c) 2026 moin contributors
Licensed under the MIT License.
下载引擎、分段 `Range` 传输、任务存储、aria2 后端、分类规则、下载／分类／设置界面
以及浏览器捕获扩展均改编自 moin。

`src-tauri/moin-core` 是下载页面背后的引擎，已按本仓架构改写：上游把引擎放在独立的
`moin-daemon` 进程中，通过 loopback HTTP 访问，而本移植把引擎内嵌进 Tauri 进程，
用命令与事件驱动。`rpc.rs` 保留了仅供扩展使用的 `/ping` 与 `/add` 回环 RPC，
`extension/` 承载改编后的 MV3 源码。BitTorrent、媒体站点抓取、自更新、旧数据迁移和
应用内 aria2c 安装没有移植。移植记录见 `src-tauri/moin-core/UPSTREAM.md`。

### OneMail

- 项目：[OneMail](https://github.com/zhihui-hu/one-mail)
- 版本：0.1.0（提交 `181ccb6`）
- 许可证：AGPL-3.0-only
- 许可证文本：[LICENSE](./LICENSE)

OneMail / Copyright (c) Huzhihui / 按 GNU Affero 通用公共许可证第 3 版（仅此版本，
AGPL-3.0-only）授权。上游仓库没有 `LICENSE` 文件，许可证由其 README 声明。

`src-tauri/one-mail-core` 与 `/one-mail` 页面改编自 OneMail：账号模型与服务商预设、
IMAP 同步、MIME 解析、SMTP 发送、会话聚合、写信、发件箱以及净化后的阅读界面，
包括邮件 HTML 预处理器、HTML 转纯文本与对话布局。该 crate 已按本仓的存储、命令与
UI 层重写，没有逐字节相同的上游文件。OAuth、Gmail 与 Graph 同步器、AI 助手、
备份／恢复、后台 supervisor 以及上游的窗口辅助代码未移植。
`src/assets/one-mail/provider-icons/` 下的服务商图标来自同一上游集合；Simple Icons
图标为 CC0-1.0，Outlook 与网易图标仅用于标识对应服务。WingHarness 整体为
AGPL-3.0-only；`src-tauri/one-mail-core/` 下的文件保留归属声明，修改内容记录在
`src-tauri/one-mail-core/UPSTREAM.md`。

### openidea

- 项目：[openidea](https://github.com/l0ng-ai/openidea)
- 版本：0.1.37
- 许可证：Apache-2.0
- 许可证文本：[licenses/Apache-2.0.txt](./licenses/Apache-2.0.txt)

数据库功能的一部分——SQL 词法分析、方言、分析、补全、格式化、DDL 生成、带搜索栏与
侧栏的结果表格、对象树的分组与右键菜单、工作区页签栏以及执行计划——改编自 openidea。
Copyright (c) the openidea authors，按 Apache License, Version 2.0 授权。

`src-tauri/db-core` 与数据库页面移植自 openidea 的 `crates/ide-db`：数据源、连接、
元数据浏览、多语句查询执行、表分页与行编辑、DDL 生成、补全与执行计划。SSH 隧道、
SQL Server、ClickHouse 与 Oracle 分支、`specta` 类型生成、keychain 密码存储以及
图表视图未移植。移植记录见 `src-tauri/db-core/UPSTREAM.md` 与
`src/pages/database/UPSTREAM.md`。

### OrcaSVN

- 项目：[OrcaSVN](https://github.com/wustites/OrcaSVN)
- 许可证：MIT
- 许可证文本：[licenses/OrcaSVN-LICENSE.txt](./licenses/OrcaSVN-LICENSE.txt)

`src-tauri/svn-core` 与 SVN 工作区页面整体移植自 OrcaSVN，`svn-core/src/lib.rs`
中有说明。

### Porter

- 项目：[Porter](https://github.com/t21dev/porter-app)
- 版本：v0.7.1
- 许可证：MIT
- 许可证文本：[licenses/Porter-LICENSE.txt](./licenses/Porter-LICENSE.txt)

Porter (https://github.com/t21dev/porter-app)
Copyright (c) 2025 Porter App Contributors
Licensed under the MIT License.
Portions of the Windows TCP listener enumeration, port scan, process lookup,
process termination and the port list/detail/settings UI are adapted from
Porter.

`src-tauri/ports-core` 是端口页面的引擎。它属改写而非复制：只有 Windows TCP
监听表、扫描的三态、进程查询与结束路径、一次性提权行为以及 DTO 派生自 Porter。
macOS、Linux 与 Flatpak 路径、出站连接、UDP、整应用提权，以及外壳、主题与更新类
功能都没有移植。移植记录见 `src-tauri/ports-core/UPSTREAM.md`。

### ScoopInstaller/Install

- 项目：[ScoopInstaller/Install](https://github.com/ScoopInstaller/Install)
- 许可证：Unlicense（公有领域）
- 许可证文本：[licenses/ScoopInstaller-Install-UNLICENSE.txt](./licenses/ScoopInstaller-Install-UNLICENSE.txt)

`src-tauri/resources/scoop/install.ps1` 是上游安装脚本的原样副本，随应用一起分发，
因此安装 Scoop 前不必再下载该脚本。Scoop 页面从数据目录运行它，不做修改。导入时的
SHA-256：`94f983b190438311e006b957db7c8422709e0ba62a6c2ac04e278164108f2512`。

### shaic

- 项目：[shaic](https://github.com/dariocurr/shaic)
- 版本：v0.3.0
- 许可证：MIT
- 许可证文本：[licenses/shaic-LICENSE.txt](./licenses/shaic-LICENSE.txt)

`src-tauri/agent-sync-core` 派生自 shaic 的 `core/` crate；导入时有 51 个文件逐字节
一致。该 crate 现在是自有引擎并在本仓库中修改。移植记录见
`src-tauri/agent-sync-core/UPSTREAM.md`。

### SpacePreview

- 项目：[SpacePreview](https://github.com/likehao19/SpacePreview)
- 版本：0.10.22
- 许可证：MIT
- 许可证文本：[licenses/SpacePreview-LICENSE.txt](./licenses/SpacePreview-LICENSE.txt)

SpacePreview / Copyright (c) 2026 likehao19 / 按 MIT 许可证授权。预览引擎、查看器与
Windows 空格集成的一部分改编自 SpacePreview。`src-tauri/space-preview-core` 是其
Rust 侧（文件探测与分段读取、带编码的文本写回、HTML 资源、PowerPoint 转换、系统
图标与 Windows 空格代理）；`src/lib/space-preview` 与
`src/components/space-preview` 是移植的格式引擎、Web Worker、查看器与作用域化样式
表，服务于升级后的文件预览页、独立预览窗口与编辑器预览页签。CAD、3D 模型、RAW
图像、设计稿缩略图与 Graphviz（EPL-2.0）分支未移植。移植记录见
`src-tauri/space-preview-core/UPSTREAM.md` 与 `src/components/space-preview/UPSTREAM.md`。

### TizuMark

- 项目：[TizuMark](https://github.com/tizuio/TizuMark-Markdown-Editor)
- 许可证：GPL-3.0-only
- 许可证文本：[licenses/GPL-3.0.txt](./licenses/GPL-3.0.txt)
- 版权：TizuMark 贡献者。

Markdown 编辑器模块（`src-tauri/md-editor-core` 与 md-editor 页面）移植自
TizuMark。其原生 PDF 导出（WebView2 `PrintToPdf`，基于 `webview2-com` /
`windows`）、大纲提取与导出方案都是实质性移植，仍适用 GPL-3.0-only，并入本
AGPL-3.0-only 组合作品。前端是面向 React 19 与 CodeMirror 6 的重写，不是 TizuMark
实现的复制。

### tweakcn

- 项目：[tweakcn](https://tweakcn.com) — [jnsahaj/tweakcn](https://github.com/jnsahaj/tweakcn)
- 许可证：Apache-2.0
- 许可证文本：[licenses/tweakcn-LICENSE.txt](./licenses/tweakcn-LICENSE.txt)

`src/lib/theme/presets.json` 是 tweakcn 公开主题的快照，由
`scripts/fetch-theme-presets.mjs`（`pnpm themes:fetch`）生成。该文件只含颜色令牌
数据，不含上游源代码。

### use-claude

- 项目：[use-claude](https://github.com/ekaone/use-claude)
- 许可证：MIT
- 许可证文本：[licenses/use-claude-LICENSE.txt](./licenses/use-claude-LICENSE.txt)

`src/lib/use-claude` 内联自 `@ekaone/use-claude` 包；文件头保留了归属声明。

### XTerm

- 项目：[XTerm](https://github.com/Rockytkg/XTerm)
- 版本：1.0.6
- 许可证：MIT
- 许可证文本：[licenses/XTerm-LICENSE.txt](./licenses/XTerm-LICENSE.txt)

服务器管理模块（`src-tauri/server-core`）的 SSH / SFTP 后端是精简重写，沿用了
XTerm 的 `russh` / `russh-sftp` 用法、主机密钥指纹（`ring` SHA-256、无填充
base64、`SHA256:` 前缀）与连接超时。未复制其 Vue 前端；本应用界面为 React。

---

## 2. 随附的库

下表列出随构建产物一起分发的**直接依赖**。确切版本由 `pnpm-lock.yaml` 与
`src-tauri/Cargo.lock` 锁定。传递依赖由同样的两个锁文件解析；其中许可证并非宽松
许可的包，在 Rust 表之后单独列出。每个依赖都在自己的 `node_modules` 目录或 crate
源码中附带许可证文本。

### JavaScript / TypeScript

| 包 | 许可证 |
|----|--------|
| `7z-wasm` | LGPL + unRAR 限制 —— 见 §3 |
| `@asciidoctor/core` | MIT |
| `@codemirror/commands` | MIT |
| `@codemirror/lang-markdown` | MIT |
| `@codemirror/language` | MIT |
| `@codemirror/search` | MIT |
| `@codemirror/state` | MIT |
| `@codemirror/view` | MIT |
| `@dnd-kit/core` | MIT |
| `@dnd-kit/sortable` | MIT |
| `@dnd-kit/utilities` | MIT |
| `@kenjiuno/msgreader` | Apache-2.0 |
| `@lezer/highlight` | MIT |
| `@mind-elixir/import-xmind` | MIT |
| `@tailwindcss/vite` | MIT |
| `@tanstack/react-virtual` | MIT |
| `@tauri-apps/api` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-dialog` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-global-shortcut` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-opener` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-process` | MIT OR Apache-2.0 |
| `@tauri-apps/plugin-window-state` | MIT OR Apache-2.0 |
| `@xterm/addon-fit` | MIT |
| `@xterm/xterm` | MIT |
| `ag-psd` | MIT |
| `buffer` | MIT |
| `cfb` | Apache-2.0 |
| `chart.js` | MIT |
| `class-variance-authority` | Apache-2.0 |
| `clsx` | MIT |
| `cmdk` | MIT |
| `cn` | MIT |
| `codelet` | MIT |
| `comlink` | Apache-2.0 |
| `docx-preview` | Apache-2.0 |
| `dompurify` | MPL-2.0 OR Apache-2.0 |
| `exceljs` | MIT |
| `fast-xml-parser` | MIT |
| `fflate` | MIT |
| `fzstd` | MIT |
| `highlight.js` | BSD-3-Clause |
| `i18next` | MIT |
| `i18next-browser-languagedetector` | MIT |
| `icojs` | MIT |
| `jszip` | MIT OR GPL-3.0-or-later |
| `katex` | MIT |
| `libarchive.js` | MIT |
| `lottie-web` | MIT |
| `lucide-react` | ISC |
| `mammoth` | BSD-2-Clause |
| `marked` | MIT |
| `mermaid` | MIT |
| `mind-elixir` | MIT |
| `node-unrar-js` | MIT |
| `opentype.js` | MIT |
| `papaparse` | MIT |
| `pdfjs-dist` | Apache-2.0 |
| `postal-mime` | MIT-0 |
| `pptxviewjs` | MIT |
| `radix-ui` | MIT |
| `react`、`react-dom` | MIT |
| `react-day-picker` | MIT |
| `react-i18next` | MIT |
| `react-resizable-panels` | MIT |
| `rtf.js` | MIT |
| `seek-bzip` | MIT |
| `sonner` | MIT |
| `sql.js` | MIT |
| `tailwind-merge` | MIT |
| `tailwindcss` | MIT |
| `utif` | MIT |
| `xlsx` | Apache-2.0 |
| `xz-decompress` | MIT |
| `yaml` | ISC |
| `zustand` | MIT |

### Rust

| crate | 许可证 |
|-------|--------|
| `argon2` | MIT OR Apache-2.0 |
| `async-imap` | MIT OR Apache-2.0 |
| `async-native-tls` | MIT OR Apache-2.0 |
| `async-trait` | MIT OR Apache-2.0 |
| `base64` | MIT OR Apache-2.0 |
| `blake3` | CC0-1.0 OR Apache-2.0 OR Apache-2.0 WITH LLVM-exception |
| `bytes` | MIT |
| `chacha20poly1305` | Apache-2.0 OR MIT |
| `chrono` | MIT OR Apache-2.0 |
| `clap` | MIT OR Apache-2.0 |
| `clash-prism-extension` | Apache-2.0 |
| `dirs` | MIT OR Apache-2.0 |
| `encoding_rs` | (Apache-2.0 OR MIT) AND BSD-3-Clause |
| `font-kit` | MIT OR Apache-2.0 |
| `flate2` | MIT OR Apache-2.0 |
| `fontdb` | MIT |
| `fs2` | MIT OR Apache-2.0 |
| `futures-util` | MIT OR Apache-2.0 |
| `getrandom` | MIT OR Apache-2.0 |
| `git2` | MIT OR Apache-2.0 |
| `hex` | MIT OR Apache-2.0 |
| `indexmap` | Apache-2.0 OR MIT |
| `keyring` | MIT OR Apache-2.0 |
| `lettre` | MIT |
| `log` | MIT OR Apache-2.0 |
| `mailparse` | 0BSD |
| `mime_guess` | MIT |
| `notify-debouncer-mini` | MIT OR Apache-2.0 |
| `once_cell` | MIT OR Apache-2.0 |
| `png` | MIT OR Apache-2.0 |
| `portable-pty` | MIT |
| `quick-xml` | MIT |
| `rand` | MIT OR Apache-2.0 |
| `regex` | MIT OR Apache-2.0 |
| `reqwest` | MIT OR Apache-2.0 |
| `ring` | Apache-2.0 AND ISC |
| `rusqlite` | MIT |
| `russh` | Apache-2.0 |
| `russh-sftp` | Apache-2.0 |
| `serde`、`serde_json` | MIT OR Apache-2.0 |
| `serde_yaml_ng` | MIT |
| `serde_yml` | MIT OR Apache-2.0 |
| `sha2` | MIT OR Apache-2.0 |
| `sqlx` | MIT OR Apache-2.0 |
| `tauri` | Apache-2.0 OR MIT |
| `tauri-plugin-dialog` | Apache-2.0 OR MIT |
| `tauri-plugin-global-shortcut` | Apache-2.0 OR MIT |
| `tauri-plugin-opener` | Apache-2.0 OR MIT |
| `tauri-plugin-process` | Apache-2.0 OR MIT |
| `tauri-plugin-single-instance` | Apache-2.0 OR MIT |
| `tauri-plugin-updater` | Apache-2.0 OR MIT |
| `tauri-plugin-window-state` | Apache-2.0 OR MIT |
| `tempfile` | MIT OR Apache-2.0 |
| `thiserror` | MIT OR Apache-2.0 |
| `tokio` | MIT |
| `tokio-util` | MIT |
| `toml` | MIT OR Apache-2.0 |
| `toml_edit` | MIT OR Apache-2.0 |
| `url` | MIT OR Apache-2.0 |
| `uuid` | Apache-2.0 OR MIT |
| `walkdir` | Unlicense OR MIT |
| `webview2-com` | MIT |
| `which` | MIT |
| `windows` | MIT OR Apache-2.0 |
| `windows-core` | MIT OR Apache-2.0 |
| `windows-sys` | MIT OR Apache-2.0 |
| `winreg` | MIT |
| `zeroize` | Apache-2.0 OR MIT |
| `zip` | MIT |

`tauri-build` 是构建期依赖，不随产物分发。

### 需要单独说明的传递依赖

两个锁文件解析出约 500 个 JavaScript 包与 850 个 Rust 包。绝大多数采用 MIT、
Apache-2.0、BSD、ISC 或其兼容组合。例外如下：

| 包 | 许可证 | 引入路径 | 说明 |
|----|--------|----------|------|
| `elkjs` | EPL-2.0 | `mermaid` | **不随产物分发。** `vite.config.ts` 将该包别名到 `src/lib/elk-stub.ts`，因为 EPL-2.0 不在移植门槛的允许清单内。显式请求 ELK 布局的图表会提示该布局不可用；其余 Mermaid 布局一律使用 dagre。 |
| `lightningcss`、`lightningcss-win32-x64-msvc` | MPL-2.0 | `@tailwindcss/vite`、`vite` | 仅构建期使用，不随应用分发。 |
| `buffers` | 未声明 | `exceljs` → `unzipper` → `binary` | **不随产物分发。** Vite 解析的是 ExcelJS 的 `browser` 入口（`dist/exceljs.min.js`），该构建使用 JSZip，不含 `unzipper`、`binary` 或 `buffers` 代码。 |

MPL-2.0 是文件级著佐权，与 AGPL-3.0-only 兼容；上述 MPL-2.0 组件是构建工具，不随
产物分发。Apache-2.0 全文见
[licenses/Apache-2.0.txt](./licenses/Apache-2.0.txt)。

上面这些 MIT、BSD、ISC、Apache-2.0、MPL-2.0 与 LGPL 组件与 AGPL-3.0-only 兼容：
组合作品以 AGPL-3.0-only 分发，各库保留自己的条款。`7z-wasm` 单独适用 §3 的声明，
分发时必须一并附上。

---

## 3. 7-Zip 声明

`7z-wasm`（`https://github.com/use-strict/7z-wasm`）内嵌了 7-Zip。其许可证要求在
分发时附带本声明：

> 7-Zip Copyright (C) 1999-2015 Igor Pavlov.
>
> Licenses for files are:
>
> 1. `7zz.*.js`, `7zz.wasm`: GNU LGPL + unRAR restriction
> 2. All other files: GNU LGPL
>
> The GNU LGPL + unRAR restriction means that you must follow both GNU LGPL
> rules and unRAR restriction rules.

unRAR 限制的含义是：该源码可以无限制地用于处理 RAR 压缩包，但**不得用于开发与
RAR 兼容的压缩工具**；不得用 RAR 压缩器或 unRAR 重建 RAR 压缩算法。

7-Zip 声明与 unRAR 限制的文本见：

- [licenses/7z-wasm-License.txt](./licenses/7z-wasm-License.txt)
- [licenses/7z-wasm-unRarLicense.txt](./licenses/7z-wasm-unRarLicense.txt)

其中引用的 GNU 宽通用公共许可证（LGPL）全文见
[licenses/LGPL-2.1.txt](./licenses/LGPL-2.1.txt)。

`node-unrar-js` 使用 MIT 许可证，不带单独的 unRAR 限制。

---

## 4. 报告遗漏

如果你认为某个作品被分发却没有附带它要求的声明，请到
https://github.com/Anfioo/WingHarness/issues 提 issue —— 见
[CONTRIBUTING.zh-CN.md](./CONTRIBUTING.zh-CN.md)。
