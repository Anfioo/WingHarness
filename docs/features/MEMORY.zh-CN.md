# 内存显示

主窗口标题栏左侧、应用标题旁边有一个内存小条：显示 WingHarness 及其子进程当前占用的内存，以及一个清空这些进程工作集的按钮。标题栏属于应用外壳，所以主窗口的每个页面都能看到它——它不是独立页面，也不打开新窗口。

## 数字统计的是什么

`memory_status` 累加调用进程及其在父进程树中所有后代的工作集：Rust 进程、WebView2 子进程，以及插件、终端或功能启动的任何进程。进程树来自 ToolHelp 快照；由于 Windows 会复用进程号，只有创建时间不早于父进程的候选子进程才会被计入。

窗口可见时小条每五秒刷新一次，窗口重新可见时也会刷新。低于 1 GB 时显示整 MB，高于时显示两位小数的 GB。读不到进程树时——非 Windows 构建，或句柄被拒绝——显示 `--`，按钮禁用。

## 清理做什么

`memory_trim` 用 `PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SET_QUOTA` 打开进程树中的每个进程，并调用 `K32EmptyWorkingSet`。这与内存工具里的“清空工作集”是同一个操作：系统把进程的工作集换出，但不释放进程已经提交的内存。因此清理只是把数字降下来，不是根治——应用重新访问数据时页面会被换回，数字仍会回升。

命令返回清理前后的总量，以及成功和失败（句柄被拒绝）的进程数。小条采用 `after`，并把差值用提示条显示出来。清理 WebView 进程可能让窗口卡顿一瞬，所以它只由用户点击触发，不会定时执行。

## 路由与文件

没有路由：组件放在共享标题栏里。

| 路径 | 职责 |
| --- | --- |
| `src/components/memory-meter.tsx` | 小条：轮询、格式化、清理点击及其提示 |
| `src/components/main-title-bar.tsx` | 把小条放进标题栏左侧操作区 |
| `src/commands/services/memory/` | `memory_status` 与 `memory_trim` 的类型化封装 |
| `src-tauri/src/commands/memory.rs` | 进程树遍历、工作集读取与清理 |

两个命令仅支持 Windows；其他平台返回错误，小条停在 `--`。它们的 ACL 权限是 `src-tauri/capabilities/default.json` 中的 `allow-memory-status` 与 `allow-memory-trim`。
