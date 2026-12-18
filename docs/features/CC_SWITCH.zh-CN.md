# CC Switch

**CC Switch** 页面管理 19 个 AI 编程 CLI 的供应商。它位于侧边栏「Agent」分组；
已启用应用的列表、它们的版本检查与配置目录覆盖都在「设置 → 应用配置」中。

一个供应商就是一个端点——base URL、key、默认模型——切换即把它写入 CLI 自己的
配置文件。这里没有任何代理：切换之后 CLI 直接与供应商通信，因此运行时的真相来源
是配置文件，而不是本应用。

本模块读取与 [cc-switch](https://github.com/farion1231/cc-switch)（MIT）相同的
SQLite schema，并可从其数据库导入。只有在手动导出供应商或开启「切换时同步到
CC Switch」后，才会写入 `~/.cc-switch`。

## 支持的应用

| 标识             | 显示名             | 写入的配置                                                          | 模式        |
| ---------------- | ------------------ | ------------------------------------------------------------------- | ----------- |
| `claude`         | Claude Code        | `~/.claude/settings.json`（JSON）                                   | 清除 + 写入 |
| `claude-desktop` | Claude Desktop     | `%APPDATA%\Claude-3p\configLibrary\<profile>.json` 与 `_meta.json`  | 清除 + 写入 |
| `codex`          | Codex              | `~/.codex/config.toml`（TOML）、`~/.codex/auth.json`                | 清除 + 写入 |
| `gemini`         | Gemini CLI         | `~/.gemini/settings.json`、`~/.gemini/.env`                         | 清除 + 写入 |
| `grokbuild`      | Grok Build         | `~/.grok/config.toml`（TOML）                                       | 清除 + 写入 |
| `agy`            | Antigravity CLI    | `~/.gemini/config/config.json`（gateway 块）                        | 清除 + 写入 |
| `opencode`       | OpenCode           | `~/.config/opencode/opencode.jsonc` 或 `.json`                      | 追加        |
| `openclaw`       | OpenClaw           | `~/.openclaw/openclaw.json`                                         | 追加        |
| `hermes`         | Hermes             | `~/.hermes/config.yaml`（YAML）                                     | 追加        |
| `pi`             | Pi                 | `~/.pi/agent/models.json`                                           | 追加        |
| `mcode`          | MiniMax Code       | `~/.minimax/config.yaml`（YAML）                                    | 追加        |
| `kimi`           | Kimi Code          | `~/.kimi-code/config.toml`（TOML）                                  | 追加        |
| `dsh`            | DeepSeek Harness   | `~/.dsh/cordis.patch.yml`（YAML）                                   | 追加        |
| `omp`            | Oh My Pi           | `~/.omp/agent/models.yml`（YAML）                                   | 追加        |
| `copilot`        | GitHub Copilot CLI | `~/.copilot/providers.json`                                         | 追加        |
| `workbuddy`      | WorkBuddy          | `~/.workbuddy-ai/models.json`（国内版：`~/.workbuddy/models.json`） | 追加        |
| `codebuddy`      | CodeBuddy          | `~/.codebuddy/models.json`（一个供应商一条记录）                    | 追加        |
| `zcode`          | Z.ai ZCode         | `~/.zcode/v2/provider_config.json`                                  | 追加        |
| `qoder`          | Qoder CLI          | `~/.qoder/settings.json`（国内版：`~/.qoder-cn`）                   | 追加        |

19 个应用默认全部可见，可在设置中关闭；至少保留一个。设置里的配置目录覆盖同时
作用于检测、写入与浏览对话框。Qoder 与 WorkBuddy 多一个版本选择（国际版 /
中国大陆版），因为它们的目录名取决于该选择。

**清除 + 写入** 意味着切换时先从现有文件中移除描述连接或凭据的键——对 Claude，
是每个以 `ANTHROPIC_`、`AWS_` 或 `VERTEX_REGION_` 为前缀的 `env` 键、
`CLAUDE_CODE_*` 选择器，以及顶层的 `apiKeyHelper` / `apiBaseUrl` / `model` /
`fallbackModel` 等；对 Codex，是 `model_provider`、`openai_base_url`、`model`、
推理力度相关的键和整个 `[model_providers.custom]` 表——然后再写入该供应商的值。
没有这一步，上一个供应商的 token 会残留，仍可能被 CLI 取用。

**追加**类应用只写自己的节点（`provider.<id>`、`models.providers.<id>`、
`custom_provider.<id>` 等），其他一律不动。数组型应用（WorkBuddy、CodeBuddy、
Copilot）只替换自己拥有的条目，归属由 `ccSwitchProviderId` / owner 字段标记。

写入是原子的（临时文件 + rename），但**不做任何备份**：没有「切回」存档，只有
下一次切换。如果手工修改很重要，请放进 git。

## 供应商

```json
{ "id": "…", "name": "work", "settingsConfig": { … }, "websiteUrl": "…",
  "category": "…", "sortIndex": 0, "notes": "…",
  "meta": { "providerType": "…", "apiKeyField": "…" }, "icon": "…", "iconColor": "…" }
```

`settingsConfig` 按应用而定：

| 应用             | 形态                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| Claude           | `{ env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN 或 ANTHROPIC_API_KEY, ANTHROPIC_MODEL, … } }`    |
| Claude Desktop   | `{ env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_MODEL? } }`，写入时转换为直连 profile |
| Codex            | `{ config: "<config.toml 文本>", auth: { … } }`                                                     |
| Gemini           | `{ env: { GOOGLE_GEMINI_BASE_URL, GEMINI_API_KEY, GEMINI_MODEL }, config: { model: { name } } }`    |
| Grok Build       | `{ config: "<config.toml 文本>" }`                                                                  |
| OpenCode         | V1 `{ npm, options: { baseURL, apiKey }, models }` 或 V2 原生节点                                   |
| OpenClaw         | `{ baseUrl, apiKey, api, models }`                                                                  |
| Hermes           | `{ base_url, api_key, model, models }`                                                              |
| Pi               | `{ baseUrl, apiKey, models, … }`                                                                    |
| MiniMax Code     | `{ options: { baseURL, apiKey }, models }`                                                          |
| Kimi Code        | `{ provider: { type, base_url, api_key }, models }`                                                 |
| DeepSeek Harness | `{ options: { baseURL, apiKey }, models }`                                                          |
| Antigravity      | `{ env: { GOOGLE_GEMINI_BASE_URL, GEMINI_API_KEY, GEMINI_MODEL }, gateway: { … } }`                 |
| Oh My Pi         | `{ baseUrl, apiKey, models, … }`                                                                    |
| Copilot          | `{ provider: { baseUrl, apiKey, models } }`                                                         |
| WorkBuddy        | `{ url, apiKey, models: [ … ] }`                                                                    |
| CodeBuddy        | 一条 models.json 记录：`{ name, vendor, url, apiKey, … }`                                           |
| ZCode            | `{ options: { baseURL, apiKey }, models }`                                                          |
| Qoder            | `{ baseUrl, apiKey, models, … }`                                                                    |

每个应用在 `src/pages/cc-switch/forms/` 下有独立表单，基于共享的 `kit.tsx` 字段，
表单未覆盖的字段用原始 JSON（或文本）编辑器处理；未知字段按原样保留。

**Codex 的特殊之处。** 供应商的 key 写入
`[model_providers.custom].experimental_bearer_token`，因为 Codex 不再从 `auth.json`
读取第三方 key；只有当供应商携带的是官方登录状态而非 key 时，`auth.json` 才会
整份写入。**Claude Desktop** 只接受直连 Anthropic 兼容上游：base URL 与 auth token
必填，写入后还会在 `configLibrary/_meta.json` 注册该 profile。

## 导入

| 来源                 | 作用                                                                                                            |
| -------------------- | --------------------------------------------------------------------------------------------------------------- |
| **本机配置**         | 读取应用当前配置。追加类应用导入其中每个供应商；切换式应用导入一条名为「默认（本机配置）」（`default`）的供应商 |
| **cc-switch 数据库** | 以只读方式打开 `~/.cc-switch/cc-switch.db`（或选中的 `.db`），读取其 `providers` 表，字段与本模块的 schema 相同 |
| **JSON**             | 接受 `{ data: { <app>: { list: [...] } } }`、裸数组或单个对象；预览会标记每个条目是新增还是更新                 |

本机导入覆盖全部 19 个应用：先跑追加式读取器，读不到时再跑默认读取器并得到一条
记录。保存不会改变当前供应商，也不会写入 CLI 配置文件——用户随后再切换。手动
`ccs_import_live_config` 命令是例外：切换式应用会导入 `default` 并立即启用；追加式
应用只导入记录，不动当前指针。

首次运行时应用会一次性添加 `claude-official` 条目（标记文件 `official-seeded`）；
启动时的本机导入也只覆盖 Claude Code，因此全新安装不会自动生成 19 个应用的供应商。

复制会用新的 UUID 复制一个供应商，名字追加 " Copy"，放在顺序末尾。编辑供应商会
保留其主键，因此 `is_current` 与排序位置不变；编辑当前供应商会立即重新应用它。

## 迁移旧版供应商形状

升级后的首次启动会通过 `<data dir>/ccs/config-shape-v2`（一次性标记）转换六类旧
形状——`grokbuild`、`opencode`、`openclaw`、`hermes`、`pi` 与 `mcode`。转换只改
`settings_config`；`id`、`name`、`sort_index` 与 `is_current` 保持不变，OpenCode
行还会补 `meta.opencodeConfigFormat = "v1"`。

无法识别的行原样保留，仍可用原始编辑器修改。转换或写标记失败时只记录日志、不阻塞
启动；标记不存在，下次启动会重试。

## 删除供应商

删除切换式供应商只移除数据库行；它的值会留在 live 配置里，直到下一次切换按清除
规则清掉关键字段。

追加类应用会做**安全清理**：只删除能确定属于该供应商的节点——OpenCode 的
`provider` / `providers` 映射、OpenClaw 的 `models.providers.<id>`、Hermes 的
`custom_providers` 列表与 `providers` 映射、Pi 的 `providers.<id>`、MiniMax Code 的
`custom_provider.<id>`、Kimi 的 `providers.<id>` 及其名下模型、DeepSeek Harness 的
home patch 与可解析的 `profiles/*` patch、Copilot 的供应商与模型条目、WorkBuddy 在
两个版本文件中的自有条目、CodeBuddy 的 `models.json` 记录（若它是当前选中的模型则
拒绝删除）、ZCode 的规则及其顺序 / 模型规则 / 默认选择引用、Qoder 的
`providers.<id>`（默认模型回退到 `auto`）。无法判定节点时只删数据库行，页面提示
用户手动清理。

## 模型列表与版本检查

`ccs_fetch_models` 向供应商的 base URL 请求其模型列表，19 个应用都支持：后端
按各应用自己的 `settingsConfig` 形状读取端点和凭据（Claude/Claude Desktop/
Gemini/Antigravity 走 env 键，Codex/Grok 走 config.toml 的模型表，
OpenCode/MiniMax/DeepSeek Harness/ZCode 走 `options`，Kimi/Copilot 走 provider
节点，其余走各自的平铺字段）。候选 URL 由 base 推导：`/vN` 后缀得到
`{base}/models`（N 不是 1 时还有 `{base}/v1/models`），其他情况得到
`{base}/v1/models`，已知的 Anthropic 兼容后缀还会额外尝试根路径。
`google-generative-ai` 使用 `{base}/v1beta/models`，并接受原生的
`models/<id>` 名称。`settingsConfig` 中显式的 `modelsUrl` 优先。认证头跟随
`apiFormat`——默认 `Authorization: Bearer`，`anthropic-messages` 与 Qoder 的
`api-key` 认证用 `x-api-key`，`google-generative-ai` 用 `x-goog-api-key`。
超时 15 秒；404/405 则继续下一个候选。单个模型字段旁是「获取模型」按钮，
获取结果出现在该字段的下拉里；模型列表上方有一个获取按钮，每一行的模型 ID
输入旁都有同样的下拉，可直接在行内选择。

`ccs_get_tool_versions` 对每个已启用应用并发运行 `<command> --version`，超时
10 秒，并从其输出中提取 semver。命令能运行但输出无法解析时，报告为已安装但
损坏，这与「未安装」是不同的状态。Claude Desktop、WorkBuddy 与 ZCode 没有统一
CLI，版本列显示「—」。

## 数据布局

```
<data dir>/ccs/
├── ccs.db                 # SQLite；providers 表（id, app_type, …, is_current）
├── providers.json.migrated# 旧的 JSON 存储，重命名一次
├── config-shape-v2        # 旧形状迁移的一次性标记
└── official-seeded        # 一次性填充标记
```

`providers` 表与官方 cc-switch 逐字段一致，因此从它的数据库导入就是直接读取。
应用级设置（可见应用、配置目录、Qoder/WorkBuddy 版本）存放在应用自己的
`config.json` 的 `ccs` 下。

## 一键导入和导出供应商

**设置 → CC Switch → 应用配置** 提供两个手动操作，均使用 `~/.cc-switch/cc-switch.db`。
点击后立即执行，无需选择文件、勾选供应商或再次确认。未检测到数据库时两个按钮都置灰，
请先运行一次 CC Switch 创建数据库，再重新进入本设置页。导入和导出不能同时执行，
均不依赖当前供应商同步开关，也不会创建后台同步任务。

- **一键导入**：以只读方式打开官方数据库，导入所有受支持应用（含隐藏应用）的供应商。
  **应用类型 + 供应商 ID** 相同时，以官方 CC Switch 为准，复制名称、完整配置（API Key、
  接口地址、模型等）、官网、分类、备注、图标、颜色及元数据。配置相同的记录跳过不写，
  新供应商按官方顺序追加到各自应用的列表末尾。完成后提示新增、更新、跳过数量，或提示
  供应商数据已是最新。主窗口已打开的供应商页会自动刷新列表，不会应用官方的当前选择。
  如需手动勾选供应商或选择其他数据库，仍可使用供应商页的 **导入** 功能。
- **一键导出**：把所有应用（含隐藏应用）的供应商写入官方 CC Switch，匹配的记录使用
  WingHarness 的配置（包括 API Key）。完成后提示新增和更新数量。如数据库被占用，请退出
  CC Switch 后重试。若列表未刷新，请重新打开 CC Switch。

两个操作均保留目标库独有的供应商、已有排序位置、故障转移标记和当前选择，不改变应用
可见性、配置目录或同步开关，不写 `settings.json` 或 CLI 配置文件。每批写入使用一个
SQLite 事务，失败时整批回滚。传输命令只返回统计数量，不向前端传递供应商凭据。

## 与官方 cc-switch 数据库同步

设置 → CC Switch → 应用配置里有两个互不影响的开关，用来让当前供应商与官方
cc-switch 数据库（`~/.cc-switch/cc-switch.db`）保持一致。检测不到这个默认库时
两个开关都置灰；`ccs_get_ccswitch_db` 返回它的路径与是否存在。仅支持默认路径。

**切换时同步到 CC Switch**（`syncCcSwitchDb`）——本软件每次切换供应商，都会把
官方库里该应用的 `is_current` 标记改成同一条，并把 `~/.cc-switch/settings.json`
里的指针指向同一个供应商。cc-switch 把设备级的当前供应商存在该文件的
`currentProvider<App>`（`currentProviderClaude`、`currentProviderCodex`……）里，
读取时优先于数据库列，因此只改列不会改变它显示的结果。官方库没有相同 ID 的
供应商时跳过写入——直接置位会清空它的当前选择；`settings.json` 不存在时同样
不新建，此时 cc-switch 会回退到数据库列。

**进入页面时采用 CC Switch 的选择**（`syncFromCcSwitch`）——打开供应商页面或切换
应用页签时读取官方一侧的当前供应商：`settings.json` 的指针仍指向库里存在的 ID
时用它，否则用 `is_current` 列。如果与本软件不同、且本软件有相同 ID 的供应商，
就切换过去并写入 CLI 配置文件。这个方向以 CC Switch 为准：会覆盖本软件的当前
供应商。

两个方向都是尽力而为：写入失败只记日志、不影响本地结果；在 cc-switch 里的切换
只有在第二个开关打开并重新进入页面后才会同步过来。

## 命令

| 分组         | 命令                                                                                                                                                                                                                                                                                          |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 供应商       | `ccs_get_providers`、`ccs_get_current_provider`、`ccs_add_provider`、`ccs_update_provider`、`ccs_delete_provider`、`ccs_duplicate_provider`、`ccs_switch_provider`、`ccs_sync_from_ccswitch`、`ccs_update_sort_order`                                                                         |
| 导入与导出   | `ccs_import_live_config`、`ccs_import_preview`、`ccs_import_save`、`ccs_pick_import_file`、`ccs_import_from_ccswitch`、`ccs_export_to_ccswitch`                                                                                                                                               |
| 应用与设置   | `ccs_get_tool_versions`、`ccs_get_visible_apps`、`ccs_set_app_visible`、`ccs_get_settings`、`ccs_save_settings`、`ccs_get_config_dir`、`ccs_set_config_dir`、`ccs_browse_directory`、`ccs_get_resolved_dirs`、`ccs_get_ccswitch_db`、`ccs_set_sync_ccswitch_db`、`ccs_set_sync_from_ccswitch` |
| 编辑器与杂项 | `ccs_editor_base`、`ccs_editor_delta`、`ccs_fetch_models`、`ccs_get_claude_switches`、`ccs_set_skip_onboarding`、`ccs_set_plugin_integration`、`ccs_get_codex_switches`、`ccs_set_codex_session_compression`                                                                                  |

`ccs_switch_provider` 返回已应用的供应商与写入的配置文件，这是查看覆盖是否把
写入导向意料之外位置的最快方式。`ccs_editor_base` 与 `ccs_editor_delta` 只供
Claude 与 Codex 对话框使用；其他应用直接保存 `settings_config`。

## 限制

- **没有备份，也没有回滚。** 一次切换会覆盖真实配置文件中的连接键。
- **没有网关、路由或故障转移。** 每个供应商都按直连上游处理，本应用不启动代理。
- **没有 OAuth、额度或预设目录**，只有一条 Claude 官方填充条目。登录与预设交给
  各 CLI 自己管理。
- Hermes、Pi、MiniMax Code 以及 YAML/TOML 类应用只能靠原始编辑器校验；格式错误
  会在 CLI 读取时暴露。
- Hermes、MiniMax Code、DeepSeek Harness 与 Oh My Pi 的 YAML 注释不保留（文件按
  YAML 重写）。OpenCode、OpenClaw、Pi 与 Qoder 通过 JSONC 编辑器保留注释。
- DeepSeek Harness 只写 home patch，不写 `profiles/*` 副本；Qoder 的投影会整块
  替换供应商映射，因此该映射内部的注释会丢失，文件级 trivia 仍保留。
- ZCode 的 token 上限会保留在原始配置里，但模型上限规则不同步；Agy 的推理强度
  变体未展开。
- Copilot 的官方登录卡不导入；只导入 `providers.json` 里的自带模型卡。
- 使用配置目录覆盖时，CLI 读取的文件可能与写入的不是同一个。
- cc-switch 同步只写默认路径；cc-switch 正在运行时可能持有数据库写锁，此时同步
  会被静默跳过。它还会把设置缓存在内存里，所以在这里做的切换要等它重启后才会
  显示，而它下一次保存设置也可能覆盖这个指针。

## 把本模块接入其他应用

1. 把 `ccs` 模块（及其内嵌的 SQLite schema）加入 `src-tauri`，并从 `invoke.rs`、
   `build.rs` 和 `capabilities/default.json` 暴露命令。
2. 复制 `src/pages/cc-switch`，包括 `app-meta.ts` 与 `forms/`——它们是前端应用
   列表与供应商表单的唯一来源。
3. 在设置中添加应用配置一节。
4. 如果沿用了 cc-switch 的图标集，在 `THIRD_PARTY_NOTICES` 中保留其署名。

## 常见问题

| 现象                                            | 可能原因                                                                                          |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| 切换成功但 CLI 仍使用旧端点                     | 配置目录覆盖指向别处；把 `ccs_get_resolved_dirs` 与 CLI 实际读取的位置对比                        |
| 上一个供应商的 token 仍在 `settings.json` 中    | 该键不在清除列表里——只清除已知的连接键                                                            |
| 切换后 Codex 认证失败                           | key 写到了 `[model_providers.custom].experimental_bearer_token`；`model_provider` 必须是 `custom` |
| 从 cc-switch 导入失败                           | `~/.cc-switch/cc-switch.db` 不存在，或它被 cc-switch 锁定                                         |
| 版本显示为已安装但损坏                          | 命令运行了但输出无法解析，或在 10 秒时超时                                                        |
| Claude Desktop / WorkBuddy / ZCode 的版本列为空 | 这些应用没有统一 CLI，「—」是预期结果                                                             |
| 模型列表为空                                    | base URL 或 API key 为空/命名不对，或所有候选 URL 都返回 404                                      |
| 删除供应商后残留旧节点                          | 节点无法判定归属；页面会提示手动清理                                                              |
| 升级后仍显示旧形状的供应商                      | 旧形状无法识别；用原始编辑器修改                                                                  |
