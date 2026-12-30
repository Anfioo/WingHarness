# 归档

**归档**（Archive）页在本机解压与压缩归档。它是主窗口里的一个页面，而双击
归档时会另开一个独立进度窗口。全新布局会把入口放在侧栏的 **工作台** 分组。
它驱动本机的 7-Zip 可执行文件；既不内置、也不下载或替换 7-Zip。

引擎是 [`src-tauri/archive-core`](../../src-tauri/archive-core)（crate
`archive-core`，库 `archive_core`）。nest-unzip（无许可证）与 Zinnia
（MPL-2.0）只用于参考行为与注册表布局，没有复制任何代码。两者在
[UPSTREAM_PROJECTS.md](../UPSTREAM_PROJECTS.md) 中登记为仅参考，且不在
`THIRD_PARTY_NOTICES.md` 中新增声明。

## 路由与文件

| 路由 | 渲染内容 |
| --- | --- |
| `/archive` | 页面：工具栏、拖放区、任务列表、控制台、压缩对话框 |
| `/archive-progress` | 单个双击归档的独立进度窗口 |

| 路径 | 职责 |
| --- | --- |
| `src/pages/archive/index.tsx` | 页面壳；组装工具栏、拖放区、任务列表与控制台，以及压缩对话框 |
| `src/pages/archive/progress-window.tsx` | 独立进度窗口：两条进度条、时间估算、当前文件名、密码输入、快捷开关与杂项设置菜单 |
| `src-tauri/src/archive_window.rs` | 在主线程为每个任务创建 `archive-progress-<taskId>` 窗口，并恢复隐藏到托盘的窗口 |
| `src/windows/settings/archive-section.tsx` | 系统设置窗口中的归档分节；渲染同一份设置表单 |
| `src/components/archive/` | `add-toolbar`、`drop-zone`、`task-list`、`task-card`、`console-panel`、`settings-panel`、`compress-dialog`、`integration-section` |
| `src/hooks/use-archive-tasks.ts` | 模块级任务 store：快照、三个事件订阅、唤起补拉与任务动作 |
| `src/hooks/use-archive-settings.ts` | 设置、工具状态与集成状态；保存前先读取已持久化的文档再合并，避免旧快照覆盖更新的值 |
| `src/hooks/use-archive-ui.ts` | 模块级 UI 状态：压缩对话框与控制台 |
| `src/commands/services/archive/` | 17 条 `archive_*` 命令及其 DTO 的类型化封装 |
| `src/i18n/locales/<code>/archive.json` | 所有内置语言的 `archive.*` 命名空间，逐键一致 |
| `src-tauri/archive-core/src/` | `detect`、`store`、`queue`、`extract`、`compress`、`formats`、`targets`、`launch`、`integration`、`proc`、`trash` |
| `src-tauri/resources/archive-icons/` | 每种归档格式一个 `.ico`，随安装包用于资源管理器的文件图标 |
| `src-tauri/windows/installer-hooks.nsh` | `NSIS_HOOK_PREUNINSTALL`：删除集成写入的全部 HKCU 键 |

`/archive` 是主窗口页面，没有窗口记录。`/archive-progress` 是独立路由，也没有
`tauri.conf.json` 记录：根 crate 按需创建标签为 `archive-progress-<taskId>` 的
窗口，能力表通过 `archive-progress-*` 放行。侧栏分组是既有的 `workspace`。

## 页面结构

```
/archive
├── 页头          （AppShell：标题与副标题）
├── 工具栏        添加文件 / 添加文件夹 / 压缩 / 开始 / 全部取消 / 设置，以及 7-Zip 徽标
├── 拖放区        整页拖放目标，包住列表与控制台
│   ├── 任务列表  空态、批量操作、每任务一张卡片
│   └── 控制台    当前任务的日志环，可折叠为标题栏
└── 压缩对话框
```

- **工具栏**——添加归档只入队，任务开始前不写盘。**开始**在选中的待执行
  任务可启动时只启动它，否则启动所有未等待密码的待执行任务。**全部取消**
  取消所有运行中的任务。任务运行中禁止添加；7-Zip 缺失
  （`archive.errors.tool-missing`）或版本过低
  （`archive.errors.tool-unavailable`）时，**开始/压缩**会说明为何禁用。
- **拖放区**——整页拖放目标。拖入或选择的归档成为解压任务；其他文件与目录
  打开压缩对话框并预填。
- **任务列表**——按入队顺序，普通列表（不虚拟化）。空态含拖放提示与
  **添加文件**按钮。批量操作是开始、全部取消与清除已完成；没有逐行多选。
  卡片显示类型、状态、进度、嵌套层级、目标目录（仅解压任务，待执行时可改）、
  **查看日志**（选中任务并打开控制台）、成功后的**打开目标目录**，以及引擎
  报告 `needsPassword` 时的密码输入。移除与清除已完成的会先确认，都不动文件。
- **控制台**——当前任务最近 500 行，滚动到底部时自动跟随。**清空**只在本地
  隐藏已显示的最高序号之前的行；引擎的环不受影响，下一行仍会出现。
- **设置**——位于系统设置窗口的归档分节，从工具栏的设置按钮或设置侧栏进入。
  包含 7-Zip 路径（留空即自动探测）、**重新探测**、双击模式、
  `extract-to` 默认目录、嵌套解压、单层子目录提升、并发数、压缩级别、线程数、
  五个进度窗口选项，以及资源管理器集成开关。集成切换失败会把开关回滚并显示错误。
- **压缩对话框**——源列表及其自带的添加文件/添加文件夹、格式、级别、线程、
  可选密码与确认、输出路径。对话框本地校验（复合后缀、输出后缀、流格式输入
  数量、密码支持），引擎再校验一次。

## 进度窗口

双击归档会为每个任务打开一个独立的无边框窗口；主窗口留在托盘。窗口读取
`?task=<id>&prompt=<0|1>`，并只订阅自己任务的 `archive:task`。

- **进度条**——上条是任务总进度（`progress`，按嵌套层级加权）；下条是当前层
  的进度（`currentProgress`，每层 0–100）。两条都显示百分比与
  `已用时 / 预计总时长`；剩余时间按已用时与总进度估算。
- **当前文件**——7-Zip `-bb1` 写到 stdout 的文件名进入 `currentFile`；进度条
  下方的一行显示它，未知时回退到任务标签。
- **状态区**——等待、进行中、已完成、已取消或失败；失败时显示翻译后的错误码。
  加密归档显示密码输入与**解锁**。
- **左下控件**——打开压缩文件所在位置（在资源管理器中定位源文件）、打开目标
  目录、切换**解压后打开文件所在位置**与**解压后不要关闭此窗口**，以及杂项设置
  菜单：**最小化至系统托盘**、**低优先级**、**解压后删除压缩文件**。每个开关都
  立即写入 `archive/settings.json` 的对应字段。
- **关闭**——任务处于等待或运行中时关闭窗口会取消任务并关闭。成功后若
  `openAfterExtract` 开启则打开目标目录，若未开启 `keepWindowOpen` 则 600 ms
  后自动销毁窗口；失败或取消的任务保持窗口打开。
- **最小化至托盘**——`minimizeToTray` 开启时，最小化按钮隐藏窗口而不是最小化；
  左键点击托盘图标（或托盘的显示项）会把隐藏的进度窗口与主窗口一起恢复。
- **`extract-to` 提示**——窗口自己弹出目标目录选择器，把结果写回
  `extractToDirectory`、设置任务目标并启动任务；取消选择器时待执行任务上会
  保留一个**开始**按钮。
- **`enqueue` 模式**——`doubleClickMode = enqueue` 时的 `Open` 唤起不开进度
  窗口，仍像以前一样显示主窗口的归档页。

## 任务队列

```
pending ──开始──> running ──> succeeded
   │                ├──────> failed    （密码失败后可重试）
   └──取消────────> cancelled <────────┘
```

- **并发**——信号量持有 `concurrency` 个槽位，夹在 1–4，默认 2。`start` 只
  启动 `pending` 任务，其余按入队顺序等待空位。
- **重试**——`failed` 是终态，只有密码失败（`password-required` 或
  `wrong-password`）例外：设置 `needsPassword`，卡片显示密码输入，
  **解锁**会保存密码并重新启动任务。重试以碰撞策略 `Skip` 解压而不是改名，
  因此上一次尝试已产出的文件不会被再改名一次。
- **密码生命周期**——密码只存在于任务内存中，从不写入 `settings.json`、
  从不写日志，并在任务结束时清空。
- **日志环**——每个任务最多 500 行，超出丢弃最旧行。任务事件按任务在 50 ms
  窗口内合并（终态立即发送），队列在任何子进程运行、扫描文件或发送事件期间
  都不持有锁。
- **事件**——任务任何变化都在 `archive:task` 上发送完整的 `ArchiveTaskView`；
  新日志行发送 `archive:log`。页面持有快照加这些事件，不轮询。唤起发送
  `archive:launch`，`archive_launch_drain` 返回页面挂载前触发的请求。
- **退出**——队列持有 7-Zip 子进程与工作线程，应用退出时取消它们。

## 解压

任务先解压自己的归档，然后可选地展开嵌套归档。

- **目标**
  - `sibling`——归档旁、以归档主名命名的文件夹。会去掉最长的已知后缀
    （`foo.tar.gz` → `foo`）；隐藏或不可用的主名（`.zip`、`.hidden.zip`、
    无已知后缀）回退到 `extracted`。已存在时追加 ` (1)`、` (2)`……
  - `in-place`——归档自身所在文件夹。除非请求要求覆盖，同名文件用 `-aou`
    改名。
  - `custom`——单个归档的一个明确绝对目录。同名文件改名，不覆盖。
- **源文件删除**——`deleteAfterExtract` 会在解压成功后把顶层源归档移入回收站
  （嵌套归档本来就会回收）；失败只记 `io` 日志，不改变任务结果。
- **优先级**——`lowPriority` 让 7-Zip 子进程在 Windows 上以
  `BELOW_NORMAL_PRIORITY_CLASS` 启动；其他平台忽略。设置值在任务入队时捕获。
- **碰撞策略**

  | 目标 | 目标已存在？ | 策略 |
  | --- | --- | --- |
  | Sibling | 皆可 | 覆盖 |
  | In-place | — | 改名（`-aou`），请求覆盖时覆盖 |
  | Custom | 否 | 覆盖 |
  | Custom | 是 | 改名（`-aou`） |
  | 任意重试 | — | 跳过（`-aos`） |

- **嵌套展开**——默认开启。第一层之后扫描目标目录下的每个文件夹并按父目录
  分组：
  - 某文件夹恰好只有一个归档 → 就地展开，随后把该中间包移入回收站；
  - 某文件夹有两个或更多归档 → 整个文件夹跳过并记日志——无关的包绝不会被
    按任意顺序解开；
  - 最多 20 层（把第一次解压算作第 1 层）；
  - 任务自身的归档永不被当作自己的嵌套包，即使目标是就地解压。
- **单层子目录提升**——默认关闭。开启时，目标目录若恰好只有一个条目且该条目
  是目录，就用 `fs::rename` 把子项上移一层；清空后的子目录用
  `fs::remove_dir` 删除，该调用不会递归删除。跨卷重命名报 `io`，不改为
  复制后删除。
- **取消**——取消会置位任务标志并结束子进程；任务以 `cancelled` 结束。

### 回滚

删除只走回收站（`trash`），绝不 `fs::remove_dir_all`。

- 解压只能回滚**本次运行新建的目标目录**，且只发生在嵌套层之前（深度 ≤ 1）。
  失败或取消时把该目录移入回收站。
- 就地目标、已存在的 `custom` 目标、嵌套失败（深度 > 1）与密码失败都保留已写
  出的内容；任务报告错误，半成品留在原处。
- 取消的压缩会把未完成的输出归档移入回收站。
- 除此之外不删除任何内容：解压与压缩都不会在上述规则之外移除已有文件，除了
  `deleteAfterExtract` 开启且解压成功时源归档会被移入回收站。

## 压缩

六种格式：`7z`、`zip`、`tar`、`gz`、`bz2`、`xz`。GZ、BZ2 与 XZ 是单流；
TAR 打包多个输入；7Z 与 ZIP 是完整归档。

- **输入**——至少一个，绝对路径且存在。流格式只接受一个输入。复合输出后缀
  （`.tar.gz`、`.tgz`、`.tar.bz2`、`.tbz2`、`.tar.xz`、`.txz`）被拒绝——
  先创建 TAR，再压缩该文件。
- **密码**——只有 7Z 与 ZIP 接受；其他格式一律拒绝。空字符串视为无密码。
  ZIP 使用 AES-256（`-mem=AES256`），7Z 使用默认 AES。密码从不持久化或写日志。
- **级别与线程**——级别 1–9（默认 5），线程 1–256（默认每 CPU 核心一个）。
  越界值会被夹取，因此陈旧设置仍能运行。
- **输出**——显式路径；否则单输入为 `<第一个输入所在目录>/<主名>.<后缀>`，
  多输入为 `archive.<后缀>`。相对显式路径按下文的工作目录解析。已存在的输出
  追加 ` (1)` 后缀。
- **工作目录**——所有输入的公共祖先，且始终严格位于每个输入之上。子进程在该
  目录运行并接收相对输入路径，归档里因此不会写入盘符绝对路径。位于其他盘符的
  输入保持绝对路径，因为没有相对形式。

## 7-Zip 探测

探测是只读的，顺序如下：

1. 已配置路径（完整可执行文件、包含 `7z.exe` 的目录，或裸命令名）；
2. `PATH`（`which` crate）；
3. `HKLM\SOFTWARE\7-Zip`、`HKLM\SOFTWARE\WOW6432Node\7-Zip`、
   `HKCU\SOFTWARE\7-Zip`；
4. 常见安装目录。

版本取自 `7z i` 输出中的 `7-Zip <version>` 行；最低接受 18.00。缺失或过旧仍是
一次成功的探测，报告 `minimumOk: false`，页面据此说明问题；只有启动任务时才会
变成 `tool-missing` 或 `tool-unavailable`。

## 资源管理器集成

所有键只写入 `HKCU`，因此不需要管理员权限。`<exe>` 是运行时
`current_exe()` 的路径。

| 菜单项 | 动词键 | 挂载位置 | 命令 |
| --- | --- | --- | --- |
| 压缩为 ZIP | `WingHarness.CompressZip` | `*`、`Directory`、`Directory\Background` | `--archive-compress-zip "%1"`（背景用 `"%V"`） |
| 压缩为 7Z | `WingHarness.Compress7z` | 同上 | `--archive-compress-7z "%1"`（背景用 `"%V"`） |
| 加入压缩队列 | `WingHarness.EnqueueCompress` | 同上 | `--archive-enqueue-compress "%1"`（背景用 `"%V"`） |
| 解压到当前目录 | `WingHarness.ExtractHere` | `SystemFileAssociations\.<ext>` | `--archive-extract-here "%1"` |
| 加入解压队列 | `WingHarness.EnqueueExtract` | `SystemFileAssociations\.<ext>` | `--archive-enqueue-extract "%1"` |

八个扩展名是 `zip`、`7z`、`rar`、`tar`、`gz`、`tgz`、`bz2`、`xz`。三个压缩
动词**不**重复挂到 `SystemFileAssociations`，因此归档文件显示五项，其他文件
显示三项。每个动词带 `MUIVerb`（英文；菜单不随应用语言切换）、指向可执行文件
的 `Icon`、`MultiSelectModel=Player`，以及固定顺序的 `Position`：
CompressZip 10、Compress7z 11、ExtractHere 12、EnqueueCompress 13、
EnqueueExtract 14。

`ExtractHere` 写入归档自身所在文件夹并传 `-aou`，同名文件会被改名
（`name_1.ext`），而不是覆盖或跳过。

文件关联（打开方式）：

- `HKCU\Software\Classes\WingHarness.Archive`——兜底 ProgID：默认值
  `WingHarness Archive`，`DefaultIcon` 为 `"<exe>",0`，`shell\open\command`
  为 `"<exe>" "%1"`。状态检查读取这个键。
- 每个扩展名一个 ProgID：`HKCU\Software\Classes\WingHarness.Archive.<ext>`——
  默认值 `WingHarness Archive`，`DefaultIcon` 指向该格式自己的图标，
  `shell\open\command` 为 `"<exe>" "%1"`。八个 `.ico` 放在
  `src-tauri/resources/archive-icons/`，随安装包落到
  `$RESOURCES/resources/archive-icons/`；清单从可执行文件所在目录推导该文件夹，
  不硬编码盘符。没有这些资源的构建（开发构建或安装不完整）退回 `"<exe>",0`。
- 八个扩展名各自在 `.<ext>\OpenWithProgids` 下写入值
  `WingHarness.Archive.<ext>`（空 `REG_SZ`）。开启时还会删除旧版本写入的
  共享值 `WingHarness.Archive`，避免「打开方式」列表出现重复项。
  开关本身从不写 `.<ext>\DefaultIcon`，也不写 `.<ext>` 的默认值；下面的
  关联操作会写。
- `HKCU\Software\Classes\Applications\wingharness.exe`——`FriendlyAppName`、
  `DefaultIcon`、`shell\open\command`，以及每个扩展名的
  `SupportedTypes\.<ext>` 条目，让「打开方式」列表稳定显示应用名。

从不写 `UserChoice`：默认应用保持用户的选择，页面只打开 Windows 的
**默认应用**设置。

**一键关联归档文件**——集成分节里的按钮会先开启集成，再为每个扩展名写两样
东西：`.<ext>` 的默认 ProgID（每用户默认处理程序），以及指向该格式图标的
`.<ext>\DefaultIcon`。图标由后者提供，因此即使 Windows 尚未指定默认应用，
资源管理器也会显示对应格式的图标；若该扩展名的 `UserChoice` 指向别的应用，
仍显示那个应用的图标。写入前，原来的值首次记录在
`WingHarness.Archive\Associations` 下（空值表示原本没有）。关闭集成或卸载时
恢复这些值，但只恢复仍与本次写入一致的值；用户之后改过的处理程序或图标
保持不动。Windows 的 `UserChoice` 始终优先于扩展名默认值，因此**默认应用**
只有在用户在**默认应用**设置里确认后才会改变；图标不需要这一步。

从只注册共享 `WingHarness.Archive` 的旧版本升级：下次写入这些键时（重新
开启集成，或启动时的重写）扩展名下的值会被换成新 ProgID。之后只要用户的
`UserChoice` 指向对应的格式 ProgID，资源管理器就显示该格式的图标；若
`UserChoice` 仍指向旧的共享 ProgID，则在用户于**默认应用**里重新为
该扩展名选择 WingHarness 之前，仍显示可执行文件图标。`UserChoice` 带哈希
保护且属于用户选择，应用绝不改写它。图标缓存可能比 `SHChangeNotify` 更顽固；
图标没变时重启资源管理器或重新登录。

生命周期：

- **开启**——写入全部键，回读 ProgID 与至少一个动词，持久化
  `integrationEnabled = true`，再调用 `SHChangeNotify(SHCNE_ASSOCCHANGED)`。
  写入失败会回滚已写的键。
- **关闭**——先恢复一键关联替换掉的扩展名默认值，再删除同一清单（包括
  `OpenWithProgids` 的**值**与 `Applications` 子树），持久化 `false`，再调用
  `SHChangeNotify`。
- **启动**——`integrationEnabled` 为 true 时 best-effort 重写键，使升级或重装
  执行过卸载钩子后不会静默丢失集成。
- **卸载**——`installer-hooks.nsh` 先恢复关联备份，再逐键删除同一清单。有一个
  测试双向比对钩子与运行时清单。
- **状态**——已启用意味着兜底 ProgID 的打开命令、每个格式 ProgID 的打开命令
  与至少一个动词都能回读；部分写入的集合读作未启用。其他平台返回
  `supported: false`。

## 双击与唤起

普通镜像路径（无 flag）就是双击，按 `doubleClickMode` 路由：

- `extract-sibling`——解压到同级文件夹；
- `extract-to`——解压到 `extractToDirectory`（首次为同级文件夹），任务留在
  队列直到选定目标目录；
- `enqueue`——只把归档加入队列。

前两种模式下，后端为每个任务打开一个进度窗口并让主窗口留在托盘：冷启动时
（`opens_progress_window` 在创建 `main` 之前把它标记为隐藏）和转发的单实例
唤起都是如此。已路由的请求带 `windowed: true`，因此归档页（若被缓存且仍挂载）
只刷新快照，不再跳转或重复询问目录。`enqueue` 不开窗口，沿用旧的页面流程。

`extract-to` 的目录选择器由进度窗口弹出：选择的目录写回 `extractToDirectory`
并启动任务；取消选择器时任务保持待执行，窗口里显示**开始**按钮。

资源管理器会为每个选中的文件启动一个进程。单实例回调丢弃 `argv[0]` 并转发其
余参数；同一动词的调用在 400 ms 内合并，路径按大小写不敏感去重，单个请求上限
100 个路径。`CompressZip`、`Compress7z` 与 `EnqueueCompress` 合并成一个压缩；
`EnqueueExtract` 每个归档一个任务。`Open` 请求不跨调用合并，因此每次双击都保留
自己的目录提示与进度窗口。

`archive_launch_drain` 返回页面尚未 drain 的已路由请求；页面还会按
`requestId` 对同一请求的事件与 drain 去重。仍处在防抖窗口内的请求不会被
drain，页面无法在它被路由之前取走。

## 命令

| 命令 | 参数 | 返回 |
| --- | --- | --- |
| `archive_tool_status` | — | `ArchiveToolStatus` |
| `archive_settings_get` | — | `ArchiveSettings` |
| `archive_settings_set` | `{ settings }` | 实际写入的规范化设置 |
| `archive_tasks_snapshot` | — | `ArchiveTaskView[]` |
| `archive_task_logs` | `{ taskId }` | `ArchiveLogLine[]` |
| `archive_enqueue_extract` | `{ paths, request }` | `ArchiveTaskView[]` |
| `archive_enqueue_compress` | `{ paths, request }` | `ArchiveTaskView` |
| `archive_task_set_destination` | `{ taskId, destination }` | `ArchiveTaskView` |
| `archive_task_set_password` | `{ taskId, password }` | `void` |
| `archive_task_start` | `{ taskIds }` | `void` |
| `archive_task_cancel` | `{ taskId }` | `void` |
| `archive_task_remove` | `{ taskId }` | `void` |
| `archive_tasks_clear` | `{ finishedOnly }` | `void` |
| `archive_integration_status` | — | `ArchiveIntegrationStatus` |
| `archive_integration_set` | `{ enabled }` | `ArchiveIntegrationStatus` |
| `archive_launch_drain` | — | `ArchiveLaunchRequest[]` |

命令只有在四处名单都登记后才可调用：`src/invoke.rs` 的 `all_commands!`、
`build.rs` 的 `COMMANDS`、`capabilities/default.json`，以及
`permissions/autogenerated/*.toml`。

### 事件

| 事件 | 方向 | 载荷 |
| --- | --- | --- |
| `archive:task` | 后端 → 页面 | 完整的 `ArchiveTaskView` |
| `archive:log` | 后端 → 页面 | `ArchiveLogLine`（`taskId`、`seq`、`level`、`message`、`atMs`） |
| `archive:launch` | 后端 → 页面 | `ArchiveLaunchRequest`（`requestId`、`action`、`paths`、`taskIds`、`promptDestination`、`windowed`） |

### 错误

错误是 `{ code, message, detail? }`；`message` 为英文供日志使用，页面按 `code`
翻译。

| 错误码 | 含义 |
| --- | --- |
| `tool-missing` | 未找到 7-Zip |
| `tool-unavailable` | 7-Zip 存在但无法运行或版本低于 18 |
| `invalid-input` | 空或相对路径、格式不支持、输出后缀不匹配、复合后缀、输入数量不对、给不支持加密的格式设了密码 |
| `not-found` | 任务、源文件或输入已不存在 |
| `busy` | 任务已在运行 |
| `password-required` | 归档已加密，需要密码 |
| `wrong-password` | 已提供密码，7-Zip 返回退出码 2 |
| `cancelled` | 用户取消 |
| `io` | 文件、回收站或注册表操作失败 |
| `internal` | 其他 |

## 数据布局

```
<数据目录>/archive/
├── settings.json
└── settings.json.bak-<unix 秒>   （仅在文件不可读后出现）
```

```json
{
  "version": 1,
  "toolPath": null,
  "doubleClickMode": "extract-sibling",
  "extractToDirectory": null,
  "nestedExtraction": true,
  "flattenSingleSubdir": false,
  "concurrency": 2,
  "compressionLevel": 5,
  "threads": null,
  "integrationEnabled": false,
  "openAfterExtract": false,
  "keepWindowOpen": true,
  "minimizeToTray": false,
  "lowPriority": false,
  "deleteAfterExtract": false
}
```

- `doubleClickMode` 为 `extract-sibling`、`extract-to` 或 `enqueue`。
- `extractToDirectory` 是 `extract-to` 的默认目录；`null` 时首次从归档自身所在
  目录开始。提示里选择的目录会写回这里。
- `integrationEnabled` 是期望状态，不是注册表的缓存读数。
- `openAfterExtract` 与 `keepWindowOpen` 是进度窗口的两个快捷开关；
  `minimizeToTray`、`lowPriority` 与 `deleteAfterExtract` 是杂项设置菜单项。
  五项也都可以在归档设置页里修改。`keepWindowOpen` 默认为 `true`，其余四项
  默认为 `false`。
- 新增字段一律 `#[serde(default)]`；来自更高 `version` 的文件只读，保存会被
  拒绝而不是降级。
- 写入先暂存为 `settings.json.tmp`，`sync_all` 落盘后在进程级锁下重命名覆盖
  目标；失败时删除暂存文件。
- 不可读或无法解析的文件会移到 `settings.json.bak-<unix 秒>` 并使用默认值；
  缺失的文件加载默认值且永不回写。
- 目录是 `archive_core::paths::CONFIG_DIR`，在 `src-tauri/src/lib.rs` 中一次
  设置为 `config::dir().join("archive")`，因此文件随配置的数据目录移动。
- 任务队列**不**持久化：重启后队列为空。

## 限制与平台说明

- **仅 Windows。** 页面与引擎在其他平台可以编译，但资源管理器集成返回
  `supported: false`，也没有 Finder 或 Linux 桌面动作。
- **只有经典右键菜单。** 不支持 Windows 11 现代菜单（sparse MSIX、原生 shell
  DLL 与 Authenticode 签名不在范围内）。
- **只用外部 7-Zip。** 不内置、不下载；不识别 `.001` 分卷；不支持 Bandizip。
- **剩余时间是估算。** 7-Zip 只报告百分比，因此总时长按已用时与进度估算；
  起步时为 0，只是近似值。
- **不记忆密码。** 没有字典；加密归档每个任务只问一次密码。
- **不浏览归档内容。** 读取归档内容是文件预览功能的职责，不是本页的。
- **不跨重启恢复。** 应用退出时仍在运行的任务会消失；没有断点续解。
- **只走回收站删除。** 所有移除路径都经过回收站；失败时保留文件并报告 `io`。

## 故障排查

| 现象 | 可能原因 |
| --- | --- |
| “not allowed by ACL” | 命令未登记在 `build.rs` 或 `capabilities/default.json` |
| 工具徽标显示未找到 7-Zip | `PATH`、注册表与常见目录都没有 `7z`；在设置里指定路径 |
| 开始没有反应 | 没有待执行任务，或所有待执行任务都在等待密码 |
| 右键菜单不出现 | 集成开关关闭，或资源管理器未刷新；切换开关或重新登录 |
| 只出现部分菜单项 | 之前的运行写入了不完整的集合——此时状态读作未启用；关闭再开启 |
| “打开方式”里没有 WingHarness | `Applications\wingharness.exe` 或 `OpenWithProgids` 值缺失；重新开启集成 |
| 双击多个文件只打开一个 | 每个选中项是一次独立调用，400 ms 内合并；点击间隔过慢会变成多个请求 |
| 嵌套归档被跳过 | 它所在文件夹有两个或更多归档，按设计跳过 |
| 失败后目标目录被删除 | 该目录是本次运行新建且深度为 1；已存在或就地目标会保留 |
| 任务报 `wrong-password` | 密码错误；重新输入后点解锁 |
| `.tar.gz` 输出被拒绝 | 复合后缀不受支持，一次任务只产出一个归档；先创建 TAR |
| 设置恢复为默认值 | `settings.json` 不可读；查找 `settings.json.bak-*` |
| 更高版本写入的改动只读 | 保存的 `version` 高于本构建支持 |

## 许可证

仅参考；本仓库不含任何上游代码。nest-unzip 没有许可证文件，未被移植；
Zinnia 为 MPL-2.0，只参考其交互与注册表布局。移植记录见
[UPSTREAM_PROJECTS.md](../UPSTREAM_PROJECTS.md)。
