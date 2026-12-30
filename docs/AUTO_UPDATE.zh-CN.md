# 自动更新配置

本文说明本项目使用的发布与自动更新流程。

## 概览

本项目使用 GitHub Releases 作为更新后端。在发布工作流中，GitHub Actions 会替换 `src-tauri/tauri.conf.json` 里的更新占位符，使应用指向：

```text
https://github.com/<owner>/<repo>/releases/latest/download/latest.json
https://wingharness.dpdns.org/WingHarness/latest/latest.json
https://gitee.com/anfioo/WingHarness/releases/download/latest/latest.json
```

三个端点按顺序尝试。后两个分别是 R2 和 Gitee 镜像，供无法访问 GitHub 的用户使用；`r2-sync` 与 `gitee-sync` 工作流会让各自的固定 `latest.json` 指向最新版本。

## Windows 打包

`pnpm tauri build`（或 `pnpm tauri:build`）一次编译生成下列四种文件。默认目录为
`src-tauri/target/release/bundle/`，以 x64 为例：

| 文件 | 用途 |
| --- | --- |
| `nsis/WingHarness_<版本>_x64-setup.exe` | 原有的 NSIS 安装程序 |
| `msi/WingHarness_<版本>_x64_en-US.msi` | Windows Installer，可用 `msiexec` 部署 |
| `portable/WingHarness_<版本>_x64-portable.zip` | 免安装，资源管理器即可解压 |
| `portable/WingHarness_<版本>_x64-portable.7z` | 同一套文件，使用 7z 压缩 |

- **构建机器**：使用 Windows 和 MSVC 工具链；首次打包时 Tauri 下载并缓存 WiX 和 NSIS。WiX 需要启用 Windows 的 VBScript 组件。安装 7-Zip 到默认目录，或让 `7z.exe` 在 `PATH` 中可用。两个压缩包都会执行 `7z t` 完整性检查。`--no-bundle` 不生成安装包或压缩包。
- **本地构建**：普通命令不需要私钥，缺少签名配置时只支持手动更新。`pnpm tauri:build:ps` 从 `.key/wingharness.key` 和 `.key/wingharness.key.pub` 读取密钥，为两个安装包各生成一份 `.sig`。这是 Tauri 更新签名，不是 Windows Authenticode 签名。
- **免安装版**：需要 WebView2 运行时。先完全退出已有实例，再将整个 `WingHarness/` 文件夹解压到可写位置，运行 `wingharness.exe`，不要单独移动 EXE。安装版和免安装版共用单实例和数据目录（默认 `%APPDATA%\com.anfioo.wingharness`，也遵循已有的自定义目录）；数据不会随压缩包迁移。更新窗口可查看说明、跳过版本或打开下载页。退出后解压新版 ZIP 或 7z 覆盖旧程序文件，不会启动安装程序。
- **正式发布**：GitHub Actions 将四种文件和安装包签名上传到同一份草稿。`latest.json` 的 `windows-x86_64` 继续指向 NSIS，`windows-x86_64-nsis` 和 `windows-x86_64-msi` 分别供对应安装版更新，免安装压缩包不作为更新安装包。不要混装两种安装版。NSIS 的归档右键菜单卸载清理脚本不适用于 MSI 和免安装版，卸载或删除前请先在应用中关闭相关集成。

## 前置条件

1. 生成用于安全更新的签名密钥对
2. 在 GitHub Actions 中配置签名相关 Secrets
3. 从默认分支发版（`origin/HEAD` 指向的分支，通常是 `main`）
4. 使用 `vX.Y.Z` 格式的标签发布版本

## 步骤 1：生成签名密钥

运行以下命令生成密钥对：

```bash
pnpm tauri signer generate -w ~/.tauri/myapp.key
```

该命令会输出：
- **私钥**：保存到 `~/.tauri/myapp.key`
- **公钥**：一个以 `dW50cnVzdGVkIGNvbW1lbnQ6...` 开头的字符串

请妥善保管私钥。

## 步骤 2：配置 GitHub Secrets

在 GitHub 仓库的 Settings → Secrets and variables → Actions 中添加以下 Secrets：

1. `TAURI_SIGNING_PRIVATE_KEY` - `~/.tauri/myapp.key` 的内容
2. `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` - 你设置的密码（如果有）
3. `TAURI_SIGNING_PUBLIC_KEY` - 第 1 步生成的公钥

## 步骤 3：保持版本文件一致

发布脚本要求以下文件中的版本号保持一致：

- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`

不要只手动修改其中一个文件，统一使用发布脚本作为版本发布入口。

## 步骤 4：创建发布

运行：

```bash
pnpm release:version
```

脚本在真正修改文件前会执行发布前检查：
- 确保工作区干净
- 校验版本文件一致（`package.json`、`tauri.conf.json`、`Cargo.toml`，存在 `Cargo.lock` 时也一并校验）
- 在发布分支上，检查目标 tag 是否已在本地或远端 `origin` 存在

之后它会：
- 同步更新所有版本文件
- 在发布分支上：创建发布提交、创建 `vX.Y.Z` tag，可选地推送分支和 tag
- 在其他分支上：更新完版本文件就结束，不暂存、不提交、不打 tag、不推送，方便功能分支改版本号而不会触发发布

GitHub Actions 会在收到 `v*` 标签后触发。它会先创建一个**草稿** Release，描述由
上一个 tag 以来的约定式提交生成，随后把构建产物上传到同一个草稿中。

## 步骤 5：检查并发布草稿

Release 会一直保持草稿状态，直到你手动发布。GitHub Actions 完成后：

1. 在 GitHub Releases 中打开草稿，检查自动生成的更新说明。
2. 确认其中包含更新所需资源：
   - `latest.json`
   - Windows NSIS 和 MSI 安装包，以及各自的 `.sig` 签名文件
   - 免安装版 ZIP 和 7z 压缩包
3. 发布该草稿。

草稿发布前不会出现在 updater endpoint 上，客户端无法发现更新；已发布 Release 中
缺少 `latest.json` 时同样无法发现更新。

### 让 `latest.json` 与更新说明保持同步

`latest.json` 资源里带有更新窗口显示的说明，由 Tauri 在构建时写入。如果之后又改了
草稿的描述，manifest 里仍是旧文本。`release-json` 工作流负责刷新：

- 草稿发布时自动执行；已发布 Release 的描述被编辑时也会自动执行；
- 也可以在 Actions → **release-json** → **Run workflow** 手动运行。tag 输入可留空：
  留空时依次选择最新的草稿、最新的已发布 Release。

GitHub 不会为草稿 Release 的编辑触发工作流，所以草稿状态的 manifest 只能手动刷新
（或发布时由自动流程更新）。`release` 事件使用的是 Release 所指向 tag 里的工作流
文件，因此自动流程只对工作流进入 `main` 之后创建的 tag 生效。工作流只改写 `notes`
字段；`version`、`pub_date` 以及各平台的下载地址和签名都保持构建时的原样。

## 工作原理

1. 应用会在启动时或手动检查时按顺序访问 updater endpoint（`check_for_update`）；关于窗口的检查按钮会显示当前正在等待哪个镜像——GitHub、Cloudflare 或 Gitee
2. 如果发现更高版本，会打开独立的更新窗口，显示新版本号、发布时间与更新说明（`latest.json` 的 `notes` 字段）
3. 正式安装版提供两个选择：立即安装，或跳过这个版本。免安装版和无更新密钥的本地构建将「立即安装」换成「前往下载页」
4. 跳过后的版本启动时不再提示，出现更新的版本会再次提示；在关于窗口手动检查时永远强制弹窗，即使该版本已被跳过
5. 如果没有更新，手动检查会明确显示当前已是最新版本；如果检查失败，界面会显示错误并把底层原因（网络、404、签名等）附在提示里，避免「更新失败」无法排查
6. 下载过程中，窗口会显示百分比、已下载/总大小和当前速度；下载中关闭窗口只是隐藏，下载与安装继续进行
7. 安装完成后，应用会自动重启

开发构建可以检查更新并查看更新说明，但更新窗口不提供**跳过此版本**和**立即安装**：开发版没有可运行的签名安装包。由于开发构建不注册 updater 插件，检查会直接读取已发布的 manifest。

检查与下载都遵循设置 → **代理**：`不使用代理`直连，`使用系统代理`走操作系统代理，`自定义`使用填写的地址。updater 每次都会新建客户端，因此修改后下一次检查即生效，无需重启。

## 开发版打包（保留开发者菜单）

默认打包版在右键菜单里不提供「刷新」和「开发者工具」（避免误点丢掉编辑状态，且正式版不带调试器）。需要保留时加上 `-DevBuild`：

```powershell
.\scripts\build.ps1 -DevBuild
```

该开关会设置 `BUILD_DEV=1`（构建时注入前端），并给 `tauri build` 追加 `--features devtools`。如果直接调用 `pnpm tauri build`，需要自行设置 `BUILD_DEV=1` 并加上 `--features devtools`。

## 故障排查

**更新检查失败：**
- 检查最新 Release 资源中是否包含 `latest.json`
- 确认签名密钥配置正确

**检测不到更新：**
- 确认已安装应用的版本低于最新 Release 的版本
- 确认发布标签使用 `vX.Y.Z` 格式

**签名验证失败：**
- 确认 `TAURI_SIGNING_PRIVATE_KEY` 与 `TAURI_SIGNING_PUBLIC_KEY` 匹配
- 修正 Secrets 后重新构建并重新发布

## 相关文件

- `.github/workflows/release.yml`
- `.github/workflows/release-json.yml`
- `scripts/release-version.mjs`
- `scripts/tauri.mjs`、`scripts/build.ps1`、`scripts/package-portable.mjs`
- `src-tauri/tauri.conf.json`
