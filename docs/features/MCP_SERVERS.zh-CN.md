# MCP 服务器工具

MCP Hub 内置一个名为 `servers` 的服务器。它不是子进程：它在应用进程内运行，
把服务器管理器的 SSH 档案、连接状态、SFTP 读取与传输，以及 AI 控制的终端会话，
暴露给连接到 hub SSE 端点的 MCP 客户端。

安全机制（白名单、黑名单、只读与审批思路）为本仓自行实现，未复制任何上游代码，
因此 `THIRD_PARTY_NOTICES.md` 与 `docs/UPSTREAM_PROJECTS.md` 无需变更。

## 运行位置

- 它属于 [MCP Hub](./MCP_HUB.zh-CN.md)，位于 `127.0.0.1:24680/sse`。需先在 MCP
  Hub 页面启动网关。
- 该提供者始终存在，**不**保存在 `config.json` 中，也不会启动子进程。在「服务器」
  列表中它显示为带「内置」徽标的只读行，共 17 个工具，编辑、删除与启用开关均禁用。
- 配置中名为 `servers` 的条目会在加载时被忽略，`mcphub_add_server`、
  `mcphub_update_server`、`mcphub_remove_server` 与 `mcphub_set_server_enabled`
  都会拒绝这个保留名。
- 工具在「工具」列表中按各自的开关显示；`mcphub_list_tools` 与
  `mcphub_regenerate_cache` 会把内置定义与外部服务器合并。

## 认证与令牌范围

HTTP 层对 `/sse` 与 `/message` 的每个请求做认证：只要存在任一令牌，缺失或失效的
凭据都会得到 `401`。但内置 `servers` 能力比 HTTP 认证更严格：

- 打开 SSE 连接时必须使用一个**授权了内置服务器**的有效令牌，且该会话上每个
  `POST /message` 都必须携带**同一令牌指纹**且同样授权内置服务器的有效令牌。
  用未授权或错误令牌建连，或在后续 POST 中换成另一个令牌，都会使该会话失去内置
  能力。
- `allowed_servers` 对 `servers` 的判定如下：

  | 保存的范围 | 内置 `servers` 能力 |
  | --- | --- |
  | 未设置（`null` / 省略——界面未选任何服务器时的默认值） | 授予（不限） |
  | 显式列表包含 `"servers"` | 授予 |
  | 显式列表不含 `"servers"` | 拒绝 |
  | 显式空列表 `[]` | **拒绝** |

  Token 表把未设置范围显示为「全部服务器」，把手写的显式空列表显示为 `[]`；
  创建时未选服务器发送的是未设置（不限），手写 `[]` 则不授权任何内置服务器。
- 旧式单令牌 `auth-token` 没有范围，作为有效凭据时授予内置服务器。
- **完全没有令牌：** 全新安装未创建任何令牌时，HTTP 层对外部服务器保持开放，
  但请求没有已认证的身份，因此内置 `servers` 提供者**不可访问**。需要先创建
  令牌（包含内置范围或不设范围），再用它连接。

这种绑定**只**适用于内置能力。外部（stdio）服务器仍保持逐请求认证：用令牌 A
打开的 SSE 会话，可以用当前有效的令牌 B 调用外部工具，因此令牌轮换不会影响外部
工具。被按外部路由的请求绝不会继承内置客户端；失效或缺失的令牌仍返回 `401`。
建连或当前请求任一侧缺少内置范围时，对 `servers` 的调用返回
`forbidden: Authorized SSE session required`。

展示名从不用于授权：`initialize.clientInfo.name`（仅作为终端缺省 agent 标签）与
Token 列表中的名称都不授予访问权，只有令牌范围与指纹才决定权限。

工具列表与发现中，内置工具只对持有内置能力的会话可见；没有该能力时，
`tools/list`、`discover` 与 `execute` 只能看到外部服务器。

## 内置工具

所有工具都返回 MCP 文本结果，文本内容为 JSON：

```json
{ "content": [{ "type": "text", "text": "<JSON>" }], "isError": false }
```

失败时返回 JSON-RPC 错误（`-32000`），文本格式为 `<错误码>: <消息>`，有明细时
附带 ` | detail: <JSON>`。读工具的 `annotations` 为 `readOnlyHint: true`；写与
终端工具为 `readOnlyHint: false`、`destructiveHint: true`。

| 工具 | 读写 | 默认启用 | 参数 | 对应命令 |
| --- | --- | --- | --- | --- |
| `profiles_list` | 读 | 是 | `{}` | `server_profiles_list` |
| `connection_state` | 读 | 是 | `profile_id` | `server_connection_state` |
| `sftp_home` | 读 | 是 | `profile_id` | `server_sftp_home` |
| `sftp_list` | 读 | 是 | `profile_id`、`path` | `server_sftp_list` |
| `sftp_stat` | 读 | 是 | `profile_id`、`path` | `server_sftp_stat` |
| `sftp_read_text` | 读 | 是 | `profile_id`、`path` | `server_sftp_read_text`（返回 {path, content, modifiedAt, size}） |
| `transfer_list` | 读 | 是 | `{}` | `server_transfer_list` |
| `shell_list` | 读 | 是 | `{}` | `server_agent_shell_list` |
| `sftp_mkdir` | 写 | **否** | `profile_id`、`path` | `server_agent` 变更（diff 审批） |
| `sftp_rename` | 写 | **否** | `profile_id`、`from`、`to` | `server_agent` 变更（diff 审批） |
| `sftp_delete` | 写 | **否** | `profile_id`、`path`、`is_dir` | `server_agent` 变更（diff 审批） |
| `sftp_write_text` | 写 | **否** | `profile_id`、`path`、`content` | `server_agent` 变更（全量 diff） |
| `sftp_edit_text` | 写 | **否** | `profile_id`、`path`、`old_text`、`new_text`、`replace_all?` | `server_agent` 变更（精确替换 diff） |
| `shell_open` | 终端 | 是 | `profile_id`、`name`、`agent?` | `server_agent_shell_open` |
| `shell_run` | 终端 | 是 | `session_id`、`command`、`timeout_ms?` | `server_agent_shell_run` |
| `shell_interrupt` | 终端 | 是 | `session_id` | `server_agent_shell_interrupt` |
| `shell_close` | 终端 | 是 | `session_id` | `server_agent_shell_close` |

- 默认启用 12 个工具；5 个 SFTP 写工具存在但默认关闭，在「工具」页逐个开启；
  关闭的工具在调用时会被拒绝。
- `profiles_list` 只返回档案的非秘密字段（含 `hasPassword` / `hasPassphrase` /
  `hasPrivateKey` 标志），绝不返回保险库值或偏好。
- `shell_open.agent` 可省略：空或仅空白时取 SSE 会话 `initialize.clientInfo.name`
  （trim 后最多 64 字符、无控制字符），取不到时使用 `mcp`。
- 未知参数返回 `invalid-input`；工具名区分大小写，请使用上表中的名字。
- 内置工具调用一律跳过 MCP Hub 的 60 秒执行缓存，但仍更新指标与 hub 日志；日志
  只记录工具名、状态与耗时，不记录命令文本或终端输出。发现缓存键同时包含授权
  状态与当前工具开关快照。

## AI 终端

`shell_open` 在该档案的 SSH 连接上打开真实 PTY shell 通道。会话以标签页出现在
`server-manager` 窗口中，标题为 `<agent>-<name>-<seq>`（如
`Claude-login-check-1`）；`seq` 按档案从 1 递增，仅存于内存，应用重启后归零。窗口
未打开时，后端以 `/server-window?profile=<id>&sessionId=<id>` 打开并切到该档案；
窗口已打开时则显示、聚焦并切到终端标签。出现待审批时也会把窗口带到前台。

### 终端归属与重连

- 每个 SSE 会话拥有自己打开的终端（按 SSE 会话记录，不按展示名）。`shell_list`
  只返回该会话的终端；`shell_run`、`shell_interrupt` 与 `shell_close` 对属于其他
  SSE 会话的 `session_id` 返回 `not-found`。
- 重连会建立一个新的 SSE 会话，归属集合为空，因此**不能**列出或控制上一次连接
  打开的终端。那些终端仍留在应用里，用户可在界面中使用、接管或关闭；新客户端只能
  看到自己打开的终端。
- 展示名（`clientInfo.name`、`shell_open.agent`）只是标签，不跨会话携带归属。

### 展示确认

AI 终端消息（会话打开/关闭、状态/审批、输出、退出与定位请求）通过
`server-manager` webview 用 `server_agent_shell_subscribe` 注册的私有 IPC 通道
交付，不广播到应用级事件总线。在显示审批卡片前、写入每条命令前以及写入中断前，
后端要求 UI 确认目标终端标签确实已渲染且可见（`server_agent_shell_presented`，
与当前私有订阅绑定）。切换标签、替换订阅、销毁或隐藏窗口都会撤销尚未完成的确认，
未确认的写入会被拒绝；旧的确认或 resize 不会被复用。窗口无法显示时，命令返回
`internal` 而不是盲目写入。

### 标签与关闭

- 只有在用户接管该会话后，AI 标签的输入才会发送。
- 关闭 AI 标签调用 `server_agent_shell_close`；断开档案或关闭窗口会关闭该档案的
  所有 AI 会话。之后的调用返回 `not-found`（会话已关闭）或 `not-connected`
  （档案连接已断开）。
- 手动用户 shell 不受影响。`reconnect` 只重连手动 shell；已结束的 AI 标签显示
  结束原因，不会自动重连，AI 需要重新调用 `shell_open`。
- 会话不持久化：shell 通道结束、窗口关闭或应用退出即结束终端。

## AI 文件变更

5 个 SFTP 写工具改为调用 `server_core::agent::change_*`，不再直接写入。每次
调用都会取该档案的 AI 档位（看档案覆盖值，否则用默认值——与 AI 终端是同一
设置）：

- `readonly`：返回 `policy-denied`，`detail.reason: "readonly"`。
- `full`：立即应用。
- `approval`：经私有 IPC 通道把前后变更发送到 `server-manager` 窗口，工具调用
  最多等待 110 秒，等用户点击 **应用** / **拒绝**。必要时会打开/聚焦窗口；未渲染
  或不可见的卡片不能被批准（UI 用 `server_agent_change_presented` 确认卡片已显示，
  后端应用时窗口必须仍可见）。

`change_write_text` 与 `change_edit_text` 都会生成与 Git 页 `FileDiff` 同构的
前后文本差异（新增/修改）；`change_delete` 把旧内容与空文件比较（删除）；
`change_rename` 与 `change_mkdir` 没有 diff，只显示一行摘要。每个 `FileDiff`
同时带有 `hunks`（上下各 3 行上下文）与 `fullHunks`（以整个文件作为上下文），
审批卡片据此在变更片段与完整文件之间切换，并可切换单栏或双栏布局。
`sftp_edit_text` 用 `new_text` 替换精确匹配的 `old_text`：空的 `old_text` 被拒绝；未匹配或在
`replace_all: true` 之外匹配多处时返回 `invalid-input`；替换后内容不变也被拒绝。
两条写入路径都用提案时的 mtime/size 做乐观锁；等待期间文件被改动（或新目标
出现），变更会以 `conflict-external-change` 失败而不是覆盖。删除与重命名在
应用前也会重新检查目标。成功调用返回 `{path, status, additions, deletions}`。

审批卡片按到达顺序列出待处理变更；尚未渲染的变更在 UI 确认前不会开始 110 秒
倒计时。关闭或销毁窗口会以 `approval-denied` 取消所有待处理变更。待处理变更仅
存内存，不持久化也不恢复。

## 权限档位

每个 AI 会话有三种档位之一：`full`、`readonly` 或 `approval`。新会话优先继承
按档案覆盖的档位，否则使用配置的默认档位（初始为 `approval`）。档位只保存在会话
内存中，可在终端遮罩上切换；切换**仅对后续命令生效**（正在运行或等待审批的命令
保持其评估时的档位）。档位在 Rust 侧强制执行；MCP 没有任何修改档位、审批、接管
或编辑规则的入口。

非 `full` 档位的判定顺序：

1. `full`：允许任何命令，跳过黑名单，也不弹审批。
2. 黑名单：每条是 Rust 正则（区分大小写）。命中直接返回 `policy-denied`，
   `detail.reason` 为 `"blacklist"`，不弹审批卡片；对 `readonly` 与 `approval`
   都生效。
3. `approval`：其余每条命令都在遮罩上显示命令文本与「允许」/「拒绝」。等待
   110 秒超时返回 `approval-timeout`，拒绝或取消返回 `approval-denied`；接管会以
   `taken-over` 取消待审批，销毁窗口以 `approval-denied` 取消，结束会话则返回
   `not-connected`。审批等待不计入命令超时。
4. `readonly`：黑名单之后先做严格校验。命令只允许 `[A-Za-z0-9 -./_|&;]` 字符，
   长度不超过 2048；换行、NUL、引号、反斜杠、重定向、`$()`、反引号、环境变量
   赋值、`&` 等一律以 `policy-denied` / `unsafe-syntax` 拒绝。`&&` 与 `||` 拆成
   独立命令；每个管道段必须非空、在空白边界上以白名单项开头（字面量前缀，不是
   正则），并且还必须属于内置安全参数集合（`pwd`、`ls`、`uname -a`、管道后的
   `wc -l` 或 `grep <词>` 等）。白名单只能收窄该集合；白名单为空则拒绝所有命令。
   不匹配时返回 `policy-denied`，`detail.reason` 为 `"not-whitelisted"`。

### 执行命令

- 每个会话同一时间只能有一个 `shell_run`，并发调用返回 `session-busy`。
- 命令默认超时 30 秒；`timeout_ms` 截断到 1 秒–600 秒。
- 命令结束时由 shell 打印本次随机结束标记（`printf '\036WH<token>:\037'` 形式，
  token 拆成两半使终端回显无法匹配）取得退出码。仅 POSIX 兼容 shell（bash/sh/zsh）
  保证能报告标记；fish、csh 等会走到超时分支。
- 输出会去掉 ANSI CSI 序列与 NUL，把 CRLF 转为 LF，最多返回 256 KiB，超出时
  截断并追加 `\n[output truncated]`；xterm 面板仍接收原始字节流。
- 超时、接管或中断时返回已经捕获的输出而不是一直等待；超时不会杀掉远端进程。

### 接管与中断

- 在遮罩上开启接管后，xterm 可手动输入。此时 AI 的 `shell_run` 与
  `shell_interrupt` 返回 `taken-over`，待审批以 `taken-over` 结束，正在执行的
  run 立即返回已捕获的部分输出，并带 `exitCode: null`、`timedOut: false`、
  `takenOver: true`。
- 释放接管不会自动发送 Ctrl-C。若远端前台程序仍在运行，AI 的下一条命令会在其后
  执行并如实超时或返回输出；遮罩会提示用户先结束前台程序。
- `shell_interrupt` 发送 Ctrl-C（不存在原始字节写入工具），取消待审批并返回更新
  后的会话快照。

## 设置与存储

「服务器管理」（`/servers`）页头的「AI 终端设置」打开对话框，同时加载偏好与
服务器档案：

- 新会话的默认档位。
- 每个档案的覆盖档位选择，含「继承全局默认值」。继承项在提交时不发送，后端保留
  原有映射；取消所有覆盖后发送显式空映射。
- 命令白名单（每行一条字面量命令或前缀）与命令黑名单（每行一条正则）。空行忽略，
  条目会 trim 并去重；每条最多 200 字符，每个列表最多 200 条。

保存为原子写。非法正则返回 `invalid-input`，`detail` 为 `{ index, entry }`，
`index` 是提交数组中的零基下标；对话框会映射回原始行号并提示哪一行无效。加载中、
保存中以及加载失败后均不可保存；过期的加载/保存响应会被忽略。取消不写盘，不使用
`localStorage`。

同一档位设置也约束 AI 的 SFTP 文件变更（见上文 **AI 文件变更**）：`readonly` 以
`policy-denied` / `readonly` 拒绝文件变更，`approval` 使用服务器管理窗口中的
diff 审批卡片。

偏好保存在 `<data dir>/server/agent.json`：

```json
{
  "version": 1,
  "defaultPolicy": "approval",
  "profilePolicies": {},
  "whitelist": ["ls", "pwd", "cat", "..."],
  "blacklist": ["rm\\s+-rf\\s+/", "\\bshutdown\\b", "..."]
}
```

- 缺失字段使用默认值；未知的 `defaultPolicy` 回退为 `approval`；版本不符或无法
  解析的文件会被移到 `agent.json.bak-<unix>`（重名时追加 UUID 后缀），并回退默认
  值。
- 写入走 `agent.json.tmp` → `sync_all` → rename，并在进程级锁下序列化，不残留
  `.tmp` 文件。
- 默认白名单包含常用查看命令，默认黑名单包含危险模式（fork 炸弹、`mkfs`、
  `dd ... of=/dev/`、`shutdown`/`reboot`、`chmod -R 777 /`、`curl ... | sh` 等）。

## 命令

`server_agent_*` Tauri 命令共 15 条，均已在四处命令清单登记。11 条为原契约
（`shell_open`、`shell_run`、`shell_interrupt`、`shell_close`、`shell_takeover`、
`shell_set_policy`、`shell_approve`、`shell_list`、`shell_state`、`prefs_get`、
`prefs_set`）；另有 4 条仅供 UI 使用的私有通道命令：
`server_agent_shell_subscribe`、`server_agent_shell_presented`、
`server_agent_change_presented` 与 `server_agent_change_approve`。invoke 守卫把
终端命令限制在 `server-manager` webview（及其宿主窗口）；`prefs_get`/`prefs_set`
限制在 `main`；`server_write`/`server_resize` 同样限制在 `server-manager`。守卫
检查实际的调用 webview，而不是载荷中的标签。

MCP 客户端不会直接调用这些命令；内置提供者在进程内调用
`server_core::commands` 与 `server_core::agent::change_*`。AI 终端与文件变更
事件经私有通道交付，不走应用级事件；手动终端仍保留原有的 `server:output` 与
`server:exit` 事件。

## 错误码

| 错误码 | 含义 |
| --- | --- |
| `taken-over` | 用户已接管，或接管取消了运行/审批 |
| `policy-denied` | 被策略阻止；`detail.reason` 为 `blacklist`、`not-whitelisted` 或 `unsafe-syntax` |
| `approval-denied` | 用户拒绝命令，或审批被取消 |
| `approval-timeout` | 110 秒内未响应 |
| `session-busy` | 该会话已有 `shell_run` 正在执行 |
| `invalid-input` | 空/非法命令、名称、正则或偏好值；正则错误带 `detail.index`/`entry`；精确替换未匹配/多处匹配或内容未变 |
| `conflict-external-change` | AI 变更等待期间远端文件被改动、消失或出现；未写入任何内容 |
| `not-found` | 未知会话、属于其他 SSE 会话的会话，或未知的 `requestId` |
| `not-connected` | 会话已关闭或档案连接已断开 |
| `vault-locked` | 凭据保险库已锁定，需先在界面解锁 |
| `host-key-unknown` / `host-key-mismatch` | 需先在服务器窗口确认或忘记主机密钥 |
| `connect-timeout` / `internal` | 连接失败，或窗口/展示确认失败 |

六个新增错误码（`taken-over`、`policy-denied`、`approval-denied`、
`approval-timeout`、`session-busy`、`invalid-input`）均存在于 Rust
`ServerErrorCode`、TypeScript 联合类型与运行时集合，以及 `serverErrorKey` 映射。

## 限制

- 仅 POSIX shell 保证结束标记；fish/csh 会走超时。
- 不提供原始字节写入工具（只有 `shell_run` 与 `shell_interrupt`）。
- 会话不持久化，应用重启不恢复；界面重连只重连手动 shell。
- 每个 AI 会话同一时间一个命令；审批超时 110 秒；命令超时最长 10 分钟；单次
  输出上限 256 KiB。
- 终端归属绑定单个 SSE 会话；重连不能接管旧终端。
- 保险库解锁与主机密钥信任必须在界面完成，没有 MCP 绕过入口。
- `profiles_list` 不暴露秘密，也不包含偏好。
- 只读模式刻意只允许固定的安全参数集合；增加白名单前缀只能缩小范围。
- 没有审批、接管、改档位或编辑规则的 MCP 工具。
- AI 文件变更需 2 MiB 以内可读 UTF-8 文本才能展示文本差异；二进制或超大的旧
  文件显示无差异提示。待处理变更仅存内存，110 秒超时，关闭服务器管理窗口即取消。
- 本期以 Windows 验收，代码保持跨平台。

## 把本模块接入其他应用

1. 保留 `src-tauri/server-core` 与 `src-tauri/src/mcphub`；内置提供者通过
   `app.state::<ServerState>()` 直接调用 `server_core::commands`。
2. 在 `invoke.rs`、`build.rs`、`capabilities/default.json` 与
   `permissions/autogenerated/*.toml` 登记 15 条 `server_agent_*` 命令。
3. 在能力窗口列表中保留 `server-manager`，并保留把终端命令限制到该窗口的 invoke
   守卫。
4. 将 `server_core::paths::CONFIG_DIR` 指向共享数据目录，使
   `server/agent.json` 与 `servers.json` 位于同一目录。
5. 复制 `src/pages/servers`、`src/pages/server-window`、
   `src/components/servers/agent-terminal`、`src/hooks/use-server-agent-shells.ts`
   以及 server/mcp-hub 命令封装。

## 常见问题

| 现象 | 可能原因 |
| --- | --- |
| `tools/list` 或 `discover` 看不到 `servers` 工具 | 没有令牌、令牌范围不含 `servers`、显式 `[]`，或 POST 与 SSE 建连使用了不同令牌 |
| `forbidden: Authorized SSE session required` | 调用到达内置提供者但没有内置能力 |
| SFTP 写工具提示已禁用 | 默认关闭，需在「工具」页开启 |
| SFTP 变更返回 `conflict-external-change` | 审批等待期间远端文件被改动或出现；按最新内容重试 |
| 审批卡片不出现 / 超时 | `server-manager` 未能打开或一直不可见，或请求 110 秒无人应答 |
| `taken-over` | 接管已开启——在遮罩上释放接管，或用户正在输入 |
| 会话 id 返回 `not-found` | 会话属于其他 SSE 会话，或已经关闭 |
| 关于终端窗口的 `internal` | `server-manager` 被最小化/销毁，或 webview 未确认可见面板 |
| `shell_run` 超时且没有退出码 | 非 POSIX shell，或前台程序挡住了 shell |
| `vault-locked` / `host-key-*` | 先解锁保险库或在服务器窗口确认主机密钥 |
| 设置提示「第 N 行正则表达式无效」 | 修正该行黑名单；空行会被跳过但仍计入行号 |
