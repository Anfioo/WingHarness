# MCP Hub

**MCP Hub** 页面把本机 MCP 服务器聚合到一个本地端点之后。它位于侧边栏「Agent」
分组，运行在主窗口内。

其意义在于：客户端（Claude Desktop、Cursor、Windsurf，任何支持 MCP 的东西）只需
连接一次，就能看到 hub 管理的每个服务器，只有一个列表用于开关服务器与工具，只有
一份日志，token 也只在一处管理。实现改编自
[McpHub](https://github.com/Soflutionltd/McpHub)（MIT）；上游的 HTML 面板由 Tauri
命令取代，服务器在本进程内运行，而不是独立的二进制。

消息必须是单条 JSON-RPC 2.0 请求。无效 JSON 返回 `-32700`，版本不符或请求结构无效返回 `-32600`。合法通知不返回 RPC 响应。

## 启动预加载

设置页的 `settings.preload` 支持 `"all"`（默认）、`"none"` 或服务名数组。下次启动网关时生效，只预加载启用的外部服务。未选中的服务仍可按需启动。环境变量 `MCP_ON_DEMAND_PRELOAD` 优先：仅 `none` 关闭，其余值全部预加载，不改写已保存的选择。

## 端点

| 属性 | 取值 |
| --- | --- |
| 地址 | `127.0.0.1:24680` |
| 传输 | **仅 SSE** —— `GET /sse` 打开，`POST /message?sessionId=…` 发送 |
| 端点帧 | 第一个 SSE 事件是 `endpoint` → `/message?sessionId=<id>` |
| 保活 | 每 15 秒一条注释 |
| 空闲会话 | 300 秒后回收（每 60 秒检查） |
| 其他一切 | 404 —— 没有 `/`，没有 `/api/*`，没有静态文件 |
| `OPTIONS` | 204，宽松的 CORS |

没有 streamable-HTTP（`/mcp`）传输；`mcphub_endpoint_info` 通过
`stdioAvailable: false` 表明这一点。绑定失败时间隔 200 ms 重试五次才上报失败，
这足以覆盖仍处于 `TIME_WAIT` 的端口。

客户端按类型 "SSE"、URL `http://127.0.0.1:24680/sse` 配置。

## 认证

Token 保存在 `<data dir>/.mcphub/tokens.json`：

```json
{ "tokens": { "mcphub_<uuid>": { "name": "laptop", "allowed_servers": null, "created_at": 0 } } }
```

- **全新安装、没有任何 token 时是开放的。** 一旦存在一个 token，每个请求都需要
  `Authorization: Bearer mcphub_<uuid>`，未认证的客户端得到 401。开放的全新安装
  仍无法访问内置 `servers` 提供者：它需要带内置范围的已认证 SSE 会话。详见
  [MCP_SERVERS.zh-CN.md](./MCP_SERVERS.zh-CN.md)。
- 仅接受命名 Token。升级前请先创建命名 Token 并更新客户端。网关不生成、读取或验证旧单令牌；只检查 `.mcphub/auth-token` 是否存在。若仍有该文件且没有命名 Token，或命名令牌库无法读取，网关返回 401，不会自动开放匿名访问。
- `allowed_servers` 会被保存并在 Token 表中显示。对外部（stdio）服务器它仍只是
  展示信息，**不强制执行** —— 一个 token 可以调用任何外部服务器；外部调用保持
  逐请求认证，因此请求可以携带与建连 SSE 时不同的有效 token。
- 对内置 `servers` 提供者，`allowed_servers` 决定内置能力：未设置（`null` / 省略）
  即授予，显式列表必须包含 `"servers"`，显式空列表 `[]` 不授予任何权限。SSE 建连
  与该会话上的每个 POST 还必须使用同一有效令牌指纹且具备该范围。Token 表把未设置
  范围显示为「全部服务器」，把显式空列表显示为 `[]`；创建令牌时未选择服务器发送
  的是未设置范围。展示名只是标签，从不用于授权。

## 工具调用如何流转

```
client ── POST /message ──▶ ProxyServer::handle_request
            → tools/call
               reject disabled server → reject disabled tool
               → 内置 `servers`？（需要内置能力）
                    builtin::call_tool → server_core::commands（不走缓存）
               → 外部服务器：
                    execute cache (60 s)
                    ChildManager::call_tool
                         lazily start the server's pool, round-robin instances
                         retry once on a transport error
               → metrics, cache（仅外部）、JSON-RPC result
```

有两种暴露模式：

| 模式 | 行为 |
| --- | --- |
| `discover`（默认） | 只有两个元工具：`discover(query, server?, top_k?, offset?)` 与 `execute(server, tool, arguments)`。BM25 索引（k1 1.2，b 0.75）对工具排序；top_k 默认 10，最大 50；offset 默认 0 |
| `passthrough` | 每个工具直接暴露，命名为 `server__tool` |

`discover` 会对匹配结果分页，因此工具很多时也能完整遍历。其 JSON 结果包含
`offset`、`returned`、`total_matches`、`has_more` 与 `next_offset`（把后者作为
下一页的 `offset` 传入，没有下一页时为 `null`）。空 `query` 会按存储顺序列出已
索引的工具，配合 `offset` 可枚举全部工具。

工具名以双下划线作命名空间，冲突也以同样方式解决。因此自身含有 `__` 的服务器
或工具名会路由错误——这是运维者必须遵守的唯一命名规则。

## AI 看到什么

`initialize` 的 instructions 与两个元工具的描述都在连接时按当前配置动态生成。
它们只列出已启用的服务器（不包含已禁用的；内置 `servers` 提供者仅在该会话持有
其令牌能力时出现），示例取自索引中最多三个真实工具，
没有写死的示例服务器名。在 `passthrough` 模式下，instructions 描述的是
`tools/list` 返回的 `server__tool` 名称，而不是元工具。instructions 不会要求模型
跳过用户确认。

## 子服务器

一个服务器条目是一条 stdio 命令：

```json
{ "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."],
  "env": {}, "pool": 2, "disabled": false, "requestTimeoutSecs": 180 }
```

- 以管道化的 stdin/stdout/stderr 启动，环境为父进程环境加上 `env`，Windows 上
  当命令是 `.cmd` shim 时经由 `cmd /C`。
- **无法设置工作目录。** 解析相对路径的子进程拿到的是应用的工作目录。
- `pool` 表示运行多少个实例并轮询分配；为 1 时省略。
- 握手：`initialize`（协议 `2024-11-05`）→ `notifications/initialized` →
  `tools/list`，以 500/1000/2000 ms 退避重试三次。
- Windows 上以 `taskkill /PID … /T /F` 终止。

健康监视每 30 秒 ping 一次，超时 5 秒，最多以 2/4/8 秒退避重启三次，可在设置中
关闭。注意服务器的「healthy」标记意思是*自启动以来未记录错误*，而不是「进程正在
运行」——`running` 是另一个字段。

| 超时 | 取值 |
| --- | --- |
| 请求（全局默认） | 120 秒，可按服务器覆盖，或用 `MCPHUB_REQUEST_TIMEOUT_SECS` 覆盖 |
| 引导（`initialize`、`tools/list`） | 60 秒 |
| 健康 ping | 5 秒 |
| 执行缓存 / 发现缓存 | 60 秒 / 30 秒 |

## 内置服务器

hub 内置一个进程内提供者 `servers`，用于暴露服务器管理器的 SSH 档案、SFTP、传输
与 AI 终端。它不是子进程，也不保存在 `config.json` 中：

- 「服务器」列表显示带「内置」徽标的只读行，共 17 个工具；编辑、删除与启用开关
  均不可用，`mcphub_add_server`、`mcphub_update_server`、`mcphub_remove_server`
  与 `mcphub_set_server_enabled` 都会拒绝保留名 `servers`；配置中同名的条目会被
  跳过。
- 「工具」列表列出内置工具：默认启用 12 个，5 个 SFTP 写工具（`sftp_mkdir`、
  `sftp_rename`、`sftp_delete`、`sftp_write_text`、`sftp_edit_text`）默认关闭，
  需手动开启。逐工具覆盖与外部服务器相同；内置工具的缺省值取自目录定义，而
  不是一律 `true`。
- `mcphub_start` 会把 `AppHandle` 传给代理，使内置工具能调用 `server_core` 并
  打开/激活 `server-manager` 窗口。`mcphub_list_tools`、`mcphub_list_servers`、
  `mcphub_regenerate_cache` 与发现索引都会合并内置定义；内置工具只对持有内置
  令牌能力的会话可见。
- 内置调用跳过 60 秒执行缓存，但仍计入指标与 hub 日志（只记工具名、状态与耗时）。
  发现缓存键包含授权状态与当前工具策略快照，因此切换内置工具会使旧的发现缓存失效。

工具名、策略、AI 终端行为、错误码与存储见
[MCP_SERVERS.zh-CN.md](./MCP_SERVERS.zh-CN.md)。

## 配置

```
<data dir>/.mcphub/
├── config.json          # { mcpServers, settings, toolEnabled }
├── tokens.json
├── schema-cache.json    # 每个服务器最近已知的工具列表
├── auth-token           # 旧版凭据标记（不读取内容）
└── logs/mcphub.log
```

`config.json` 不存在时，hub 会从机器上能找到的 MCP 配置文件导入服务器——
`~/.cursor/mcp.json`、`~/.codeium/windsurf/mcp_config.json`、`~/.vscode/mcp.json`，
以及 macOS 上 Claude Desktop 的配置。名字看起来像 hub 自身的条目会被跳过，以免
hub 把自己拉进来。

## 日志与指标

子进程的 stderr 与 MCP `notifications/message` 进入 1 000 条的内存环形缓冲，并以
JSON 行写入 `logs/mcphub.log`。**轮转即截断**：文件超过 5 MiB 时被删除并重新开始，
因此没有带编号的历史可供回溯。

指标保存在内存中，随网关一起重置：总请求数、活动会话数、运行时长，以及每个服务器
的请求数、错误数、平均延迟与最后调用时间。界面轮询；hub 不发事件。

## 命令

| 分组 | 命令 |
| --- | --- |
| 生命周期 | `mcphub_start`、`mcphub_stop`、`mcphub_status`、`mcphub_endpoint_info` |
| 服务器 | `mcphub_list_servers`、`mcphub_add_server`、`mcphub_update_server`、`mcphub_remove_server`、`mcphub_set_server_enabled`、`mcphub_import_servers` |
| 工具 | `mcphub_list_tools`、`mcphub_set_tool_enabled`、`mcphub_regenerate_cache` |
| 设置 | `mcphub_get_settings`、`mcphub_update_settings`、`mcphub_set_mode` |
| Token | `mcphub_list_tokens`、`mcphub_create_token`、`mcphub_revoke_token` |
| 可观测性 | `mcphub_recent_logs`、`mcphub_metrics` |

网关**不会**自动启动；启动它才让端点生效，应用退出钩子会停止它。

## 限制

- 仅 SSE，一个端点，一个端口。同一台机器上的第二个实例无法绑定 24680。
- 服务器没有 `cwd`，不做 shell 环境探测，没有按服务器的标签。
- `allowed_servers` 对外部服务器不强制执行；对内置 `servers` 提供者则决定内置能力
  （见上文）。
- 日志是单个会被截断的文件，没有归档。
- 指标不跨重启保留。

## 把本模块接入其他应用

1. 添加 `src-tauri/src/mcphub`，并从 `invoke.rs`、`build.rs` 和
   `capabilities/default.json` 暴露其命令。
2. 复制 `src/pages/mcp-hub` —— 它用轮询，不需要接事件。
3. 数据目录通过 `config::dir()` 解析；hub 自己创建 `.mcphub`。
4. 如果也移植了 Claude 对话，它可以把 hub 已启用的服务器作为 `--mcp-config`
   传入。

## 常见问题

| 现象 | 可能原因 |
| --- | --- |
| 出现 "Failed to bind 127.0.0.1:24680" | 另一个进程——通常是旧实例——占着端口 |
| 客户端得到 401 | 已存在 token，而客户端没发或发错 |
| `discover` 返回加载占位符 | 索引尚未预热；子进程仍在启动，或三次尝试后失败 |
| `-32602 Invalid tool name format` | 透传名不含 `__`，或服务器/工具名中含 `__` |
| 服务器显示为禁用，尽管已启用 | 条目中仍有 `disabled: true` |
| 修改 `config.json` 后列出的工具不出现 | 缓存未重新生成 |
| 子进程找不到相对路径的文件 | 没有 `cwd` 选项；它继承了应用的目录 |
| 日志消失 | 5 MiB 的截断删掉了文件 |
