use std::path::{Path, PathBuf};

use crate::model::{AgentId, ContentForm, Item, ItemKind, Scope};

use super::common::{
    SKILL_FILE_NAME, discover_directory, discover_single_file, discover_skill_files,
    file_stem_name, format_skill, heading_section, md_file_name, reconcile_canonical_files,
    reconcile_described_files, reconcile_heading_sections, render_as_directory,
    render_as_single_file, with_description,
};
use super::subagent;
use super::{Agent, DiscoveredContent, McpConfigFormat, McpTarget, RenderedFile};

pub struct OpenCode;

const SCOPES: &[Scope] = &[Scope::Global, Scope::Project];
const KINDS: &[ItemKind] = &ItemKind::ALL;

/// OpenCode's documented global root is always XDG-style
/// (`$XDG_CONFIG_HOME/opencode` or `~/.config/opencode`), never macOS
/// Application Support — matching https://opencode.ai/docs/config/.
fn global_root() -> Option<PathBuf> {
    let config = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| crate::platform::home_dir().map(|h| h.join(".config")))?;
    Some(config.join("opencode"))
}

/// The config file names OpenCode 2 reads, in the order its CLI resolves them:
/// the project root wins over `.opencode/`, and `.jsonc` wins over `.json`
/// within one directory. When nothing exists the default is the root
/// `opencode.json`.
fn global_candidates(root: &Path) -> [PathBuf; 2] {
    [root.join("opencode.jsonc"), root.join("opencode.json")]
}

fn project_candidates(project_root: &Path) -> [PathBuf; 4] {
    let dot = project_root.join(".opencode");
    [
        project_root.join("opencode.jsonc"),
        project_root.join("opencode.json"),
        dot.join("opencode.jsonc"),
        dot.join("opencode.json"),
    ]
}

fn pick_existing(candidates: &[PathBuf], default: PathBuf) -> PathBuf {
    candidates
        .iter()
        .find(|path| path.is_file())
        .cloned()
        .unwrap_or(default)
}

/// Resolve OpenCode's shared config file for one scope.
///
/// Project: root `opencode.jsonc` → root `opencode.json` →
/// `.opencode/opencode.jsonc` → `.opencode/opencode.json`; when none exists the
/// default is the root `opencode.json` (this is what `opencode mcp add` does).
///
/// Global: `$XDG_CONFIG_HOME/opencode/opencode.jsonc` (or
/// `~/.config/opencode/opencode.jsonc`) → `opencode.json`.
fn config_file(scope: Scope, project_root: &Path) -> Option<PathBuf> {
    match scope {
        Scope::Global => {
            let root = global_root()?;
            Some(pick_existing(
                &global_candidates(&root),
                root.join("opencode.json"),
            ))
        }
        Scope::Project => Some(pick_existing(
            &project_candidates(project_root),
            project_root.join("opencode.json"),
        )),
    }
}

/// Skills/commands sit under `root()` for Global, but need the `.opencode/`
/// prefix for Project — `root()` is the bare project so `AGENTS.md` lands at
/// the project root (same asymmetry as Codex) while the shared config and the
/// skill/command directories sit under `.opencode/`.
fn skills_dir(scope: Scope) -> PathBuf {
    match scope {
        Scope::Global => PathBuf::from("skills"),
        Scope::Project => PathBuf::from(".opencode/skills"),
    }
}

fn commands_dir(scope: Scope) -> PathBuf {
    match scope {
        Scope::Global => PathBuf::from("commands"),
        Scope::Project => PathBuf::from(".opencode/commands"),
    }
}

impl Agent for OpenCode {
    fn id(&self) -> AgentId {
        AgentId::OpenCode
    }

    fn display_name(&self) -> &'static str {
        "OpenCode"
    }

    fn supported_scopes(&self) -> &'static [Scope] {
        SCOPES
    }

    fn supported_kinds(&self) -> &'static [ItemKind] {
        KINDS
    }

    fn root(&self, scope: Scope, project_root: &Path) -> Option<PathBuf> {
        match scope {
            // `?`, never a `.` fallback: with no resolvable home/config dir the
            // global scope is skipped rather than writing into cwd.
            Scope::Global => global_root(),
            Scope::Project => Some(project_root.to_path_buf()),
        }
    }

    fn render(
        &self,
        kind: ItemKind,
        items: &[Item],
        scope: Scope,
        _existing_form: Option<ContentForm>,
    ) -> Vec<RenderedFile> {
        match kind {
            ItemKind::Skill => render_as_directory(
                skills_dir(scope),
                scope,
                items,
                |item| format!("{}/{SKILL_FILE_NAME}", item.name()),
                format_skill,
            ),
            ItemKind::Command => render_as_directory(
                commands_dir(scope),
                scope,
                items,
                md_file_name,
                with_description,
            ),
            // Project `AGENTS.md` is shared with Codex (one managed region).
            // `plan::item_targets_agent` writes the union of Codex+OpenCode
            // rules so a multi-agent sync does not clobber either side.
            ItemKind::Rule => {
                render_as_single_file(PathBuf::from("AGENTS.md"), scope, items, |item| {
                    heading_section(item, "##")
                })
            }
            ItemKind::Subagent => subagent::render_opencode(items, scope),
        }
    }

    fn discover_existing(
        &self,
        kind: ItemKind,
        scope: Scope,
        project_root: &Path,
    ) -> Vec<DiscoveredContent> {
        let Some(root) = self.root(scope, project_root) else {
            return Vec::new();
        };
        match kind {
            ItemKind::Skill => discover_skill_files(&root.join(skills_dir(scope)), scope),
            ItemKind::Command => discover_directory(&root.join(commands_dir(scope)), scope, "md"),
            ItemKind::Rule => discover_single_file(&root.join("AGENTS.md"), scope),
            ItemKind::Subagent => subagent::discover_opencode(self, scope, project_root),
        }
    }

    fn reconcile_existing(&self, kind: ItemKind, scope: Scope, project_root: &Path) -> Vec<Item> {
        match kind {
            ItemKind::Skill => reconcile_canonical_files(self, kind, scope, project_root),
            ItemKind::Command => {
                reconcile_described_files(self, kind, scope, project_root, file_stem_name)
            }
            ItemKind::Rule => reconcile_heading_sections(self, kind, scope, project_root, "##"),
            ItemKind::Subagent => subagent::reconcile_opencode(self, scope, project_root),
        }
    }

    fn mcp_target(&self, scope: Scope, project_root: &Path) -> Option<McpTarget> {
        // Shared settings file (model, permissions, …). Merge only rewrites
        // `mcp.servers` — same blast-radius caution as Claude's global
        // `~/.claude.json`, and it keeps `mcp.timeout` and other `mcp`
        // siblings intact. OpenCode accepts JSONC, so an existing
        // `opencode.jsonc` wins over `opencode.json`.
        let path = config_file(scope, project_root)?;
        Some(McpTarget {
            path,
            format: McpConfigFormat::OpenCodeJson {
                container_key: "mcp",
                servers_key: "servers",
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_prefers_a_root_jsonc_over_dot_opencode_files() {
        let project = tempfile::tempdir().unwrap();
        let dot = project.path().join(".opencode");
        std::fs::create_dir_all(&dot).unwrap();
        std::fs::write(project.path().join("opencode.jsonc"), "{}").unwrap();
        std::fs::write(dot.join("opencode.jsonc"), "{}").unwrap();
        std::fs::write(dot.join("opencode.json"), "{}").unwrap();

        let path = config_file(Scope::Project, project.path()).unwrap();
        assert_eq!(path, project.path().join("opencode.jsonc"));
    }

    #[test]
    fn project_falls_back_through_the_cli_order() {
        let project = tempfile::tempdir().unwrap();
        let dot = project.path().join(".opencode");
        std::fs::create_dir_all(&dot).unwrap();

        // A root `opencode.json` beats `.opencode/opencode.jsonc`.
        std::fs::write(project.path().join("opencode.json"), "{}").unwrap();
        std::fs::write(dot.join("opencode.jsonc"), "{}").unwrap();
        assert_eq!(
            config_file(Scope::Project, project.path()).unwrap(),
            project.path().join("opencode.json")
        );

        // A root `opencode.jsonc` beats everything else.
        std::fs::write(project.path().join("opencode.jsonc"), "{}").unwrap();
        assert_eq!(
            config_file(Scope::Project, project.path()).unwrap(),
            project.path().join("opencode.jsonc")
        );

        // With only `.opencode/` files left, `.jsonc` wins there.
        std::fs::remove_file(project.path().join("opencode.json")).unwrap();
        std::fs::remove_file(project.path().join("opencode.jsonc")).unwrap();
        std::fs::write(dot.join("opencode.json"), "{}").unwrap();
        assert_eq!(
            config_file(Scope::Project, project.path()).unwrap(),
            dot.join("opencode.jsonc")
        );

        // Then `.opencode/opencode.json`.
        std::fs::remove_file(dot.join("opencode.jsonc")).unwrap();
        assert_eq!(
            config_file(Scope::Project, project.path()).unwrap(),
            dot.join("opencode.json")
        );
    }

    #[test]
    fn project_defaults_to_root_opencode_json() {
        let project = tempfile::tempdir().unwrap();
        let path = config_file(Scope::Project, project.path()).unwrap();
        assert_eq!(path, project.path().join("opencode.json"));
    }

    #[test]
    fn global_candidates_prefer_jsonc() {
        let root = tempfile::tempdir().unwrap();
        let candidates = global_candidates(root.path());
        assert_eq!(candidates[0], root.path().join("opencode.jsonc"));
        assert_eq!(candidates[1], root.path().join("opencode.json"));

        std::fs::write(&candidates[1], "{}").unwrap();
        assert_eq!(
            pick_existing(&candidates, candidates[1].clone()),
            candidates[1]
        );
        std::fs::write(&candidates[0], "{}").unwrap();
        assert_eq!(
            pick_existing(&candidates, candidates[1].clone()),
            candidates[0]
        );
    }
}
