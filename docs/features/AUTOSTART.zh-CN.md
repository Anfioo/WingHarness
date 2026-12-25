# 启动与管理权限

设置窗口的**启动**分区控制应用自身如何启动，以及哪些模块随应用启动。它只负责
WingHarness 自己的登录注册：这不是 Windows 启动项扫描器——任务管理器页面的“启动”
标签页与系统工具页面已经列出本机所有启动项，二者保持不变。

分区入口是 `/settings?section=autostart`，本身没有独立路由。后端在
`src-tauri/src/autostart/`，用户意图保存在 `config.json` 的 `autostart` 块，
观察到的状态保存在 `<data dir>/autostart/state.json`。

## 两个开关

应用级开关描述应用的**目标身份**，与当前会话无关：

| 登录时启动 | 以管理员身份运行 | 期望的系统项 | 登录启动时的行为 |
| --- | --- | --- | --- |
| 关 | 关 | 无 | — |
| 开 | 关 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的值 `WingHarness` | 以 `--autostart` 在托盘中隐藏启动，普通权限 |
| 关 | 开 | 无 | 手动启动仍是普通权限；分区提供**立即以管理员身份重启** |
| 开 | 开 | 计划任务 `WingHarness Autostart` | 以 `--autostart` 在托盘中隐藏启动，管理员权限 |

同一时间只会存在一种机制。在两种形态之间切换时，会删除或禁用另一种；Run 项不需要
提权，计划任务需要。无法落到系统的保存会记为 `pending`，而不是假装已经生效（见
[待提权与外部改动](#待提权与外部改动)）。

## 注册机制

读取是尽力而为的：探测不到系统状态就报告“不存在”，分区仍然可以渲染。写入失败会
返回真实错误并记录日志。

**Run 项**（`src-tauri/src/autostart/windows.rs`）写成
`"<当前 exe>" --autostart`——路径带引号，因此安装在含空格的目录也能工作。
`runExists` 只要求值存在；`runRegistered` 还要求路径等于当前可执行文件（大小写与
分隔符不敏感，去掉 `\\?\` 前缀），并且该值没有被任务管理器禁用。任务管理器的禁用
状态存在 `...\Explorer\StartupApproved\Run` 的 12 字节 blob 里：最后八个字节全零
表示启用，写入时间戳表示禁用。启用时会把“已启用”的 blob 写回。

**计划任务**通过任务计划程序 COM API 创建：

- 名称 `WingHarness Autostart`，作者与描述固定；
- 登录触发器，`TASK_RUNLEVEL_HIGHEST`，管理员组 SID 加 `TASK_LOGON_GROUP`；
- 动作是当前可执行文件加 `--autostart`；
- 不设执行时限，错过后可用时启动，使用电池时也运行。

`taskRegistered` 要求任务已启用、动作路径与参数匹配当前可执行文件；旧安装留下的
任务会表现为 `taskExists` 但未注册，**修复**会重写它。

开发构建永远不写这两种系统项：`debug_assertions` 下或应用标识以 `.dev` 结尾时
`dev_build()` 为真。分区会禁用两个应用级开关并说明原因；模块测试按钮仍可使用。

## 权限边界

**“以管理员身份运行”会提权整个应用。** 所有子进程——`frpc`、`mihomo`、插件脚本——
以及所有内嵌页面都会继承管理员令牌。开关前有确认对话框说明这一点，因为插件脚本和
Codeg 页面都是第三方代码。手动启动不会自行弹出 UAC：保存的意图只会让分区提供
**立即以管理员身份重启**。

重启（`autostart_restart_as_admin`）用 `runas` 动词执行 `ShellExecuteExW`，并带上
`--restart-wait-pid=<当前 pid>`。新进程在 Tauri 初始化前最多等待旧进程 10 秒，确保
端口、文件与子进程先释放。旧进程在拉起新副本后退出，走正常的 `RunEvent::Exit`
清理：Clash、FRP、Codeg、插件进程与邮件引擎都会停止。手动启动的模块**不会**自动
恢复；设为随应用启动的模块会在新会话中重新启动。取消 UAC 返回 `cancelled`，当前
进程继续运行。

## 待提权与外部改动

`pending` 表示保存的意图仍需要管理员权限才能落到系统。任务操作失败或非管理员无法
执行时会置位，并在下一次管理员启动时重试；系统与意图一致后清除。分区始终读取真实
系统状态，不会仅因状态不同就自动改写：

- 被 regedit、系统工具或其他工具删除的项显示为缺失；
- 在任务管理器“启动”标签页被禁用的 Run 值读作未注册；
- 指向旧路径的任务读作缺失/过期。

错配横幅按顺序显示第一个命中的情形，并提供**修复**，无条件重新应用保存的意图。
修复 Run 项在普通会话即可完成；任务操作会改为提示以管理员身份重启。`pending` 为
真但系统已匹配时不显示，下一次 reconcile 会清除该标记。

## 哪些模块会启动

每次应用启动——登录自启或手动打开——都会在 setup 钩子四秒后执行一次已开启的模块，
窗口不必等待它们。顺序固定：

| # | 模块 | “启动”的含义 | 不可用时的原因码 |
| --- | --- | --- | --- |
| 1 | Clash | `prism_core::commands::autostart_start`：启动核心、恢复上次模式；开启系统代理设置时一并接管系统代理；已在运行则跳过 | `clash-missing`、`clash-no-config` |
| 2 | FRP | `frp_core::commands::frp_start_all`：所有 profile 中已启用的隧道；按 profile 汇总结果 | `frp-no-runtime`、`frp-unreadable` |
| 3 | 邮件 | 按邮件设置的刷新间隔（1–1440 分钟，默认 5）启动后台同步循环；有新邮件且邮件设置开启通知、`/one-mail` 页面未打开时发送通知；点击通知会把主窗口带到 `/one-mail` | `mail-no-accounts`、`mail-unavailable` |
| 4 | 插件 | 逐项启动已勾选的插件；失败项汇总 | `plugins-none-enabled` |
| 5 | Codeg | 仅已安装模式；开发模式保持手动；已在运行则跳过 | `codeg-not-installed` |

模块之间，启动编排等待 1.5 秒；设置分区的**立即测试启动**使用 300 毫秒。启动任务
在四秒延迟**之前**就占用编排槽，因此延迟期间点击测试会得到 `busy`，不会重复执行；
手动与自动编排不会并发。

不可用且当前关闭的模块，开关禁用并显示原因。开启后才变得不可用的模块仍然可以关闭，
不会被锁死。插件列表在每次保存和每次启动时都会与已安装且已启用的插件取交集，
卸载过的插件不会残留在列表里。

每次运行都把结果写入 `state.json`：触发方式（`startup` 或 `manual`）、开始与结束
时间，以及每个模块的 `started`、`skipped` 或 `failed` 和英文技术细节。分区把
上次运行显示为固定五行。只要有模块失败，启动编排会发一条汇总通知（正文为英文）；
点击该通知会打开设置窗口的「启动」分区。

邮件循环把“页面正在同步”（busy）和保险库锁定视为正常状态：两者都只记日志并在下
一周期重试，都不会影响其他模块。

## 命令

| 命令 | 用途 |
| --- | --- |
| `autostart_get` | 已保存的 `autostart` 配置 |
| `autostart_status` | 会话提权、开发构建、运行标记、系统项、模块可用性、插件列表与上次运行 |
| `autostart_set` | 保存意图；两个应用级开关变化时 reconcile 系统项，并 reconcile 邮件循环 |
| `autostart_repair` | 无条件把保存的意图重新应用到 Run 项与计划任务 |
| `autostart_run_now` | 为测试按钮执行一次模块启动；已有编排排队或进行中时返回 `busy` |
| `autostart_restart_as_admin` | 以管理员身份重启并退出；取消 UAC 时返回 `cancelled` |
| `autostart_is_admin` | 当前进程是否已提权 |

## 文件

| 路径 | 职责 |
| --- | --- |
| `src-tauri/src/autostart/mod.rs` | 两个启动参数与 `dev_build()` |
| `src-tauri/src/autostart/models.rs` | DTO、模块顺序与错误码 |
| `src-tauri/src/autostart/service.rs` | 命令层：读取、状态、保存、修复、测试运行、插件交集 |
| `src-tauri/src/autostart/registration.rs` | 期望目标、系统探测与 reconcile |
| `src-tauri/src/autostart/windows.rs` | Run 项、StartupApproved、任务计划程序 COM、提权、PID 与桌面等待 |
| `src-tauri/src/autostart/orchestrator.rs` | 有序编排、并发槽与上次运行记录 |
| `src-tauri/src/autostart/availability.rs` | 模块探测与原因码 |
| `src-tauri/src/autostart/mail.rs` | 后台同步循环及其通知 |
| `src-tauri/src/autostart/startup.rs` | 延迟启动编排与失败通知 |
| `src-tauri/src/autostart/store.rs` | `state.json`：待提权标记、上次运行、原子写与损坏文件备份 |
| `src-tauri/src/commands/autostart.rs` | 七条 Tauri 命令 |
| `src-tauri/src/config/autostart.rs` | `config.json` 的 `autostart` 块 |
| `src/windows/settings/autostart-section.tsx` | 设置窗口分区 |
| `src/components/autostart/` | 应用开关、错配横幅、模块行、插件列表、上次运行面板与布局 |
| `src/hooks/use-autostart.ts` | 加载、即时保存与动作 |
| `src/commands/services/autostart/` | 类型化封装与错误判别 |
| `src/i18n/locales/<code>/autostart.json` | 所有内置语言的文案 |

## 数据位置

`config.json` 保存用户意图：

```json
{
  "autostart": {
    "launchAtLogin": true,
    "runAsAdmin": false,
    "modules": {
      "clash": true,
      "frp": false,
      "mail": true,
      "codeg": false,
      "plugins": ["notes"]
    }
  }
}
```

`<data dir>/autostart/state.json` 保存应用观察到的状态：

```json
{
  "version": 1,
  "registrationPending": false,
  "lastRun": {
    "startedAt": "2026-12-01T08:00:04Z",
    "finishedAt": "2026-12-01T08:00:19Z",
    "trigger": "startup",
    "entries": [{ "module": "mail", "status": "started", "detail": "Background sync active." }]
  }
}
```

两个文件都原子写入（`.tmp`、flush、rename）。损坏的状态文件会改名为
`state.json.bak-<unix 秒>` 并使用默认值，绝不删除。

## 验收与已知限制

自动门禁覆盖配置默认值与往返、状态存储、参数解析、期望注册真值表、Run 值解析与
StartupApproved blob、编排顺序与插件交集、原因码映射和邮件间隔。下表中的交互项需要
打包构建或管理员会话；当前开发工作树是非管理员会话的调试构建，而调试构建按设计
永不写系统项。

| 项目 | 状态 |
| --- | --- |
| 设置入口、深链、开发构建禁用 | 代码已核对；开发构建显示提示并禁用两个应用级开关 |
| 普通自启（写入/删除 Run 项） | 本机未执行；机制与解析由单元测试覆盖 |
| 管理员自启（注册任务/提权） | 本机未执行；需要打包构建与管理员会话 |
| 登录启动隐藏在托盘、不抢焦点 | 接线已核对；本机未执行真实登录启动 |
| 手动启动显示主窗口 | 接线已核对；本机未执行 |
| 模块顺序、延迟、失败汇总 | 单元测试覆盖；本机未执行完整运行 |
| 模块不可用原因与开关禁用 | 原因映射有单元测试；界面已核对 |
| 外部禁用与修复 | 逻辑已实现；本机未对真实系统项执行 |
| 任务管理器禁用检测 | StartupApproved blob 有单元测试；本机真实 blob 与判定一致 |
| 退出管理员模式后的任务清理 | reconcile 逻辑已实现；需要管理员会话执行 |
| 上次运行面板与测试按钮 | 代码路径已核对；本机未在运行中的应用里实际点击 |
| 失败汇总通知 | 代码路径已核对；本机未实际触发 |
| 邮件后台同步、保险库锁定跳过 | 循环与间隔有单元测；本机未接入真实 IMAP 账号 |
| 以管理员重启时的退出清理 | 既有 `RunEvent::Exit` 清理会停止模块；本机未执行真实重启 |
| 更新后启动项仍有效 | 未验证；见下文 |

设计与实现中的已知限制和开放问题：

- **通知是英文。** 启动失败汇总与新邮件正文是固定英文；`/one-mail` 页面打开时由
  页面自己发送本地化通知。
- **卸载与升级会留下系统项。** NSIS 安装器不会运行应用的移除逻辑。卸载后请删除
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 的值 `WingHarness`；若使用过
  计划任务，请在管理员终端执行
  `schtasks /delete /tn "WingHarness Autostart" /f`。
- **移动或重装应用可能留下旧路径。** 只有保存或**修复**才会重写系统项；分区会读取
  路径并在不匹配时提供修复。更新器是否保持可执行文件路径不变，未在管理员会话中
  验证。
- **管理员会话与更新器。** 应用以管理员身份运行时，Tauri updater 与 NSIS
  `passive` 安装尚未验证。若此时更新失败，请关闭应用并按常规方式安装发布包；启动项
  仍在，之后可用修复重新指向。
- **登录早期 WebView2。** `--autostart` 启动会在初始化前最多等待桌面外壳
  （`GetShellWindow`）120 秒，超时后仍继续启动。本机未执行反复冷启动验证。
- **仅 Windows。** 非 Windows 构建对任务操作返回 `not-supported`，也不提权，不在
  验收范围内。
- **应用运行时再启动一个 `--autostart` 副本**会在单实例检查拒绝它之前先执行桌面
  等待；等待有上限，且第一个副本保持隐藏。

## 参考来源

启动策略与 Windows 提权行为参考了 **WingShot**（`.dev/Projects/WingShot`）。其许可证
授予不清晰，因此未复制任何代码；本实现是针对 Windows API 独立编写的。计划中的
`tauri-plugin-autostart` 被否决：它在提权时写 HKLM，不校验可执行文件路径，也不会为
含空格的路径加引号。
