# 浏览器下载捕获

**WingHarness — download capture** 是下载页面的配套浏览器扩展。它通过
`127.0.0.1` 把 HTTP/HTTPS 链接、浏览器选择的文件名和请求上下文交给
WingHarness。源码位于 `extension/`，使用纯 JavaScript，无运行时依赖，也不随
桌面安装包分发。

## 捕获路径与行为

扩展只在浏览器解析完下载请求后才把任务交给 WingHarness：

1. **自动捕获。** 浏览器先发起下载并跟随重定向。扩展会等待
   `DownloadItem.finalUrl` 确定且收到首批文件数据后，再暂停浏览器中的副本。随后
   把浏览器最初发起下载的 URL 交给 WingHarness，由应用自行跟随重定向，避免重放
   浏览器临时获得的 CDN 签名地址。
2. **右键菜单捕获。** 选择 **Download with WingHarness** 后，扩展先让浏览器
   发起请求并解析重定向，再把解析后的下载交给 WingHarness。如果捕获失败，
   浏览器会继续原下载。
3. **响应拦截，仅 Firefox。** Firefox MV3 版本可在服务器驱动附件弹出保存
   对话框之前取消，并转发最终响应 URL。

每条路径都可携带目标 URL 的 Cookie、Referer 与 User-Agent。自动捕获默认关闭；
如需普通链接点击也交给 WingHarness，请在扩展弹窗或选项页中开启。Chromium 可能会先弹出
保存对话框，再把解析后的下载交给扩展；关闭 **Ask where to save each file before
downloading** 可避免该对话框。`blob:`、`data:`、流媒体和非 HTTP URL 仍交给浏览器，
因为 WingHarness 无法把它们作为普通 HTTP 资源重新获取。

WingHarness 必须已经运行。扩展没有用于拉起应用的自定义 URL scheme 或
deep link。应用不可达时，提示框可以等待你手动启动；拒绝等待则由浏览器继续
下载。

## 从设置安装（Windows）

在「设置 → 下载 → 浏览器扩展」选择 Cloudflare 或 GitHub，点击检查发布。打开设置只读取本地缓存并扫描注册表、常用目录和 Scoop，不自动联网。未识别的便携版可手动选择受支持的浏览器 EXE，本次应用会话内有效。

- **Edge**：打开 Microsoft Edge 加载项商店，点击获取并确认，无需 Chrome 商店账号。
- **其他 Chromium 浏览器**：仅在发布清单配置了 Chrome 网上应用店 ID 时可用。
- **Firefox**：先下载已签名的 XPI，再点击安装，在浏览器内确认。下载时检查 SHA-256、扩展 ID 和版本，最终签名验证由 Firefox 完成。更新下载后需再次发起安装。删除本地包不会卸载浏览器中的扩展。

`<data dir>/runtime/browser-extension/` 保存发布清单和 Firefox 包；有缓存时可离线发起 Firefox 安装。未发布商店 ID 或签名包时，对应入口不可用；旧版发布没有 `extensions.json`。发布配置见 [扩展说明](../../extension/README.md)。下方手动加载步骤供开发调试。

安装后仍需配对。从设置页发起安装会为该浏览器开放 10 分钟配对窗口，并在设置窗口中
显示剩余时间；扩展加载时凭扩展 Origin 一次性换取访问令牌。兑换成功或扩展发起通过
验证的请求（测试连接即可）都会结束倒计时并标记为配对完成。普通商店安装没有该窗口，
需从「设置 → 下载 → 浏览器集成」复制令牌手动配对。最近通过验证的请求时间包括本次
启动后的连接测试和下载请求，不代表某个浏览器已安装或当前在线。

## 配对

1. 启动 WingHarness，打开「设置 → 下载 → 浏览器集成」并启用浏览器集成（默认端口
   `47653`）。令牌由应用生成并保存，扩展不会自行生成。修改应用内开关或端口后需要
   重启应用。
2. 从「设置 → 下载 → 浏览器扩展」发起安装，并在 10 分钟内在浏览器中完成安装。
   设置窗口会显示该窗口的剩余时间；扩展加载时，`POST /pair` 携带扩展来源 `Origin`，
   一次性获得当前令牌与端口并保存，倒计时随即结束并显示配对完成。在扩展中点击
   **测试连接** 成功也会结束倒计时并标记为配对完成。没有弹窗或轮询。Chromium 来源
   还需与已发布的商店扩展 ID 一致；Firefox 的来源 ID 按配置文件随机生成，因此 10
   分钟安装窗口是唯一的设置页安装凭据。
3. 普通商店安装、窗口过期或未配对更新会收到 `403`。此时在弹窗或选项页中粘贴访问
   令牌并填写相同端口，点击**测试连接**；**打开设置**打开完整选项页。
4. 重新生成令牌会立即生效并使旧令牌失效。扩展不会自动重新配对：捕获请求返回 `401`
   时需重新粘贴当前令牌。

## 界面、语言与关于

工具栏弹窗显示连接状态、快速配对字段与捕获开关；其中的**打开设置**按钮打开选项页。
选项页沿用桌面应用的中性色、圆角变量与系统字体栈（`extension/src/theme.css`
对应应用的 `src/index.css`）。其中的**关于**卡片链接到 WingHarness 仓库与上游
moin 仓库，列出两种许可证（AGPL-3.0-only 与 MIT），并同时展示两个图标：
WingHarness 标志与原始 moin 图标。

扩展的所有界面都通过标准的 `_locales/` 机制跟随浏览器自身的界面语言：默认语言
为英语，并内置简体中文（`zh_CN`）。清单名称与描述、弹窗、选项页、页内提示、
回退提示窗口、右键菜单和通知都读取同一组消息文件，没有单独的语言开关。

Chromium 不支持把 SVG 用作清单图标，因此 `icons/icon.svg` 随包提供
16/32/48/128 的 PNG 渲染；Firefox 直接使用 SVG。

## 在 Chrome、Edge 或 Brave 中加载

1. 打开 `chrome://extensions`、`edge://extensions` 或 `brave://extensions`。
2. 开启 **Developer mode**。
3. 选择 **Load unpacked**，选中仓库的 `extension/` 目录。其中
   `manifest.json` 是使用 service worker 的 Chromium MV3 清单。

这条路径不需要编译。

## 在 Firefox 中加载

Firefox 使用 background scripts，而不是 Chromium 的 service worker。在仓库根目录
运行 `pnpm build:extension`，或在 `extension/` 目录运行 `node build.mjs`：

```bash
pnpm build:extension
```

然后打开 `about:debugging#/runtime/this-firefox`，选择 **Load Temporary
Add-on…**，选中 `dist/firefox/manifest.json`。如果 Firefox 请求主机访问权限，
请允许。临时扩展会在 Firefox 重启后移除，需要重新加载。

同一命令还会生成 `dist/chrome` 和带版本号的 Chrome/Firefox zip 文件。它只负责
打包扩展，不参与应用的 `pnpm build`。发布工作流会在每次 `v*` 标签发布时运行它，
并把两个 zip 上传到对应的 GitHub Release。

## 权限说明

| 权限                                | 用途                                                   |
| ----------------------------------- | ------------------------------------------------------ |
| `downloads`                         | 检测并暂停浏览器下载，用于兜底捕获。                   |
| `contextMenus`                      | 在支持的页面元素上添加 **Download with WingHarness**。 |
| `cookies` 与主机访问                | 只读取所提交下载 URL 的 Cookie，并连接 `127.0.0.1`。   |
| `notifications`                     | 显示成功与错误反馈。                                   |
| `tabs`                              | 读取来源页 URL，并显示启动应用提示。                   |
| `storage`                           | 把端口、令牌和捕获偏好保存到浏览器的本地扩展存储。     |
| `webRequest` / `webRequestBlocking` | 仅 Firefox：在服务器驱动附件的保存对话框出现前拦截。   |

扩展只运行随包代码，不下载或执行远程代码。

## 隐私与本地数据

扩展没有分析、跟踪、远程服务或开发者端点。提交的 URL、文件名、Cookie、
Referer 和 User-Agent 只发送到用户本机的 `http://127.0.0.1:<port>`，扩展不会
把它们发送给第三方。

令牌和捕获偏好保存在浏览器扩展存储中。提交后，WingHarness 可能把请求头保存到
`<data dir>/moin/downloads.db`，应用自己的 RPC 令牌保存在
`<data dir>/moin/settings.json`。两处都应按敏感数据保护，见
[MOIN.zh-CN.md](./MOIN.zh-CN.md#数据目录与敏感信息)。

## RPC 契约

- `GET /ping` 不需要令牌，返回 `{ "app": "wingharness", "version": "…" }`。
- `POST /add` 需要 `Authorization: Bearer <token>`，JSON 请求体示例为
  `{ "url": "https://…", "headers": { "Cookie": "…", "Referer": "…", "User-Agent": "…" }, "filename": "…" }`。
  成功时返回新建任务，失败时返回非 2xx 与 `{ "error": "…" }`。
- `POST /pair` 不需要令牌，只需要合法的浏览器扩展 `Origin`
  （`chrome-extension://…` 或 `moz-extension://…`）以及用户从设置页发起安装后记录的
  10 分钟有效窗口。成功时一次性返回 `200 { "token": "…", "port": 47653 }` 并消耗该窗口。
  Chromium 来源还需与缓存的已发布商店 ID 一致。兑换成功，或任意通过验证的 `/add`
  请求（例如连接测试），都会把安装窗口标记为配对完成并结束设置页的倒计时。
  非扩展来源或没有有效安装窗口的普通安装返回 `403`，应用未配置令牌返回 `503`。
  `/pair` 从不返回通配 CORS 头，只允许合法的扩展来源。

连接测试会故意向 `/add` 发送 `{}`：`401` 表示令牌错误；因缺少 URL 而返回
`400` 则证明应用可达且令牌已通过验证。

## 故障排查

| 现象                             | 处理方法                                                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 无法连接 WingHarness             | 启动应用、启用浏览器集成并确保端口一致；修改应用开关或端口后重启。                                                                                                         |
| 测试返回 401                     | 从应用复制当前令牌并粘贴到扩展；修改令牌不需要重启应用。                                                                                                                   |
| 配对返回 403                     | 不是从设置页安装，或 10 分钟窗口已过期。请从「设置 → 下载 → 浏览器集成」复制令牌粘贴，或从设置页重新安装。                                                                        |
| 端口被占用                       | 在应用中选择其他端口并重启，再在扩展中填写相同端口。绑定失败不会使 WingHarness 崩溃。                                                                                      |
| Chromium 仍弹出保存对话框        | 开启自动捕获。Chromium 会在解析重定向后才把下载交给扩展，因此可能先显示保存对话框；关闭 **Ask where to save each file before downloading** 可避免弹窗。                    |
| WingHarness 收到 HTML 而不是文件 | 重新加载扩展以启用更新版本并开启自动捕获；扩展不再按文件名提前拦截，而是在浏览器真正开始下载后把原始下载请求 URL 交给应用。                                                |
| 右键没有反应                     | 检查扩展捕获开关，并使用 HTTP/HTTPS 链接。右键菜单会先让浏览器解析重定向；浏览器内部、`blob:` 与 `data:` URL 不受支持。                                                    |
| 下载页没有任务                   | 先检查应用任务列表，再查看扩展后台控制台。Chromium 为 **Inspect views: service worker**，Firefox 在 `about:debugging` 下选择 **Inspect**。扩展日志前缀为 `[wingharness]`。 |
| Firefox 重启后扩展消失           | 这是临时扩展的预期行为，重新加载 `dist/firefox/manifest.json`。                                                                                                            |

## 源码布局

```
extension/
  manifest.json            Chrome/Edge/Brave MV3, service worker
  manifest.firefox.json    Firefox MV3, background scripts
  build.mjs                生成 dist/chrome 与 dist/firefox，再打包为 zip
  _locales/                en 与 zh_CN 消息文件（清单与全部界面）
  icons/                   WingHarness 标志（SVG + 16/32/48/128 PNG）与 moin.svg
  src/
    i18n.js                语言查找与 data-i18n 填充
    theme.css              与应用共享的调色板与基础样式
    shared.js              配置、RPC 客户端与 Cookie 请求头
    content.js             点击拦截与页内启动应用提示
    background.js          菜单、捕获路径、通知与重试提示
    prompt.html/.css/.js   受限页面使用的弹窗提示
    popup.html/.css/.js    工具栏弹窗：连接状态、配对与捕获开关
    options.html/.css/.js  完整选项页：配对、捕获偏好与关于
```

## 归属

改编自 [moin](https://github.com/exxvius/moin) 0.4.0、提交 `79e7587`（MIT）。
`/ping` 与 `/add` 契约保持兼容。WingHarness 修改了品牌，扩展图标改用
WingHarness 标志并在「关于」中保留 moin 原始图标，默认浏览器集成端口为
`47653`，并把 `moin://` 自动拉起替换为明确的启动应用提示。
