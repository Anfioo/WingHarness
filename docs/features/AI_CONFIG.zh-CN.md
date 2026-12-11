# AI 配置同步

AI 配置同步页面把本机的 AI 工具资产——skill、MCP 服务器定义与 subagent——收进
一个 git 仓库，并把仓库里的资产安装到本机已安装的 agent 工具中。页面位于
`/ai-config`（侧栏：**AI 配置同步**），分八个标签：**资产**、**安装**、**项目**、
**项目资产**、**决策**、**已安装**、**检查报告**与**历程**。

资产标签是工作台布局：左侧是可搜索的资产列表，右侧是详情检查器。检查器承载选中
资产的发布、安装、卸载操作，并列出它已安装到的全部目标。**安装**标签先选一个
agent 与来源、目标，再选来源资产，查看预检计划后写入；它的选择集在切换标签后保留。决策标签复用
同一套左右布局。**项目资产**标签是同一套工作台，数据源换成一个项目库；状态卡额外
提供项目分支的推送操作。

**历程**标签把仓库画成一块看板：每段历史一列，每条资产路径一张卡片。后端返回的是一条
扁平的 `git log --all --date-order` 列表；标签页为每段历史——主库以及每个项目分支各
一段——找到它的起点，并给它一列，HEAD 排在最前。每列从起点开始（初始化提交；没有
初始化提交时取最旧的提交），随后按资产路径各放一张卡片，先按类型、再按 id 排序。卡片
就是这条路径的链，从旧到新：元数据、支持的 agent、发布、分叉与合并。不属于任何资产的
提交放进**其他提交**卡片；整列提交都被筛掉时，列里会明确说明。

分叉或合并会连到它复制的那次发布：标签页把提交的来源关联解析到来源分支同版本的发布，
从那次发布向分叉画一条虚线，笔画颜色从来源历史的颜色渐变到分叉自己的颜色。连线按渲染后
的卡片实测，而不是从模型推算，因此卡片的真实高度永远是准确的锚点。来源提交不在已加载的
日志里时，连线变成从列边缘伸出的红色虚线短桩，节点带警告图标、整列带红色边框；页脚统计
未解析的来源。隐藏某个分支会移除它的列以及所有触及它的连线。

工具栏可搜索提交信息、资产 id、哈希、作者与引用，按类型筛选，隐藏纯元数据提交，并显示
筛选后剩余的提交数。分支标签逐个开关每段历史的列——全部隐藏时显示明确的空状态。路径
下拉会在所有分支中高亮同一条资产路径；点击任意节点也会高亮该路径并在页脚显示这次提交，
再次点击取消。分叉连线开关隐藏所有虚线；端点开关决定连线接到版本节点还是路径卡片。页脚
显示选中提交的完整哈希（可复制）、标题、作者、绝对与相对时间、父提交、引用与关联提交。
关联提交标签会清除筛选、取消隐藏对应分支、把看板滚动到目标并闪烁提示。没有选中提交时，
页脚汇总可见的分支、路径、已绘制的连线与告警。页头图例标明各种事件标记与来源缺失告警。
整个过程不执行 checkout、revert 或 cherry-pick。未初始化、空仓库、读取失败与只有一个
提交的仓库各有独立状态。

两处都可以预览文件。资产的文件行打开内容与已提交差异；决策候选的文件变化行与
文件行打开内容与「仓库 vs 候选来源」的变更 diff。两个对话框共用同一套加载、错误与
二进制/超大文件处理。

安装有来源与目标两个独立维度：**来源**是主库或某个已登记项目，**目标**是全局
agent 目录或某个已登记项目，任意组合都允许。项目标签维护本机项目注册表
（`id`、`name`、`root`）；项目 ID 不可变，并记录在每个目标与账本条目上。保存项目时
会在写入注册表记录之前创建它自己的库（项目分支上的 worktree）。拉取会
fast-forward 主库与每个已登记的项目 worktree，但只有主库的已安装资产会被跟随物化。

## 仓库

仓库就是一个普通的 git 仓库，克隆或创建在 `<数据目录>/agent-sync/repo`。v2 仓库
带有 `.agent-sync-store.json` 标记（`schema: 2`）与 `.gitattributes`（内容为
`* -text`），两者都由初始提交写入，同时把仓库本地的 `core.autocrlf` 设为
`false`。文件摘要是字节摘要，这两项设置保证换一台机器 checkout 出来的内容仍然一致。
缺少标记或仍是 v1 的仓库会被拒绝——页面提示新建仓库，而不迁移旧仓库。

仓库**不再生成 `.gitignore`**。内置忽略只存在于应用的判定器里；发布时用路径限定的
`git add -f` 提交显式文件集，因此继承的全局 excludes 不会漏掉资产文件。仓库根带
`.gitignore`、或缺少 `.gitattributes` 的，属于旧布局：会被明确报错拒绝，绝不会
原地迁移。

```text
<repo>/
  .agent-sync-store.json
  .gitattributes
  meta/skill/<id>.json        每个资产一个元数据文件
  meta/mcp/<id>.json
  meta/agent/<id>.json
  skills/<id>/SKILL.md + 附件
  agents/<id>/AGENT.md + 附件
  mcp/<id>.toml
```

每个元数据文件是该资产的唯一事实源。只接受 schema 2，并且必须包含
`files[]`（`relativePath`、`digest`、`size`）、`exclude[]` 与 `include[]`；
schema 1 或缺少文件索引的元数据会被明确报错拒绝，而不是升级。`contentDigest`
是由 `files[]` 推导的缓存：与自身索引不一致的文件会被当作损坏 / `pending`。
`files[]` 按路径排序、使用资产相对路径和 `/` 分隔；MCP 资产的索引只有它自己的
`<id>.toml`，已删除的墓碑可以没有索引和摘要。元数据没有 `updatedAt`：只有
`createdAt`，检查器的「更新时间」取最近一次提交。列表里显示的状态由元数据与
`HEAD` 现算，不落盘，因此发布不会额外产生第三次「状态」提交。

## 流程

### 初始化

**初始化**会克隆填写的远端；留空则在本地创建仓库。已存在的 v2 仓库按原样复用；
无论哪种方式，`remote` 都记进 `global.local.json`。远端是可选的备份/同步目标：
除了 https、ssh、git URL，本机路径或网络共享路径同样可以作为远端。配置了远端时
初始化会推送首个提交，之后不再自动推送——发布、入库、fork、merge 全部只写本地，
直到用户点**推送**。没有远端时推送与拉取保持禁用，拉取是 no-op；本地发布、安装、
fork 与 merge 可以完整走通。

clone 会取回所有远端分支，但只 checkout 默认分支。因此初始化会接管每个项目分支：
tip 带有 schema 2 标记与 `.gitattributes`、且分支名是合法项目 ID 的分支，会创建跟踪
`origin/<id>` 的本地分支 `<id>`，并在 `<数据目录>/agent-sync/repo-<id>` 创建工作树。
注册表以空 `root`（**未绑定**）记录它，所以项目库立即可浏览，用户再去选择真实的项目
文件夹。已经接管过的分支直接复用，重复初始化不会产生变化。结果会列出每个发现的
项目分支及其 `adopted`、`created`（本地分支已存在但没有工作树）或 `skipped`（附带
原因：ID 非法、目录不是合法库，或分支已被其它 worktree 占用）。不是项目库的分支
完全不列出；纯本地仓库没有项目分支。

### 扫描

**扫描本机**（位于**决策**标签）读取已安装 agent 工具的全局目录，把候选写进
本机索引 `<数据目录>/agent-sync/scan/index.json`。它绝不写仓库：不写资产文件、不写
元数据、不改变任何 `AssetState`。因此首次发现的新资产显示为 `new`，而不是本机
修改，直到用户点「入库」。入库时才原样复制字节，不做重新渲染。

- skill：Claude Code、Codex 与 OpenCode 全局根目录下的 `skills/`。缺少
  `SKILL.md` 的目录会被跳过并报告。
- agent：`agents/` 下的 markdown subagent（以及 OpenCode 单数形式的 `agent/`）。
  Codex 的 TOML subagent 不能作为 `AGENT.md` 负载，不导入。
- MCP：agent 工具自身配置文件里的服务器条目；每个服务器写成一个
  `mcp/<id>.toml`。

OpenCode 是唯一使用 JSONC 配置的 agent。项目级共享文件是
`<project>/opencode.jsonc`（依次回退到 `opencode.json`、
`.opencode/opencode.jsonc`、`.opencode/opencode.json`），全局级是
`$XDG_CONFIG_HOME/opencode/opencode.jsonc`（或 `opencode.json`）。这与
`opencode mcp add` 一致：项目根目录优先于 `.opencode/`，同一目录内 `.jsonc`
优先于 `.json`；都不存在时新建根目录下的 `<project>/opencode.json`。服务器条目
位于 `mcp.servers` 下，形如 `{ "type": "local", "command": [cmd, ...args],
"environment": { ... } }`（远程为 `type: "remote"` 加 `url`），`command` 数组
按 CLI 风格多行书写。读取时接受 `//`、`/* */` 注释与尾逗号。写入时逐条重写
`mcp.servers`，未变化的条目保持原字节，`mcp` 内外及条目之间的注释、`mcp` 下的
其他键（`timeout` 等）、缩进与键顺序都保持不变。所有 JSON 配置共用同一套容错
解析，但只有 OpenCode 的文件按这种方式改写；结构无法跟随时回退为整体格式化重写。

没有独立的草稿区，也没有 `.skillignore`。扫描、检查与发布共用应用侧的同一个判定器：

1. 内置忽略（`.env`、`.env.*`、`*.pem`、`*.key`、`id_rsa*`、`.DS_Store`、
   `node_modules/`，以及残留的 `.skillignore`）；
2. `meta.include[]` 显式重新纳入被内置忽略的文件；
3. `meta.exclude[]` 再排除，且优先于 `include`。

只有可发布文件会在入库时被复制进仓库，因此 `.env` 不会躺在工作区，也不参与
摘要——带 `.env` 的 skill 不再显示假冲突。入口文件（`SKILL.md`、`AGENT.md`、
`<id>.toml`）永远不能被排除；空资产会被拒绝。`include` 只解除内置忽略，检查器的
敏感文件规则仍会拦住重新纳入的 `.env`，除非发布时显式允许密钥。

索引逐条列出候选：类型、ID、状态（`new`、`changed`、`unchanged`、`conflict`、
`removed`）、决策（`pending`、`imported`、`ignore`）、胜出来源、全部来源
（`agent`、`scope`、`root`、`relativePath`）、对照的仓库版本、候选摘要、可发布
文件、逐文件变更、被排除文件与冲突。入库在仓库工作区创建或刷新
`meta/<type>/<id>.json`：新资产版本为 `0.0.0`；已有资产保留版本、`name`、
`description`、`remark`、`exclude[]` 与 `include[]`，只更新 `files[]` 与
`contentDigest`。入库前会重新读取胜出来源并逐文件校验索引里的
摘要；扫描后来源有变化就报错要求重新扫描，且不会写入任何文件。

`removed` 表示仓库里有、本次扫描在本机没发现。它只用于展示：不会删除文件，也不能
入库。忽略只改索引，不写仓库。只有候选摘要不变时决策才会跨扫描保留：`ignore`
仍为 `ignore`，`imported`
在内容与仓库一致（`unchanged`）时仍为 `imported`；内容再次变化则回到 `pending`。

入库成功后前端立即把候选移入**历史**，不需要再点扫描。决策标签分成**待决策**
（pending 且状态为 new/changed/conflict）与**历史**（imported、ignore 与
unchanged）两个区；历史条目仍可预览。候选文件预览新增**变更**页签，显示仓库副本
（`a/`）与胜出来源（`b/`）的 unified diff；内容相同时显示「没有差异」，二进制或
超大文件会明确报错。

`supportedAgents` 有两条规则。新资产记录所有来源 agent 的去重并集（例如 Codex +
Claude Code → `["claude-code", "codex"]`），而不只是胜出者。已有资产保留当前值，
包括空值（空 = 所有 agent）；扫描与入库都不会自动收窄或扩大用户的选择。资产详情
可以编辑该列表，保存时只提交元数据（`meta(skill/<id>): supported agents: …`）并
递增 patch，不暂存资产文件。

来源按 agent 排序。skill 与 agent 比较可发布文件的摘要，不同才报告冲突；MCP
比较归一化后的传输签名（command、args、URL、bearer），`env`、`agents`、`scope`
属于来源本机配置，不参与冲突——同一个 server 在不同 agent 里接线不同时直接取优先级
最高的来源。仓库文件 `mcp/<id>.toml` 只保存 server 本身（`name`、command/args
或 URL、`env`）；`scope` 与 `agents` 只描述本机在哪里发现了它，绝不写进仓库。
符号链接、嵌套 `.git` 与超大文件会被跳过并给出原因；仓库里标记
`deleted` 的资产不会被重新导入。

只有入库会写仓库工作区，反复扫描不会弄脏仓库。入库不提交、不推送；从入库到发布
之间工作区是未发布状态，拉取与推送需要先发布或放弃这些改动。

**项目扫描**使用同一引擎的项目作用域。决策标签可在**全局**与**项目**之间切换；
选择项目作用域后，项目下拉来自注册表，只读取该项目的项目级目录（`.claude/skills`、
项目级 MCP 配置等）。结果是与全局同构的 `ScanIndex`，写到
`<数据目录>/agent-sync/scan/<projectId>/index.json`——与全局索引是两个不同的文件，
一个作用域的决策不会影响另一个。决策与入库行为一致；项目入库把候选写进项目库
（`repo-<projectId>`）的工作区，候选来源带 `scope: "project"`。入库后的资产可以在
项目资产标签中发布到项目分支。

### 检查

检查器对资产的发布集逐文件运行：

- **阻断**：`.env` 文件、PEM 私钥、`sk-` API key 与 AWS `AKIA` 访问密钥 ID。
  通过 `include[]` 重新纳入的文件仍会被检查并在此阻断；发布它需要显式允许密钥。
- **警告**：其他可疑内容，包括无法扫描的二进制文件。每个 MCP 资产还会带一条警告：
  `env`、`command`、`args` 或 `url` 可能包含账户密码或 token，扫描不保证能发现。
- **已排除**：被内置规则或 `exclude[]` 排除的文件。
- **已扫描**：检查器读过的每个文件。

报告保存在 `reports/last-check.json`，**检查报告**标签显示最近一次结果。存在阻断项
时不能发布；有警告时需要在发布对话框中显式勾选「我已确认警告」。每次发布都会重新
运行检查器，对话框无法绕过它。

发布只检查资产前缀下与 `HEAD` 不同的文件（新增或修改）；已删除文件没有内容可读，
也不会读取；未变化的附件不会被重复扫描，因此大资产的发布成本与变更量成正比。
**检查报告**标签仍提供全量检查。推送前的 outgoing diff 密钥扫描保持不变。

### 发布

一次发布永远是两个提交，顺序固定：

1. **元数据**——版本递增（默认 patch）、重建的 `files[]` 索引、与之匹配的
   `contentDigest`、`deleted: false`，并保留用户的 `exclude`/`include`；
2. **资产**——资产树，严格按发布集暂存新增与删除（`git add -f -- <paths>`、
   `git rm --ignore-unmatch -- <removed>`）。`-f` 是路径限定的，绝不使用 `-A`：
   发布集已由判定器决定，继承的 ignore 不得漏文件，无关文件也不会被暂存。

资产提交后，发布器会校验 `HEAD` 树与 `files[]` 完全一致；不一致时资产保持
`pending`，重试沿用同一版本完成。

两个提交都只在本地。发布绝不推送；仓库卡片（或项目卡片）的**推送**是唯一的上传
入口，因此没有远端也能完整走通本地流程。

资产文件会先复制到 `state/staging/<kind>/<id>-<version>/` 的暂存快照，因此资产提交
失败后可以用同一版本重试。只有工作区仍与版本记录的内容一致（直接一致，或快照与当前
文件逐字节一致）时才复用该版本；如果用户在两次尝试之间改了文件，重试**不会**用旧
快照覆盖新修改，而是发布一个包含新内容的新版本，并清理被放弃的旧快照。**放弃**会
撤销未推送的元数据提交并清理快照。对已就绪且未变化的资产再次发布是 no-op：不递增
版本，也不产生空的元数据提交。

附件的改名或删除由 `removed` 覆盖：发布集是当前工作树，`removed` 是
`HEAD − 发布集`；两者进入同一个资产提交，不会留下残留。

### 安装

安装是一条卡片式三步流程，标题栏带有步骤指示器：**设置**选**一个 agent**、**来源**
（主库或某个已登记项目）与**目标**（全局 agent 目录或某个已登记项目）；**资产**选
来源中要安装的资产；**预检**查看计划并安装。选择集在切换标签后保留。已经到达过的
步骤在回到前面之后仍可点开，还没到达的步骤不能跳过。更换来源会清空选择，步骤
指示器回到「设置」。

来源与目标都用两张可选卡片 **全局** 与 **项目** 选择。选中的卡片显示该库的信息：
库路径、分支、HEAD 提交以及工作区是否干净。全局卡片读主库状态；项目卡片读该项目
自己的项目库（`repo-<projectId>`），项目库尚未创建时会明确说明。`root` 为空的
项目在下拉里标为**未绑定**且不可选；到「项目」标签绑定文件夹后即可使用，绑定不会
触碰项目库。

任意来源/目标组合都允许。同库安装（全局 → 全局、项目 X → X）只物化，不产生提交；
跨库安装先复制资产，再从**目标库**物化：

- 全局 → 项目：fork 进项目库并提交 `fork[main](<type>/<id>): v<版本>`；
- 项目 A → 项目 B：从 A fork 进 B 并提交 `fork[A](<type>/<id>): v<版本>`；
- 项目 → 全局：把 merge 当作一次发布——项目版本 patch +1，主库用同一个版本提交
  `merge[<项目>](<type>/<id>): v<版本>`，项目再把它记为新的基础版本。

跨库动作在预检里标出——目标为项目时是 **Fork**，目标为主库时是 **Merge**，主按钮也
用同一个标签代替**安装**/**更新**。merge 预检会逐个列出资产的动作和版本变化
（`v3 → v4`），与安装时的判断一致。

源资产必须是 `ready` 且已发布（`version != 0.0.0`）。目标缺失时创建；目标内容与源
相同是 `noop`；目标仍停在被 fork 的基础版本时允许覆盖；目标已经前进（项目自己发布过）
或存在本机改动时拒绝，不会静默覆盖。fork / merge 被跳过是安装错误，不再只进警告。
fork 进项目的元数据记录 `baseGlobalVersion = 源版本`；merge 进主库后主库元数据清空
它（`baseGlobalVersion = null`）并沿用源版本。

预检从资产的**来源库**读取，因此首次全局 → 项目安装即使项目库还没有该资产也能看到它。
计划会按资产给出所选 agent 能否安装：资产列表中不可安装的行会置灰，并在行内直接显示
引擎原因（不在 `supportedAgents`、agent 不支持该作用域、MCP 传输不支持、附件规则
等）；状态不是 `ready` 的行直接禁用并显示状态。每行还会显示资产的 `supportedAgents`
——项目来源取自项目资产摘要，全局来源取自可用性计划（引擎对每个 agent 都给出了答案）。
列表带搜索框、全选框，底部固定显示已选数量与**上一步**/**下一步**。只有可安装的行
才能勾选。

每条计划写入都带 `create`、`update` 或 `noop` 动作，由目标文件当前字节（managed
region 则比较现有标记块）计算得出。预检顶部是一条摘要栏（来源 → 目标、agent、资产数、
文件数与跨库动作），下面按目标 agent 与目录分组列出每条计划写入及其动作徽标；`noop`
行显示为弱化样式。整个选择都已是最新时显示「无需写入」。账本里已有目标的资产显示
**更新**，而不是**安装**。MCP server 对象保留自己的 `create`/`update`/`noop` 动作。

**安装**按目标物化资产：

- 目录型 skill/agent 逐文件复制到对应 agent 的 skills / agents 目录，包含全部附件；
- 单文件 / whole-file 目标（Cursor `.mdc` / `.cursorrules`、Copilot instructions、
  agent `<id>.md`）会翻译：先拆出来源 `SKILL.md` 的 frontmatter，保留已知字段
  （`description`、`applies_to`、`tags`、`tools` 与 native overlay），再由 adapter
  写出它自己的单段 frontmatter；
- **单文件 agent 不会得到部分 skill**。skill 带附件时整个 agent 被跳过并给出明确
  原因——不写入口、不写 ledger target，也不显示为已安装；
- managed region（`.cursorrules`、旧格式规则文件）按「已安装到同一
  `(agent, scope, project, file)` 的资产 + 本次选择」求并集。A+B 之后安装 C 会重写
  A+B+C；每个贡献者的 ledger 摘要都跟随合并后的 region。

过滤顺序是 `meta.supportedAgents`（空 = 全部）→ agent 支持的 kind/scope 与只读标记
→ 附件规则 → MCP 传输能力。跳过原因会说明该 agent 不支持此资产，并提示可以编辑
`supportedAgents`。

写入了什么记录在 `global.local.json` 的 `installMap`：资产、版本、内容摘要、来源
（`global` 或项目 ID），以及每个 `(agent, scope, projectId, path, form)` 目标。账本
键是 `(assetType, assetId, sourceScope, sourceProjectId)`，因此同一 ID 的不同来源各自
独立记账，之后再装其中一个来源不会改写另一个来源的 target。安装只新增或更新本次写入
的目标；本次没有触及的旧目标保留在账本里（移除目标需要显式卸载）。`state/` 下的
manifest 是删除授权的唯一来源；`installMap` 是资产级账本。只接受 version 4；其它版本
会明确报错，不会被当成空账本。状态响应会重新核对每个目标与磁盘，面板显示 `正常` /
`已修改` / `缺失`，以及目标 agent 已不在选择集中时的 `目标已移除` 标记。该核对只读，
不删除、不重写任何内容。安装成功后还会把所选 agent 并入 `install_targets`
（去重求并集），供拉取跟随。

**MCP** 走同一套计划、信任门、账本与结果。对每个选中的 server，引擎先过滤
`meta.supportedAgents`，再检查 agent 的传输能力（stdio/HTTP），然后只把受管键合并
进 agent 的 JSON 或 TOML 配置。未知键（`enabled`、`timeout`、`headers`、`auth`、
其他 server）全部保留；写前创建 `.bak`，写入是原子的。target 记录为
`form: "mcp-object"`、配置文件为 `path`、server 名为 `entry`。本轮 `env` 与 secret
值原样写入；计划与 UI 都会提示这些值未经处理，信任门仍展示传输信息
（command/args 或 URL，绝不展示 env 值）。

仓库有远端时，首次安装到新 commit 会要求确认。信任记录绑定远端、commit 与本次计划
写入的摘要（含 MCP 对象）；三者任一变化都会再次询问。

### 项目库

每个项目使用项目自己的库。保存项目时会在写入注册表记录之前，先在
`<数据目录>/agent-sync/repo-<projectId>` 创建主仓库的一个 git worktree；项目库
创建失败的项目不会出现在注册表。工作树先以 detached 方式停在主库 HEAD，随后切到
以项目 ID 命名的孤儿分支，清空复制来的文件，只提交
`.agent-sync-store.json` 与 `.gitattributes`，消息为
`chore: initialize project store <projectId>`。因此项目分支只携带 fork 进来的资产，
不包含主库历史。

- 项目 ID 必须匹配 `[a-z0-9][a-z0-9-]{1,63}` 且不是保留的分支名；保存项目时与创建
  项目库前都会校验。
- 分支已被其它 worktree 占用、分支存在但没有 worktree、或 `repo-<projectId>` 不是
  合法的 schema 2 库，都会明确报错；应用不会猜测或自动修复。
- 已存在的合法项目库直接复用，不删除、不重建。
- 接管来的项目一开始是未绑定状态：注册表记录的 `root` 为空。项目库（资产、提交与
  状态）仍可浏览，但在**绑定项目文件夹**写入根目录之前，它不能作为安装目标，也不能
  作为项目扫描来源。绑定只写入 `root`，不会创建、重建或移动项目库。手动添加的项目
  仍会在保存时创建自己的项目库。

**Fork** 按来源库元数据的 `files[]` 把所选资产的可发布文件逐字节复制进目标项目库，
只产生**一个**提交：`fork[<来源>](<type>/<id>): v<版本>`。`<来源>` 在从主库 fork 时
为 `main`，在项目 A → 项目 B 时为来源项目 ID。fork 后的元数据写入
`baseGlobalVersion = 源版本`；`name`、`description`、`remark`、`supportedAgents`、
`exclude` 与 `include` 原样带过来。

重新 fork 遵循这些规则：

- 目标内容已与源相同 → `noop`，不产生提交；
- 目标仍停在它的 `baseGlobalVersion`（项目没有自行发布过）→ 用源版本覆盖，
  `baseGlobalVersion` 跟随更新；
- 目标已经前进（版本不等于基础版本）→ 拒绝，绝不覆盖项目自己的发布；
- 目标存在本机改动 → 拒绝。

源资产未就绪或从未发布时 fork 被拒绝；被跳过的 fork 是安装错误。

fork 提交只留在本地（`pushed: false`）。上传项目分支由项目卡片上的**推送**显式完成；
fork 本身不访问远端。

**Merge** 是一次发布，而不是简单复制：项目与主库最终停在同一个版本。只有主库版本
仍等于源的 `baseGlobalVersion` 时才允许覆盖；主库已经前进或存在本机改动时拒绝。主库
缺失该资产时按来源当前版本创建、不 +1；内容相同是 `noop`，不提交也不涨版本。其余
情况一次 merge 产生三个提交：

1. 项目把资产版本 patch +1（内容不变），提交
   `meta(<type>/<id>): v<旧> -> v<新>`；
2. 主库用这个版本和文件产生一个 merge 提交
   `merge[<项目ID>](<type>/<id>): v<新>`，并清空 `baseGlobalVersion`；
3. 项目把合并后的版本记为新的 `baseGlobalVersion`，提交
   `meta(<type>/<id>): base v<新>`。

先写元数据再复制内容；主库更新失败时会恢复它动过的路径，重试不会从半截资产开始。
merge 提交同样只留在本地，和 fork 一样只有显式**推送**才上传。项目 → 全局安装在
物化全局目标之前会先执行 merge。由于项目把合并后的版本记为基础版本，项目下次发布后
仍可继续 merge，而不会触发「主库已前进」的拒绝。安装结果会报告 merge 动作、来源版本
以及两侧最终携带的版本。

项目作用域的物化按项目隔离：manifest 与暂存快照位于
`<数据目录>/agent-sync/state/projects/<projectId>/`（`<agent>.toml`、`staging/...`），
两个安装同一资产的项目不会共用一个 manifest。全局账本仍以 `projectId` 记录每个项目
目标；卸载时会读取项目 manifest 来证明文件是应用写的。

**项目资产**标签一次展示一个项目。状态卡包含 worktree 路径、分支、HEAD、工作树
是否干净、还有多少提交未推送，以及推送项目分支的**推送**按钮；没有远端时按钮
置灰，悬停提示说明分支只保留在本地。下方是与全局资产标签相同的工作台，数据源是项目库：搜索与
类型筛选、检查器里的发布（以项目库为根的常规两段提交，暂存目录为
`<state>/projects/<projectId>/`）、安装与 `supportedAgents` 编辑、最近提交，以及
可点击并预览内容与差异的文件列表。把项目资产安装到项目时会应用上述重新 fork 规则。
此工作台暂不提供项目资产卸载；**已安装**标签仍可移除项目目标。删除项目 worktree
或分支暂不提供（TODO）；项目标签的移除只删除注册表记录。

删除项目 worktree / 分支、主库拉取后自动 re-fork 都延后。把项目分支提升回主库可按
单个资产通过项目 → 全局安装（上述 merge）完成，不提供整分支提升。

### 卸载

**已安装**标签按全局目标与项目分组列出安装账本里的全部资产（项目组显示登记的根目录），
每行展示 agent、作用域、路径与核对后的 `正常`/`已修改`/`缺失`。勾选资产后打开与安装
流程相同的安全删除对话框。资产工作台的卸载对话框会传入自己的来源，因此只移除该来源
的 target，entry 没有剩余 target 时移除；**已安装**标签不传来源，会移除该资产的全部
目标（全局和项目），标签里会明确提示。同一资产 ID 从两个来源安装会有两条独立账本
条目。卸载对话框按 `(agent, scope, projectId, path)` 对目标列表去重，多个 entry
共用的目标只显示一行。资产「是否已安装」按资产判定：账本里存在任意 target 时，工作台
就显示**更新**而不是**安装**，即使该 target 来自另一个来源或项目。

卸载只删除所选资产记录在案的文件，且要求 manifest 条目与已安装文件的摘要都仍然
匹配。本机改动过的文件不会被静默删除：`normal` 模式下整个资产原样保留并返回
`blocked`，用户可以随后选择**保留**（保留文件、移除账本）或**强制**（仍然删除）。
从共享 managed region 中移除一个资产时，会用剩余已安装资产重新渲染该 region，其他
资产的内容不会丢失。MCP target 只移除自己的 server 对象：manifest 必须记录过它，
且脱敏摘要仍然匹配，手改过的 server 会进入 `blocked`，可选择保留或强制。配置文件
的其余内容不受影响。

### 拉取与定时

**拉取**会抓取远端的全部分支。主库按原有逻辑 fast-forward，并跟随已安装资产。
随后每个已登记的项目库（无论是否已绑定）都会在 worktree 干净且分支跟踪远端时
fast-forward 到 `origin/<projectId>`；worktree 有未提交改动或分支已经分叉时跳过
并记录原因，应用绝不 reset、rebase 或 force。拉取绝不推送，项目分支仍然只有显式
**推送**才会上传。结果对话框按分支列出「已更新 / 已是最新 / 已跳过」。没有远端时
拉取是 no-op，主库推送/拉取按钮与项目推送按钮置灰并带提示；定时任务走同一路径，
同样什么都不做。

拉取还会逐文件扫描已安装资产的全部变更，并且只在信任记录仍然匹配时
物化。远端带来新的 remote/commit 组合时返回 `needs_confirm`，只更新仓库；用户通过
「安装」标签确认后，带着新的信任记录写入变更。拉取按资产已记录的来源回写账本，
不会把项目来源的资产重复记成全局来源。

已安装的 MCP server 与文件资产一样跟随：仍然匹配信任记录的变更会重新合并，传输
变化则要求确认。远端**删除**只产生 `deleted` 变更记录，不会删除本地文件或 server
对象；target 移除与 stale 文件清理也刻意推迟（TODO）。只有显式卸载会删除任何东西。

定时设置保存在 `global.local.json`。应用运行期间每分钟检查一次配置的间隔是否到期；
到期后拉取并只物化被信任记录覆盖的变更。未确认的变更只更新仓库，不写入任何 agent
目录。

## 数据位置

所有内容都在配置的数据目录下：

```text
<数据目录>/agent-sync/
  repo/                 主库（git 克隆或本地仓库）
  repo-<projectId>/     每个项目一个 worktree，位于分支 <projectId>
  state/                按 agent 的 manifest 与发布暂存快照
  state/projects/<projectId>/  单个项目的 manifest 与暂存
  scan/index.json       全局扫描索引
  scan/<projectId>/index.json  单个项目的扫描索引
  projects/<id>.local.json  注册表中每个项目的记录
  reports/last-check.json
  global.local.json     本机账本：已安装选择集、目标、installMap、sourceMap、
                        projects、信任、定时、lastSync（schema 3）
```

`state/` 是来源/删除授权记录，不是安装账本。每个 agent 一个文件，按目标和资产类型分组：

```toml
version = 4

[global.skills]                # 全局目标
"skills/shadcn/SKILL.md" = "whole:…"

[global.mcp]
agentmemory = "whole:…"

[projects.demo.skills]         # 项目 "demo"
"skills/shadcn/SKILL.md" = "whole:…"
```

项目安装把自己的 manifest 写在 `state/projects/<projectId>/<agent>.toml`；全局
manifest 永不记录项目目标，两个项目也永不共用一个文件。

`whole:` 是应用写过的整文件摘要，`region:` 是共享文件里
`<!-- shaic:begin -->` 与 `<!-- shaic:end -->` 之间受管块的摘要。MCP 条目按 server
名记录，摘要排除 `env`。卸载时用这些摘要证明文件确实是应用写的、且没有被手改。
只读取这个结构；旧文件会直接报错，可以删掉。资产、版本、目标路径与项目 ID 在
`global.local.json.installMap` 里，不在这里。

`sourceMap` 记录每个资产的发现来源：每条来源含 `agent`、`scope`、`root`、
`relativePath` 与 `priority`，完整路径是 `root + relativePath`。这些路径只存在
本机，绝不写进仓库。扫描会刷新它，因此不用重新发现就能回答「这个资产来自哪个
agent、哪个文件夹」。

`global.local.json` 是本机文件，永不提交。它原子写入，只接受 schema 3；只有文件
缺失时才使用默认值，存在但无法解析（包括旧形态、schema 1 或 schema 2）会明确报错并
保留原文件，不会被静默默认化或迁移。其中的 `projects` 是项目标签维护的注册表；每条记录带项目
`branch`，项目库创建后还带 `worktreePath`。每个登记项目还会在
`<数据目录>/agent-sync/projects/<id>.local.json` 有一个记录，保存不可变 ID 与根目录；
在真正安装到该项目之前，不会往项目目录里写任何东西。移除项目只删除该记录，不动项目
里的文件、worktree 与分支（TODO）。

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

- **项目级逻辑只做了一部分**：注册表、项目库（worktree 与孤儿分支）、fork、项目
  安装、项目扫描/决策/入库、项目发布、项目资产工作台与按项目 manifest 均可用；
  删除项目 worktree 或分支暂未提供（TODO），项目工作台不提供卸载（请用「已安装」
  标签），主库拉取不会自动 re-fork；项目分支只能按单个资产通过项目 → 全局安装提升，
  不提供整分支提升。
- **删除推迟**：远端删除、target 移除与 stale 文件只会被记录/展示，安装或拉取不会
  删除它们；只有显式卸载会删除文件或 MCP 对象。
- **MCP 凭据原样写入**：本轮 `env` / secret 值不进入 vault、不做脱敏或 agent 原生
  引用转换（**TODO：MCP 凭据策略**）。检查器会警告 MCP 定义可能含账户密码或 token，
  扫描不保证能发现，发布前需由用户自行确认。
- **单文件 agent 与附件**：带附件的 skill 对单文件 agent 直接跳过，不做 bundle 或
  部分安装。
- **MCP 配置形态依赖版本**：只为已知格式的 agent 启用 HTTP（Claude Code、Cursor、
  Copilot、Codex、OpenCode）；Windsurf 的 HTTP 明确跳过，而不是猜测。
- **`kept_by_user` 尚未从扫描中排除**：卸载时保留的文件可能被后续扫描重新导入。
- **删除资产** 没有 UI 入口；引擎支持墓碑流程，但没有命令调用它。
- **二进制与超大文件** 无法做密钥扫描；拉取写入前会要求确认。

## 来源

该 crate 派生自 [shaic](https://github.com/dariocurr/shaic) v0.3.0 的 `core/`
crate（MIT）。v2 资产层是应用主路径，只接受当前落盘格式；v1 store 与 materializer
只保留在旧 CLI API 后面，应用状态从不经过它们读取。MIT 声明与上游许可证文本保留在
`licenses/shaic-LICENSE.txt`，`agent-sync-core/UPSTREAM.md` 记录移植内容。

## 测试

```bash
cd src-tauri
cargo check -p agent-sync-core
cargo test -p agent-sync-core
```

测试使用临时仓库与本地 bare 远端，不接触真实 agent 目录，也不访问网络。
