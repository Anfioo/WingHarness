import {
  Activity,
  Archive,
  Blocks,
  Bot,
  Boxes,
  Building2,
  Code2,
  Database,
  FolderGit2,
  FolderSync,
  FileSearch,
  FileText,
  GitBranch,
  GitFork,
  Globe,
  History,
  Keyboard,
  Mail,
  NotebookPen,
  Network,
  Download,
  Package,
  Send,
  Server,
  Sparkles,
  SquareTerminal,
  Wrench,
  Wrench as SystemIcon,
  Zap,
} from "lucide-react";
import type { ComponentType, CSSProperties } from "react";
import { CcSwitchLogo } from "@/components/icons/cc-switch-logo";
import { DEV_BUILD } from "@/lib/dev-flag";
import enNavJson from "@/i18n/locales/en/sidebar-nav.json";
import zhCNNavJson from "@/i18n/locales/zh-CN/sidebar-nav.json";
import zhTWNavJson from "@/i18n/locales/zh-TW/sidebar-nav.json";
import jaNavJson from "@/i18n/locales/ja/sidebar-nav.json";
import koNavJson from "@/i18n/locales/ko/sidebar-nav.json";
import frNavJson from "@/i18n/locales/fr/sidebar-nav.json";
import deNavJson from "@/i18n/locales/de/sidebar-nav.json";
import esNavJson from "@/i18n/locales/es/sidebar-nav.json";
import ruNavJson from "@/i18n/locales/ru/sidebar-nav.json";
import arNavJson from "@/i18n/locales/ar/sidebar-nav.json";
import ptNavJson from "@/i18n/locales/pt/sidebar-nav.json";
import itNavJson from "@/i18n/locales/it/sidebar-nav.json";
import { normalizeLanguage, type LanguageCode } from "@/i18n/languages";

export type SidebarNavRoute = {
  navLabel: string;
  title: string;
  scope: string;
  description: string;
  items: string[];
};

export type SidebarNav = {
  groupWorkspace: string;
  groupEcosystem: string;
  groupAgents: string;
  groupPlugins: string;
  groupServers: string;
  groupFrp: string;
  groupMdEditor: string;
  groupTaskManager: string;
  groupOneMail: string;
  groupMoin: string;
  groupMise: string;
  groupCodeg: string;
  groupKeyboardView: string;
  groupSystem: string;
  groupOther: string;
  labelFields: {
    name: string;
    scope: string;
    notes: string;
    nameHint: string;
    textHint: string;
    editTranslation: string;
    translationTitle: string;
    translationHint: string;
    translationDone: string;
  };
  routes: Record<string, SidebarNavRoute>;
};

/** Built-in sidebar wording, one table per shipped language. */
export const sidebarNavByLanguage: Record<LanguageCode, SidebarNav> = {
  "zh-CN": zhCNNavJson as SidebarNav,
  "zh-TW": zhTWNavJson as SidebarNav,
  en: enNavJson as SidebarNav,
  ja: jaNavJson as SidebarNav,
  ko: koNavJson as SidebarNav,
  fr: frNavJson as SidebarNav,
  de: deNavJson as SidebarNav,
  es: esNavJson as SidebarNav,
  ru: ruNavJson as SidebarNav,
  ar: arNavJson as SidebarNav,
  pt: ptNavJson as SidebarNav,
  it: itNavJson as SidebarNav,
};

export function sidebarNavFor(language: string | undefined): SidebarNav {
  return sidebarNavByLanguage[normalizeLanguage(language)] ?? sidebarNavByLanguage.en;
}

export type AppRouteGroup =
  | "workspace"
  | "ecosystem"
  | "plugins"
  | "agents"
  | "servers"
  | "frp"
  | "mdEditor"
  | "taskManager"
  | "oneMail"
  | "moin"
  | "mise"
  | "codeg"
  | "keyboardView"
  | "system";

/**
 * 侧栏 / 页头用的图标。大多是 lucide 图标，但 CC Switch 用它自己的品牌 logo
 * （自带配色，不是单色描边），自定义 SVG 图标则是一张图片；所以只要求
 * 「能收 className 和 style」这一条共同点——lucide 用 `currentColor` 描边，
 * 因此 `style.color` 就能改它们的颜色。
 */
export type AppRouteIcon = ComponentType<{ className?: string; style?: CSSProperties }>;

export type AppRouteId =
  | "gitRepo"
  | "svnWorkspace"
  | "apiClient"
  | "archive"
  | "database"
  | "systools"
  | "servers"
  | "frp"
  | "privateRegistry"
  | "localTerminal"
  | "scoop"
  | "clash"
  | "plugins"
  | "ccSwitch"
  | "mcpHub"
  | "aiConfig"
  | "claudeChat"
  | "claudeHistory"
  | "claudeWorkflow"
  | "notes"
  | "filePreview"
  | "project"
  | "mdEditor"
  | "taskManager"
  | "oneMail"
  | "moin"
  | "mise"
  | "codeg"
  | "codegDev"
  | "browser"
  | "keyboardView"
  | "system";

export type AppRoute = {
  id: AppRouteId;
  group: AppRouteGroup;
  path: string;
  title: string;
  navLabel: string;
  description: string;
  icon: AppRouteIcon;
  scope: string;
  items: string[];
  /**
   * A developer's affordance rather than a feature of the shipped app: the
   * route is dropped from a packaged build. See [`appRoutes`].
   */
  devOnly?: boolean;
};

const routeTable: AppRoute[] = [
  {
    id: "project",
    group: "agents",
    path: "/",
    title: "项目",
    navLabel: "项目",
    description:
      "打开本地项目：选择页列出打开与最近的项目，每个项目在自己的窗口里打开，重复打开只会聚焦已开的那个窗口。窗口里目录按需逐层加载，文件可直接查看与修改并写回磁盘。",
    icon: FolderGit2,
    scope: "侧边栏页面 + 一窗口一项目",
    items: ["打开 / 最近项目", "按需加载文件树", "标签页编辑器", "可拖拽面板"],
  },
  {
    id: "svnWorkspace",
    group: "workspace",
    path: "/svn-workspace",
    title: "SVN 工作副本",
    navLabel: "SVN 工作副本",
    description:
      "打开本地 SVN 工作副本：工作区状态筛选、按文件或目录部分提交、更新、检出、历史与 Diff、逐行 Blame，以及本地贮藏（含未跟踪文件）。这一页是侧边栏页面，列出打开与最近的工作副本；每个工作副本在自己的窗口里打开，重复打开只会聚焦已开的那个窗口。它直接调用本机的 svn 命令行。",
    icon: FolderSync,
    scope: "侧边栏页面 + 一窗口一工作副本",
    items: ["打开 / 检出工作副本", "工作区状态与部分提交", "历史、Diff 与 Blame", "本地贮藏"],
  },
  {
    id: "gitRepo",
    group: "workspace",
    path: "/git-repo",
    title: "Git 仓库",
    navLabel: "Git 仓库",
    description:
      "打开本地 Git 仓库：分支、提交图、工作区、Diff 与冲突解决。这一页是侧边栏页面，列出打开与最近的仓库；每个仓库在自己的窗口里打开，重复打开只会聚焦已开的那个窗口。",
    icon: GitBranch,
    scope: "侧边栏页面 + 一窗口一仓库",
    items: ["打开 / 克隆仓库", "分支与提交图", "工作区与 Diff", "冲突解决"],
  },
  {
    id: "apiClient",
    group: "workspace",
    path: "/api-client",
    title: "API 客户端",
    navLabel: "API 客户端",
    description:
      "导入 OpenAPI / Swagger 规范或从一个空工作区起步，在集合树、请求编辑器与响应查看三栏里收发 REST 请求。这一页是侧边栏页面，列出与最近使用的工作区；每个工作区在自己的窗口里打开，重复打开只会聚焦已开的那个窗口。",
    icon: Send,
    scope: "侧边栏页面 + 一窗口一工作区",
    items: ["导入 OpenAPI / Swagger", "集合与请求树", "请求编辑与发送", "响应查看"],
  },
  {
    id: "archive",
    group: "workspace",
    path: "/archive",
    title: "归档",
    navLabel: "归档",
    description:
      "解压与压缩本机归档：任务队列、嵌套解压、六种压缩格式，以及资源管理器右键与打开方式集成。",
    icon: Archive,
    scope: "本机归档",
    items: ["解压队列", "深度嵌套", "六种格式压缩", "资源管理器集成"],
  },
  {
    id: "database",
    group: "workspace",
    path: "/database",
    title: "数据库",
    navLabel: "数据库",
    description:
      "管理数据库数据源：SQLite、PostgreSQL、MySQL、SQL Server、ClickHouse 与 Oracle。这一页是侧边栏页面，列出数据源并试连；每个数据源在自己的窗口里打开 SQL 控制台、对象树与结果表格，重复打开只会聚焦已开的那个窗口。",
    icon: Database,
    scope: "侧边栏页面 + 一窗口一数据源",
    items: ["数据源管理", "对象树", "SQL 控制台", "结果表格"],
  },
  {
    id: "systools",
    group: "workspace",
    path: "/systools",
    title: "系统工具",
    navLabel: "系统工具",
    description:
      "把 Windows 上常见的系统清理与维护集中到一页：卸载与残留、系统优化、磁盘分析、重复文件与大文件。每个页签独立扫描，扫描状态在切换页签时保留；也可以单独在新窗口打开，重复打开只会聚焦已开的那个窗口。",
    icon: Wrench,
    scope: "Windows 系统工具 / 五个页签",
    items: ["卸载与残留", "系统优化", "磁盘分析", "重复文件", "大文件"],
  },
  {
    id: "browser",
    group: "workspace",
    path: "/browser",
    title: "浏览器",
    navLabel: "浏览器",
    description: "任意网址浏览与本地应用启动。",
    icon: Globe,
    scope: "工具 / 浏览",
    items: ["多标签", "收藏", "本地应用"],
  },
  {
    id: "taskManager",
    group: "taskManager",
    path: "/task-manager",
    title: "任务管理器",
    navLabel: "任务管理器",
    description:
      "查看进程、CPU、内存、磁盘、网络与 GPU，管理服务、启动项与网络连接，并回看历史曲线；结束进程或调整优先级。",
    icon: Activity,
    scope: "侧栏单页 / 六个标签",
    items: ["进程三视图", "性能图表", "服务", "启动项", "连接", "历史与后台监听"],
  },
  {
    id: "oneMail",
    group: "oneMail",
    path: "/one-mail",
    title: "邮件",
    navLabel: "邮件",
    description:
      "按往来人聚合的邮箱：账号栏切换账号与文件夹，中间列出会话，右侧按话题展开收发记录。邮件只从服务器拉取到本机数据目录，正文进入视口后再取，HTML 正文净化后显示并默认阻断远程图片。",
    icon: Mail,
    scope: "侧栏页面 / 账号 + 会话 + 对话",
    items: ["账号与文件夹同步", "按往来人聚合的会话", "Markdown 写信与发件箱", "FTS5 搜索与筛选"],
  },
  {
    id: "mise",
    group: "mise",
    path: "/mise",
    title: "环境管理",
    navLabel: "环境管理",
    description:
      "查看本机 mise 运行时、已安装工具与版本、项目级版本覆盖，并编辑全局与项目 mise 配置。",
    icon: Boxes,
    scope: "本机 mise 环境 / 工具 / 项目 / 配置",
    items: ["工具版本与远端版本", "项目覆盖扫描", "全局与项目 TOML", "操作历史"],
  },
  {
    id: "servers",
    group: "servers",
    path: "/servers",
    title: "服务器管理",
    navLabel: "服务器管理",
    description:
      "管理 SSH 服务器档案：在唯一的服务器管理窗口里为每台服务器打开一个标签，标签内提供交互式终端与 XFTP 双栏文件管理。凭据保存在本机加密保险库中，列表只显示是否已保存，首次连接需要确认主机密钥指纹。",
    icon: Server,
    scope: "SSH 终端 / XFTP 双栏",
    items: ["服务器档案", "交互式终端", "本地 / 远程双栏文件管理", "传输队列"],
  },
  {
    id: "frp",
    group: "frp",
    path: "/frp",
    title: "FRP 控制台",
    navLabel: "FRP 控制台",
    description:
      "管理 frpc 服务器档案、隧道与运行时：每个档案一个进程，生成并校验 frpc.toml，实时回显连接状态、延迟与日志。只需选择本机已有的 frpc，不需要联网下载。",
    icon: Network,
    scope: "frpc 进程 / 隧道",
    items: ["概览", "服务器", "隧道", "日志", "运行时"],
  },
  {
    id: "privateRegistry",
    group: "ecosystem",
    path: "/private-registry",
    title: "私有源仓库",
    navLabel: "私有源仓库",
    description: "私有源仓库尚未开放，本页仅有两个 Rust 后端能力示例，不管理仓库、认证或包索引。",
    icon: Building2,
    scope: "尚未开放 / 后端示例",
    items: ["尚未开放", "问候示例", "进度示例"],
  },
  {
    id: "localTerminal",
    group: "ecosystem",
    path: "/local-terminal",
    title: "终端",
    navLabel: "终端",
    description: "在应用内打开一个本地命令行（Windows cmd），直接执行交互式命令。",
    icon: SquareTerminal,
    scope: "本地 PTY / cmd.exe",
    items: ["本地命令行", "交互式输入", "实时输出"],
  },
  {
    id: "scoop",
    group: "ecosystem",
    path: "/scoop",
    title: "Scoop",
    navLabel: "Scoop",
    description:
      "安装并使用 Scoop：安装目录、SCOOP / SCOOP_GLOBAL 环境变量与下载代理都在这一页设置。安装完成后可以查看版本、已装软件与桶，按名称搜索并安装新软件，并在「托盘菜单」tab 里决定托盘二级菜单显示哪些 Scoop 应用、以什么顺序显示；每次操作都会显示实际执行的命令、代理和终端输出。",
    icon: Boxes,
    scope: "本机 / Windows 包管理",
    items: ["一键安装", "目录与代理", "已装软件与桶", "搜索并安装", "托盘菜单排序"],
  },
  {
    id: "clash",
    group: "ecosystem",
    path: "/clash",
    title: "Clash 规则引擎",
    navLabel: "Clash 规则引擎",
    description:
      "用 Prism 把源配置和若干规则补丁编译成 mihomo 实际加载的配置：左侧管理 .prism.yaml 补丁，右侧编辑源配置，预览或应用后写入 run/config.yaml；应用时若核心在运行会通过 external-controller 热重载。核心二进制由用户自己放进数据目录的 clash 文件夹。",
    icon: Zap,
    scope: "Prism 编译 / mihomo 核心",
    items: ["源配置与规则补丁", "预览与执行明细", "应用与热重载", "核心启动与校验"],
  },
  {
    id: "plugins",
    group: "plugins",
    path: "/plugins",
    title: "插件面板",
    navLabel: "插件",
    description:
      "把插件自己打开的页面直接嵌进应用，每个声明的 ui 地址对应一个页签。已运行时直接显示；未运行时点「启动」启动，打开页签不会自行拉起进程。放到侧栏的插件不在此页重复显示。",
    icon: Package,
    scope: "插件页面 / 应用内嵌",
    items: ["插件页签", "手动启动与停止", "刷新与独立窗口"],
  },
  {
    id: "mcpHub",
    group: "agents",
    path: "/mcp-hub",
    title: "MCP Hub",
    navLabel: "MCP Hub",
    description: "把本地/远程 MCP server 聚合成一个端点，统一开关、日志与 token。",
    icon: Blocks,
    scope: "Agent / MCP 网关",
    items: ["Server 管理", "工具开关", "调用日志", "Token"],
  },
  {
    id: "ccSwitch",
    group: "agents",
    path: "/cc-switch",
    title: "CC Switch",
    navLabel: "CC Switch",
    description:
      "管理 Claude Code、Codex、Gemini、OpenCode 等 AI 编程 CLI 的供应商，一键切换路由并写入对应配置文件。应用开关与版本检测在「设置 - 应用配置」里。",
    icon: CcSwitchLogo,
    scope: "Agent / 供应商切换",
    items: ["供应商管理", "一键切换", "配置文件写入"],
  },
  {
    id: "aiConfig",
    group: "agents",
    path: "/ai-config",
    title: "AI 配置同步",
    navLabel: "AI 配置同步",
    description:
      "把本机的 skill、MCP server 与 agent 收进一个 git 仓库：初始化或克隆仓库、扫描归一化、检查后按「先元数据后资产」发布并推送；也可以按选择集安装到各 AI 工具的全局目录，并按计划跟随远端更新。",
    icon: Sparkles,
    scope: "全局资产仓库 / 安装同步",
    items: ["全局仓库与资产列表", "本机扫描与两段发布", "检查报告", "安装选择集与定时同步"],
  },
  {
    id: "claudeChat",
    group: "agents",
    path: "/claude-chat",
    title: "Claude 对话",
    navLabel: "Claude 对话",
    description:
      "直接和本机安装的 Claude Code CLI 对话：消息以流式逐字返回，多条消息之间保留上下文，工作目录取最近打开的项目。",
    icon: Bot,
    scope: "Agent / 本地 Claude CLI",
    items: ["流式对话", "多轮上下文", "模型选择"],
  },
  {
    id: "claudeHistory",
    group: "agents",
    path: "/claude-history",
    title: "Claude 历史",
    navLabel: "Claude 历史",
    description:
      "把 Claude Code 存在本机 .claude/projects 里的会话读出来按项目浏览：消息逐条展开成节点，中间的工具调用可以省略；整段会话能克隆成新会话，也能在某条回复处分支出一条新对话。只读浏览，不发起对话。",
    icon: History,
    scope: "Agent / 本地会话历史",
    items: ["按项目浏览", "节点视图", "克隆会话", "回复处分支"],
  },
  {
    id: "claudeWorkflow",
    group: "agents",
    path: "/claude-workflow",
    title: "Claude 工作流",
    navLabel: "Claude 工作流",
    description:
      "把一段会话和从它派生出来的那些画成一张关系图：左栏按项目列出有派生关系的会话，选中后画布上每轮对话是一个节点（我的提问 + Claude 在那一轮的最后一条回复）。分叉出的会话与来源共用分叉点之前的节点，克隆则是单独一条线，克隆下再分叉就挂在克隆那条线上。这里只画关系，关系存在数据目录里，消息本身仍从本机的会话文件读取。",
    icon: GitFork,
    scope: "Agent / 会话分叉关系",
    items: ["按项目选会话", "画布浏览", "分叉合并", "克隆独立成线"],
  },
  {
    id: "notes",
    group: "agents",
    path: "/notes",
    title: "笔记",
    navLabel: "笔记",
    description:
      "把每条会议、任务或想法记成一个 Markdown 文件，左侧文件树、标签页编辑器与可拖拽面板构成的完整编辑体验，内容直接落盘到数据目录的 notes 文件夹。",
    icon: NotebookPen,
    scope: "本地 Markdown 笔记",
    items: ["文件树", "标签页编辑器", "可拖拽面板"],
  },
  {
    id: "filePreview",
    group: "agents",
    path: "/file-preview",
    title: "文件预览",
    navLabel: "文件预览",
    description:
      "只读预览所选项目里的文件：Word、Excel、PPT、PDF、图片、压缩包、音视频与常见文本格式都在这里解析，左侧文件树按需展开，内容不写回磁盘。项目在页面顶部选择。",
    icon: FileSearch,
    scope: "所选项目 / 只读预览",
    items: ["按需加载文件树", "Office / PDF / 图片", "压缩包与音视频"],
  },
  {
    id: "mdEditor",
    group: "mdEditor",
    path: "/md-editor",
    title: "Markdown 编辑器",
    navLabel: "Markdown 编辑器",
    description:
      "打开与编辑本地 Markdown 文档：多标签页、可筛选层级的大纲，阅读 / 源码 / 分屏三种视图，以及导出 HTML、长图与 PDF。文档本身留在原位置，设置、最近文件与会话收在数据目录的 md-editor 文件夹里。",
    icon: FileText,
    scope: "文档 / 预览 / 导出",
    items: ["标签页", "大纲", "阅读", "源码", "分屏", "导出"],
  },
  {
    id: "moin",
    group: "moin",
    path: "/moin",
    title: "下载",
    navLabel: "下载",
    description: "管理 HTTP/HTTPS 下载队列、进度与下载设置。",
    icon: Download,
    scope: "HTTP/HTTPS 下载 / 队列 / 分类",
    items: ["多连接分段下载", "队列与续传", "分类规则", "浏览器扩展"],
  },
  {
    id: "codeg",
    group: "codeg",
    path: "/codeg",
    title: "Codeg",
    navLabel: "Codeg",
    description:
      "把 Codeg 作为一个独立窗口嵌进应用：服务由应用自己启动与托管，页面是原生 webview，不是 iframe。codeg-server 与它的静态站点从 Codeg 发布包下载，校验 sha256 后解压到数据目录下的 codeg-server 文件夹，有新版本可在「设置 - Codeg」里更新。Codeg 内部切页（例如打开它自己的设置）会在页签栏多出一个页签，点回去就回到那个路由；同一个 Codeg 永远只有一个 webview。外观方向的明暗、配色预设与语言都跟随本应用，只单向同步。",
    icon: Code2,
    scope: "嵌入 Codeg / 安装版",
    items: ["下载与更新 codeg-server", "自动启动服务", "路由 → 页签", "外观与语言跟随"],
  },
  {
    id: "codegDev",
    group: "codeg",
    path: "/codeg-dev",
    title: "Codeg（开发）",
    navLabel: "Codeg 开发",
    description:
      "同一个 Codeg 页面，跑的是本机 Codeg 检出里自己编译的 codeg-server 与 next 导出的静态站点：改完 Codeg 代码不用等发布，重启服务就是新版本。仓库、静态导出与可执行文件的路径在「设置 - Codeg（开发）」里配置，端口与数据目录与安装版共用。打包构建里这一页与它的设置分区都不存在。",
    icon: Wrench,
    scope: "嵌入 Codeg / 开发模式",
    items: ["指向本地检出", "自编译 codeg-server", "路由 → 页签", "仅开发构建"],
    devOnly: true,
  },
  {
    id: "keyboardView",
    group: "keyboardView",
    path: "/keyboard-view",
    title: "按键统计",
    navLabel: "按键统计",
    description:
      "本机键鼠按键统计：开启后随应用累计键盘敲击、鼠标点击、滚轮与移动距离，以键帽热力图、Top 10 与趋势图回看今日、近 7 天、本月和本年。采集开关默认关闭，只保存键码计数，不保存输入内容。",
    icon: Keyboard,
    scope: "本机键鼠统计 / 单页",
    items: ["键帽热力图", "四档周期", "Top 10", "趋势图"],
  },
  {
    id: "system",
    group: "system",
    path: "/system",
    title: "系统",
    navLabel: "系统",
    description: "应用日志级别与 WebView 开发者工具入口设置，修改后需重启生效。",
    icon: SystemIcon,
    scope: "系统 / 日志与调试",
    items: ["日志级别", "开发者工具入口", "重启生效"],
  },
];

/**
 * The routes this build carries.
 *
 * A `devOnly` route needs a Codeg checkout on the machine, so a packaged build
 * drops it from both the sidebar and the manager. A saved layout that still
 * names the route resolves to nothing instead of to a page that cannot work.
 */
export const appRoutes = routeTable.filter((route) => !route.devOnly || DEV_BUILD);

export const workspaceRoutes = appRoutes.filter((route) => route.group === "workspace");
export const ecosystemRoutes = appRoutes.filter((route) => route.group === "ecosystem");
export const pluginRoutes = appRoutes.filter((route) => route.group === "plugins");
export const agentRoutes = appRoutes.filter((route) => route.group === "agents");

export function getAppRoute(id: AppRouteId) {
  return appRoutes.find((route) => route.id === id) ?? appRoutes[0];
}

/** Headers identify even a disabled deep link; navigation still uses appRoutes. */
export function getAppRouteByPath(pathname: string) {
  return routeTable.find((route) => route.path === pathname) ?? appRoutes[0];
}

/**
 * Localize built-in defaults before applying any user-defined sidebar labels.
 *
 * The strings come from the per-language sidebar-nav tables, so every built-in
 * route can be translated without carrying a second set of literals here.
 */
export function localizeRoute(route: AppRoute, language?: string): AppRoute {
  // A custom layout may name a route id with no table entry; keep its wording.
  const nav = sidebarNavFor(language).routes;
  const translation = nav[route.id];
  if (!translation) return route;
  return {
    ...route,
    navLabel: translation.navLabel,
    title: translation.title,
    scope: translation.scope,
    description: translation.description,
    items: translation.items,
  };
}
