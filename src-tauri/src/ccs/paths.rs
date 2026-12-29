//! 路径解析：各 AI CLI 的配置目录/文件，以及 CC Switch 自身的数据位置。
//!
//! 所有「应用配置目录」的解析都必须经过这里，保证自定义目录覆盖对版本检测、
//! 切换写入全局生效。

use std::path::PathBuf;

use super::app_type::{AppType, ConfigFormat};
use super::settings;

/// Claude Desktop 的直连 profile 文件名（不含 `.json`）。
///
/// 与官方 cc-switch 的 `PROFILE_ID` 一致，保证 profile 能被 Claude Desktop 识别。
pub const CLAUDE_DESKTOP_PROFILE_ID: &str = "00000000-0000-4000-8000-000000157210";

/// 用户主目录（复用 MCP Hub 的实现，避免引入 dirs crate）。
pub fn home_dir() -> PathBuf {
    crate::mcphub::paths::home_dir()
}

/// 应用配置目录：优先用户自定义覆盖，否则为「主目录 / 默认相对目录」。
///
/// Claude Desktop 在 Windows 上位于 `%APPDATA%\Claude-3p\configLibrary`；
/// Qoder 与 WorkBuddy 的目录取决于设置里选择的版本。
pub fn config_dir(app: AppType) -> PathBuf {
    if let Some(override_dir) = settings::load().config_dir_override(app) {
        return PathBuf::from(override_dir);
    }
    let home = home_dir();
    match app {
        AppType::ClaudeDesktop if cfg!(target_os = "windows") => {
            home.join("AppData/Roaming/Claude-3p/configLibrary")
        }
        AppType::Qoder => {
            let dir = if settings::load().qoder_edition() == "cn" {
                ".qoder-cn"
            } else {
                ".qoder"
            };
            home.join(dir)
        }
        AppType::WorkBuddy => {
            let dir = if settings::load().workbuddy_edition() == "cn" {
                ".workbuddy"
            } else {
                ".workbuddy-ai"
            };
            home.join(dir)
        }
        _ => home.join(app.meta().default_dir),
    }
}

/// Claude Desktop 的直连 profile 文件。
pub fn claude_desktop_profile_file() -> PathBuf {
    config_dir(AppType::ClaudeDesktop).join(format!("{CLAUDE_DESKTOP_PROFILE_ID}.json"))
}

/// 应用主配置文件的完整路径。
///
/// 对 OpenCode 会探测现存的 `.jsonc` / `.json`；Claude Desktop 使用固定的 profile
/// 文件；其余应用按 `AppMeta.config_file` 解析。
pub fn config_file(app: AppType) -> PathBuf {
    match app {
        AppType::OpenCode => resolve_opencode_file(&config_dir(app)),
        AppType::ClaudeDesktop => claude_desktop_profile_file(),
        _ => match app.meta().config_file {
            Some(name) => config_dir(app).join(name),
            None => config_dir(app),
        },
    }
}

/// OpenCode 配置文件：优先已存在的 `opencode.jsonc`，其次 `opencode.json`，
/// 都不存在时默认 `opencode.json`。
pub fn resolve_opencode_file(dir: &std::path::Path) -> PathBuf {
    let jsonc = dir.join("opencode.jsonc");
    if jsonc.exists() {
        return jsonc;
    }
    dir.join("opencode.json")
}

/// Gemini CLI 的环境文件（`<dir>/.env`）。
pub fn gemini_env_file(app: AppType) -> PathBuf {
    config_dir(app).join(".env")
}

/// 解析某个「逻辑目标文件」的实际路径（target key 见 plan §6.4）。
///
/// - `main`：应用主配置文件
/// - Gemini：`settings`（settings.json）与 `env`（.env）
/// - Codex：`main`（config.toml）与 `auth`（auth.json）
/// - Claude Desktop：`profile`
/// - Pi / OMP：`models`
/// - Agy：`gateway`（config/config.json）
pub fn target_file(app: AppType, target_key: &str) -> PathBuf {
    match (app, target_key) {
        (AppType::ClaudeDesktop, "profile") => claude_desktop_profile_file(),
        (AppType::Gemini, "settings") => config_dir(app).join("settings.json"),
        (AppType::Gemini, "env") => gemini_env_file(app),
        (AppType::Codex, "auth") => config_dir(app).join("auth.json"),
        (AppType::Pi, "models") => config_dir(app).join("models.json"),
        (AppType::Omp, "models") => config_dir(app).join("models.yml"),
        (AppType::Agy, "gateway") => config_dir(app).join("config").join("config.json"),
        _ => config_file(app),
    }
}

/// 解析某个目标文件的格式。
///
/// 同一应用的多个目标文件格式可能不同（Codex 的 auth.json、Gemini 的 .env）。
pub fn target_format(app: AppType, target_key: &str) -> ConfigFormat {
    match (app, target_key) {
        (AppType::ClaudeDesktop, "profile") => ConfigFormat::Json,
        (AppType::Gemini, "env") => ConfigFormat::Env,
        (AppType::Gemini, "settings") => ConfigFormat::Json,
        (AppType::Codex, "auth") => ConfigFormat::Json,
        (AppType::OpenCode, _) => ConfigFormat::Jsonc,
        (AppType::Pi, "models") => ConfigFormat::Json,
        (AppType::Omp, "models") => ConfigFormat::Yaml,
        (AppType::Agy, "gateway") => ConfigFormat::Json,
        _ => app.meta().format,
    }
}

/// Claude Code 的全局文件 `~/.claude.json`（onboarding 状态等）。
///
/// 该文件固定在主目录下，不随 Claude 配置目录覆盖而改变。
pub fn claude_global_file() -> PathBuf {
    home_dir().join(".claude.json")
}

/// CC Switch 自身的数据目录（`<app data dir>/ccs`）。
pub fn store_dir() -> PathBuf {
    crate::config::dir().join("ccs")
}

/// 供应商数据库文件（`<app data dir>/ccs/ccs.db`，SQLite）。
pub fn store_db() -> PathBuf {
    store_dir().join("ccs.db")
}

/// 旧的供应商 JSON 文件（`<app data dir>/ccs/providers.json`）。
///
/// 仅用于一次性迁移到 SQLite；迁移后会被改名为 `providers.json.migrated`。
pub fn legacy_store_file() -> PathBuf {
    store_dir().join("providers.json")
}

/// 官方预设播种标记文件（每个安装只播一次）。
pub fn seed_marker_file() -> PathBuf {
    store_dir().join("official-seeded")
}

/// 目录选择对话框的起始位置。
///
/// 优先该应用当前的配置目录（要改目录的人多半就站在那儿），目录不存在时退到
/// 用户主目录 —— 这个一定存在，好过让对话框停在一个不存在的位置上。
pub fn browse_start_dir(app: AppType) -> Option<PathBuf> {
    let dir = config_dir(app);
    if dir.is_dir() {
        return Some(dir);
    }
    let home = home_dir();
    home.is_dir().then_some(home)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opencode_prefers_existing_jsonc() {
        let tmp = std::env::temp_dir().join(format!("oc-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        std::fs::write(tmp.join("opencode.jsonc"), "{}").unwrap();
        assert!(resolve_opencode_file(&tmp).ends_with("opencode.jsonc"));
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn opencode_defaults_to_json() {
        let tmp = std::env::temp_dir().join(format!("oc2-{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        assert!(resolve_opencode_file(&tmp).ends_with("opencode.json"));
        std::fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn config_file_uses_meta_name() {
        assert!(config_file(AppType::Claude).ends_with("settings.json"));
        assert!(config_file(AppType::Codex).ends_with("config.toml"));
        assert!(config_file(AppType::Pi).ends_with("models.json"));
        assert!(config_file(AppType::Mcode).ends_with("config.yaml"));
        assert!(config_file(AppType::ZCode).ends_with("provider_config.json"));
    }

    #[test]
    fn claude_desktop_uses_the_config_library() {
        let file = target_file(AppType::ClaudeDesktop, "profile");
        assert!(file.ends_with(format!("{CLAUDE_DESKTOP_PROFILE_ID}.json")));
        assert!(file
            .parent()
            .unwrap()
            .ends_with(std::path::Path::new("Claude-3p/configLibrary")));
    }

    /// Qoder and WorkBuddy swap their directory with the edition selected in
    /// Settings; either edition must resolve to one of the two known folders.
    #[test]
    fn edition_apps_resolve_one_of_the_known_directories() {
        let qoder = config_dir(AppType::Qoder);
        assert!(
            qoder.ends_with(".qoder") || qoder.ends_with(".qoder-cn"),
            "{}",
            qoder.display()
        );
        let workbuddy = config_dir(AppType::WorkBuddy);
        assert!(
            workbuddy.ends_with(".workbuddy") || workbuddy.ends_with(".workbuddy-ai"),
            "{}",
            workbuddy.display()
        );
    }

    #[test]
    fn target_files_follow_frozen_keys() {
        assert!(target_file(AppType::Codex, "auth").ends_with("auth.json"));
        assert!(target_file(AppType::Gemini, "env").ends_with(".env"));
        assert!(target_file(AppType::Pi, "models").ends_with("models.json"));
        assert!(target_file(AppType::Omp, "models").ends_with("models.yml"));
        assert!(target_file(AppType::Agy, "gateway").ends_with("config.json"));
        assert!(target_file(AppType::ClaudeDesktop, "profile")
            .ends_with(format!("{CLAUDE_DESKTOP_PROFILE_ID}.json")));
    }

    #[test]
    fn target_formats_follow_frozen_keys() {
        assert_eq!(target_format(AppType::Gemini, "env"), ConfigFormat::Env);
        assert_eq!(
            target_format(AppType::Gemini, "settings"),
            ConfigFormat::Json
        );
        assert_eq!(target_format(AppType::Codex, "auth"), ConfigFormat::Json);
        assert_eq!(target_format(AppType::Codex, "main"), ConfigFormat::Toml);
        assert_eq!(
            target_format(AppType::OpenCode, "main"),
            ConfigFormat::Jsonc
        );
        assert_eq!(target_format(AppType::Qoder, "main"), ConfigFormat::Jsonc);
        assert_eq!(target_format(AppType::Omp, "models"), ConfigFormat::Yaml);
        assert_eq!(target_format(AppType::Claude, "main"), ConfigFormat::Json);
    }

    #[test]
    fn every_app_resolves_a_target_path() {
        for app in AppType::ALL {
            let key = match app {
                AppType::ClaudeDesktop => "profile",
                AppType::Pi | AppType::Omp => "models",
                AppType::Agy => "gateway",
                _ => "main",
            };
            let file = target_file(app, key);
            assert!(
                file.file_name().is_some(),
                "{} did not resolve to a file",
                app.as_str()
            );
        }
    }

    /// 对话框起始位置要么是该应用的配置目录，要么退到主目录 —— 不能停在一个
    /// 不存在的位置（Windows 的目录选择器会忽略不存在的路径）。
    #[test]
    fn browse_start_dir_is_an_existing_directory() {
        for app in AppType::ALL {
            if let Some(dir) = browse_start_dir(app) {
                assert!(
                    dir.is_dir(),
                    "{}: {} is not a directory",
                    app.as_str(),
                    dir.display()
                );
            }
        }
    }
}
