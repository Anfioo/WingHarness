# 浏览器

**浏览器**页面在多标签中浏览任意 `http` / `https` 网址，并启动本地 `.exe` /
`.lnk` 快捷方式。它是主窗口内的一个页面，不单独开窗口；全新布局把它放在侧栏的
**工作台**分组。页面有两个视图：**网页**与**应用**。

每个导航过的标签都是一个原生子 webview，所有标签共用一个 WebView2 配置目录，
因此登录态能跨重启保留。模块位于
[`src-tauri/src/browser`](../../src-tauri/src/browser)，是根 crate 的模块而不是
独立 workspace crate：每个操作都需要 `AppHandle`。本项目无上游来源；插件页的
webview 子系统只用于参考行为，没有复制代码。

## 路由与文件

| 路由 | 渲染内容 |
| --- | --- |
| `/browser` | 页面：网页视图（标签、地址栏、页面容器）与本地应用视图 |

| 路径 | 职责 |
| --- | --- |
| `src/pages/browser/index.tsx` | 页面壳：视图切换、清除浏览数据对话框、书签通道与 `pagehide` 清理 |
| `src/pages/browser/web-view.tsx` | 标签栏、地址工具条、页面容器与 bounds 同步 |
| `src/pages/browser/apps-view.tsx` | 本地应用网格：搜索、添加、编辑、删除与启动 |
| `src/components/browser/browser-toolbar.tsx` | 后退 / 前进 / 重载 / 开发者工具 / 地址栏 / 外部打开 |
| `src/components/browser/blank-page.tsx` | 空白标签的书签网格 |
| `src/components/browser/bookmark-dialog.tsx` | 新建与编辑单条书签 |
| `src/components/browser/app-dialog.tsx` | 新建与编辑单个本地应用 |
| `src/hooks/use-browser-tabs.ts` | 标签状态机：新增、切换、打开、关闭、首次导航创建 webview |
| `src/hooks/use-browser-links.ts` | 书签存储、`browser:links-changed` 订阅与增删改 |
| `src/hooks/use-browser-apps.ts` | 本地应用存储、`browser:apps-changed` 订阅与增删改 |
| `src/lib/browser-open.ts` | 侧栏书签向浏览器页请求 URL 的模块级通道 |
| `src/commands/services/browser/` | 十九条 `browser_*` 命令与 DTO 的类型化封装 |
| `src/i18n/locales/browser/` | `browser.*` 命名空间，中英逐键一致 |
| `src/lib/sidebar-config.ts` | `link` 叶子类型及从 `links.json` 解析正文 |
| `src/components/app-sidebar.tsx` | 渲染 `link` 叶子；点击走 `browser-open` |
| `src/windows/sidebar-manager/index.tsx` | 管理器里的 `link` 叶子：标题、默认值、图标与拖动 |
| `src-tauri/src/browser/mod.rs` | 导出、label 族、标签状态表与隔离说明 |
| `src-tauri/src/browser/nav.rs` | 导航闸门 |
| `src-tauri/src/browser/webview.rs` | 打开 / 导航 / bounds / 可见性 / 历史 / 关闭 / 清除数据 |
| `src-tauri/src/browser/links.rs` | `links.json` 读取与原子写 |
| `src-tauri/src/browser/apps.rs` | `apps.json` 读取、写入与启动 |
| `src-tauri/src/commands/browser.rs` | 十九条命令的薄层 |
| `src-tauri/backup-core/src/catalog/items.rs` | `core.browser` 备份条目 |

没有 `standalonePaths` 条目，也没有窗口记录：一切都在主窗口内发生，侧栏分组用
已有的 `workspace`。

## 页面结构

```
/browser
├── 页头        标题、副标题、网页 / 应用切换与清除浏览数据
├── 网页视图
│   ├── 标签栏    每个页面一个标签，外加「新标签页」
│   ├── 工具条    后退、前进、重载、地址栏、外部打开
│   └── 页面槽    活动子 webview 被移动到的矩形
│       └── BlankPage  标签尚无 webview 时显示的书签网格
├── 应用视图
│   ├── 工具栏    搜索与「添加应用」
│   └── 网格      每个应用一张卡片：图标、名称、路径、启动、编辑、删除
├── BookmarkDialog
└── AppDialog
```

## 网页视图

- **标签** —— `Ctrl+T` 新建空白标签，`Ctrl+W` 关闭活动标签，`Ctrl+L` 聚焦地址栏。
  快捷键挂在页面自己的 `div` 上，不注册为全局快捷键。关闭活动标签时优先选左侧
  标签，否则选右侧；关掉最后一个标签后留下一个新的空白标签。
- **每个导航过的标签一个 webview** —— 标签的 webview label 是
  `browser-view-default-<tabId>`。空白标签没有 URL，也有意没有 webview：只有首次
  真实导航时才创建原生视图。从未导航过的标签因此不占渲染进程。
- **切换标签** —— 只显示活动标签的 webview；其余用 `set_visible(false)` 隐藏，从不
  销毁。切回来不会重新加载任何东西。关闭标签或离开页面是唯一销毁 webview 的路径。
- **地址栏** —— 回车导航活动标签。标签仍是空白时调用 `browser_open`（首次加载），
  之后调用 `browser_navigate`。缺少 scheme 时补成 `https://`。页面地址每 400 ms 用
  `browser_current_url` 轮询一次；轮询结果不会覆盖用户正在输入的草稿。
- **尺寸** —— 布局移动时（窗口缩放、侧栏折叠、祖先滚动）重新测量页面槽的矩形并
  推给活动 webview，原生视图因此不会脱离占位区。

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
  `sidebar.json` 保持 `VERSION = 1`，不需要迁移。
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

## 备份

`core.browser` 备份条目覆盖整个 `browser/` 目录——`links.json` 与 `apps.json`。它在
轻量、标准与完整三档中都存在。`browser-webview/` 永不进备份：它体积大且保存明文
会话数据。

## 安全

- `browser-view-*` label **永不**写进 `capabilities/default.json`，与 `plugin-view-*`
  同级。浏览器标签没有自己的窗口记录，因此其中加载的页面拿不到本应用的任何命令。
- 导航闸门与 app origin 拒绝，是阻止远程页面到达 Local origin 的唯一屏障。
- 日志与错误消息从不打印完整 URL 查询串（可能含 token），也不回显应用的 `args`
  原文。被拦截的导航只记 scheme 与 host；启动只记 id 与扩展名。

## 疑难排查

**标签打开失败，报 `webview-unavailable`**
`add_child` 必须在主线程执行。命令层把它派发到阻塞线程池，因此这个错误通常意味着
主窗口不可用，或 wry 拒绝了子 webview。关闭再重开该标签即可重试。

**`.lnk` 无法启动**
快捷方式可能需要一个这里无法提供的工作目录或参数。把条目改为指向目标 `.exe`。

**清除浏览数据后仍然是登录态**
清除是异步的。重启应用让 WebView2 完成；在此之前只是请求已发出。

**侧栏书签消失了**
它的条目已从 `links.json` 删除。侧栏叶子会保留，若用相同的 id 把书签加回来就会
再次显示。

## 升级与回退

本版本新增了 `link` 侧栏类型。**旧**版本的 `SidebarItem` 不认识 `kind: "link"`，
解析已保存的布局会失败并回落到默认布局：**回退到本功能之前的版本会重置整份侧边栏**。

回退之前，先在侧栏管理器里把书签叶子从布局中移除，或者备份
`<data dir>/sidebar.json`。回退后恢复该文件即可找回布局。
