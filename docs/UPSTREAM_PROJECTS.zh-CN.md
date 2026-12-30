# 上游项目与移植记录

WingHarness 源自作者自己的私有工作流应用
[MaBangProjectsWorkflows](https://github.com/Anfioo/MaBangProjectsWorkflows)，
现在已经在自己的仓库中承载了那个应用的功能。而 MaBang 自身又承载了一批开源项目
的代码，所以每个移植功能的上游是一条**链**：上游项目 → MaBangProjectsWorkflows
→ WingHarness。

这份文件是这条链的唯一记录，有两个目的：

1. **许可证卫生。** WingHarness 采用 AGPL-3.0-only。只有与本项目兼容的许可证才
   允许移植，并且声明必须随代码一起走。
2. **移植记录。** 它说明哪些上游已经在这里，以及哪些绝对不能拿。

实际随本仓库分发的第三方内容列在
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。本文件额外记录那些只是
读过的项目。

## 状态

| 状态       | 含义                                           |
| ---------- | ---------------------------------------------- |
| **已移植** | 该项目的代码或数据已经在本仓库中。             |
| **仅参考** | 为行为或设计而阅读；两个仓库中都没有它的代码。 |

## 许可证门槛

只有下列许可证的项目允许移植进 WingHarness：

| 上游许可证                         | 是否允许移植             | 原因                                                          |
| ---------------------------------- | ------------------------ | ------------------------------------------------------------- |
| AGPL-3.0                           | 允许                     | 与本项目同一许可证。                                          |
| GPL-3.0-only / GPL-3.0-or-later    | 允许                     | GPLv3 §13 允许与本 AGPLv3 项目组合；移植部分保留其 GPL 声明。 |
| MIT、BSD-2/3-Clause、ISC、MIT-0    | 允许                     | 宽松许可，与 AGPL-3.0 兼容。                                  |
| Apache-2.0                         | 允许                     | 与 AGPL-3.0 单向兼容。                                        |
| MPL-2.0、LGPL-2.1/3.0              | 允许，作为库或文件级组件 | 弱著佐权，与 AGPL-3.0 兼容。                                  |
| 没有许可证文件                     | **禁止**                 | 默认版权归作者所有（all rights reserved）。先取得作者许可。   |
| “保留所有权利”、非商业或自定义条款 | **禁止**                 | 不兼容。                                                      |

拿不准时就不要移植。向上游作者取得书面许可，并把许可记录写进
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)。

## 清单

### 已移植进本仓库

证据列记录移植核验时发现的内容：对移植文件与各检出做 SHA-256 比对，以及全源码
范围内的项目名检索（2026-11-05）。

| 上游                                                                        | 许可证            | 模块                                                                                              | 证据                                                                                                                                                        |
| --------------------------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Argus](https://github.com/Ray-lea/Argus)                                   | AGPL-3.0-or-later | `src-tauri/argus-core`、`src-tauri/argus-service`、`task-manager` 页面与 `src-tauri/src/argus`    | 0.3.4，提交 `709b26d3`（2026-10-26）；引擎为移植并裁剪，含启动项、连接与历史，界面按本仓技术栈重写；`argus-core/UPSTREAM.md` 与 `argus-service/UPSTREAM.md` |
| [tweakcn](https://github.com/jnsahaj/tweakcn)                               | Apache-2.0        | `src/lib/theme/presets.json`                                                                      | 生成的数据快照；`licenses/tweakcn-LICENSE.txt`                                                                                                              |
| [MangoDisk](https://github.com/harry0703/MangoDisk)                         | GPL-3.0-only      | `systools-core`、`systools` 页面                                                                  | 导入时 10 个逐字节相同的文件；`systools-core/UPSTREAM.md`                                                                                                   |
| [TizuMark](https://github.com/tizuio/TizuMark-Markdown-Editor)              | GPL-3.0-only      | `md-editor-core`、`md-editor` 页面                                                                | 属改写，无相同文件；`md-editor-core/UPSTREAM.md`                                                                                                            |
| [angkorgit](https://github.com/cheat2001/angkorgit)                         | MIT               | `git-core`、`git-repo` 页面                                                                       | 导入时 16 个逐字节相同的文件，当前仍有 7 个；`git-core/UPSTREAM.md`                                                                                         |
| [OrcaSVN](https://github.com/wustites/OrcaSVN)                              | MIT               | `svn-core`、`svn-workspace` 页面                                                                  | 整体移植；`svn-core/UPSTREAM.md`                                                                                                                            |
| [shaic](https://github.com/dariocurr/shaic)                                 | MIT               | `agent-sync-core`、`ai-config` 页面                                                               | 导入时 51 个逐字节相同的文件，当前仍有 50 个；`agent-sync-core/UPSTREAM.md`                                                                                 |
| [McpHub](https://github.com/Soflutionltd/McpHub)                            | MIT               | `src-tauri/src/mcphub`、`mcp-hub` 页面                                                            | 每个源文件都保留归属声明                                                                                                                                    |
| [XTerm](https://github.com/Rockytkg/XTerm)                                  | MIT               | `server-core`、`servers` 页面                                                                     | 属改写，无相同文件；`server-core/UPSTREAM.md`                                                                                                               |
| [Frpilot](https://github.com/leapfu/frpilot)                                | MIT               | `frp-core`、`frp` 页面                                                                            | 属改写，无相同文件；`frp-core/UPSTREAM.md`                                                                                                                  |
| [jetbrains-cc-gui](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui) | MIT               | `claude-chat` 页面、`claude_history.rs`                                                           | 行为移植；1 个相同的通用小工具 `cn.ts`                                                                                                                      |
| [use-claude](https://github.com/ekaone/use-claude)                          | MIT               | `src/lib/use-claude`                                                                              | 文件头注明 Vendored from `@ekaone/use-claude` (MIT)                                                                                                         |
| [cc-switch](https://github.com/farion1231/cc-switch)                        | MIT               | `ccs`、`cc-switch` 页面                                                                           | 图标取自其 `src/icons/extracted`（`hermes.png`、`antigravity.svg`、`zcode.png`）；读取其 SQLite 数据库；19 应用供应商模型、各应用 `settings_config` 形状与 `jsonc_document.rs` 处理方式按上游移植。 |
| [openidea](https://github.com/l0ng-ai/openidea)                             | Apache-2.0        | `db-core`、数据库页面（`src/pages/database`）：SQL 编辑器、结果表格、对象树、工作区页签、执行计划 | 按本项目约定改写，无相同文件；`db-core/UPSTREAM.md` 与 `src/pages/database/UPSTREAM.md`                                                                     |
| [SpacePreview](https://github.com/likehao19/SpacePreview)                   | MIT               | `space-preview-core`、`src/lib/space-preview`、`src/components/space-preview`、`preview-window`   | 版本 0.10.22（`db531eb`）；引擎与查看器近乎逐字移植，宿主与独立窗口属重写；`space-preview-core/UPSTREAM.md` 与 `src/components/space-preview/UPSTREAM.md`   |

| [moin](https://github.com/exxvius/moin) | MIT | `moin-core`、`moin` 页面、`extension/` | 0.4.0，提交 `79e7587`；按本仓架构改写；`moin-core/UPSTREAM.md` |
| [OneMail](https://github.com/zhihui-hu/one-mail) | AGPL-3.0-only | `one-mail-core`、`one-mail` 页面 | 0.1.0，提交 `181ccb6`；引擎按本仓的存储与命令层重写，界面用本仓组件重建，邮件 HTML 预处理器与 HTML 转文本直接移植；`one-mail-core/UPSTREAM.md` |
| [mise_gui](https://github.com/likaia/mise_gui) | MIT | `src-tauri/mise-core`、`mise` 页面（`src/pages/mise`） | 1.0.8，提交 `db111d7`；Dart 服务层重写为 Rust，Flutter 界面重写为 React，无相同文件；`mise-core/UPSTREAM.md` |
| [devdeck](https://github.com/n0t4u404/tauri-plugin-devdeck) | MIT | `src-tauri/vendor/tauri-plugin-devdeck` | 1.0.0，crate 及其仓库被撤下后于 2026-12-01 从 registry 缓存原样内置；仅用于开发调试；`vendor/tauri-plugin-devdeck/UPSTREAM.md` |
| [Microsoft ConPTY](https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.260930003) | MIT | `src-tauri/resources/conpty` | 1.25.260930003，通过 OpenIDEA 获取的微软签名 DLL 与配套控制台宿主，未经修改；`resources/conpty/UPSTREAM.md` |
| [Kivo](https://github.com/TrisH0x2A/Kivo) | MIT | `src-tauri/api-core/src/kivo`、`src/lib/api-core/kivo` | 0.4.1，提交 `10a6e48`（2026-10-09）；4 个文件带 MIT 声明头直拷，仅改模块导入路径；`api-core/UPSTREAM.md`、`licenses/Kivo-LICENSE.txt` |

**这一组的说明**

- **MangoDisk** 与 **TizuMark** 是 GPL-3.0-only，依 GPLv3 §13 并入本
  AGPL-3.0-only 作品。这两部分保留其 GPL-3.0-only 声明，完整 GPL 文本见
  `licenses/GPL-3.0.txt`。它们也是本项目保持著佐权、而非改为宽松许可的原因。
- **cc-switch** 主要是集成而非复制：应用读取 `~/.cc-switch/cc-switch.db`。19 应用
  供应商模型、各应用 `settings_config` 形状与 `jsonc_patch.rs`（源自
  `jsonc_document.rs`）按上游移植，`hermes.png`、`antigravity.svg` 与 `zcode.png`
  图标逐字节复制，声明仍然必须随行。
- 每个整块搬过来的 crate 或子系统都保留一份目录级 `UPSTREAM.md`：`git-core`、
  `svn-core`、`systools-core`、`md-editor-core`、`frp-core`、`server-core`、
  `agent-sync-core`、`db-core`、`argus-core`、`argus-service`、
  `space-preview-core`、`moin-core`、`one-mail-core`、`mise-core` 与 `api-core`（针对其 `kivo/` 子目录）。
  预览的两半各有一份——Rust crate 与前端查看器。各上游的许可证文本放在 `licenses/`；GPL 上游
  指向本项目的 `LICENSE`。
- **Argus** 是 AGPL-3.0-or-later，与本项目同属一个许可证家族，因此移植的两个
  crate 保留 AGPL 声明并指向本项目的 `LICENSE`。搬了核心监控链路、服务目录、
  启动项、连接与历史存储——它们支撑任务管理器的服务、启动项、连接与历史标签，
  以及特权服务的服务控制与断开连接操作。规则模块、文件占用、句柄、PawnIO 驱动、
  传感器服务与任务管理器替换均未移植。
- **OneMail** 是 AGPL-3.0-only，与本项目相同。只搬了邮件引擎、预处理器与 HTML 转
  文本；OAuth、Gmail/Graph 同步、AI、备份与后台 supervisor 均未移植。

### 仅参考 —— 未复制代码

| 上游                                                                  | 许可证       | 参考内容                                                                                   |
| --------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------ |
| [clash-verge-rev](https://github.com/clash-verge-rev/clash-verge-rev) | GPL-3.0-only | Clash 页面的设计；`prism-core` 本身是第一方代码，建立在 `clash-prism-extension` crate 之上 |
| [Rust-Frp](https://github.com/Nu0vo1212/Rust-Frp)                     | Apache-2.0   | FRP 协议与进程行为                                                                         |
| [Zephyr](https://github.com/Juwan-Hwang/Zephyr)                       | MIT          | Mihomo GUI 设计                                                                            |
| [nest-unzip](https://github.com/LingLingDayo/nest-unzip)              | 无许可证     | 归档解压行为：嵌套深度、按父目录跳过同级包、回滚、进度                                     |
| [Zinnia](https://github.com/BurntToasters/Zinnia)                     | MPL-2.0      | Windows 经典右键菜单布局、argv 路由、多选交接                                              |
| [Tools3000](https://github.com/yuan278501381/Tools3000)               | GPL-3.0 + Windows 链接例外 | 按键统计页面信息架构、键帽布局表、连发过滤与键鼠钩子统计语义；实现全部为本仓重写           |

## 移植检查清单

每移植一个功能都按此执行。

1. **确认上游。** 沿着链找到最初的原始项目，而不只是 MaBang。查的是**原始项目**
   的许可证，而不是中间副本的。
2. **对照门槛。** 许可证必须在上面允许的列表内。上游没有许可证就停下来去问。
3. **记录版本。** 在移植条目中记下上游版本与提交（或写在该目录的 `UPSTREAM.md`
   中，见下）。
4. **保留署名头。** 每个移植文件开头都写一行注释，注明上游项目与许可证。
5. **为整目录写 `UPSTREAM.md`。** 整个 crate 或子系统被搬过来时写它，记录来源、
   版本、改了什么、以后如何跟进上游变更。可参照
   `src-tauri/agent-sync-core/UPSTREAM.md`。
6. **更新声明。** 把项目加进
   [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)，并在此处翻转状态。
7. **补文档。** 在 `docs/features/` 下补双语指南（`FEATURE.md` 与 `FEATURE.zh-CN.md`），
   并在两个 README 中挂上链接。
8. **验证构建。** `pnpm check`，再加上该功能自己的冒烟测试。

## 变更记录

| 日期       | 变更                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-05 | 创建本文件；清单由两个仓库及其 `.dev` 检出目录整理得出。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2026-11-05 | 重新核验：对 MaBang `src/`、`src-tauri/`、`scripts/` 下每个文件做哈希并与各检出比对，同时全源码检索每个项目名。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 2026-11-05 | WingHarness 吸收 MaBangProjectsWorkflows 的代码树；所有待移植模块均已进入本仓库，状态翻转为**已移植**。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-11-05 | 许可证审查：上游许可证文本补入 `licenses/`，每个已移植 crate 补署名头与 `UPSTREAM.md`，tweakcn 由 MIT 更正为 Apache-2.0，证据列更新为当前代码树状态。                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-11-06 | openidea 由**仅参考**翻转为**已移植**：其 `crates/ide-db` 成为 `src-tauri/db-core`，`db-core/UPSTREAM.md` 记录差异。                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-11-06 | 数据库 P2：把 `ide-db` 的内省部分（`sql.rs` 的目录查询、`lib.rs` 的 DTO）加入为 `db-core/src/{sql,objects}.rs`，对应 `db_databases`、`db_schemas`、`db_tables`、`db_table_details`、`db_schema_objects`。                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2026-11-07 | 数据库 P3：多语句执行、表分页与行编辑、DDL 生成、补全、带页签的窗口与 CodeMirror 控制台，取自 `ide-db` 及 openidea 的前端；新增 `src/pages/database/UPSTREAM.md`，更新 `db-core/UPSTREAM.md`。                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-11-07 | 数据库 P4（工作区）：查询文件、页签持久化与行数上限作为本仓原创的 `db-core` 工作区，执行计划取自 `ide-db` 的 `plan.rs`；树分组、表格交互与页签栏行为对齐 openidea。已更新 `db-core/UPSTREAM.md` 与 `src/pages/database/UPSTREAM.md`。                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-11-10 | 记录 SpacePreview 为**已移植**：其 Rust 侧成为 `space-preview-core`，引擎与查看器成为 `src/lib/space-preview` 与 `src/components/space-preview`，服务于升级后的文件预览页、独立预览窗口与编辑器预览页签。CAD/3D/RAW/设计稿及 Graphviz（EPL-2.0）分支未移植。                                                                                                                                                                                                                                                                                                                                                |
| 2026-11-10 | 许可证审查后续：mermaid 把 `elkjs`（EPL-2.0）带进了打包产物；`vite.config.ts` 现在将其别名到 `src/lib/elk-stub.ts`，不再随包分发该代码。`buffers`（无许可证）经确认不会进入 Excel 查看器的打包产物，因为 Vite 解析的是 ExcelJS 的浏览器构建。                                                                                                                                                                                                                                                                                                                                                               |
| 2026-11-11 | moin 0.4.0（`79e7587`，MIT）移植为 `src-tauri/moin-core`、下载页面与 `extension/`；新增 `moin-core/UPSTREAM.md` 和 `licenses/moin-LICENSE.txt`，更新声明。通用守护进程改为内嵌命令／事件，保留扩展 RPC 与 aria2 后端。                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-11-18 | Argus 0.3.4（`709b26d3`，AGPL-3.0-or-later）移植为 `src-tauri/argus-core` 与 `src-tauri/argus-service`，服务于 `/task-manager` 任务管理器页面。移植发生在本仓切换为 AGPL-3.0-only 之后，因此移植代码保留其 AGPL 声明，合并作品以 AGPL-3.0-only 分发；仓库内 GPL-3.0-only 上游（MangoDisk、TizuMark）仍保留各自声明，按 GPLv3 §13 并入。PawnIO 驱动、传感器、任务管理器替换、管理员助手、句柄查询以及规则与文件占用模块均未移植；启动项、连接与历史模块后来为页面的新标签补移植。新增 `argus-core/UPSTREAM.md`、`argus-service/UPSTREAM.md` 与成对的功能文档 `docs/features/TASK_MANAGER.md` / `.zh-CN.md`。 |
| 2026-11-18 | OneMail 0.1.0（`181ccb6`，AGPL-3.0-only）移植为 `src-tauri/one-mail-core` 与 `/one-mail` 页面；新增 `one-mail-core/UPSTREAM.md` 与成对的功能文档 `docs/features/ONE_MAIL.md` / `.zh-CN.md`。OAuth、Gmail/Graph 同步、AI、备份与后台 supervisor 未移植。                                                                                                                                                                                                                                                                                                                                                     |
| 2026-11-22 | mise_gui 1.0.8（`db111d7`，MIT）移植为 `src-tauri/mise-core` 与 `/mise` 环境管理页面；新增 `mise-core/UPSTREAM.md`、`licenses/mise_gui-LICENSE.txt` 与成对的功能文档 `docs/features/MISE.md` / `.zh-CN.md`。Dart 服务层重写为 Rust，Flutter 界面重写为 React；GUI 自更新、应用自更新、窗口 chrome、托盘、Mock、Dart 测试、配置监听、登录 shell 探测与旧数据迁移均未移植。                                                                                                                                                                                                                                   |
| 2026-12-01 | 归档：nest-unzip（无许可证）与 Zinnia（MPL-2.0）登记为**仅参考**。只参考了解压行为、经典右键菜单布局、argv 路由与多选交接；`src-tauri/archive-core` 与 `/archive` 页面为第一方代码，因此 `THIRD_PARTY_NOTICES.md` 不变。新增成对的功能文档 `docs/features/ARCHIVE.md` / `.zh-CN.md`。                                                                                                                                                                                                                                                                                                                       |
| 2026-12-01 | devdeck 1.0.0（MIT）在该 crate 从 crates.io 消失且仓库被删除后，原样内置为 `src-tauri/vendor/tauri-plugin-devdeck`；发布构建改为按路径解析，不再失败。它仅用于开发调试。新增 `vendor/tauri-plugin-devdeck/UPSTREAM.md` 与 `licenses/devdeck-LICENSE.txt`。                                                                                                                                                                                                                                                                                                                                                  |
| 2026-12-02 | 任务管理器去重：移除启动项标签与 `argus_startup_*` 命令，系统工具的启动项成为唯一口。更新 `argus-core/UPSTREAM.md`、`docs/features/TASK_MANAGER.md` / `.zh-CN.md` 与备份恢复清单。                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-12-03 | 任务管理器启动项恢复：启动项标签、`argus_startup_*` 命令与备份恢复清单条目重新加入，改为移除系统工具的启动项管理。更新 `argus-core/UPSTREAM.md`、`docs/features/TASK_MANAGER.md` / `.zh-CN.md` 与 `docs/features/SYSTOOLS.md` / `.zh-CN.md`。                                                                                                                                                                                                                                                                                                                                                               |
| 2026-12-25 | Kivo 0.4.1（`10a6e48`，MIT）登记为**已移植**：`models.rs`、`import.rs`、`export.rs` 与 `http-ui.js` 带 MIT 声明头直拷进 `src-tauri/api-core/src/kivo` 与 `src/lib/api-core/kivo`，由第一方桥接层与 Tauri 命令层接入 API 客户端的导入、导出、cURL 与 12 语言代码生成。新增 `api-core/UPSTREAM.md`、`licenses/Kivo-LICENSE.txt`、`THIRD_PARTY_NOTICES.md` 与成对功能文档 `docs/features/API_CLIENT.md` / `.zh-CN.md`。 |
