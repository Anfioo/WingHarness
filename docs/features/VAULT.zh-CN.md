# 保险库

凭据保险库把五类功能的秘密集中保存在数据目录下的一个加密文件里：

| 模块   | 保存的秘密                                                                   |
| ------ | ---------------------------------------------------------------------------- |
| 服务器 | 档案的 `password`、私钥口令 `passphrase`、内嵌 `privateKey`                  |
| 邮件   | 账号的 IMAP / SMTP 密码或授权码                                              |
| 数据库 | `secrets.json` 中已保存的密码，以及 URL-only 数据源 URL 里的 `user:password` |
| FRP    | 档案 `token` 与 STCP / XTCP 隧道的 `secretKey`                               |
| 浏览器 | 按 origin 保存的网站登录 `password`（可带 `username`）                       |

入口是独立窗口 **`/vault-window`**，Tauri label 为 `vault`。它从
**设置 → 数据 → 打开保险库** 进入；任何秘密字段的「已存入保险库」徽标或眼睛按钮
也会打开该窗口，并指向对应条目。侧栏不再保留保险库入口。

引擎是 workspace crate `src-tauri/vault-core`，不依赖 Tauri。根 crate 在启动时把
数据目录交给它一次；四类模块与浏览器模块通过它的自由函数读写秘密，自己不持有
Tauri 状态。本功能为 WingHarness 原创实现，没有上游项目。

## 保险库文件

所有内容都在 `<数据目录>/vault` 下，未来备份可以整体携带：

```
<数据目录>/vault/
├── vault.whv          # 加密条目（格式 v1）
├── vault.whv.bak      # 上一版密文，每次保存轮换
└── migration.json     # 修复脚本写入的非秘密完成标记
```

`vault.whv` 是明文 header 加每条目一条记录：

```
header（作为 AAD 被认证）
  magic "WHVLT1\0"（7 字节）、format_version u16le = 1、kdf_id u8 = 1
  argon2id m_cost_kib u32le、t_cost u32le、p_cost u32le、salt_len u8、salt
  verifier_nonce [24]、verifier_ct_len u32le、verifier_ct
  entry_count u32le
entry（每条凭据一条）
  nonce [24] | ct_len u32le | XChaCha20-Poly1305 密文
```

- KDF：Argon2id v19，64 MiB、3 轮、4 路并行，输出 32 字节密钥。
- AEAD：XChaCha20-Poly1305，每次保存为每个条目生成新的 24 字节 nonce。
- AAD 绑定 header：verifier 覆盖 `header 前缀 || "verifier"`，条目覆盖
  `完整 header || "entry" || 条目序号`。因此篡改 header、调换条目顺序或截断文件都会
  认证失败，而不是解出另一份内容。
- verifier 是固定明文（`whvault-verifier`）；能还原它即表示密码正确。verifier
  失败报告为 `wrong-password`（错误密码与损坏的 verifier 无法区分），verifier
  通过之后的失败报告为 `corrupt`。
- 每次保存都用新 nonce 重新加密**全部**条目，并按 `vault.whv.tmp` → 刷盘 → rename
  原子写入；旧密文成为 `.bak`。修改密码后新密文同时写入 `.bak`，旧密码打不开备份。
- `format_version` 高于当前应用时返回 `unsupported-version`，绝不覆盖；损坏的文件
  不会被静默重置。

共享的字节布局由
[`src-tauri/vault-core/test-vectors.json`](../../src-tauri/vault-core/test-vectors.json)
固定；Rust 测试与修复脚本都断言同一份密钥、verifier 与条目密文。

## 密钥、解锁与锁定

- **主密钥由保险库密码派生。** 密码加 `vault.whv` 文件就能在任意机器打开保险库；
  安装包内不分发任何密钥。
- **在此设备记住**把*派生密钥*（不是密码）存进 Windows 凭据管理器（service
  `WingHarnessVault`、account `vault-key`）。存在时启动即解锁，模块操作不再询问；
  这一 OS 自动解锁不受保险库窗口影响：打开窗口仍然要输入一次密码。「锁定并忘记」
  （`vault_lock(forget = true)`）会删除该条目。
- **密码策略：** 至少 12 个字符，设置时输入两次。没有恢复密钥：密码一旦忘记，
  保险库无法打开。记住的设备密钥只用来省去输入密码，不能用来重设密码；修改密码
  始终需要当前密码。
- **锁定**会清空密钥与所有已解密条目。手动锁定、空闲计时与应用退出都调用
  `vault_lock(false)`；只有显式的「忘记本机密钥」才删除钥匙串条目。空闲时长是
  `config.json` 的 `autoLockMinutes`（`0` = 永不，其他为 1–1440，默认 10）。根
  crate 每 30 秒检查一次，锁定时发出 `vault:locked`（`reason: "idle"`）；手动锁定
  发出 `reason: "manual"`。锁定时需要秘密的模块读取返回该模块的 `vault-locked`，
  前端弹出全局解锁对话框并重试一次。
- **窗口会话。** 在保险库窗口输入密码会开启一个绑定到该窗口 label 的查看会话。
  窗口存续期间，查看、复制、编辑、删除条目都不再要求密码。关闭窗口只结束会话：
  保险库对其他模块可能仍处于解锁状态（通过记住的设备密钥或空闲超时），再次打开
  窗口需要重新输入一次密码。在其他窗口的全局解锁对话框里解锁**不会**开启保险库
  窗口的会话。`vault_status.session` 报告该状态。
- **查看明文**（`vault_reveal`）要求调用窗口持有会话，不再要求密码。已显示的明文
  只留在行组件的 React 状态中；隐藏、锁定、窗口失去可见性或组件卸载都会清空它。

## 首次迁移

应用在范围内发现明文时强制迁移：设置保险库密码后进入迁移对话框；迁移完成后各
模块页面按保险库方式继续工作。

迁移只扫描原本有明文存储的四类模块——服务器、邮件、数据库与 FRP。浏览器模块没有
明文前身（账号来自保险库窗口的 CSV 导入），因此 `vault_migration_status` 与
`vault_migrate` 有意保留四模块的措辞。

每个模块先读明文、写保险库、逐条回读，确认后才丢弃源：改写自己的文件、在一个事务里
清空 SQLite 列，或删除 `secrets.json`。失败时该模块文件保持原样；保险库按确定性的 id
（`module:owner:field`）幂等 upsert，因此可以安全重试。保险库已有条目优先于更旧的
明文副本。

### 一次性修复脚本

[`migrate_current_data.py`](../../.dev/Plans/vault/migrate_current_data.py) 在应用之外
执行同样的迁移，供过渡版本使用。它不进入应用构建，也不随安装包分发。

依赖：Python 3.11+、`pip install argon2-cffi PyNaCl`。先关闭应用，然后：

```powershell
python .dev/Plans/vault/migrate_current_data.py --dry-run
python .dev/Plans/vault/migrate_current_data.py
```

- 默认数据目录是 `C:\Users\Anfioo\AppData\Roaming\com.anfioo.wingharness`；
  `--data-dir` 可以覆盖。
- `--dry-run` 只统计各模块的明文条目数，不需要密码，也不写任何文件。
- 密码用 `getpass` 读取，绝不出现在命令行。新建保险库时输入两次；已有保险库先校验
  密码，通过后才写文件。
- 写文件前先用 `test-vectors.json` 校验脚本自己的加密实现，格式漂移会直接失败。
- 先写保险库并逐条回读，**之后**才改写模块文件。某个模块失败时保留其明文，脚本以
  非零退出；再次运行是安全的。
- 不打印任何秘密，不写明文临时文件。`--dry-run` 与正常路径都不会改动已经干净的
  数据目录。
- `--password-stdin` 仅供自动化测试；正常使用走密码提示。

脚本不读取 Windows 钥匙串，因此不改 `servers.json` 的 `version`：应用首次启动仍会
执行自己的 v1 钥匙串迁移。v1 的 `privateKeyPath` 文件会被读进保险库但不删除——它
属于用户自己的文件。

## 模块行为

| 模块   | 列表 / 表单                                                                                                                                                | 写入                                                                                                   | 删除                       |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | -------------------------- |
| 服务器 | `hasPassword`、`hasPassphrase`、`hasPrivateKey`；字段显示 `••••••`、「已存入保险库」徽标和保险库窗口是否已解锁。徽标与眼睛按钮会打开保险库窗口并指向该条目 | 省略或 `null` 保留已保存值，空串清除，有值替换；`copySecretsFrom` 由后端复制另一档案的条目             | 删除档案会清理其保险库条目 |
| 邮件   | 账号表单的密码框留空；徽标与眼睛按钮会打开保险库窗口并指向该条目                                                                                           | 空密码保留已保存值，非空则替换。编辑已有账号时空密码测试连接会使用保险库条目                           | 删除账号会清理其条目       |
| 数据库 | `hasSavedPassword` 来自保险库；URL 中的密码段隐藏。徽标与眼睛按钮会打开保险库窗口并指向该条目                                                              | `db_set_password` 写保险库；保存 URL-only 数据源时把 `user:password` 移入保险库，并把 URL 改成不含密码 | 删除数据源会清理其条目     |
| FRP    | `hasToken` / `hasSecretKey`；界面掩码两者，并显示同样的徽标与眼睛按钮                                                                                      | token 省略或 `null` 保留，空串清除，有值替换；隧道 `secretKey` 省略时保留、提供时替换                  | 删除档案或隧道会清理其条目 |
| 浏览器 | 浏览器页的钥匙按钮列出当前 origin 的账号；保险库窗口显示 `浏览器` 分组，每行是 `password` / `password:<username>` 字段。查看、复制、编辑、删除与其他行一致 | 浏览器面板新建与更新账号；编辑时密码留空保留已存值。CSV 导入整批一次写入。改用户名会把条目移到新 id 并删除旧条目 | 删除该行即删除账号，浏览器面板不再列出 |

浏览器条目按 origin 与 field 组织，而不是按服务器或账号记录：

- `ownerId` 是规范化 origin（scheme + host + port）；用户名为空时 `field` 为
  `password`，否则为 `password:<username>`，因此一个 origin 可以有多个账号。所有
  匹配都是全等。
- 保险库窗口的通用编辑器可以改行的 username 而不改 `field`，该行保持原 id。浏览器
  面板下次保存该账号时会重算 field、写入新条目并删除旧条目，不会留下重复项。
- 备份条目 `vault.file` 不变：浏览器凭据与其他秘密在同一个加密文件里。

对支持环境变量模板的运行时（官方 `frpc`），生成的 `frpc.toml` 引用
`{{ .Envs.WH_FRP_TOKEN }}` 与 `{{ .Envs.WH_FRP_SECRET_<n> }}`，`frp_start` /
`frp_verify` 通过子进程环境传入值。运行时安装器发布的 NFrp 客户端不解析模板、
会把模板文本原样当作凭据发送，因此对它生成的 `frpc.toml` 会直接写入所需的值；
该文件仍位于用户自己数据目录下的按档案子目录中。

主窗口 FRP 页的「全部启动」在确实有档案或隧道保存了秘密时，会先请求保险库密码再
启动。托盘弹窗没有解锁对话框，因此只逐条报告 `vault-locked` 错误。

## 豁免范围

以下内容按用户决定不进入保险库；只有未来的备份功能会整体加密它们：

- MCP Hub 服务器的 `env` 值与客户端 token
- API 客户端的 auth、headers 与环境变量
- 下载（moin）的 `rpc_token`、任务 headers 与签名 URL
- Codeg 的 token 与第三方 Codeg 数据
- 插件（Scoop）的 persist 文件
- `AngKorGit` 钥匙串条目与 `~/.ssh`
- `config.json` 的全局代理 URL、Scoop proxy 与 mise registry token
- Clash profiles、订阅与 `run/` 产物
- CC Switch 的 `sk-*` 供应商与外部 CLI 配置

服务器的 `known_hosts.json` 不是凭据，保持原样。邮件正文、笔记及其他非凭据内容
不加密。

## 命令、事件与错误

12 个 `vault_*` 命令：`vault_status`、`vault_init`、`vault_unlock`、
`vault_lock`、`vault_list`、`vault_reveal`、`vault_set`、`vault_remove`、
`vault_change_password`、`vault_touch`、`vault_migration_status`、
`vault_migrate`。`vault_status` 每次从 `config.json` 读取当前的
`autoLockMinutes`，并用同一个值重算 `idleDeadline`；它还报告 `session`。

`vault_init`、`vault_unlock` 与 `vault_change_password` 在调用方是 `vault` 窗口
时开启查看会话。`vault_reveal`、`vault_set`、`vault_remove` 不再接收密码：后端
校验调用窗口是否持有会话。根 crate 在 `vault` 窗口的
`WindowEvent::Destroyed` 上结束会话并发出 `vault:changed`。

| 事件            | payload                                                                |
| --------------- | ---------------------------------------------------------------------- |
| `vault:locked`  | `{ reason: "manual" \| "idle" }`                                       |
| `vault:changed` | `{}`，在 init / unlock / set / remove / change-password / migrate 之后 |

错误序列化为 `{ code, message, detail? }`，code 为：`not-initialized`、
`already-initialized`、`locked`、`wrong-password`、`corrupt`、
`invalid-password`、`not-found`、`unsupported-version`、
`keychain-unavailable`、`io`、`not-implemented`、`internal`。各模块与浏览器模块把
自己的 `vault-locked` 映射自保险库的 `locked`，前端 `isVaultLocked()` 识别的是前者。

## 验收情况

自动化覆盖：

- `vault-core` 测试：加密往返、错误密码、篡改 header / 条目 / verifier / salt、
  截断、尾随字节、条目数与 KDF 边界拒绝、原子写不留 `.tmp`、`.bak` 轮换、改密码后
  备份覆盖、版本拒绝、解锁 / 锁定 / 空闲 / 窗口会话 / 修改密码 / 确定性 upsert /
  删除 owner，以及共享测试向量。
- 模块测试：明文迁移、幂等重试、锁定行为、列表响应不含秘密值、URL 密码拆分、
  `frpc.toml` 环境变量模板与从保险库读取秘密。
- 浏览器测试：origin 规范化与全等匹配、`password[:username]` 字段与多账号 id 唯一
  性、CSV 解析（三种表头、无表头、引号、BOM、CRLF、上限）以及全部导入计数。真实
  `eval` 填充需要运行中的应用与真实页面，标为 `#[ignore]`。
- `cargo test -p vault-core --test python_script_vault -- --ignored` 在
  `WH_VAULT_TEST_*` 指向测试夹具时，用生产 Rust 读取器打开 Python 修复脚本写出的
  保险库。

手工验收（需要启动桌面应用、`frpc` 0.51+ 或真实外部服务，本次自动化未执行）：

- 窗口位置、设置页入口、模块徽标的聚焦请求，以及解锁 / 迁移对话框的交互。
- Windows 凭据管理器「记住 / 忘记」跨重启。
- 使用保险库值完成真实 SSH、IMAP/SMTP、数据库与 FRP 连接。
- 用环境变量模板运行 `frpc verify` 与真实 STCP/XTCP 隧道。
- 手工浏览保险库窗口、复制、编辑、删除条目。
- 浏览器分组：从浏览器页保存账号、导入三种浏览器的 CSV，并在真实登录页填充。

合成迁移夹具（服务器、邮件、数据库与 FRP 的样本，使用哨兵值）生成的保险库可被
Rust 读取；上一版密文保留在 `.bak`，没有 `.tmp` 残留，`secrets.json` 已删除，
邮件列已清空，模块文件中没有任何哨兵值。该扫描使用测试值而非用户真实数据；真实
数据目录由应用首次启动迁移，或由用户确认后运行修复脚本。

## 残余风险

- **崩溃转储。** Windows 错误报告可能抓取进程内存，包括正在显示的明文。应用在锁定
  时清零、日志不落值、不写明文临时文件，但无法阻止 OS 级转储。
- **在此设备记住。** 任何能使用当前 Windows 账户的人都能让应用自动解锁模块操作；
  查看明文仍需在每个保险库窗口输入一次密码。忘记本机密钥可以提高边界。
- **豁免模块仍是明文**（见[豁免范围](#豁免范围)）；备份必须整体加密。
- **剪贴板**可能被其他程序读取。页面会在 30 秒后尽力清空复制过的值，但不保证成功。
- **React 状态与 DevTools。** 已显示的明文在隐藏前留在 React 状态中；release 构建
  没有 DevTools。
- **遗留的 `privateKeyPath` 文件**会被读入保险库但留在磁盘上，因为它属于用户。
- **打开的保险库窗口**会一直保留查看会话，直到关闭。关闭窗口结束查看权限，但不等于
  锁定保险库：模块操作仍可能使用记住的设备密钥或已解锁状态，直到空闲超时。
- **保险库密码**不可恢复；忘记后五类功能的凭据只能重新输入。
