# AI 配置同步

AI 配置同步页面把本机的 AI 工具资产——skill、MCP 服务器定义与 subagent——收进
一个 git 仓库，并把仓库里的资产安装到本机已安装的 agent 工具中。页面位于
`/ai-config`（侧栏：**AI 配置同步**），分三个标签：**全局**、**项目**与
**检查报告**。

本轮只实现全局范围。项目标签会说明项目级同步不在本次发布中；目前没有项目仓库、
没有 worktree，也没有项目选择集。

## 仓库

仓库就是一个普通的 git 仓库，克隆或创建在 `<数据目录>/agent-sync/repo`。v2 仓库
带有 `.agent-sync-store.json` 标记（`schema: 2`）与 `.gitignore`，两者都由初始
提交写入。缺少标记或仍是 v1 的仓库会被拒绝——页面提示新建仓库，而不迁移旧仓库。

```text
<repo>/
  .agent-sync-store.json
  .gitignore
  meta/skill/<id>.json        每个资产一个元数据文件
  meta/mcp/<id>.json
  meta/agent/<id>.json
  skills/<id>/SKILL.md + 附件
  agents/<id>/AGENT.md + 附件
  mcp/<id>.toml
```

`meta.content_digest` 是已提交资产树的摘要。列表里显示的状态由元数据与 `HEAD`
现算，不落盘，因此发布不会额外产生第三次「状态」提交。

## 流程

### 初始化

**初始化**会克隆填写的远端；留空则在本地创建仓库。已存在的 v2 仓库按原样复用；
无论哪种方式，`remote` 都记进 `global.local.json`。

### 扫描

**扫描本机**读取已安装 agent 工具的全局目录，把归一化结果按原字节复制进仓库工作区
作为草稿；不做重新渲染。

- skill：Claude Code、Codex 与 OpenCode 全局根目录下的 `skills/`。缺少
  `SKILL.md` 的目录会被跳过并报告。
- agent：`agents/` 下的 markdown subagent（以及 OpenCode 单数形式的 `agent/`）。
  Codex 的 TOML subagent 不能作为 `AGENT.md` 负载，不导入。
- MCP：agent 工具自身配置文件里的服务器条目；每个服务器写成一个
  `mcp/<id>.toml`。

来源按 agent 排序；低优先级来源内容不同会被报告为冲突。`.gitignore` 与资产自己的
`.skillignore` 生效；符号链接与超大文件会被跳过并给出原因；仓库里标记 `deleted`
的资产不会被重新导入。

草稿在首次发布前没有元数据：资产列表以版本 `0.0.0` 和 `local_changes` 状态显示
它，因此可以检查并发布。**用本机文件覆盖**会用本地副本替换冲突的草稿。

### 检查

检查器对资产的发布集逐文件运行：

- **阻断**：`.env` 文件、PEM 私钥、`sk-` API key 与 AWS `AKIA` 访问密钥 ID。
- **警告**：其他可疑内容，包括无法扫描的二进制文件。
- **忽略**：被仓库或资产忽略规则排除的文件。
- **已扫描**：检查器读过的每个文件。

报告保存在 `reports/last-check.json`，**检查报告**标签显示最近一次结果。存在阻断项
时不能发布；有警告时需要在发布对话框中显式勾选「我已确认警告」。每次发布都会重新
运行检查器，对话框无法绕过它。

### 发布

一次发布永远是两个提交，顺序固定：

1. **元数据**——版本递增（默认 patch）、新的 `content_digest`、`deleted: false`；
2. **资产**——资产树，严格按发布集暂存新增与删除（`git add -- <paths>`、
   `git rm --ignore-unmatch -- <removed>`）。

资产文件会先复制到 `state/staging/<kind>/<id>-<version>/` 的暂存快照，因此资产提交
失败后可以用同一版本重试，而不必重新读取源目录。资产提交失败时资产列表显示
`pending`，发布对话框沿用同一版本重试；**放弃**会撤销未推送的元数据提交并清理快照。
推送失败不回滚本地提交：仓库卡片的**推送**（以及发布结果里的重试）稍后上传它
（`committed_unpushed`）。

附件的改名或删除由 `removed` 覆盖：发布集是当前工作树，`removed` 是
`HEAD − 发布集`；两者进入同一个资产提交，不会留下残留。

### 安装

安装面板按选中的目标 agent 列出仓库资产。选择集默认为空：没有勾选时，安装不写
也不删任何文件。

**安装**按目标物化资产：

- 目录型 skill/agent 逐文件复制到对应 agent 的 skills / agents 目录；
- 单文件目标（例如 `CLAUDE.md`、`.cursorrules`）写入一段 managed region，由多个
  资产共享；
- agent 资产写成 `<id>.md`（不建目录）。

写入了什么记录在 `global.local.json` 的 `installMap`：资产、版本、内容摘要、目标
形式、每个文件与它的 manifest key。`state/` 下的 manifest 是删除授权的唯一来源；
`installMap` 是资产级账本。

仓库有远端时，首次安装到新 commit 会要求确认。信任记录绑定远端、commit 与本次计划
写入的摘要；三者任一变化都会再次询问。

### 卸载

卸载只删除所选资产记录在案的文件，且要求 manifest 条目与已安装文件的摘要都仍然
匹配。本机改动过的文件不会被静默删除：`normal` 模式下整个资产原样保留并返回
`blocked`，用户可以随后选择**保留**（保留文件、移除账本）或**强制**（仍然删除）。
从共享 managed region 中移除一个资产时，会用剩余已安装资产重新渲染该 region，其他
资产的内容不会丢失。

### 拉取与定时

**拉取**会抓取仓库、逐文件扫描已安装资产的全部变更，并且只在信任记录仍然匹配时
物化。远端带来新的 remote/commit 组合时返回 `needs_confirm`，只更新仓库；用户通过
安装面板确认后，带着新的信任记录写入变更。

定时设置保存在 `global.local.json`。应用运行期间每分钟检查一次配置的间隔是否到期；
到期后拉取并只物化被信任记录覆盖的变更。未确认的变更只更新仓库，不写入任何 agent
目录。

## 数据位置

所有内容都在配置的数据目录下：

```text
<数据目录>/agent-sync/
  repo/                 git 克隆
  state/                按 agent 的 manifest 与发布暂存快照
  reports/last-check.json
  global.local.json     本机账本：已安装选择集、目标、installMap、信任、
                        定时、ignoreOverrides、lastSync
```

`global.local.json` 是本机文件，永不提交。它原子写入；损坏的文件会被移到一边，
而不是被信任。

## 安全

- 检查器与推送前扫描是唯一的门禁；引擎层面的 `allowSecrets` 可以越过阻断项，但 UI
  只在警告场景提供该开关。重试推送的扫描永远严格。
- 拉取在 fast-forward 之后会对每个变更文件重新扫描，远端带来的密钥会在物化前被
  阻断。
- 信任绑定远端、commit 与计划写入的摘要。远端、commit 或写入集合变化都会使其失效。
- 应用不保存远端凭据；git 使用本机自己的凭据助手或 SSH agent。

没有操作系统级的文件保护：应用外做的修改会在卸载时通过摘要不匹配被发现，但应用
无法阻止它。保护只存在于应用内，不安装 git hook。

## 已知限制

- **项目范围（P2）** 未实现，项目标签只是占位。
- **MCP 选择集不物化**：安装对 MCP 选择只给出警告，拉取只更新仓库；本次发布不会把
  MCP 写进 agent 配置。
- **带被忽略附件的资产** 可能在每次扫描时都报告冲突：扫描侧候选摘要覆盖了仓库忽略
  规则排除的文件，而已发布树的摘要不包含它们。这是已知的移植遗留项。
- **`kept_by_user` 尚未从扫描中排除**：卸载时保留的文件可能被后续扫描重新导入。
- **删除资产** 没有 UI 入口；引擎支持墓碑流程，但没有命令调用它。
- **二进制与超大文件** 无法做密钥扫描；拉取写入前会要求确认。

## 来源

该 crate 派生自 [shaic](https://github.com/dariocurr/shaic) v0.3.0 的 `core/`
crate（MIT）。v2 资产层是新写的；仍然适用的 v1 store、adapter 与 materializer
被复用。MIT 声明与上游许可证文本保留在 `licenses/shaic-LICENSE.txt`，
`agent-sync-core/UPSTREAM.md` 记录移植内容。

## 测试

```bash
cd src-tauri
cargo check -p agent-sync-core
cargo test -p agent-sync-core
```

测试使用临时仓库与本地 bare 远端，不接触真实 agent 目录，也不访问网络。
