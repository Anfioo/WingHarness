const backup = {
  title: "备份与恢复",
  loading: "正在加载…",
  tabs: {
    backup: "备份",
    restore: "恢复",
    project: "项目",
  },
  common: {
    cancel: "取消",
    back: "返回",
    close: "关闭",
    browse: "浏览…",
    cancelTask: "取消任务",
    restart: "重启",
    restartNow: "立即重启",
    confirm: "确认",
    done: "完成",
    dismiss: "关闭",
    busyClose: "备份任务仍在进行。请先取消任务再关闭窗口。",
    busyHint: "备份运行期间无法切换标签页。",
    archivePath: "备份包：{{path}}",
  },
  steps: {
    completed: "已完成",
  },
  tier: {
    label: "备份级别",
    light: "轻量",
    standard: "标准",
    full: "完整",
    lightHint: "只包含设置与界面偏好。",
    standardHint: "设置、笔记、邮件、下载与工作区数据。不包含密码与 API 密钥。",
    fullHint: "全部内容，包括保险库与其他已保存凭据。需要二次确认。",
  },
  sensitivity: {
    public: "公开",
    normal: "普通",
    private: "私密",
    secret: "机密",
  },
  group: {
    core: "核心",
    content: "内容",
    workspace: "工作区",
    dev: "开发",
    connection: "连接",
    platform: "平台",
    ai: "AI",
    external: "外部",
  },
  item: {
    core: {
      config: {
        title: "全局设置",
        note: "恢复时会重置自定义的 Codeg/CCS 路径与代理；标准档会剥离代理中的凭据。",
      },
      projects: {
        title: "最近项目",
        note: "恢复时会丢弃本机不存在的项目路径。",
      },
      sidebar: {
        title: "侧栏布局",
        note: "与自定义图标成对保存。",
      },
      icons: {
        title: "自定义图标",
        note: "与侧栏布局成对保存。",
      },
      tray: {
        title: "托盘菜单",
        note: "用户整理的托盘菜单。",
      },
      plugins: {
        title: "插件启用状态",
        note: "只包含插件 id 与开关；插件数据是单独的条目。",
      },
      uiSettings: {
        title: "界面偏好",
        note: "主题、语言与编辑器偏好。恢复后只应用一次。",
      },
      preview: {
        title: "文件预览偏好",
        note: "预览与空格键相关偏好。",
      },
      systools: {
        title: "系统工具偏好",
        note: "扫描排除项等偏好。",
      },
      mdSettings: {
        title: "Markdown 编辑器设置",
        note: "只包含编辑器偏好；文档保存在你自己的目录中。",
      },
    },
    content: {
      notes: {
        title: "笔记",
        note: "全部笔记与附件。恢复时旧笔记目录会移动到 .whbak。",
      },
      mailDb: {
        title: "邮件数据库",
        note: "账号、已缓存邮件与发件箱。账号密码在保险库中，不在包内。",
      },
      mailSettings: {
        title: "邮件设置",
        note: "邮件偏好。",
      },
      moinDb: {
        title: "下载数据库",
        note: "任务与历史。标准档会清空请求头。",
      },
      moinSettings: {
        title: "下载设置",
        note: "aria2 RPC token 永不进包。",
      },
      moinCategories: {
        title: "下载分类",
        note: "本机不存在的目录会在恢复时清空。",
      },
      claudeHistory: {
        title: "Claude 工作流历史",
        note: "工作流家族及其分叉。",
      },
      mdRecent: {
        title: "最近打开的文档",
        note: "恢复时会过滤掉不存在的文件。",
      },
      mdSession: {
        title: "编辑器会话",
        note: "打开的标签页与当前文档。",
      },
    },
    workspace: {
      db: {
        title: "数据库工作区",
        note: "数据源、保存的查询、历史与窗口标签。",
      },
      git: {
        title: "Git 工作区",
        note: "仓库、账号与草稿。token 保存在 Windows 凭据管理器。",
      },
      svn: {
        title: "SVN 工作区",
        note: "最近的副本、暂存与提交草稿。",
      },
      api: {
        title: "API 客户端工作区",
        note: "集合与请求历史。标准档会清空认证信息。",
      },
    },
    dev: {
      mise: {
        title: "mise 历史与扫描目录",
        note: "工具版本与扫描目录。",
      },
      miseGlobal: {
        title: "mise 全局配置",
        note: "~/.config/mise/config.toml。可能含 token 或代理凭据。",
      },
      scoopInventory: {
        title: "Scoop 桶与应用清单",
        note: "恢复报告会给出重新添加桶与重装应用所需的命令。",
      },
      scoopPersist: {
        title: "Scoop 应用数据",
        note: "整个 persist 目录。体积大，可能含 cookie 与 token。",
      },
      scoopPersistGlobal: {
        title: "Scoop 应用数据（全局）",
        note: "整个全局 persist 目录。",
      },
      pluginsPersist: {
        title: "插件数据",
        note: "Scoop persist 下的插件目录。可能含 API 密钥。",
      },
      scoopConfig: {
        title: "Scoop 全局配置",
        note: "~/.config/scoop/config.json。可能含带凭据的代理。",
      },
    },
    conn: {
      servers: {
        title: "服务器档案",
        note: "SSH/SFTP 档案。密码与密钥留在保险库。",
      },
      hostKeys: {
        title: "SSH 主机密钥",
        note: "已知主机指纹。",
      },
      frp: {
        title: "FRP 档案",
        note: "隧道档案。token 留在保险库；运行时路径会被清空。",
      },
    },
    platform: {
      argus: {
        title: "任务管理器设置",
        note: "恢复后后台监控默认关闭。",
      },
      clash: {
        title: "Clash 设置",
        note: "内核设置与测试。",
      },
      clashProfiles: {
        title: "Clash 配置与订阅",
        note: "可能含节点凭据与订阅 token。",
      },
      codeg: {
        title: "Codeg 数据",
        note: "数据库、token 与会话。复制期间会先停止 Codeg 服务。",
      },
    },
    ai: {
      ccs: {
        title: "CC Switch 供应商库",
        note: "含明文 API 密钥；只有完整档包含。",
      },
      mcphub: {
        title: "MCP Hub 配置",
        note: "含环境变量与 token。",
      },
    },
    vault: {
      file: {
        title: "保险库",
        note: "加密的保险库文件。其密码独立且永不进入本备份包。",
      },
    },
    project: {
      db: {
        title: "项目数据库工作区",
        note: "项目的 .wh/db 工作区：数据源、查询、历史与窗口标签。",
      },
    },
  },
  external: {
    system: {
      gitKeychain: {
        title: "Git 凭据",
        detail: "保存在 Windows 凭据管理器，无法导出。恢复后请重新连接各 Git 账号。",
      },
      serverKeychain: {
        title: "服务器凭据（v1）",
        detail: "保存在 Windows 凭据管理器，无法导出。请在保险库中重新录入。",
      },
      argusService: {
        title: "任务管理器服务",
        detail: "在任务管理器页面重新安装可选服务。",
      },
      argusStartup: {
        title: "任务管理器开机启动",
        detail: "不会恢复。如需使用请重新启用。",
      },
      scoopLinks: {
        title: "Scoop 链接与环境变量",
        detail: "Scoop 页面会重建固定链接与 SCOOP 环境变量。",
      },
      scoopApps: {
        title: "Scoop 应用",
        detail: "按恢复报告中的桶与应用清单重新安装。",
      },
      clashSysProxy: {
        title: "系统代理",
        detail: "在 Clash 页面重新应用系统代理。",
      },
      miseTools: {
        title: "mise 工具",
        detail: "恢复后运行 'mise install' 与 'mise reshim'。",
      },
      ccsProjection: {
        title: "CLI 配置投影",
        detail: "在 CC Switch 中重新切换当前供应商。",
      },
      browserExtension: {
        title: "浏览器扩展配对",
        detail: "重新将扩展与本应用配对。",
      },
      codegServer: {
        title: "Codeg 服务",
        detail: "在 Codeg 页面重新下载或安装服务。",
      },
      frpRuntime: {
        title: "FRP 运行时",
        detail: "重新下载 frpc；隧道档案已恢复。",
      },
      vaultUnlock: {
        title: "解保险库",
        detail: "用保险库密码解锁；密钥不在备份包内。",
      },
      dataDirPointer: {
        title: "数据目录指针",
        detail: "下次启动时自动重建。",
      },
      windowState: {
        title: "窗口几何",
        detail: "不会恢复；窗口按默认尺寸重新打开。",
      },
      sshKeys: {
        title: "SSH 私钥",
        detail: "不包含。需要时请自行复制。",
      },
      webviewProfile: {
        title: "WebView 配置档",
        detail: "不会恢复；缓存按需重建。",
      },
      machineState: {
        title: "系统设置",
        detail: "注册表、服务与计划任务永不改动。",
      },
      claudeSessions: {
        title: "Claude 会话",
        detail: "按设计不包含。请使用 CLI 自带的导出。",
      },
      mcphubTokens: {
        title: "MCP Hub token",
        detail: "永不进包。请重新授权已连接的服务。",
      },
      logs: {
        title: "日志",
        detail: "不会恢复；它们属于旧机器。",
      },
      runtimeCaches: {
        title: "运行时与缓存",
        detail: "各功能需要时会重新下载。",
      },
    },
    dev: {
      scoopInventory: {
        title: "Scoop 桶与应用清单",
        detail: "恢复后用 Scoop 重新安装下列桶与应用。",
      },
    },
  },
  plan: {
    title: "备份内容",
    size: "大小",
    files: "文件",
    scanning: "正在扫描…",
    empty: "没有可备份的内容。",
    selected: "已选 {{count}} 项",
    warning: "警告",
  },
  warning: {
    scoopPersistReplacesPlugins:
      "Scoop 应用数据会整体替换 persist 目录，包括插件数据。请同时勾选插件数据，否则其文件只会留在 .whbak 副本中。",
    "too-many-files": "某项的文件数超过备份上限。",
    "file-too-large": "某个文件超过备份大小上限。",
    "item-missing": "本机未找到这项数据。",
    "scan-failed": "某个文件夹无法读取，其内容可能不完整。",
    "scoop-not-installed": "未安装 Scoop，已跳过该项。",
    "data-dir-differs": "备份包来自不同的数据目录，其中的条目会恢复到当前数据目录。",
    "scoop-unavailable": "未安装 Scoop，已跳过该项。",
    "scoop-global-unavailable": "Scoop 全局目录不可用，已跳过该项。",
    "target-unavailable": "目标位置不可用，已跳过该项。",
    "space-unknown": "无法确定磁盘剩余空间。",
  },
  password: {
    label: "备份密码（至少 12 个字符）",
    confirm: "确认密码",
    mismatch: "两次输入的密码不一致。",
    tooShort: "请至少使用 12 个字符。",
    show: "显示",
    hide: "隐藏",
    deriving: "正在派生密钥…",
  },
  create: {
    output: "保存到",
    choose: "选择文件",
    outputRequired: "请先选择保存位置再开始。",
    start: "开始备份",
    progress: "进度",
    cancel: "取消",
    cancelling: "正在取消…",
    done: "备份已创建。",
  },
  confirm: {
    title: "包含已保存的凭据？",
    body: "此备份包将包含保险库与其他已保存凭证。任何同时拿到备份包和密码的人都能读取它们。",
    acknowledge: "我理解此备份包含已保存的凭据，且丢失密码即丢失这些凭据。",
    typeInclude: "输入 INCLUDE 以确认",
    missing: "请勾选确认并输入 INCLUDE。",
    action: "包含敏感项并备份",
  },
  history: {
    title: "最近的备份",
    empty: "还没有备份。",
    loadFailed: "无法加载备份记录。",
    retry: "重试",
    tier: "级别",
    verify: "校验",
    restore: "恢复",
    forget: "移除记录",
    confirmForget: "从列表中移除此记录？备份文件不会被删除。",
  },
  verify: {
    title: "校验备份",
    headerOnly: "不输入密码读取文件头",
    decrypt: "输入密码校验",
    summary: "备份包",
    items: "条目",
    files: "文件",
    bytes: "大小",
    created: "创建时间",
    version: "应用版本",
    identifier: "应用标识",
    ok: "备份包有效。",
  },
  restore: {
    title: "恢复",
    pickPackage: "选择备份文件",
    schedule: "重启后恢复",
    scheduleAction: "预约恢复",
    scheduled: "重启应用后将执行恢复。",
    restartRequired: "重启应用以执行恢复。",
    noPending: "没有待执行的恢复。",
    cancelRestore: "取消恢复",
    cancelScheduled: "取消预约",
    cancelRestoreAction: "取消预约并重启",
    confirmCancel: "取消已预约的恢复并正常重启？",
    selectedSummary: "将恢复的项目：{{items}}",
  },
  preflight: {
    title: "恢复预览",
    create: "新建",
    replace: "替换",
    skip: "跳过",
    conflict: "现有数据",
    conflictCount: "现有数据（{{count}} 项）",
    moreConflicts: "展开其余 {{count}} 项",
    required: "必选",
    spaceRequired: "需要空间",
    spaceFree: "可用空间",
    noSpace: "目标磁盘空间不足。",
    warning: "警告",
    nothingSelected: "当前没有选中任何可恢复的内容，因此没有可确认的项目。",
  },
  apply: {
    confirm: "替换所选数据？",
    action: "替换所选内容",
    replaceNote: "现有文件与目录会重命名为 .whbak-<时间戳>，再由备份包替换。",
    applying: "正在恢复…",
    cancelling: "正在取消…",
  },
  report: {
    applied: "已恢复",
    skipped: "已跳过",
    backups: "原有数据（.whbak）",
    external: "接下来要做的事",
    restart: "重启应用",
  },
  cleanup: {
    title: "清理",
    preRestore: ".whbak 副本",
    tmp: "临时文件",
    history: "历史记录",
    all: "全部",
    confirm: "删除选中的文件？此操作无法撤销。",
    preRestoreAction: "删除 .whbak 副本",
    tmpAction: "删除临时文件",
    historyAction: "移除历史记录",
    allAction: "删除全部列出的项目",
    preRestoreHint: "只删除上一次恢复报告中列出的 .whbak 副本，备份包本身不会被删除。",
    done: "清理完成。",
    deleted: "清理完成，已删除 {{count}} 项。",
    failedCount: "有 {{count}} 项无法删除。",
  },
  project: {
    title: "项目数据库工作区",
    root: "项目目录",
    choose: "选择目录",
    empty: "尚未选择项目。",
    onlyWorkspace: "只备份项目的 .wh/db 工作区，不包含源码文件。",
    noWorkspace: "该项目还没有 .wh/db 工作区。",
    vaultNote: "数据库密码保存在数据目录中，不随项目备份携带。",
  },
  status: {
    done: "已完成",
    failed: "失败",
    cancelled: "已取消",
    phase: {
      idle: "空闲",
      plan: "规划中",
      prepare: "准备中",
      collect: "收集文件",
      write: "写入备份包",
      finalize: "收尾",
      read: "读取备份包",
      preflight: "检查中",
      apply: "恢复中",
      rewrite: "调整路径",
      report: "生成报告",
      cleanup: "清理中",
    },
  },
  error: {
    "not-found": "未找到备份包或目标目录。",
    "invalid-input": "请求缺少参数或参数无效。",
    "already-running": "已有备份任务在进行中。",
    "weak-password": "请使用至少 12 个字符的密码。",
    "confirmation-required": "请确认备份将包含已保存的凭据。",
    "wrong-password": "密码错误或备份包已损坏。",
    corrupt: "备份包已损坏或不完整。",
    "unsupported-version": "备份包由更新版本的应用生成。",
    "identifier-mismatch": "备份包属于其他应用构建。",
    "app-too-new": "备份包由更新版本的应用生成。",
    "too-large": "备份超出大小或文件数量上限。",
    "unsafe-path": "备份包包含不安全的路径。",
    "no-space": "目标磁盘剩余空间不足。",
    "credential-in-standard": "此标准备份包含凭据，请改用完整档。",
    "unsafe-sqlite-sidecar": "备份包包含不应恢复的 SQLite 日志文件。",
    busy: "数据库正被占用，请关闭使用它的程序后重试。",
    cancelled: "任务已取消。",
    "not-implemented": "此备份功能尚不可用。",
    io: "文件操作失败。",
    internal: "发生了意外错误。",
  },
};

export default backup;
