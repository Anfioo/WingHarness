//! 各应用的供应商投影器。
//!
//! 每个应用提供两部分能力：
//! - [`is_floor_path`]：判断某目标文件中某个键路径是否为「关键字段」（连接/鉴权/
//!   模型，归供应商所有）。切换引擎读取现有配置后，用它生成清除操作。
//! - [`project`]：把供应商行（settings_config）翻译成一组「逻辑目标文件 + 操作」。
//!
//! 绝大多数应用只有 `main` 一个目标文件；Gemini 同时写 `settings`（settings.json）
//! 和 `env`（.env），Codex 另有 `auth`（auth.json），Claude Desktop 写 `profile`，
//! Pi/OMP 写 `models`，Agy 写 `gateway`。
//!
//! 设计为纯逻辑，不触碰文件系统，便于单元测试；本模块负责按 [`AppType`] 分派。

pub mod agy;
pub mod claude;
pub mod claude_desktop;
pub mod codebuddy;
pub mod codex;
pub mod copilot;
pub mod dsh;
pub mod gemini;
pub mod grok;
pub mod hermes;
pub mod kimi;
pub mod mcode;
pub mod omp;
pub mod openclaw;
pub mod opencode;
pub mod pi;
pub mod qoder;
pub mod workbuddy;
pub mod zcode;

use crate::ccs::app_type::AppType;
use crate::ccs::patch::{self, PatchOp};
use crate::ccs::paths;
use crate::ccs::provider::{Provider, ProviderMeta};

/// 从某应用的 live 配置读到的一条现有供应商。
#[derive(Debug, Clone)]
pub struct LiveProvider {
    pub id: String,
    pub name: String,
    pub settings_config: serde_json::Value,
    pub meta: Option<ProviderMeta>,
}

/// 递归把 JSON 对象展开成「叶子路径 → set」操作。
///
/// 供 settings_config 直接就是目标文件结构的应用（Codex / Grok / Hermes 等）使用。
pub fn flatten_config(value: &serde_json::Value) -> Vec<PatchOp> {
    let mut ops = Vec::new();
    flatten_into(&[], value, &mut ops);
    ops
}

fn flatten_into(prefix: &[String], value: &serde_json::Value, ops: &mut Vec<PatchOp>) {
    match value {
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                let mut path = prefix.to_vec();
                path.push(k.clone());
                flatten_into(&path, v, ops);
            }
        }
        other => {
            let path_ref: Vec<&str> = prefix.iter().map(|s| s.as_str()).collect();
            ops.push(PatchOp::set(&path_ref, other.clone()));
        }
    }
}

/// 一个逻辑目标文件上的投影操作。
#[derive(Debug, Clone)]
pub struct FileTarget {
    /// 逻辑目标文件标识（`main` / Gemini 的 `settings`、`env` / Codex 的 `auth` /
    /// Claude Desktop 的 `profile` / Pi、OMP 的 `models` / Agy 的 `gateway`）。
    pub key: String,
    /// 该文件上的设置操作（`raw` 为 `Some` 时忽略）。
    pub ops: Vec<PatchOp>,
    /// 直接整写该文件的原始内容（如 Codex 的 auth.json）。
    pub raw: Option<String>,
}

impl FileTarget {
    pub fn main_target(ops: Vec<PatchOp>) -> Self {
        FileTarget {
            key: "main".to_string(),
            ops,
            raw: None,
        }
    }

    pub fn new(key: &str, ops: Vec<PatchOp>) -> Self {
        FileTarget {
            key: key.to_string(),
            ops,
            raw: None,
        }
    }

    /// 整写目标文件为 `content`（不做 floor 清除与合并）。
    pub fn raw(key: &str, content: String) -> Self {
        FileTarget {
            key: key.to_string(),
            ops: Vec::new(),
            raw: Some(content),
        }
    }
}

/// 判断某应用、某目标文件中，`path` 是否为关键字段（切换时应清除）。
pub fn is_floor_path(app: AppType, target_key: &str, path: &[String]) -> bool {
    match app {
        AppType::Claude => claude::is_floor_path(path),
        AppType::ClaudeDesktop => claude_desktop::is_floor_path(path),
        AppType::Codex => codex::is_floor_path(path),
        AppType::Gemini => gemini::is_floor_path(target_key, path),
        AppType::GrokBuild => grok::is_floor_path(path),
        AppType::OpenCode => opencode::is_floor_path(path),
        AppType::OpenClaw => openclaw::is_floor_path(path),
        AppType::Hermes => hermes::is_floor_path(path),
        AppType::Pi => pi::is_floor_path(path),
        AppType::Mcode => mcode::is_floor_path(path),
        AppType::Kimi => kimi::is_floor_path(path),
        AppType::Dsh => dsh::is_floor_path(path),
        AppType::Agy => agy::is_floor_path(path),
        AppType::Omp => omp::is_floor_path(path),
        AppType::Copilot => copilot::is_floor_path(path),
        AppType::WorkBuddy => workbuddy::is_floor_path(path),
        AppType::Codebuddy => codebuddy::is_floor_path(path),
        AppType::ZCode => zcode::is_floor_path(path),
        AppType::Qoder => qoder::is_floor_path(path),
    }
}

/// 把供应商投影成一组目标文件操作。
pub fn project(app: AppType, provider: &Provider) -> Result<Vec<FileTarget>, String> {
    match app {
        AppType::Claude => Ok(vec![FileTarget::main_target(claude::project(provider)?)]),
        AppType::ClaudeDesktop => Ok(vec![FileTarget::new(
            "profile",
            claude_desktop::project(provider)?,
        )]),
        AppType::Codex => codex::project(provider),
        AppType::Gemini => gemini::project(provider),
        AppType::GrokBuild => Ok(vec![FileTarget::main_target(grok::project(provider)?)]),
        AppType::OpenCode => Ok(vec![FileTarget::main_target(opencode::project(provider)?)]),
        AppType::OpenClaw => Ok(vec![FileTarget::main_target(openclaw::project(provider)?)]),
        AppType::Hermes => Ok(vec![FileTarget::main_target(hermes::project(provider)?)]),
        AppType::Pi => Ok(vec![FileTarget::new("models", pi::project(provider)?)]),
        AppType::Mcode => Ok(vec![FileTarget::main_target(mcode::project(provider)?)]),
        AppType::Kimi => Ok(vec![FileTarget::main_target(kimi::project(provider)?)]),
        AppType::Dsh => Ok(vec![FileTarget::main_target(dsh::project(provider)?)]),
        AppType::Agy => Ok(vec![FileTarget::new("gateway", agy::project(provider)?)]),
        AppType::Omp => Ok(vec![FileTarget::new("models", omp::project(provider)?)]),
        AppType::Copilot => Ok(vec![FileTarget::main_target(copilot::project(provider)?)]),
        AppType::WorkBuddy => Ok(vec![FileTarget::main_target(workbuddy::project(provider)?)]),
        AppType::Codebuddy => Ok(vec![FileTarget::main_target(codebuddy::project(provider)?)]),
        AppType::ZCode => Ok(vec![FileTarget::main_target(zcode::project(provider)?)]),
        AppType::Qoder => Ok(vec![FileTarget::main_target(qoder::project(provider)?)]),
    }
}

/// 删除某供应商在应用配置中的节点（累加式应用）。
///
/// 切换式应用没有「节点」概念，返回 `Ok(())`；无法判定节点的应用也只返回
/// `Ok(())`，调用方会继续删除数据库行。
pub fn remove_provider(app: AppType, provider_id: &str) -> Result<(), String> {
    match app {
        AppType::Claude => claude::remove_provider(provider_id),
        AppType::ClaudeDesktop => claude_desktop::remove_provider(provider_id),
        AppType::Codex => codex::remove_provider(provider_id),
        AppType::Gemini => gemini::remove_provider(provider_id),
        AppType::GrokBuild => grok::remove_provider(provider_id),
        AppType::OpenCode => opencode::remove_provider(provider_id),
        AppType::OpenClaw => openclaw::remove_provider(provider_id),
        AppType::Hermes => hermes::remove_provider(provider_id),
        AppType::Pi => pi::remove_provider(provider_id),
        AppType::Mcode => mcode::remove_provider(provider_id),
        AppType::Kimi => kimi::remove_provider(provider_id),
        AppType::Dsh => dsh::remove_provider(provider_id),
        AppType::Agy => agy::remove_provider(provider_id),
        AppType::Omp => omp::remove_provider(provider_id),
        AppType::Copilot => copilot::remove_provider(provider_id),
        AppType::WorkBuddy => workbuddy::remove_provider(provider_id),
        AppType::Codebuddy => codebuddy::remove_provider(provider_id),
        AppType::ZCode => zcode::remove_provider(provider_id),
        AppType::Qoder => qoder::remove_provider(provider_id),
    }
}

/// 从应用 live 配置读取全部供应商。
pub fn read_live(app: AppType) -> Result<Vec<LiveProvider>, String> {
    super::live::read_live(app)
}

/// 从应用 live 配置读取一条「默认」供应商（切换式应用）。
pub fn read_live_default(app: AppType) -> Result<Option<Provider>, String> {
    super::live::read_live_default(app)
}

/// 所有目标文件写完后执行的应用专属钩子。
///
/// 目前只有 Claude Desktop 需要同步 `_meta.json`；其余应用为空操作。
pub fn post_apply(app: AppType, provider: &Provider) -> Result<(), String> {
    match app {
        AppType::ClaudeDesktop => claude_desktop::post_apply(provider),
        _ => Ok(()),
    }
}

/// 删除某个目标文件中的一个节点（供累加式应用的 `remove_provider` 使用）。
///
/// 文件不存在时视为已清理；写盘沿用切换引擎的原子写。
pub(crate) fn remove_node(app: AppType, target_key: &str, path: &[&str]) -> Result<(), String> {
    let file = paths::target_file(app, target_key);
    let existing = match std::fs::read_to_string(&file) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("Failed to read {}: {e}", file.display())),
    };
    let format = paths::target_format(app, target_key);
    let ops = vec![PatchOp::remove(path)];
    let content = patch::apply_for(format, &existing, &ops)?;
    super::switch::atomic_write(&file, &content)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_app_projects_without_error() {
        for app in AppType::ALL {
            // Every app tolerates the empty row the placeholder form produces,
            // except Claude Desktop: its direct profile needs a gateway.
            let provider = if app == AppType::ClaudeDesktop {
                Provider::new(
                    "p1".into(),
                    "T".into(),
                    json!({
                        "env": {
                            "ANTHROPIC_BASE_URL": "https://example.test",
                            "ANTHROPIC_AUTH_TOKEN": "token"
                        }
                    }),
                )
            } else {
                Provider::new("p1".into(), "T".into(), json!({}))
            };
            let targets = project(app, &provider).unwrap();
            // Claude Desktop / Pi / OMP / Agy keep their dedicated target key.
            for target in targets {
                assert!(
                    !target.key.is_empty(),
                    "{} has an empty target key",
                    app.as_str()
                );
            }
        }
    }

    #[test]
    fn claude_desktop_rejects_a_row_without_env() {
        let provider = Provider::new("p1".into(), "T".into(), json!({}));
        let error = project(AppType::ClaudeDesktop, &provider).unwrap_err();
        assert!(
            error.contains("missing env configuration"),
            "unexpected error: {error}"
        );
    }

    #[test]
    fn stubs_do_not_report_floor_paths() {
        let path = vec!["provider".to_string(), "x".to_string()];
        assert!(!is_floor_path(AppType::Kimi, "main", &path));
        assert!(!is_floor_path(AppType::Qoder, "main", &path));
        assert!(!is_floor_path(AppType::ClaudeDesktop, "profile", &path));
    }

    /// Switch-style apps keep no provider node: removal must be a no-op that
    /// never touches the live file.
    #[test]
    fn switch_style_apps_remove_without_touching_files() {
        let switch_style = [
            AppType::Claude,
            AppType::ClaudeDesktop,
            AppType::Codex,
            AppType::Gemini,
            AppType::GrokBuild,
            AppType::Agy,
        ];
        for app in switch_style {
            assert!(!app.is_additive(), "{} is additive", app.as_str());
            remove_provider(app, "p1").unwrap();
        }
    }

    #[test]
    fn claude_project_uses_main_target() {
        let provider = Provider::new(
            "p1".into(),
            "T".into(),
            json!({ "env": { "ANTHROPIC_BASE_URL": "https://x" } }),
        );
        let targets = project(AppType::Claude, &provider).unwrap();
        assert_eq!(targets[0].key, "main");
    }
}
