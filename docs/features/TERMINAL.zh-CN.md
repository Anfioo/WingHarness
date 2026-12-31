# 终端

**终端**页面是 webview 中的真实伪控制台。它位于侧边栏的「高级生态」分组，
是应用中唯一提供原始 shell 的地方——Git 仓库窗口有自己的终端，用于在差异
旁边运行命令，但本页面是独立的那一个。

终端前端使用 xterm，Rust 侧使用 `portable-pty`。Windows 版本随附
[Microsoft ConPTY](../../src-tauri/resources/conpty/UPSTREAM.md)。不安装 shell
集成，提示符由 shell 自己输出。

## 工作原理

```
TerminalTab ── invoke ──▶ local_shell_start { cols, rows, commandLine?, cwd? } ──▶ "local-1"
   xterm onData   ──▶ local_shell_write { sessionId, text }        (UTF-8, not base64)
   xterm onResize ──▶ local_shell_resize { sessionId, cols, rows }

event "local-shell-output" { sessionId, data: base64 } ──▶ xterm.write(bytes)
event "local-shell-exit"   { sessionId, code: number | null }

tab closed / page unmounts ──▶ local_shell_kill { sessionId }
```

- **会话**存在于 Rust 进程中的 `OnceLock<Mutex<HashMap<String, PtySession>>>`。
  Id 由 `AtomicU64` 生成，形如 `local-<n>`，在一次运行内稳定，跨运行无意义。
- **启动**以 xterm 网格报告的尺寸，通过 `NativePtySystem::openpty` 打开
  pty。Windows 上 `portable-pty` 使用 ConPTY。没有 `commandLine` 时，shell 在
  Windows 上是 `COMSPEC` 或 `cmd.exe`，其他平台是 `$SHELL` 或 `/bin/sh`，以
  **无参数、不覆盖工作目录**的方式启动。Windows 本地 shell 设置
  `TERM=xterm-256color`、`COLORTERM=truecolor`、`TERM_PROGRAM=WingHarness`，
  并将 `TERM_PROGRAM_VERSION` 设为应用版本。移除继承的 `WT_SESSION`，让
  工具探测当前终端的实际能力；调用方显式传入的 `env` 仍优先。有
  `commandLine` 时，按 Windows `CommandLineToArgvW` 规则解析该行并
  直接启动程序，不经过 shell。有 `command` 时，通过 shell 运行该行并退出
  （Scoop 安装器使用这条路）。
- **工作目录**：非空 `cwd` 设置子进程目录。Windows 上 `%NAME%` 占位符从进程
  环境展开；未知或格式不正确的占位符原样保留，其他平台按字面值使用。
- **输出**由每个会话一个线程以 8 KiB 块读取，每次读取成为一个
  `local-shell-output` 事件，使用标准（无填充）base64。没有合并、没有确认、
  没有背压：打印很多的命令会产生很多事件。短暂的读取错误在 10 ms 后重试；
  只有连续 100 次错误或干净的 EOF 才停止泵。
- **退出**在 `child.wait()` 之后发出，因此 `code` 是真实退出状态。输出可能
  在最后一个 `local-shell-output` 之后、`local-shell-exit` 之前到达；标签页
  把退出视为最终状态。
- **终止**移除会话、杀死子进程并回收。关闭标签页与离开页面都走这条路径，
  因此没有 shell 会活过它的标签页。
- **内联图片**由 `@xterm/addon-image` 绘制（Sixel、iTerm2 与 Kitty 图形），
  由 `XtermHost` 与 Git 终端加载。该 addon 会应答 yazi 这类程序发出的终端
  能力探测；终端因此启用 `allowProposedApi`，因为它驱动 xterm 的内部解析器。

## 页面

顶部是标签页，每个标签页一个终端。标签页形如 `tab-<timestamp>-<seq>`，只
存在于内存中。所有窗格保持挂载并隐藏，而不是卸载，因为 xterm 实例无法在
缓冲区完好无损的情况下经受重新挂载——代价是隐藏窗格尺寸为零，xterm 宿主
通过在其 `clientWidth` 或 `clientHeight` 为零时忽略尺寸变化观察来容忍这一点。

启动代计数器防止被取代的挂载启动第二个 shell，这也覆盖了 React 开发模式的
双重挂载。

`XtermHost` 包装了 `FitAddon.fit()`：页面不可见（窗口最小化或缓存页隐藏）
且容器尺寸为零时，不会把 xterm 网格缩成极小的 2×1。ConPTY 在网格骤缩时会
截断当前提示符行，恢复尺寸后无法补回；页面重新可见时再按容器实际尺寸重新适配。

标签条有一个 `+` 按钮和一个 `▾` 菜单：

- 页面上打开的第一个标签页始终是默认 shell。
- `+`（以及空态与退出横幅上的按钮）使用 `defaultProfileId` 指向的配置打开
  标签页；未设置时使用默认 shell。
- `▾` 列出**默认终端**、可见配置（不含 `hidden`）以及**管理配置…**（打开
  设置 → 终端）。
- 标签页记住自己的配置 id。若该配置被删除，标签页继续运行，其外观与标签
  外观回落到默认 shell；此后由 `+` 新建的标签页也回落到默认 shell。
- 对配置命令行或启动目录的修改作用于新标签页（以及重试）；外观字段与配色
  方案对已打开的标签页实时生效。修改配置从不重启正在运行的 shell。
- 每个标签页显示配置图标、标签标题（`tabTitle`，否则 `name`，否则
  `Terminal N`），激活标签页在设置了 `tabColor` 时用该颜色绘制下划线。
- 启动失败（空命令行、可执行文件不存在、目录无效）会留在标签页内显示错误
  文本，并提供在该位置重新启动的「重试」按钮。

## 命令与事件

| 命令                      | 参数                                                       | 返回                          |
| ------------------------- | ---------------------------------------------------------- | ----------------------------- |
| `local_shell_start`       | `cols`、`rows`、`command?`、`cwd?`、`env?`、`commandLine?` | 会话 id                       |
| `local_shell_write`       | `sessionId`、`data`（UTF-8 文本）                          | —                             |
| `local_shell_resize`      | `sessionId`、`cols`、`rows`                                | —                             |
| `local_shell_kill`        | `sessionId`                                                | —                             |
| `local_shell_list_fonts`  | —                                                          | 已安装的字体族名称            |
| `terminal_get_settings`   | —                                                          | `TerminalSettings`            |
| `terminal_save_settings`  | `settings`                                                 | 归一化后的 `TerminalSettings` |
| `terminal_save_profile`   | `profile`                                                  | 归一化后的 `TerminalSettings` |
| `terminal_default_icon`   | —                                                          | Windows Terminal 标志路径或 `null` |
| `terminal_icon_data`      | `path`（本地文件或 `ms-appx` 图标 URI）                    | `data:` URL                   |
| `terminal_windows_import` | —                                                          | `{ source, profiles }`        |

| 事件                        | 载荷                                        |
| --------------------------- | ------------------------------------------- |
| `local-shell-output`        | `{ sessionId, data }`，base64               |
| `local-shell-exit`          | `{ sessionId, code }`，`code` 未知时为 null |
| `terminal-settings-changed` | 无；监听方重新调用 `terminal_get_settings`  |

`terminal_save_settings` 归一化设置、原子写入并发出
`terminal-settings-changed`。`terminal_save_profile` 读取已存设置、替换相同
id 的配置（未知 id 报 `profile not found`）后保存，因此配置编辑窗口不会覆盖
设置窗口中刚做的外观修改。终端页、SSH 窗口、Git 终端、设置窗口与配置编辑窗口
都会监听并重新加载；设置窗口会把待写盘的外观修改重新叠加到重载后的配置列表
之上。

`local_shell_list_fonts` 通过 `font-kit` 为设置中的字体选择器提供数据，因此
终端与编辑器提供相同的字体列表。

## 偏好

全局外观与配置共用同一文件 `config::dir()/terminal/terminal.json`。写入走
`.tmp` → `sync_all` → 重命名。无法解析的文件会被移到
`terminal.json.bak-<unix 秒>`，并用默认值替代；容忍 UTF-8 BOM，缺失字段逐项
回落默认值。设置 → **终端**页面编辑全局外观、配置列表与删除配置；每次变化
防抖 400 ms，且外观与配置共用同一个保存队列，因此一方待写盘的值不会覆盖另一方
的新值。单个配置在独立窗口中编辑（见**配置编辑窗口**）。重置恢复外观默认值，
但保留配置。

文件有三个顶层键：`appearance`、`profiles` 与 `defaultProfileId`。

| `appearance` 键        | 默认值     | 范围 / 规则                                                                          |
| ---------------------- | ---------- | ------------------------------------------------------------------------------------ |
| `fontFamily`           | `Consolas` | 去空白；为空回落默认值                                                               |
| `fallbackFontFamily`   | `""`（无） | 去空白；`""` 表示不指定备用字体                                                      |
| `fontSize`             | 14         | 6–72                                                                                 |
| `lineHeight`           | 1          | 1–3，作为 xterm `lineHeight` 使用（不低于 1）                                        |
| `columnWidth`          | 1          | 0.5–2，换算为 xterm `letterSpacing` = `(columnWidth - 1) * fontSize * 0.6`，保留 0.1 |
| `fontWeight`           | 400        | 100–900，按 100 取整                                                                 |
| `fontWeightBold`       | 700        | 100–900，按 100 取整；界面把常规与粗体设为同一值                                     |
| `tabStopWidth`         | 4          | 1–16，整数                                                                           |
| `autoWrap`             | 开         | 通过 DECAWM（`CSI ?7h` / `CSI ?7l`）应用                                             |
| `highlightCurrentLine` | 开         | 在光标行背后绘制高亮条                                                               |

`profiles` 最多 64 条；归一化会去每个字符串的首尾空白，空 `id` 补全为
`profile-<index + 1>`，丢弃 id 重复的后出现项，`colorScheme` 转小写，
`tabColor` 仅接受 `#rrggbb`（归一为小写），可选外观值为空白、非有限或越界时
丢弃（从而继承全局值）。`defaultProfileId` 去空白，不再指向现存配置时清空。
空 `name` 在加载时保留——编辑器显示行内必填提示。

每个配置包含以下字段：

| 配置字段                                                                                                    | 含义                                                |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| `id`、`name`                                                                                                | 标识与显示名称                                      |
| `commandLine`                                                                                               | 可执行文件与参数；为空则启动默认 shell              |
| `startingDirectory`                                                                                         | 工作目录；为空继承应用目录；Windows 上展开 `%NAME%` |
| `icon`                                                                                                      | emoji、短文本、本地图片路径或 Windows Terminal 图标 URI |
| `tabTitle`                                                                                                  | 替换标签页中的配置名称                              |
| `tabColor`                                                                                                  | 激活标签页下划线的 `#rrggbb` 颜色                   |
| `hidden`                                                                                                    | 不在 `▾` 菜单显示（仍可作为默认配置使用）           |
| `colorScheme`                                                                                               | 内置配色方案 id，空则跟随应用主题                   |
| `fontFamily`、`fallbackFontFamily`、`fontSize`、`lineHeight`、`columnWidth`、`fontWeight`、`fontWeightBold` | 可选覆盖；`null`/空白继承 `appearance`              |

### 配置编辑窗口

设置页的每个配置行都有**编辑**按钮，打开独立的 `terminal-profile` 窗口
（`/terminal-profile-window?id=<profileId>`）：上方是只读的实时 xterm 预览，
下方是配置表单。窗口已打开时再点其他配置的编辑，会聚焦该窗口并通过
`terminal-profile-focus` 事件发送新的 id。预览应用解析后的外观（字体栈、
字号、行高、单元格宽度、字重）、所选配色方案或应用主题，并绘制粗体文本与
16 色色板的两行。修改通过 `terminal_save_profile` 保存（防抖 400 ms；窗口
关闭时冲刷待保存的修改）。配置被删除时显示「该配置文件已不存在。」，保存失败
时弹出 toast 并刷新状态。**添加配置文件**会创建配置并直接打开该窗口。
配置列表的每一行显示该配置实际生效的配色色块。

旧的 `local-terminal-prefs` localStorage 键在首次加载时一次性迁移：其
`fontFamily`（若是 CSS 栈则取首个字体族）、`fontSize`、`tabStopWidth`、
`autoWrap` 与 `highlightCurrentLine` 合并进 `appearance`（夹取并取整），
保存成功后才删除该键——保存失败则保留该键供下次重试。新的外观字段使用默认
值。该键已从 `src/lib/backup-ui-settings.ts` 的备份界面设置白名单中移除，
备份改由数据目录中的文件承载。

### 字体栈

`terminalFontStack(primary, fallback)` 按以下顺序构建 xterm 使用的 CSS 字体栈：

1. 主字体，
2. 显式备用字体，
3. Nerd Font Mono 系列（`JetBrainsMono Nerd Font Mono`、
   `Symbols Nerd Font Mono`、`MesloLGS NF`、`Hack Nerd Font`、
   `FiraCode Nerd Font`），
4. 常见拉丁等宽字体（`DejaVu Sans Mono`、`Liberation Mono`、
   `Noto Sans Mono`、`Cascadia Mono`、`Consolas`），
5. CJK 字体（`Microsoft YaHei`、`PingFang SC`、`Noto Sans CJK SC`、
   `Noto Sans SC`、`Source Han Sans SC`），
6. 通用关键字 `monospace`。

空值跳过，去掉外层引号，按忽略大小写去重，用户传入的 `monospace` 会被跳过
以保留末尾关键字，每个名称加引号并转义引号、反斜杠与控制字符。之所以显式
列出，是因为 xterm 在 canvas 上测量单元格，而 WebView 文本使用隐式回退，
缺字会导致列错位或方框。同一全局外观（字体栈、行高、单元格宽度、字重）应用
于 SSH 终端与 Git 仓库终端；Git 终端保留固定的 12 px 字号且不接入配置。
Scoop 运行终端保留自己的固定字号，仅通过 `XtermHost` 获得默认字体栈。

### 配置

- **命令行**在 Windows 上先展开 `%NAME%` 占位符，再在 Rust 端按 Windows
  `CommandLineToArgvW` 规则解析：空白分隔参数，`"` 切换引号，引号前 `2n`
  个反斜杠产生 `n` 个反斜杠并切换引号，
  `2n + 1` 个反斜杠产生 `n` 个反斜杠加一个字面 `"`，未闭合引号延续到行尾。
  没有程序名的行（空白或 `""`）报 `command line is empty`；程序被直接启动，
  不经过 shell。
- **启动目录**作为 `cwd` 传入；`%NAME%` 占位符仅在 Windows 上从环境展开。
- **图标**：在配置名称下方选择图片或预设，也可以输入 emoji、短文本、
  本地路径或 `ms-appx:///ProfileIcons/…` PNG 地址。预览、设置列表、
  新建标签菜单与标签页显示相同的图标。**自动匹配**会清空自定义值，按命令或
  名称识别 PowerShell、cmd 和 VS 开发人员终端，旧配置也生效。默认终端使用
  Windows Terminal 应用图标。图片缺失或无效时显示通用终端图标，编辑器会提示
  自定义图标无法加载。`terminal_icon_data` 接受不超过 512 KiB 的 PNG、JPEG、
  GIF、WebP、BMP 和 ICO，返回 `data:` URL。Windows 通过当前用户注册的稳定版
  或预览版定位图标，升级导致旧 `ProfileIcons` 路径失效时会重新查找。
- **配色方案**来自七个内置方案（Campbell、One Half Dark、One Half Light、
  Solarized Dark、Solarized Light、Tango Dark、Tango Light）。查找忽略大小写；
  空或未知 id 跟随应用主题，固定方案不受明暗切换影响。配色选择器为每个选项
  （包括「跟随应用主题」）绘制在其背景上的紧凑 16 色色块，选择器触发器显示
  当前所选方案的色块。
- **从 Windows Terminal 导入**（`terminal_windows_import`）读取固定的
  `LOCALAPPDATA` 设置路径（打包稳定版、打包预览版、非打包版），去除字符串
  之外的 `//` 与 `/* */` 注释及尾逗号，接受 `profiles` 数组或
  `profiles.list`，跳过名称为空或名为 `Defaults` 的项。映射 `commandline`、
  `startingDirectory`、`icon`、`tabTitle`、`tabColor`、`hidden`、
  `colorScheme`（内置名称映射到 id，其他为空）以及 `font.face` /
  `font.size` / `font.weight`（`normal` / `bold` 或按 100 取整的数字）；
  `fontWeightBold` 导入为 `null`。优先保留显式指定的图标。导入时将包内图标
  解析为本地路径（含缩放版本）；缺省图标按配置 GUID 或 VS 终端类型匹配。
  动态 `Windows.Terminal.VisualStudio` 配置缺少的启动字段由本机 VS 开发人员
  终端补齐。结果先归一化，再由设置页按去空白、转小写的名称去重并分配新 id。
  追加之前会弹出对话框，询问导入的配置是否适配应用
  主题——导入的方案带有固定的深色背景，无法跟随明暗切换：**跟随应用主题**
  会清空新配置的 `colorScheme`，**保留导入配色**保留映射得到的方案，取消则
  不导入任何配置。追加后提示 `Imported N profile(s).`——结果为空提示
  `No Windows Terminal settings found.`，失败时用 toast 显示英文错误文本。
- **删除**采用行内二次确认；删除默认配置会清空 `defaultProfileId`。

## 主题

应用主题调色板由 `terminalThemeFromTokens()` 构建：读取应用的 CSS 自定义
属性（`--card`、`--foreground`、`--primary`、`--muted-foreground`、
`--accent`、`--destructive`、`--success`、`--info`，以及图颜色）并据此构建
xterm 主题，接受 `hsl` 三元组、`oklch` 和 hex。`<html>` 类上的
`MutationObserver` 会重新推导主题，因此切换明/暗会立即为打开的终端重新着色
（配置固定了配色方案时除外）。存在硬编码回退，用于 token 无法解析的情况。

## 限制

- **标签页、回滚、布局与运行中的 shell 不持久化。** 没有会话恢复。只有
  `config::dir()/terminal/terminal.json` 中的全局外观与配置在重启后保留。
- **不支持管理员提权。** UAC 提权进程无法挂回当前 ConPTY，因此不做提权配置。
- **不支持可变字体轴、字体功能、内置字形与全色 emoji。** ConPTY 与 xterm 的
  canvas 渲染器在此不支持。
- **不支持自定义配色方案。** 只有七个内置方案与应用主题；不导入 Windows
  Terminal 自定义方案。
- **配置仅作用于独立终端页。** Git 仓库终端以固定 12 px 字号应用全局外观
  （字体栈、行高、单元格宽度、字重），没有配置菜单；SSH 终端应用全局外观；
  Scoop 运行终端只获得默认字体栈。
- **限制**：最多 64 个配置，`tabStopWidth` 为 1–16，图标文件不超过 512 KiB
  且仅限上述六种格式。
- **没有流控。** 大量输出会淹没事件总线，而不是被限流；回滚是 xterm 的
  5 000 行，这限制了内存，但不限制事件速率。
- **没有最大标签数**，也没有分割窗格。
- stdout 与 stderr 被 pty 合并，因此终端无法区分二者——真实控制台也是如此。

## 将本模块接入其他应用

1. 将 `portable-pty`、`base64` 与 `font-kit` 加入 `src-tauri/Cargo.toml`。
2. 通过 `invoke.rs`、`build.rs`、`capabilities/default.json` 与
   `permissions/autogenerated/*.toml` 注册五个 `local_shell_*` 命令与六个
   `terminal_*` 命令；配置编辑窗口的标签 `terminal-profile` 必须列入
   capability 的窗口列表。
3. 前端需要 `src/components/terminal/xterm-host.tsx`（`@xterm/xterm` +
   `@xterm/addon-fit` + `@xterm/addon-image`）、`src/lib/fonts/stack.ts`、
   `src/lib/terminal/{settings,schemes,profiles,theme,profile-window}.ts`、
   各页面以及 `windows/terminal-profile` 编辑窗口。
4. 持久化状态属于 `config::dir()/terminal/terminal.json`；设置窗口与配置编辑
   窗口是该文件仅有的写入方。
5. Windows 10 内部版本 19041 及以上在创建第一个 PTY 前，使用
   `resources/conpty/<arch>` 下配套的 `conpty.dll` 和 `OpenConsole.exe`。
   `tauri.windows.conf.json` 负责打包运行库和 MIT 许可证。加载器先验证两个文件
   的哈希，再按绝对路径加载 DLL。较旧的受支持版本（1809 起）或运行库缺失、
   校验失败时使用默认后端，此时 Sixel 数据可能在到达 xterm 前被丢弃。

## 常见问题

| 现象                     | 可能原因                                                                |
| ------------------------ | ----------------------------------------------------------------------- |
| 标签页空白，没有提示符   | `local_shell_start` 失败；使用配置时命令行或启动目录有误                |
| ImageMagick 正常退出但无图 | 直接运行 `magick sample.png -colors 64 sixel:-`，检查随包的 ConPTY 文件是否配套，不能只看 `ya env` 或 Chafa |
| 有输出但按键无反应       | 写调用中的会话 id 不再对应活动会话                                      |
| 文本显示为乱码           | shell 写出了非 UTF-8 代码页（`chcp 65001` 可修复）                      |
| 中文或图标显示为方框     | 主字体与备用字体缺字，且列出的回退字体也都不覆盖                        |
| 命令运行时窗口卡死       | 命令正在打印数兆字节——没有限流                                          |
| 关闭标签页后留下孤儿进程 | 子进程忽略了终止，或在 `local_shell_kill` 执行前应用被结束              |
| 字体列表为空             | `font-kit` 未找到系统字体；选择器回退到 `Consolas`                      |
| 主题切换后颜色不对       | 主题 token 是不受支持的颜色形式并使用了回退调色板，或配置固定了配色方案 |
| 导入找不到任何内容       | 标准 `LOCALAPPDATA` 路径下不存在 Windows Terminal 的 `settings.json`    |
| 导入后缺少某些配置       | 其名称为空、为 `Defaults`，或已存在（同名会被跳过）                     |
| 只显示通用终端图标       | 检查图片格式、512 KiB 大小限制和读取权限；`ms-appx` 图标还需检查 Windows Terminal 是否已安装 |
