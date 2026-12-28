# 浏览器

**浏览器**页面在多标签中浏览任意 `http` / `https` 网址，并启动本地 `.exe` /
`.lnk` 快捷方式。它是主窗口内的一个页面，唯一会打开的窗口是保存密码小弹窗；全新布局
把它放在侧栏的**工作台**分组。页面有两个视图：**网页**与**应用**。

每个导航过的标签都是一个直接用 wry 创建、而非经 Tauri 创建的原生子 webview，所有
标签共用一个 WebView2 配置目录，因此登录态能跨重启保留。Tauri 会向它创建的每个
webview 注入 IPC 全局变量（`__TAURI_INTERNALS__`、`isTauri`），所以浏览器标签完全
跳过这层引导——见[为什么标签 webview 绕过 Tauri](#为什么标签-webview-绕过-tauri)。
模块位于 [`src-tauri/src/browser`](../../src-tauri/src/browser)，是根 crate 的模块
而不是独立 workspace crate：每个操作都需要 `AppHandle`。本项目无上游来源；插件页的
webview 子系统只用于参考行为，没有复制代码。

页面还能保存网站密码。它们存放在凭据保险库，而不是浏览器目录：工具条的钥匙按钮
列出当前站点的账号并按需填充，保险库窗口负责导入浏览器导出的 CSV。见
[网站密码](#网站密码)。

## 路由与文件

| 路由 | 渲染内容 |
| --- | --- |
| `/browser` | 页面：网页视图（标签、地址栏、页面容器）与本地应用视图 |
| `/browser-credentials` | 独立的保存密码弹窗窗口（`browser-credentials`） |

| 路径 | 职责 |
| --- | --- |
| `src/pages/browser/index.tsx` | 页面壳：视图切换、清除浏览数据对话框、书签通道与 `pagehide` 清理 |
| `src/pages/browser/web-view.tsx` | 标签栏、地址工具条、页面容器与 bounds 同步 |
| `src/pages/browser/apps-view.tsx` | 本地应用网格：搜索、添加、编辑、删除与启动 |
| `src/components/browser/browser-toolbar.tsx` | 后退 / 前进 / 重载 / 开发者工具 / 地址栏 / 外部打开 / 已保存密码 |
| `src/components/browser/blank-page.tsx` | 空白标签的书签网格 |
| `src/components/browser/bookmark-dialog.tsx` | 新建与编辑单条书签 |
| `src/components/browser/app-dialog.tsx` | 新建与编辑单个本地应用 |
| `src/components/browser/credentials-panel.tsx` | 在弹窗窗口中渲染的已保存账号面板主体 |
| `src/components/browser/credential-dialog.tsx` | 新建与编辑单个网站账号 |
| `src/pages/browser/credentials-window.tsx` | 保存密码弹窗页面：面板、账号对话框、解锁框与自适应尺寸 |
| `src/lib/browser-credentials-window.ts` | 弹窗窗口的打开、定位、关闭与 query 解析 |
| `src/hooks/use-browser-tabs.ts` | 标签状态机：新增、切换、打开、关闭、首次导航创建 webview |
| `src/hooks/use-browser-links.ts` | 书签存储、`browser:links-changed` 订阅与增删改 |
| `src/hooks/use-browser-apps.ts` | 本地应用存储、`browser:apps-changed` 订阅与增删改 |
| `src/hooks/use-browser-credentials.ts` | origin 匹配、账号列表状态机与保存 / 删除 / 填充 |
| `src/lib/browser-open.ts` | 侧栏书签向浏览器页请求 URL 的模块级通道 |
| `src/commands/services/browser/` | 二十四条 `browser_*` 命令与 DTO 的类型化封装 |
| `src/i18n/locales/<code>/browser.json` | 所有内置语言的 `browser.*` 命名空间，逐键一致 |
| `src/lib/sidebar-config.ts` | `link` 叶子类型及从 `links.json` 解析正文 |
| `src/components/app-sidebar.tsx` | 渲染 `link` 叶子；点击走 `browser-open` |
| `src/windows/sidebar-manager/index.tsx` | 管理器里的 `link` 叶子：标题、默认值、图标与拖动 |
| `src-tauri/src/browser/mod.rs` | 导出、标签状态表与隔离说明 |
| `src-tauri/src/browser/nav.rs` | 导航闸门 |
| `src-tauri/src/browser/webview.rs` | wry 标签 webview：打开 / 导航 / bounds / 可见性 / 历史 / eval / 关闭 / 清除数据 |
| `src-tauri/src/browser/links.rs` | `links.json` 读取与原子写 |
| `src-tauri/src/browser/apps.rs` | `apps.json` 读取、写入与启动 |
| `src-tauri/src/browser/credentials.rs` | origin 与 field 键、CSV 解析、列出 / 保存 / 删除 / 填充 / 导入 |
| `src-tauri/src/commands/browser.rs` | 二十四条命令的薄层 |
| `src-tauri/backup-core/src/catalog/items.rs` | `core.browser` 备份条目 |

`/browser` 是主窗口内的页面：没有 `standalonePaths` 条目，也没有窗口记录，侧栏
分组用已有的 `workspace`。保存密码弹窗是本功能打开的唯一独立路由
（`/browser-credentials`）；它的 `browser-credentials` 窗口由前端按需创建，写在
`capabilities/default.json` 而不写在 `tauri.conf.json`，并且被排除在窗口状态插件
之外，因此每次打开都从工具条按钮的矩形重新定位。

## 页面结构

```
/browser
├── 页头        标题、副标题、网页 / 应用切换与清除浏览数据
├── 网页视图
│   ├── 标签栏    每个页面一个标签，外加「新标签页」
│   ├── 工具条    后退、前进、重载、地址栏、外部打开、已保存密码
│   └── 页面槽    活动子 webview 被移动到的矩形
│       └── BlankPage  标签尚无 webview 时显示的书签网格
├── 应用视图
│   ├── 工具栏    搜索与「添加应用」
│   └── 网格      每个应用一张卡片：图标、名称、路径、启动、编辑、删除
├── BookmarkDialog
└── AppDialog

/browser-credentials（独立窗口，贴靠工具条钥匙按钮下方）
├── CredentialsPanelBody  当前 origin 已保存的账号
├── CredentialDialog      新建 / 编辑单个账号
├── 删除确认              在 CredentialsPanelBody 内
└── VaultUnlockDialog     共用保险库解锁框
```

## 网页视图

- **标签** —— `Ctrl+T` 新建空白标签，`Ctrl+W` 关闭活动标签，`Ctrl+L` 聚焦地址栏。
  快捷键挂在页面自己的 `div` 上，不注册为全局快捷键。关闭活动标签时优先选左侧
  标签，否则选右侧；关掉最后一个标签后留下一个新的空白标签。
- **每个导航过的标签一个 webview** —— 每个标签都是按 tab id 索引的 wry 子
  webview，而不是 Tauri webview（见[为什么标签 webview 绕过
  Tauri](#为什么标签-webview-绕过-tauri)）。空白标签没有 URL，也有意没有
  webview：只有首次真实导航时才创建原生视图。从未导航过的标签因此不占渲染进程。
- **切换标签** —— 只显示活动标签的 webview；其余用 `set_visible(false)` 隐藏，从不
  销毁。切回来不会重新加载任何东西。
- **切换到「应用」视图** —— 网页视图保持挂载，标签不会丢失；应用视图显示期间原生
  页面隐藏，切回网页时恢复显示，不重新加载。
- **离开页面** —— 应用内导航是路由切换，不会触发文档卸载（`pagehide`）。页面卸载
  清理会关闭本文档拥有的全部标签；开启页面缓存时页面保持挂载，则由活动标签可见性
  规则隐藏原生页面。关闭标签、离开未缓存的页面以及整页卸载是唯一销毁 webview 的
  路径。
- **覆盖层** —— 原生子页面始终画在 DOM 之上，因此页面级对话框打开时（书签对话框、
  清除数据确认框）会用 `set_visible(false)` 让页面隐藏。保存密码面板是独立窗口，
  打开它或填充账号不再隐藏原生页面。
- **地址栏** —— 回车导航活动标签。标签仍是空白时调用 `browser_open`（首次加载），
  之后调用 `browser_navigate`。缺少 scheme 时补成 `https://`。页面地址每 400 ms 用
  `browser_current_url` 轮询一次；轮询结果不会覆盖用户正在输入的草稿。
- **尺寸** —— 布局移动时（窗口缩放、侧栏折叠、祖先滚动）重新测量页面槽的矩形并
  推给活动 webview，原生视图因此不会脱离占位区。

### 为什么标签 webview 绕过 Tauri

Tauri 会向它创建的每个 webview 都定义 `window.__TAURI_INTERNALS__` 与
`window.isTauri`，子 webview 也不例外，而且定义为不可配置，初始化脚本无法删除。
本身就是 Tauri 应用的网站看到这些全局变量后，会把自己当成桌面版并调用本应用没有
的命令；ACL 拒绝这些调用，站点于是无法启动（`https://dbx.anfioo.com` 就是例子）。
浏览器标签完全用不到 Tauri 的 IPC，所以它的 webview 直接用 `wry` 建在主窗口上，
而不是经 Tauri 创建：页面因此既没有 Tauri 全局变量，也没有任何 IPC 面。

代价是模块自己持有 wry 视图：每个操作都要经 `AppHandle::run_on_main_thread` 编组到
主线程，视图存放在主线程线程本地存储里，并在所属窗口（`main` 或
`server-manager`）销毁或应用退出时释放。`devtools` 特性、窗口主题与导航处理都按
Tauri 原本的方式接好。同一模块也支撑服务器管理器的隧道浏览器标签：`browser_open`
指定父窗口，标签清理与窗口销毁清理按窗口隔离，两套标签互不干扰（见
[SERVERS.zh-CN.md](./SERVERS.zh-CN.md)）。

## 导航闸门

`nav::is_allowed` 在两处运行——标签的 webview 首次创建时，以及之后的每次导航——因此
手输地址和页面自身的跳转都经过同一道检查。

- 只放行 `http` 与 `https`。`tauri:`、`asset:`、`ipc:`、`file:`、`javascript:` 与
  `about:` 一律拒绝。
- 拒绝本应用自己的 origin：`tauri.localhost` 及其所有子域。页面一旦到达该 origin
  就会变成 Local，从而继承主窗口的命令访问权。
- `localhost` 与 `127.0.0.1` 是普通允许的主机，因为本地开发服务器就在那里。
- 裸主机名会规范化为 `https://`。空地址或无法解析的地址按「无法解析」拒绝。像
  `ht!tp://x` 这样的畸形 scheme 会被拒绝而不是补全，避免拼写错误凭空造出一个主机。

被拒绝的地址以 toast 告知用户，当前页面保持不变。

## 会话与数据

- 浏览器的 WebView2 配置目录是 `<data dir>/browser-webview/default/`。它**独立于**
  主窗口与插件页的配置目录，因此在浏览器页登录某站点不会与二者共享 cookie。
- 该目录里是**明文** cookie、`localStorage` 与 IndexedDB。它在可配置的数据目录下，
  因此会随数据目录迁移整体移动。
- 由于它既大（几十到几百 MB）又敏感，**不进**备份。见[备份](#备份)。

## 清除浏览数据

页头的**清除浏览数据**会先请求确认，再调用 `browser_clear_data`。清除是异步的：
`clear_all_browsing_data()` 在请求发出后就返回，而不是等数据消失。

- 界面只说**「已请求清除，请重启应用以完成。」**，从不声称数据已删除。
- 只要还有存活的浏览器 webview，配置目录就留给 WebView2，报告保持 `pending`。只有
  没有任何浏览器 webview 继续占用它时才删除目录。
- 没有可清除的对象时（页面还没有导航过的标签），界面如实提示，而不是报错。
- 书签与本地应用文件是用户数据，清除操作从不触碰它们。

## 书签

- 书签存放在 `<data dir>/browser/links.json`：
  `{ "version": 1, "links": [ { "id", "url", "label", "createdAt" } ] }`。
  列表上限 500 条，按 `createdAt` 顺序返回。
- 侧栏书签是 `sidebar.json` 里的 `kind: "link"` 叶子。叶子只存书签 id（外加可选的
  显示名、图标与图标颜色）；URL 与正文在侧栏解析叶子时从 `links.json` 取得。因此
  布局结构为版本 2，所有文本按语言存放（见 [I18N.zh-CN.md](../I18N.zh-CN.md)）；
  书签叶子本身不需要迁移。
- 悬空叶子——书签已从 `links.json` 删除——会被侧栏静默跳过。叶子本身保留、不改写，
  所以把同一条书签加回来它就会重新出现。
- 点击侧栏书签时，通过模块级 `browser-open` 通道把 URL 交给浏览器页，再导航到
  `/browser`。若已有标签停在该 URL 上则复用，否则开新标签。URL 从不经过查询串，
  页面因此只有单一实例，并保有自己的标签。
- 在页面里新增或编辑书签后，侧栏叶子立即出现：写入成功会 emit
  `browser:links-changed`，由侧栏消费。
- 写入是原子的：先写并同步 `.tmp` 文件，再改名覆盖目标。无法读取的文件会先另存为
  `links.json.bak-<unix 秒>`，存储再回落到空列表；更新版本写入的文件
  （`version > 1`）会被拒绝并原样保留。

## 本地应用

- 本地应用存放在 `<data dir>/browser/apps.json`：
  `{ "version": 1, "apps": [ { "id", "label", "path", "args", "workdir", "icon" } ] }`。
  列表上限 500 条，按 `label` 不区分大小写排序。
- 只接受 `.exe` 与 `.lnk` 路径。文件选择器限定这两种扩展名，后端再校验一次。
- `.exe` 用 `std::process::Command` 启动——从不经过 shell——`args` 切成单参数数组，
  设置了 `workdir` 时作为工作目录。`.lnk` 交给系统的 `ShellExecuteW`，因为只有 shell
  知道快捷方式指向哪里。
- 每次读取列表时用 `Path::exists()` 计算 `available`。路径已失效的条目保留在列表里
  并标灰，仍可编辑或删除。启动它会以 `app-missing` 错误码被拒绝，不会尝试创建进程。
- 原子写、`.bak-<unix 秒>` 恢复与 `version > 1` 拒绝规则与书签相同。

## 网站密码

网站账号是保险库条目，不是浏览器文件。密码由
[`vault-core`](../../src-tauri/vault-core) 加密，与服务器或邮件密码完全相同，因此
保险库的锁定、空闲超时、「在此设备记住」与备份规则原样适用。浏览器模块只通过保险库
引擎读写。

### 面板

工具条的钥匙按钮会打开**当前标签 origin** 的面板，它位于独立的无边框置顶小窗
（`browser-credentials`）中。标签尚未加载页面时按钮禁用。弹窗右边缘对齐钥匙按钮、
顶部位于按钮下方，高度自适应内容；在按 Escape、失去焦点（弹窗内对话框打开时除外）、
填充成功后，以及切换标签或 origin、切到应用视图、离开浏览器页时关闭，因此一个站点
的账号不会留在另一个站点上。

弹窗的 query 只携带标签 id、origin 与 insecure 标记，不传任何用户名或密码。

| 状态 | 面板显示 |
| --- | --- |
| 保险库未初始化 | 「保险库尚未初始化。」以及打开保险库窗口的按钮 |
| 保险库已锁定 | 「解锁保险库后即可使用已保存的密码。」与「解锁」按钮（共用解锁框） |
| 加载中 | 旋转图标 |
| 没有账号 | 空态与「保存账号」 |
| 有账号 | 每账号一行：用户名（或占位文案）、名称、更新时间、填充、编辑、删除 |

- **保存账号**在弹窗内打开账号对话框，打开期间弹窗会临时加宽加高。origin 不在那里
  编辑：它由标签固定，换站点要删除后重新添加。
- **编辑**时密码框留空，并提示「留空表示保留当前密码」；新建时留空会被拒绝。
- **删除**先要求二次确认，确认框也在同一弹窗内。
- **在保险库中管理**打开保险库窗口（同样的条目列在 `浏览器` 分组下），并关闭弹窗。
- 使用明文 `http` 的页面会多一行提示：在此填充会以明文发送密码。保存与填充仍可用。
- 弹窗是独立窗口，因此浏览器页的原生子 webview 保持在后面可见，面板与账号对话框
  不再需要 `browser_set_visible(false)` 隐藏页面。填充成功后弹窗关闭并在主窗口提示
  「已请求填充。」；失败则在弹窗内提示。

### 数据模型

| 字段 | 值 |
| --- | --- |
| `module` | `browser` |
| `ownerId` | 规范化 origin，例如 `https://example.com` 或 `http://localhost:3000` |
| `field` | 用户名为空时 `password`，否则 `password:<username>` |
| `kind` | `password` |
| `label` | 用户填写的名称；为空时回退到 host |
| `username` | 账号名；纯密码站点为 `null` |
| `value` | 密码，落盘时加密 |

- origin 是 **scheme + host + port**：host 小写，默认端口（80/443）省略，非默认端口
  与 IPv6 方括号保留，且只接受 `http` / `https`。`https://Example.com:443/x` 变成
  `https://example.com`。
- 列表、保存、填充与导入去重都做字符串全等匹配。没有子域通配，因此
  `accounts.example.com` 永远不会匹配 `evil.example.com`。
- 一个 origin 可以有多个账号，每个账号有自己的条目 id，
  `browser:<origin>:<field>`（例如 `browser:https://example.com:password:alice`）。
  id 只做键；origin 本身含冒号，因此不会从 id 反解析。
- 修改用户名会移动账号：先写新条目，再删除旧条目，失败时不会丢账号。在**保险库
  窗口**的通用编辑器里改用户名不会改 `field`（该行保持原 id，直到浏览器面板再次
  保存该账号）。这是展示层差异，见[保险库](./VAULT.zh-CN.md)。

### 填充

只有用户对某个账号按下**填充**时才会发生。

1. 后端找到标签的 webview 并读取当前地址。
2. 地址的 origin 必须与条目的 `ownerId` 全等；否则命令以 `origin-mismatch` 失败，
   不向页面写入任何内容。
3. 从保险库读取密码（锁定时为 `vault-locked`；前端弹出全局解锁框并重试一次）。
4. 用 `webview.eval` 注入一段自执行脚本。用户名与密码是 JSON 字符串字面量，因此
   其中的引号或反斜杠无法跳出脚本；脚本不含任何 Tauri API。

脚本会：

- 填充第一个**可见**、未禁用、非只读的 `input[type=password]`；
- 在它之前的可见 text/email/tel 输入中挑选用户名框，优先 name/id/autocomplete/
  placeholder 里带有 user、email、login、account 或 phone 提示的那个；
- 通过原生 value setter 赋值并派发 `input` 与 `change`，因此 React 受控表单也能
  感知变化；
- 从不调用 `form.submit()`、不点按钮、不按 Enter。

界面只说**「已请求填充。」**——后端确实注入了值，但页面自己的 JavaScript 是否接受
是页面的事。

已知限制：

- 只触碰**顶层文档**；iframe 内的输入不会填充。
- 只填**第一个**可见密码框。有两个密码框的改密页可能填错字段。
- 先问用户名的多步登录第一步只填用户名；页面跳转后再点一次填充填密码。
- 非标准控件、Shadow DOM 输入，以及点击后才渲染表单的页面可能忽略脚本。
- 用户名启发式在少见表单上可能选错文本框。
- 不做页面加载自动填充、不自动提交、不在 Enter 时提交。

### CSV 导入

导入位于**保险库窗口**（页头的**导入 CSV**按钮），因为批量管理属于那里。它接受：

| 浏览器 | 表头 |
| --- | --- |
| Chrome | `name,url,username,password`（允许末尾多一列 `note`） |
| Edge | `name,url,username,password` |
| Firefox | `url,username,password` |

- 文件必须是 UTF-8，允许 UTF-8 BOM。其他编码以 `invalid-input` 拒绝，不做猜测。
- 解析遵循 RFC 4180：引号字段可含逗号与换行，`""` 表示一个引号，记录以 LF 或
  CRLF 分隔。
- 第一行若包含 `url` / `origin` / `website`、`username` / `user` / `login` 与
  `password` / `pass`（不区分大小写），按表头映射；没有这样的表头时按位置读取：
  `0 = url, 1 = username, 2 = password`。
- URL 不是 http(s) 的行计入 `invalidUrl`；密码为空（或超过 4096 字符）计入
  `invalidRow`。
- 上限：单文件 10 MiB、10,000 条记录、单字段 8192 字符。触到上限即停止解析并置
  `truncated`；此前读到的内容保留。
- 去重键是 `(origin, field)`。文件内先出现者胜，其余计入 `duplicateInFile`。保险库
  已有的账号计入 `alreadyPresent`，**绝不覆盖**。
- 报告包含 `total`、`imported`、`alreadyPresent`、`duplicateInFile`、`invalidUrl`、
  `invalidRow` 与 `truncated` 标志。它从不回显某一行或某个密码。
- 所有写入走一次 `vault::set_many`，失败时保险库保持原样。
- CSV 是明文。对话框会说明，并请用户导入后删除源文件。应用不复制、不移动、不删除
  该文件。

保存、删除或导入成功后发出 `browser:credentials-changed`（payload
`{ origins: string[] }`）与 `vault:changed`，浏览器面板与保险库窗口因此无需手动刷新。
面板也监听 `vault:changed`，所以在保险库窗口编辑后返回即可看到最新值。

### 安全边界

- 远程页面能读到写进它自己 DOM 的任何值。这是填充表单的固有边界；通过只允许用户
  显式触发、从不自动填充来限制风险。
- 密码从不进入主页面的 React 代码。`browser_credentials_list` 只返回元数据，
  `browser_credential_fill` 在后端读取秘密并注入标签页的 webview。
- 填充脚本不含 `__TAURI_INTERNALS__` 访问，因此被填充的页面得不到它原本没有的
  能力。浏览器标签本身也没有任何 Tauri 命令访问权（见[安全](#安全)）。
- 读取秘密前会重新核对 origin，并按字符串全等比较；已跳转离开的标签会被拒绝。
- 密码与 CSV 行从不写日志，也不写临时文件。
- 保险库窗口的**查看**与**复制**仍要求它的查看会话；浏览器命令使用模块级 secret
  函数，不要求窗口会话。

### 回退

保险库格式仍是 v1，header、KDF 与 AEAD 未变。变化的是 `module` 值：**旧版本不认识
`browser`，读到使用该值的条目会反序列化失败，因此保存过网站密码后回退会让保险库
打不开。** 没有自动降级。回退前请在保险库窗口删除浏览器条目，或保留旧版本对应的
保险库备份（`.bak`）。

## 备份

`core.browser` 备份条目覆盖整个 `browser/` 目录——`links.json` 与 `apps.json`。它在
轻量、标准与完整三档中都存在。`browser-webview/` 永不进备份：它体积大且保存明文
会话数据。

网站密码**不在**这个条目里。它们是保险库条目，由单独的 `vault.file` 条目以与其他
凭据相同的加密形式携带；其备份与恢复规则不变。

## 安全

- 浏览器标签根本不是 Tauri webview：它们是原生 wry 子 webview，因此 Tauri 的 IPC
  引导从不会注入。其中加载的页面没有 `__TAURI_INTERNALS__`、没有 `isTauri`，也没有
  任何命令面。`browser-view-*` label 族同样不写进 `capabilities/default.json`，
  因为没有 Tauri webview 会使用它。
- 导航闸门与 app origin 拒绝，是阻止远程页面到达 Local origin 的唯一屏障。
- 日志与错误消息从不打印完整 URL 查询串（可能含 token），也不回显应用的 `args`
  原文。被拦截的导航只记 scheme 与 host；启动只记 id 与扩展名。
- 网站密码从不进入主窗口的 JavaScript：面板只收到元数据，凭据弹窗只收到标签 id、
  origin 与 insecure 标记，后端把秘密注入标签页。明文只存在于加密保险库、后端内存、
  `eval` 字符串与页面自己的输入框中——见 [安全边界](#安全边界)。
- 密码、用户名与 CSV 行从不写日志，导入也不复制源文件。

## 疑难排查

**标签打开失败，报 `webview-unavailable`**
webview 由阻塞的命令层编组到主线程创建，因此这个错误通常意味着主窗口不可用、配置
目录无法创建，或 wry 拒绝了子 webview。关闭再重开该标签即可重试。

**`.lnk` 无法启动**
快捷方式可能需要一个这里无法提供的工作目录或参数。把条目改为指向目标 `.exe`。

**清除浏览数据后仍然是登录态**
清除是异步的。重启应用让 WebView2 完成；在此之前只是请求已发出。

**侧栏书签消失了**
它的条目已从 `links.json` 删除。侧栏叶子会保留，若用相同的 id 把书签加回来就会
再次显示。

**面板提示保险库已锁定**
用面板上的按钮解锁。锁定时后端无法读取密码，因此列表显示锁定状态，填充在解锁前
以 `vault-locked` 被拒绝。

**面板提示保险库尚未初始化**
还没有保险库。从面板打开保险库窗口并在那里创建；密码在该窗口设置。

**填充没有反应**
页面可能把登录表单放在 iframe 里、使用非标准控件，或在点击后才渲染。改为打开
保险库窗口复制密码。改密页也可能有多个密码框，而只填第一个可见的。

**CSV 导入提示不是 UTF-8**
从浏览器重新导出；导出文件是 UTF-8。应用不猜测编码，因为猜错会把乱码密码写进
保险库。

**导入报告说文件被截断**
文件超过了某个上限（10 MiB、10,000 条记录、单字段 8192 字符）。拆分导出后分批
导入；上限之前读到的内容已经导入。

## 升级与回退

本版本新增了 `link` 侧栏类型。**旧**版本的 `SidebarItem` 不认识 `kind: "link"`，
解析已保存的布局会失败并回落到默认布局：**回退到本功能之前的版本会重置整份侧边栏**。

回退之前，先在侧栏管理器里把书签叶子从布局中移除，或者备份
`<data dir>/sidebar/sidebar.json`。回退后恢复该文件即可找回布局。

保存过的网站密码还有第二重、也更严重的回退风险：旧版本读不了 `browser` 保险库
模块，保险库会整体打不开。回退前请在保险库窗口删除这些条目。见[回退](#回退)。
