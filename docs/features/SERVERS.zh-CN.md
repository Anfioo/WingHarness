# 服务器管理

**服务器管理**页面是一个 SSH/SFTP 客户端。它位于侧边栏「其他」分组：选择器列出
档案与最近连接，每台服务器都在同一个共享窗口内以**标签页**打开，而不是各占一个
窗口。

本模块改编自 [XTerm](https://github.com/rockytkg/XTerm)（MIT），引擎为
[`src-tauri/server-core`](../../src-tauri/server-core)，构建在 `russh` 之上——纯
Rust，不依赖系统 libssh，也不依赖 OpenSSL。

## 窗口与路由

| 路由 | 渲染内容 |
| --- | --- |
| `/servers` | 选择器：档案、状态、最近连接 |
| `/server-window` | 管理窗口（label 为 `server-manager`），任意数量的服务器标签页 |

`openServerWindow(profileId)` 会聚焦已有窗口并向它发送 `server-open-profile`，
而不是再创建一个。首次创建时档案 id 通过 `?profile=` 传入；此后标签由事件打开。
每个服务器标签页有五个视图——「终端」（Terminal）、「XFTP」、「监控」
（Metrics）、「浏览器」（Browser）与「端口转发」（Port forwarding）——终端视图里
每个 shell 一个子标签。

关闭标签页会调用 `server_connection_close`；关闭窗口会先关闭每个档案，然后销毁
窗口。

## 连接

```
SshTab.connectTab(tabId)
  → server_connect { profileId, cols, rows, trustHostKey }
       ConnectionManager::connect_shell
         per-profile connect lock
         ensure_connection: reuse a live handle, else
            host key lookup → russh connect (15 s)
            authenticate (password | private key)
            record the key if trustHostKey and it was unknown
            insert into the pool, start the metrics sampler
         open_shell: session channel → request_pty → request_shell
       → { sessionId, connectionId, reused }

reader task → emit "server:output" { sessionId, data: base64 }
xterm onData → server_write { sessionId, data: base64 }
```

**一个档案一条连接，多个通道。** 每个 shell 标签和 SFTP 子系统共用该档案唯一的
SSH 连接；`reused` 报告这次连接是否挂到了已有连接上。每个档案的异步锁防止两个
标签争相发起两次握手。

| 调优项 | 取值 |
| --- | --- |
| 连接超时 | 15 s |
| 写入超时 | 30 s |
| 断开超时 | 5 s |
| Keepalive | 30 s 间隔，三次未收到回应 |
| PTY 类型 | 档案设置，默认 `xterm-256color` |
| 初始尺寸 | xterm 网格；未知时为 80 × 24 |

认证方式是密码或私钥（可选口令）——**不支持 SSH agent、不支持
keyboard-interactive、不支持证书**。主机密钥采用首次使用即信任，按**档案 id**
记录——因此修改档案的主机会保留旧指纹，产生永久性的不匹配，直到忘记该密钥。

## 文件

SFTP 面板是双向的：本地一半由 `server_local_*` 命令提供，远端一半由
`server_sftp_*` 提供。传输任务排队执行：

```
server_transfer_start { profileId, direction, sources, targetDir, conflictPolicy }
  → prepare: stat, resolve conflicts, scan both sides
  → register + spawn worker (semaphore slot from prefs)
       create remote directories
       per file: open "<target>.part", read 32 KiB, write, checkpoint
       finalize: rename ".part" over the target
  → "server:transfer-progress" (≤10/s) … "server:transfer-done"
```

| 属性 | 取值 |
| --- | --- |
| 分块 | 32 KiB |
| 并发 | `prefs.maxConcurrentTransfers`，1–10，默认 3——只读一次，因此修改后需要重启 |
| 暂停 / 取消 | 每个分块检查的原子标志 |
| 续传 | 从 `.part` 文件的大小继续 |
| 进度节流 | 100 ms |
| 保留的已完成行 | 200 |
| 远端列表上限 | 5 000 条 |
| 文本预览 | 2 MiB |
| 只读预览 | 64 MiB |

远端路径按词法规范化（折叠 `//`、`.`、`..`，绝不越过 `/`）；符号链接会被列出但
从不跟随，递归删除会解除其链接。下载得到的名字会为 Windows 做净化。

### 远端文本编辑

双击文本文件会在远端文件对话框中打开；在文件的右键菜单（或对话框中的 **编辑**
按钮）点击 **编辑** 会直接进入编辑器。多选多个文本文件后点击 **编辑** 会在对话框
顶部以标签页打开它们。编辑器使用 codelet 的独立 CodeMirror 编辑器——与笔记、
项目页相同的编辑器视图——并沿用编辑器的主题、字体与行号偏好；对话框不带侧边栏
和搜索。**保存** 会带上读取时的 `modifiedAt` 与 `size` 调用
`server_sftp_write_text`。当远端文件与读取时不一致（被修改、被删除，或新目标已
出现），不会写入任何内容，保存会以 `conflict-external-change` 失败；对话框提供
**重新加载** 重新读取当前内容。只有 2 MiB 以内的 UTF-8 文件可以编辑
（`read_text` / `write_text` 会拒绝其他文件）。

### 远端文件预览

双击扩展名能映射到预览引擎的非文本文件（视频、音频、图片、PDF、Office 文档、
压缩包以及 space-preview 支持的其他格式）会在远端预览对话框中以只读方式打开。
它复用文本对话框的同一套查看器与标签栏，但不提供编辑控件。文件字节由
`server_sftp_read_bytes` 读取——最多 64 MiB，更大的文件以 `file-too-large` 失败
——再以 Blob 形式交给预览引擎，因此不会下载或落盘。没有对应引擎的文件类型仍提示
无法预览。

## 监控

监视器在每秒在同一个连接的新 exec 通道上运行一段固定的 POSIX shell 脚本：
`/proc/stat`、`/proc/meminfo`、`/proc/net/dev`、`/proc/diskstats`、
`/proc/loadavg`、`/proc/uptime`、`df -kP /`、`df -iP /`，以及进程/线程计数。
历史保留 300 个样本；连续三次失败后采样器停止，直到连接重新打开才恢复。它随
连接启动，而不是随标签页打开启动。

## 端口转发

每个服务器标签页都有「端口转发」视图，建立在档案的同一条 SSH 连接上。规则分两种：

| 类型 | 监听位置 | 转发到 | SSH 请求 |
| --- | --- | --- | --- |
| **本地转发**（`-L`） | 本机，默认 `127.0.0.1` | 服务器可访问的目标 | 每个连接一条 `direct-tcpip` |
| **远程转发**（`-R`） | 服务器（指定的监听地址） | 本机可访问的目标 | `tcpip-forward` + `forwarded-tcpip` |

- 本地规则未指定本地端口时优先使用远端目标端口（因此 `127.0.0.1:8080` 通常保持
  `8080`），占用时回退到空闲回环端口；显式指定的本地端口被占用时直接报错，不会
  悄悄换端口。远程规则未填监听端口时由服务器分配。
- 本地每接受一个连接就打开一条 `direct-tcpip` 通道；远程通道由与 SSH 客户端处理器
  共享的按档案注册表按端口路由到本地目标，未知端口会被拒绝。
- 规则在启用后启动；手动规则随档案连接自动启动，连接关闭或断开时所有监听器都会
  停止（每 2 s 检查一次连接）。停止的规则仍保留在列表中。
- **持久化需要主动操作。** 图钉按钮（或添加/编辑对话框中的复选框）把规则写入
  `forwards.json`；持久化规则在重启后保留并在连接时自动启动。浏览器创建的规则是
  **自动**规则：仅存内存，没有浏览器标签持有它或连接断开时释放；一旦被持久化或编辑
  就转为手动规则，不再自动释放。
- 编辑自动规则会将其转为手动规则。在浏览器标签仍需要时删除自动规则，下一次导航
  会重新创建一条。

## 隧道浏览器

服务器标签页的「浏览器」视图是一个多标签浏览器，所有流量都经过该档案的 SSH 连接。
输入任意 `http` / `https` 地址（任意主机或 IP）都会为该主机和端口调用
`server_forward_ensure_auto`，获得本地自动规则，把标签页打开到改写后的回环地址，
并在工具栏下方同时显示两个地址：

```
远程  http://127.0.0.1:8080/     →   本地  http://127.0.0.1:8080/
```

- 复用主页面的 webview 机制，但标签 webview 以 `server-manager` 窗口为父窗口创建；
  标签状态与清理按窗口隔离，主页面的标签与服务器的标签不会互相清理。
- 自动规则按目标共享，由每次导航的 owner id 持有租约；关闭标签、切换到其他目标或
  服务器视图卸载时释放。标签打开期间，其本地地址也会出现在端口转发列表中。
- 打开的目标如果已有本地规则（手动或自动）就直接复用该规则（手动规则优先，之前
  停用也会重新启动），不会因为端口被占而再建一条；对同一目标点击「在浏览器中打开」
  会切到已有标签而不是新开一个。
- 浏览器视图需要档案已连接。断开后标签保留但本地监听器停止；重新连接后刷新（或
  重新提交地址）会重新确保规则就绪。
- 改写为 localhost 有限制：`Host` 头、Cookie 与 Origin 都是回环地址。普通 HTTP
  服务可正常工作；对域名或 IP 证书的 HTTPS 会因浏览器连接 `127.0.0.1` 而无法通过
  证书校验，指向真实远端主机的绝对重定向或链接也会绕过隧道。普通网站请使用主界面
  的浏览器页面。

## AI 终端

shell 区域还承载由 MCP Hub 内置 `servers` 提供者打开的 AI 控制终端（见
[MCP_SERVERS.zh-CN.md](./MCP_SERVERS.zh-CN.md)）。每个 AI 会话是该档案连接上的
真实 PTY shell 通道，显示为标题 `<agent>-<name>-<seq>` 的标签页；序号按档案在
内存中递增，应用重启后归零。打开会话或产生待审批时，窗口会聚焦并切到该标签。

- AI 标签上方的遮罩显示 AI 徽标、标题、档位选择（全权 / 只读 / 审批）、接管开关，
  以及待审批时的命令文本、「允许」/「拒绝」按钮与倒计时（110 秒超时）。
- 只有接管开启时 xterm 输入才会发送；否则按键被忽略，遮罩提示由 AI 控制。
- AI 会话消息与输出经后端和 `server-manager` webview 之间的私有 IPC 通道传递
  （`server_agent_shell_subscribe` / `server_agent_shell_presented`），不走应用级
  事件。在显示审批卡片或执行任何 AI 写入前，后端要求可见标签确认一次新的展示；
  切换标签或隐藏窗口会撤销确认。
- 关闭 AI 标签会关闭会话；断开档案或关闭窗口会关闭该档案上的所有 AI 会话。重连
  只重连手动 shell；已结束的 AI 标签保持结束状态，AI 需重新打开会话。
- 档位、白名单与黑名单在 `/servers` 页头的「AI 终端设置」按钮中编辑，保存在
  `server/agent.json`（见 [MCP_SERVERS.zh-CN.md](./MCP_SERVERS.zh-CN.md)）。

## AI 文件变更

MCP `servers` 提供者的 SFTP 写工具（`sftp_write_text`、`sftp_edit_text`、
`sftp_delete`、`sftp_rename`、`sftp_mkdir`）遵循该档案的 AI 档位（`full`、
`readonly` 或 `approval`；取按档案覆盖值或默认值，与 AI 终端使用同一设置）。

- `readonly` 拒绝所有文件变更，返回 `policy-denied` / `reason: "readonly"`。
- `full` 直接应用变更。
- `approval` 先暂存变更：后端打开/聚焦 `server-manager` 窗口，经私有 IPC 通道
  发送提案，并最多等待 110 秒响应。窗口显示一个模态审批卡片，包含操作类型、
  新增/已修改/已删除/已重命名徽标，以及由 Git 页 diff 查看器渲染的前后对比
  （`sftp_write_text` 与 `sftp_edit_text` 生成同样的文本差异；`sftp_delete`
  将旧内容与空文件比较；重命名、文件夹与 `mkdir` 显示一行摘要）。差异工具栏
  可在单栏与双栏（并排）布局之间切换，也可在变更片段与完整文件之间切换
  （`fullHunks` 以整个文件作为上下文）。**应用** / **拒绝** 响应该请求；卡片在
  应答前不可关闭，110 秒超时，窗口被销毁或隐藏时取消。UI 在卡片渲染后通过
  `server_agent_change_presented` 确认，后端应用变更时窗口必须仍然可见。
- 审批结果不会被复用：每次工具调用都是一次独立变更。应用被阻止或失败时（例如
  等待期间远端文件变化、重命名目标已出现）返回 `conflict-external-change` /
  `not-found`，AI 会看到该错误。
- 审批卡片位于服务器管理窗口，因此变更可以把已关闭的窗口带到前台。待审批变更
  仅存内存；关闭窗口会以 `approval-denied` 取消它们。

## 命令与事件

| 分组 | 命令 |
| --- | --- |
| 档案 | `server_profiles_list`、`server_profile_create`、`server_profile_update`、`server_profile_delete`、`server_profile_reorder` |
| 密钥与主机键 | `server_secret_set`、`server_secret_clear`、`server_host_key_get`、`server_host_key_forget`、`server_host_key_trust_pending` |
| SSH | `server_connect`、`server_write`、`server_resize`、`server_disconnect`、`server_connection_close`、`server_sessions_list`、`server_connection_state` |
| SFTP | `server_sftp_home`、`_list`、`_stat`、`_mkdir`、`_rename`、`_delete`、`_read_bytes`、`_read_text`、`_write_text` |
| 本地 | `server_local_home`、`_list`、`_mkdir`、`_rename`、`_delete` |
| 传输 | `server_transfer_start`、`_pause`、`_resume`、`_cancel`、`_list` |
| 监控与偏好 | `server_metrics_history`、`server_prefs_get`、`server_prefs_set` |
| 端口转发 | `server_forward_list`、`server_forward_add`、`server_forward_update`、`server_forward_remove`、`server_forward_start`、`server_forward_stop`、`server_forward_set_persisted`、`server_forward_ensure_auto`、`server_forward_release_auto` |
| AI 终端 | `server_agent_shell_open`、`_run`、`_interrupt`、`_close`、`_takeover`、`_set_policy`、`_approve`、`_list`、`_state`、`_subscribe`、`_presented`；`server_agent_prefs_get`、`server_agent_prefs_set` |
| AI 文件变更 | `server_agent_change_presented`、`server_agent_change_approve` |

| 事件 | 载荷 |
| --- | --- |
| `server:output` | `{ sessionId, data }`，base64 |
| `server:exit` | `{ sessionId, reason }` |
| `server:transfer-progress` | `{ transferId, profileId, transferred, total, bytesPerSec, state }` |
| `server:transfer-done` | `{ transferId, state, error }` |
| `server:metrics` | `{ profileId, sample }` |
| `server:forwards-changed` | `{ profileId }` |
| 私有通道 | `{ kind: "change", payload: SftpChange }`、`{ kind: "changeDone", payload: { requestId } }` |

连接状态靠轮询而非事件（选择器每 5 s，监控标签每 2 s）。shell 输出是每帧数据
一个事件——大量输出时事件很密，因为没有做批处理。AI 终端消息**不**走这些事件：
它们使用 `server_agent_shell_subscribe` 注册的私有 IPC 通道（见
[MCP_SERVERS.zh-CN.md](./MCP_SERVERS.zh-CN.md)）。

## 数据布局

```
<data dir>/server/
├── servers.json       # { version: 2, profiles: [...], prefs: {...} }
├── known_hosts.json   # { version: 1, records: { <profileId>: HostKeyRecord } }
├── forwards.json      # { version: 1, rules: [...] } — 持久化的端口转发规则
└── agent.json         # AI 终端规则：默认档位、档案覆盖、白名单、黑名单
```

`servers.json` 不保存任何秘密。密码、口令与内嵌私钥保存在凭据保险库
（`servers` 模块，按档案 id 索引），档案上只有 `hasPassword` / `hasPassphrase` /
`hasPrivateKey`。界面把字段掩码；编辑档案时留空表示保留已保存值，输入表示替换，
也可以显式清除。列表响应与文件都不含秘密。连接、复制档案或写秘密需要保险库时，通过
全局对话框解锁；锁定时返回 `vault-locked`，调用方在解锁后重试一次。删除档案会一并
清理它的保险库条目。

OS 钥匙串只在一次性的 v1 迁移中读取：v1 条目移入保险库后从钥匙串删除。v1 的
`privateKeyPath` 文件会被读进保险库，但留在磁盘上。

文件采用原子写入（`servers.json.tmp`、`sync_all`、在进程级锁下 rename）；无法解析的
文件会被移到 `servers.json.bak-<unix>` 并替换为默认值。

主机密钥是按档案的首次使用即信任记录：`SHA256:<base64>` 加上算法、主机、端口与
信任时间。

## 限制

- **不支持 SSH agent、不支持 keyboard-interactive、不支持证书。**
- SFTP 面板中**不支持 chmod、chown、创建符号链接与服务端复制**。
- **仅支持 Linux 指标**——采样器读取 `/proc`。
- **传输队列在进程内存中。** 重启后行会消失；同一传输再次启动时，`.part` 文件
  仍可支持按偏移续传。
- **主机被修改的档案会保留旧主机密钥**，直到被忘记。
- `server_write` 每次调用接受 1 MiB；文本预览与编辑为 2 MiB；远端只读预览最多读取
  64 MiB。
- AI 终端只随 shell 通道存在：不持久化、不重连、应用重启不恢复；单条命令输出在
  ANSI/CRLF 清理后上限 256 KiB；只读模式只允许内置的安全命令与参数子集。
- AI 文件变更需要 2 MiB 以内的 UTF-8 文本才能展示文本差异。二进制或超大的旧
  文件显示为无文本差异；待审批卡片仅存内存（关闭窗口即取消）。
- 端口转发只支持本地（`-L`）与远程（`-R`）TCP 规则——不支持动态 SOCKS，也不支持
  Unix socket。远程监听地址受服务器的转发策略（`AllowTcpForwarding`、
  `GatewayPorts`）限制。
- 自动转发规则仅存内存；只有持久化的手动规则会写入 `forwards.json`，且不会被自动
  删除。
- 隧道浏览器会把地址改写为 localhost：域名或 IP 的 HTTPS 证书无法通过校验，指向
  真实远端主机的绝对重定向或链接会绕过隧道。

## 把本模块接入其他应用

1. 把 `server-core` 加入 `src-tauri/Cargo.toml`，并通过 `invoke.rs`、`build.rs` 与
   `capabilities/default.json` 暴露 `server_*` 与 `server_agent_*` 命令，同时保留
   把终端命令限制在 `server-manager`（偏好命令限制在 `main`）的 invoke 守卫。
2. 把 `server-manager` 加入能力窗口列表。
3. 在 setup 中设置 `server_core::paths::CONFIG_DIR` 并注册 `ServerState`。
4. 复制 `src/pages/servers`、`src/pages/server-window` 与 `src/lib/servers`。
5. 添加侧边栏条目——在本应用中 `servers` 组故意不在 `GROUP_ORDER` 里，因此条目
   落入「其他」。

## 常见问题

| 现象 | 可能原因 |
| --- | --- |
| 首次连接报 `host-key-unknown` | 尚无记录——确认指纹并信任 |
| 即使请求了信任仍报 `host-key-mismatch` | 服务器换了密钥，或档案的主机被编辑过；先忘记该密钥 |
| `auth-failed` 附带 `missing-credential` | 档案的密码或密钥为空 |
| `auth-failed` 附带 `remainingMethods` | 服务器禁用了密码认证——改用密钥 |
| 会话中途 `not-connected` | 连接断开或写入超时；重新连接 |
| 编辑后档案消失 | `servers.json` 解析失败并被移到 `.bak` |
| 监控一直停在「等待数据…」 | 不是 Linux 主机、`/proc` 不可读，或采样器在三次失败后停止 |
| "The directory has too many entries to list." | 条目超过 5 000——按路径导航 |
| "The remote file is not valid UTF-8." | 在文本编辑器中打开了二进制文件 |
| 传输停留在 `pending` | 所有并发槽位都被其他传输占用 |
| `conflict-requires-choice` | `ask` 策略直接到达了后端 |
| AI 命令报 `taken-over` / `policy-denied` | 接管已开启，或会话档位阻止该命令；释放接管或检查规则 |
| 保存报 `conflict-external-change` | 远端文件在读取后已变化、消失或出现；点击 **重新加载** 后再保存 |
| AI 文件变更卡片不出现 / 超时 | `server-manager` 窗口无法显示或审批未获响应；重新连接或重试工具调用 |
| 重连后 AI 标签消失 | AI 会话不持久化；只有手动 shell 会重连——请重新打开 AI 会话 |
| "not allowed by ACL" | 未在 `build.rs` 或 `capabilities/default.json` 中注册 |
| 浏览器提示「未连接」 | 档案尚未连接；先重新连接服务器 |
| 本地转发失败并提示 “Could not listen” | 指定的本地端口被占用；清空本地端口以自动选择空闲端口 |
| 远程转发被拒绝 | 服务器禁止 TCP 转发，或监听地址/端口冲突 |
| 隧道浏览器里的 HTTPS 报证书错误 | 页面已改写为 `127.0.0.1`；请改用主界面的浏览器页面 |
