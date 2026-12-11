//! 支持的 AI 编程 CLI 工具定义。
//!
//! 每个变体携带一份静态元数据（可执行命令、默认配置目录、配置文件名、是否累加式、
//! 默认是否可见），供路径解析、版本检测、切换引擎和设置页统一使用。

use serde::{Deserialize, Serialize};

/// 支持的 AI 编程 CLI 应用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AppType {
    /// Claude Code（Anthropic 官方 CLI）
    Claude,
    /// Claude Desktop（直连 profile）
    #[serde(rename = "claude-desktop")]
    ClaudeDesktop,
    /// OpenAI Codex CLI
    Codex,
    /// Google Gemini CLI
    Gemini,
    /// xAI Grok Build CLI
    GrokBuild,
    /// OpenCode
    OpenCode,
    /// OpenClaw
    OpenClaw,
    /// Hermes
    Hermes,
    /// Pi
    Pi,
    /// MiniMax Code
    Mcode,
    /// Kimi Code
    Kimi,
    /// DeepSeek Harness
    Dsh,
    /// Antigravity CLI
    Agy,
    /// Oh My Pi
    Omp,
    /// GitHub Copilot CLI
    Copilot,
    /// WorkBuddy
    WorkBuddy,
    /// CodeBuddy
    Codebuddy,
    /// ZCode
    ZCode,
    /// Qoder CLI
    Qoder,
}

/// 应用的静态元数据。
#[derive(Debug, Clone, Copy)]
pub struct AppMeta {
    /// 稳定的字符串标识（与 serde 序列化结果一致）。
    pub id: &'static str,
    /// 版本检测时执行的命令名；没有统一 CLI 的应用为 `None`。
    pub command: Option<&'static str>,
    /// 相对用户主目录的默认配置目录。
    pub default_dir: &'static str,
    /// 主配置文件名（相对配置目录）。路径特殊的应用可能为 `None`。
    pub config_file: Option<&'static str>,
    /// 配置文件格式。
    pub format: ConfigFormat,
    /// 是否为累加式（多供应商共存）。
    pub additive: bool,
    /// 全新安装时是否默认在主页面可见。
    pub default_visible: bool,
}

/// 配置文件格式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConfigFormat {
    Json,
    Jsonc,
    Toml,
    Yaml,
    Env,
}

impl AppType {
    /// 全部支持的应用，按主页面展示顺序排列（与官方 `AppType::ALL` 一致）。
    pub const ALL: [AppType; 19] = [
        AppType::Claude,
        AppType::ClaudeDesktop,
        AppType::Codex,
        AppType::Gemini,
        AppType::GrokBuild,
        AppType::OpenCode,
        AppType::OpenClaw,
        AppType::Hermes,
        AppType::Pi,
        AppType::Mcode,
        AppType::Kimi,
        AppType::Dsh,
        AppType::Agy,
        AppType::Omp,
        AppType::Copilot,
        AppType::WorkBuddy,
        AppType::Codebuddy,
        AppType::ZCode,
        AppType::Qoder,
    ];

    /// 返回该应用的静态元数据。
    pub fn meta(self) -> AppMeta {
        match self {
            AppType::Claude => AppMeta {
                id: "claude",
                command: Some("claude"),
                default_dir: ".claude",
                config_file: Some("settings.json"),
                format: ConfigFormat::Json,
                additive: false,
                default_visible: true,
            },
            AppType::ClaudeDesktop => AppMeta {
                id: "claude-desktop",
                command: None,
                default_dir: ".config/Claude-3p/configLibrary",
                config_file: None,
                format: ConfigFormat::Json,
                additive: false,
                default_visible: true,
            },
            AppType::Codex => AppMeta {
                id: "codex",
                command: Some("codex"),
                default_dir: ".codex",
                config_file: Some("config.toml"),
                format: ConfigFormat::Toml,
                additive: false,
                default_visible: true,
            },
            AppType::Gemini => AppMeta {
                id: "gemini",
                command: Some("gemini"),
                default_dir: ".gemini",
                config_file: Some("settings.json"),
                format: ConfigFormat::Json,
                additive: false,
                default_visible: true,
            },
            AppType::GrokBuild => AppMeta {
                id: "grokbuild",
                command: Some("grok"),
                default_dir: ".grok",
                config_file: Some("config.toml"),
                format: ConfigFormat::Toml,
                additive: false,
                default_visible: true,
            },
            AppType::OpenCode => AppMeta {
                id: "opencode",
                command: Some("opencode"),
                default_dir: ".config/opencode",
                config_file: Some("opencode.json"),
                format: ConfigFormat::Jsonc,
                additive: true,
                default_visible: true,
            },
            AppType::OpenClaw => AppMeta {
                id: "openclaw",
                command: Some("openclaw"),
                default_dir: ".openclaw",
                config_file: Some("openclaw.json"),
                format: ConfigFormat::Json,
                additive: true,
                default_visible: true,
            },
            AppType::Hermes => AppMeta {
                id: "hermes",
                command: Some("hermes"),
                default_dir: ".hermes",
                config_file: Some("config.yaml"),
                format: ConfigFormat::Yaml,
                additive: true,
                default_visible: true,
            },
            AppType::Pi => AppMeta {
                id: "pi",
                command: Some("pi"),
                default_dir: ".pi/agent",
                config_file: Some("models.json"),
                format: ConfigFormat::Json,
                additive: true,
                default_visible: true,
            },
            AppType::Mcode => AppMeta {
                id: "mcode",
                command: Some("mcode"),
                default_dir: ".minimax",
                config_file: Some("config.yaml"),
                format: ConfigFormat::Yaml,
                additive: true,
                default_visible: true,
            },
            AppType::Kimi => AppMeta {
                id: "kimi",
                command: Some("kimi"),
                default_dir: ".kimi-code",
                config_file: Some("config.toml"),
                format: ConfigFormat::Toml,
                additive: true,
                default_visible: true,
            },
            AppType::Dsh => AppMeta {
                id: "dsh",
                command: Some("dsh"),
                default_dir: ".dsh",
                config_file: Some("cordis.patch.yml"),
                format: ConfigFormat::Yaml,
                additive: true,
                default_visible: true,
            },
            AppType::Agy => AppMeta {
                id: "agy",
                command: Some("agy"),
                default_dir: ".gemini",
                config_file: Some("config/config.json"),
                format: ConfigFormat::Json,
                additive: false,
                default_visible: true,
            },
            AppType::Omp => AppMeta {
                id: "omp",
                command: Some("omp"),
                default_dir: ".omp/agent",
                config_file: Some("models.yml"),
                format: ConfigFormat::Yaml,
                additive: true,
                default_visible: true,
            },
            AppType::Copilot => AppMeta {
                id: "copilot",
                command: Some("copilot"),
                default_dir: ".copilot",
                config_file: Some("providers.json"),
                format: ConfigFormat::Json,
                additive: true,
                default_visible: true,
            },
            AppType::WorkBuddy => AppMeta {
                id: "workbuddy",
                command: None,
                default_dir: ".workbuddy",
                config_file: Some("models.json"),
                format: ConfigFormat::Json,
                additive: true,
                default_visible: true,
            },
            AppType::Codebuddy => AppMeta {
                id: "codebuddy",
                command: Some("codebuddy"),
                default_dir: ".codebuddy",
                config_file: Some("models.json"),
                format: ConfigFormat::Json,
                additive: true,
                default_visible: true,
            },
            AppType::ZCode => AppMeta {
                id: "zcode",
                command: None,
                default_dir: ".zcode",
                config_file: Some("v2/provider_config.json"),
                format: ConfigFormat::Json,
                additive: true,
                default_visible: true,
            },
            AppType::Qoder => AppMeta {
                id: "qoder",
                command: Some("qodercli"),
                default_dir: ".qoder",
                config_file: Some("settings.json"),
                // Qoder tolerates comments and trailing commas in settings.json.
                format: ConfigFormat::Jsonc,
                additive: true,
                default_visible: true,
            },
        }
    }

    /// 字符串标识。
    pub fn as_str(self) -> &'static str {
        self.meta().id
    }

    /// 是否累加式。
    pub fn is_additive(self) -> bool {
        self.meta().additive
    }

    /// 从字符串标识解析应用。
    pub fn from_str(s: &str) -> Option<AppType> {
        AppType::ALL.into_iter().find(|app| app.as_str() == s)
    }
}

impl std::fmt::Display for AppType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_round_trip() {
        let mut seen = std::collections::HashSet::new();
        for app in AppType::ALL {
            let id = app.as_str();
            assert!(seen.insert(id), "duplicate id {id}");
            assert_eq!(AppType::from_str(id), Some(app));
        }
    }

    #[test]
    fn serde_uses_official_ids() {
        let json = serde_json::to_string(&AppType::GrokBuild).unwrap();
        assert_eq!(json, "\"grokbuild\"");
        let json = serde_json::to_string(&AppType::ClaudeDesktop).unwrap();
        assert_eq!(json, "\"claude-desktop\"");
        let parsed: AppType = serde_json::from_str("\"opencode\"").unwrap();
        assert_eq!(parsed, AppType::OpenCode);
        let parsed: AppType = serde_json::from_str("\"claude-desktop\"").unwrap();
        assert_eq!(parsed, AppType::ClaudeDesktop);
    }

    #[test]
    fn all_apps_default_visible() {
        for app in AppType::ALL {
            assert!(app.meta().default_visible, "{} is hidden", app.as_str());
        }
    }

    #[test]
    fn config_formats_match_the_files_on_disk() {
        assert_eq!(AppType::OpenCode.meta().format, ConfigFormat::Jsonc);
        // Qoder's settings.json may contain comments and trailing commas.
        assert_eq!(AppType::Qoder.meta().format, ConfigFormat::Jsonc);
        assert!(!AppType::Agy.is_additive());
        // Copilot's bring-your-own-model cards are additive; only its official
        // login card is imported as a single entry.
        assert!(AppType::Copilot.is_additive());
        assert!(AppType::Qoder.is_additive());
    }

    #[test]
    fn apps_without_cli_have_no_command() {
        assert_eq!(AppType::ClaudeDesktop.meta().command, None);
        assert_eq!(AppType::WorkBuddy.meta().command, None);
        assert_eq!(AppType::ZCode.meta().command, None);
        assert_eq!(AppType::Claude.meta().command, Some("claude"));
    }
}
