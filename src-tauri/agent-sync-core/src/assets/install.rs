//! Selection-driven installation and materialization.
//!
//! Installation is split in two: `plan_install` reads the repository and
//! produces a side-effect-free [`InstallPlan`], and `apply_install` writes it
//! and records the `installMap`. Both are driven by the user's
//! [`InstalledSelection`] intersected with the install targets and each
//! asset's `supported_agents`.
//!
//! Two invariants matter more than anything else here:
//!
//! - an empty selection is a hard no-op — nothing is written and nothing is
//!   deleted;
//! - a file is only ever deleted after an explicit uninstall asked for it.
//!   This module never derives a delete from "the asset did not render".

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::adapters::common::{parse_frontmatter_value, split_frontmatter_block};
use crate::adapters::{self, Agent};
use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, AssetMeta, AssetState, AssetTree, BlockedFile,
    GlobalLocal, InstallFile, InstallMapEntry, InstallOutcome, InstallPlan, InstallWrite,
    InstalledSelection, InstalledTarget, InstalledTargetState, Result, TargetAvailability,
    TrustEntry, local, meta, repo, tree,
};
use crate::materialize::writer::{self, AgentManifest, ManifestKind, TrackedContent};
use crate::model::{AgentId, ContentForm, Frontmatter, Item, ItemKind, Scope};

/// A directory asset copies its whole tree. `installMap.files[].tracked` is
/// `whole`.
const FORM_DIRECTORY: &str = "directory";
/// A managed region spliced into a file the user also owns (`.cursorrules`,
/// `CLAUDE.md`); `tracked` is `region`, and the region belongs to the
/// `(agent, scope, file)` plan rather than to one asset.
const FORM_SINGLE_FILE: &str = "single-file";
/// One whole file per asset (a per-item rule/instruction path, or an agent
/// asset materialized as `<id>.md`); `tracked` is `whole`.
const FORM_WHOLE_FILE: &str = "whole-file";

fn internal(message: impl Into<String>) -> AgentSyncError {
    AgentSyncError::new(AgentSyncErrorCode::Internal, message)
}

fn selection_is_empty(selection: &InstalledSelection) -> bool {
    selection.skills.is_empty() && selection.mcp.is_empty() && selection.agents.is_empty()
}

fn parse_agent(value: &str) -> Option<AgentId> {
    AgentId::ALL
        .iter()
        .copied()
        .find(|agent| agent.as_str() == value)
}

fn scope_str(scope: Scope) -> &'static str {
    match scope {
        Scope::Global => "global",
        Scope::Project => "project",
    }
}

fn scope_from_str(value: &str) -> Option<Scope> {
    match value {
        "global" => Some(Scope::Global),
        "project" => Some(Scope::Project),
        _ => None,
    }
}

fn default_entry(kind: AssetKind, meta: &AssetMeta) -> String {
    meta.entry.clone().unwrap_or_else(|| match kind {
        AssetKind::Skill => "SKILL.md".to_string(),
        AssetKind::Agent => "AGENT.md".to_string(),
        AssetKind::Mcp => format!("{}.toml", meta.id),
    })
}

/// Plan an installation for the user's selection.
///
/// An empty selection returns an empty plan before the repository is even
/// opened: the default state of a fresh install must never touch an agent
/// directory.
pub fn plan_install(
    store_root: &Path,
    state_root: &Path,
    selection: &InstalledSelection,
    targets: &[String],
    project_root: Option<&Path>,
) -> Result<InstallPlan> {
    plan_install_with_ledger(
        store_root,
        state_root,
        selection,
        targets,
        project_root,
        &[],
        None,
    )
}

/// Plan an installation while considering the current install ledger.
///
/// The ledger matters in two places:
///
/// - a managed region is shared by every asset already installed into the same
///   `(agent, scope, project, file)`, so a new selection must re-render the
///   union instead of replacing the region with only the current selection;
/// - target-level records are additive: a plan never erases a target it did
///   not touch (target removal/deletion is deferred).
pub fn plan_install_with_ledger(
    store_root: &Path,
    _state_root: &Path,
    selection: &InstalledSelection,
    targets: &[String],
    project_root: Option<&Path>,
    install_map: &[InstallMapEntry],
    project_id: Option<&str>,
) -> Result<InstallPlan> {
    let mut plan = InstallPlan::default();
    if selection_is_empty(selection) {
        return Ok(plan);
    }

    repo::open(store_root)?;

    let scope = if project_root.is_some() {
        Scope::Project
    } else {
        Scope::Global
    };
    let project = project_root.unwrap_or_else(|| Path::new(""));
    let project_id = project_id.unwrap_or_default();
    let target_agents = normalize_targets(targets, &mut plan);
    if target_agents.is_empty() {
        // The preflight still reports which agents could receive the selected
        // assets. Without that, the UI would have no availability data and
        // would disable every agent, leaving the user unable to pick one.
        plan.warnings
            .push("no install targets are selected yet; pick at least one agent".to_string());
    }
    // Availability covers every agent, not only the currently selected set, so
    // adding or removing a target does not make the other targets look
    // unsupported.
    let availability_targets = AgentId::ALL.to_vec();

    for id in sorted_unique(&selection.skills) {
        plan_skill(
            store_root,
            &mut plan,
            id,
            &target_agents,
            &availability_targets,
            scope,
            project,
            project_id,
            install_map,
        )?;
    }
    for id in sorted_unique(&selection.agents) {
        plan_agent(
            store_root,
            &mut plan,
            id,
            &target_agents,
            &availability_targets,
            scope,
            project,
            project_id,
        )?;
    }

    coalesce_region_writes(&mut plan);
    merge_existing_regions(
        store_root,
        &mut plan,
        install_map,
        scope,
        project,
        project_id,
    )?;

    crate::assets::mcp_install::plan_mcp_selected(
        store_root,
        &selection.mcp,
        &target_agents,
        &availability_targets,
        scope,
        project,
        project_id,
        &mut plan,
    )?;

    finalize_write_actions(&mut plan);
    Ok(plan)
}

/// Classify one planned write against the target file: `create` when it does
/// not exist, `noop` when the bytes (or managed region) already match, and
/// `update` otherwise. The preflight uses this to show only real changes.
fn write_action(path: &Path, form: &str, contents: &[u8]) -> &'static str {
    if form == FORM_SINGLE_FILE {
        let text = String::from_utf8_lossy(contents);
        match writer::classify(path, ContentForm::SingleFile, &text) {
            writer::WriteAction::Create => "create",
            writer::WriteAction::Update => "update",
            writer::WriteAction::NoOp => "noop",
        }
    } else {
        match fs::read(path) {
            Ok(existing) if existing == contents => "noop",
            Ok(_) => "update",
            Err(_) => "create",
        }
    }
}

/// Recompute every write's action once the plan is final: coalescing and the
/// existing-region merge both replace `contents` after the write was pushed.
fn finalize_write_actions(plan: &mut InstallPlan) {
    for write in &mut plan.writes {
        write.action =
            write_action(Path::new(&write.path), &write.form, &write.contents).to_string();
    }
}

/// Add the assets already installed into a managed region to the region's
/// rendered content.
///
/// `coalesce_region_writes` only knows this plan's writes. Without this pass,
/// installing C into `.cursorrules` after A+B would replace the region with C
/// alone. Every contributor that is still `ready` is re-rendered from the
/// store; a contributor that is no longer ready blocks the region instead of
/// being silently dropped.
fn merge_existing_regions(
    store_root: &Path,
    plan: &mut InstallPlan,
    install_map: &[InstallMapEntry],
    scope: Scope,
    project_root: &Path,
    project_id: &str,
) -> Result<()> {
    // destination key -> (agent, scope string, project id, path)
    let mut destinations: BTreeMap<(String, String, String, String), (AgentId, String)> =
        BTreeMap::new();
    for write in &plan.writes {
        if write.form != FORM_SINGLE_FILE {
            continue;
        }
        destinations.insert(
            (
                write.agent.clone(),
                write.scope.clone(),
                write.project_id.clone(),
                write.path.clone(),
            ),
            (
                parse_agent(&write.agent)
                    .ok_or_else(|| internal(format!("unknown agent {:?}", write.agent)))?,
                write.manifest_key.clone(),
            ),
        );
    }
    if destinations.is_empty() {
        return Ok(());
    }

    let mut blocked: Vec<String> = Vec::new();
    for ((agent_name, scope_name, target_project, path), (agent_id, manifest_key)) in destinations {
        if scope_name != scope_str(scope) || target_project != project_id {
            continue;
        }
        let mut contributors: Vec<(AssetKind, String)> = plan
            .writes
            .iter()
            .filter(|write| {
                write.form == FORM_SINGLE_FILE
                    && write.agent == agent_name
                    && write.scope == scope_name
                    && write.project_id == target_project
                    && write.path == path
            })
            .map(|write| (write.asset_type, write.asset_id.clone()))
            .collect();

        for entry in install_map {
            if entry.asset_type != AssetKind::Skill {
                continue;
            }
            let contributes = entry.targets.iter().any(|target| {
                target.form == FORM_SINGLE_FILE
                    && target.agent == agent_name
                    && target.scope == scope_name
                    && target.project_id == target_project
                    && target.path == path
            });
            if contributes && !contributors.iter().any(|(_, id)| *id == entry.asset_id) {
                contributors.push((AssetKind::Skill, entry.asset_id.clone()));
            }
        }
        contributors.sort_by(|left, right| left.1.cmp(&right.1));
        contributors.dedup_by(|left, right| left.1 == right.1);

        // Render every contributor from the store, not from the ledger bytes.
        let mut parts: Vec<(String, Vec<u8>)> = Vec::new();
        let mut destination_blocked = false;
        for (kind, id) in &contributors {
            if *kind != AssetKind::Skill {
                continue;
            }
            match render_skill_region(store_root, id, agent_id, scope, project_root) {
                Ok(Some(contents)) => parts.push((id.clone(), contents)),
                Ok(None) => {
                    blocked.push(format!(
                        "skill/{id}: the asset is no longer ready, so the shared region {path} was not rewritten"
                    ));
                    destination_blocked = true;
                }
                Err(error) => return Err(error),
            }
        }
        if destination_blocked {
            // Drop this destination's writes: writing a partial union would
            // wipe the contributors we could not render.
            plan.writes.retain(|write| {
                !(write.form == FORM_SINGLE_FILE
                    && write.agent == agent_name
                    && write.scope == scope_name
                    && write.project_id == target_project
                    && write.path == path)
            });
            continue;
        }

        parts.sort_by(|left, right| left.0.cmp(&right.0));
        parts.dedup_by(|left, right| left.1 == right.1);
        let mut combined = Vec::new();
        for (position, (_, contents)) in parts.iter().enumerate() {
            if position > 0 {
                combined.extend_from_slice(b"\n\n");
            }
            combined.extend_from_slice(contents);
        }
        for write in plan.writes.iter_mut().filter(|write| {
            write.form == FORM_SINGLE_FILE
                && write.agent == agent_name
                && write.scope == scope_name
                && write.project_id == target_project
                && write.path == path
                && write.manifest_key == manifest_key
        }) {
            write.contents = combined.clone();
        }
    }

    for message in blocked {
        plan.blocked.push(BlockedFile {
            path: String::new(),
            reason: message,
        });
    }
    Ok(())
}

/// Re-render one skill's contribution to a single-file agent (a managed
/// region or a whole-file rule). `None` when the asset is not installable any
/// more.
fn render_skill_region(
    store_root: &Path,
    id: &str,
    agent_id: AgentId,
    scope: Scope,
    project_root: &Path,
) -> Result<Option<Vec<u8>>> {
    let Some(meta) = meta::read(store_root, AssetKind::Skill, id)? else {
        return Ok(None);
    };
    if meta.deleted || meta::state(store_root, &meta)? != AssetState::Ready {
        return Ok(None);
    }
    let collected = tree::collect_tree(store_root, AssetKind::Skill, id)?;
    let source_dir = store_root.join(tree::asset_dir_rel(AssetKind::Skill, id));
    let entry_path = source_dir.join(&collected.entry);
    let entry_text = fs::read_to_string(&entry_path).map_err(|source| {
        internal(format!(
            "cannot read the skill entry {}: {source}",
            entry_path.display()
        ))
    })?;
    let mut scratch = InstallPlan::default();
    let item = item_for_asset(&meta, ItemKind::Skill, &entry_text, &mut scratch)?;
    match render_skill_for_agent(
        agent_id,
        &meta,
        &item,
        &collected,
        &source_dir,
        scope,
        project_root,
        // A contributor to an existing managed region must render that same
        // region form, whatever else is on disk.
        Some(ContentForm::SingleFile),
    )? {
        SkillRender::Single { contents, .. } => Ok(Some(contents)),
        SkillRender::Directory { .. } => Ok(None),
        SkillRender::Skip(_) => Ok(None),
    }
}

/// A managed region is owned by the `(agent, scope, file)` plan, not by one
/// asset: several selected skills can render into the same `.cursorrules`.
/// Each contributing asset still gets its own `InstallWrite` so the install
/// map can record "this asset contributes to that file", but all of them carry
/// the same combined region — otherwise the second asset would look like a
/// conflicting write to the same path.
fn coalesce_region_writes(plan: &mut InstallPlan) {
    let mut groups: BTreeMap<(String, String, String, String), Vec<usize>> = BTreeMap::new();
    for (index, write) in plan.writes.iter().enumerate() {
        if write.form == FORM_SINGLE_FILE {
            groups
                .entry((
                    write.agent.clone(),
                    write.scope.clone(),
                    write.project_id.clone(),
                    write.manifest_key.clone(),
                ))
                .or_default()
                .push(index);
        }
    }

    for indices in groups.values() {
        if indices.len() < 2 {
            continue;
        }
        let mut parts: Vec<(String, Vec<u8>)> = indices
            .iter()
            .map(|&index| {
                (
                    plan.writes[index].asset_id.clone(),
                    plan.writes[index].contents.clone(),
                )
            })
            .collect();
        parts.sort_by(|left, right| left.0.cmp(&right.0));
        parts.dedup_by(|left, right| left.1 == right.1);

        let mut combined = Vec::new();
        for (position, (_, contents)) in parts.iter().enumerate() {
            if position > 0 {
                combined.extend_from_slice(b"\n\n");
            }
            combined.extend_from_slice(contents);
        }
        for &index in indices {
            plan.writes[index].contents = combined.clone();
        }
    }
}

fn sorted_unique(ids: &[String]) -> Vec<&String> {
    let mut ids: Vec<&String> = ids.iter().collect();
    ids.sort();
    ids.dedup();
    ids
}

fn normalize_targets(targets: &[String], plan: &mut InstallPlan) -> Vec<AgentId> {
    let mut out = Vec::new();
    for target in targets {
        match parse_agent(target) {
            Some(agent) => {
                if !out.contains(&agent) {
                    out.push(agent);
                }
            }
            None => plan
                .warnings
                .push(format!("unknown install target {target:?} — ignored")),
        }
    }
    out
}

/// Read metadata and require the derived state to be `ready`. Anything else
/// is skipped with a message: only a fully published asset is installable.
fn ready_meta(
    store_root: &Path,
    plan: &mut InstallPlan,
    kind: AssetKind,
    id: &str,
) -> Result<Option<AssetMeta>> {
    let Some(meta) = meta::read(store_root, kind, id)? else {
        plan.skipped.push(format!(
            "{}: the asset does not exist in the repository",
            asset_label(kind, id)
        ));
        return Ok(None);
    };
    if meta.deleted {
        plan.skipped.push(format!(
            "{}: the asset is marked deleted",
            asset_label(kind, id)
        ));
        return Ok(None);
    }
    match meta::state(store_root, &meta)? {
        AssetState::Ready => Ok(Some(meta)),
        state => {
            plan.skipped.push(format!(
                "{}: not installed because its state is {state:?}, not ready",
                asset_label(kind, id)
            ));
            Ok(None)
        }
    }
}

fn asset_label(kind: AssetKind, id: &str) -> String {
    format!("{}/{}", meta::kind_key(kind), id)
}

fn existing_form(
    agent: &dyn Agent,
    kind: ItemKind,
    scope: Scope,
    project_root: &Path,
) -> Option<ContentForm> {
    let discovered = agent.discover_existing(kind, scope, project_root);
    let has_dir = discovered
        .iter()
        .any(|item| item.form == ContentForm::Directory);
    let has_single = discovered
        .iter()
        .any(|item| item.form == ContentForm::SingleFile);
    match (has_dir, has_single) {
        (true, _) => Some(ContentForm::Directory),
        (false, true) => Some(ContentForm::SingleFile),
        (false, false) => None,
    }
}

/// Whether the rendered path is `<…>/<id>/<entry>` — the canonical directory
/// asset layout (Claude Code, OpenCode, Codex). Anything else is a one-file
/// destination: Cursor's `.mdc` rule, Copilot's `.instructions.md`, a legacy
/// `.cursorrules` region, and so on.
fn is_asset_directory_target(rendered: &Path, id: &str, entry: &str) -> bool {
    rendered.file_name().and_then(|name| name.to_str()) == Some(entry)
        && rendered
            .parent()
            .and_then(|parent| parent.file_name())
            .and_then(|name| name.to_str())
            == Some(id)
}

fn supported_agents_of(meta: &AssetMeta) -> Vec<AgentId> {
    if meta.supported_agents.is_empty() {
        AgentId::ALL.to_vec()
    } else {
        meta.supported_agents
            .iter()
            .filter_map(|name| parse_agent(name))
            .collect()
    }
}

fn yaml_string(value: Option<&serde_yaml_ng::Value>) -> Option<String> {
    match value? {
        serde_yaml_ng::Value::String(text) => Some(text.clone()),
        serde_yaml_ng::Value::Bool(value) => Some(value.to_string()),
        serde_yaml_ng::Value::Number(value) => Some(value.to_string()),
        _ => None,
    }
}

fn yaml_string_list(value: Option<&serde_yaml_ng::Value>) -> Vec<String> {
    match value {
        Some(serde_yaml_ng::Value::Sequence(items)) => items
            .iter()
            .filter_map(|item| match item {
                serde_yaml_ng::Value::String(text) => Some(text.clone()),
                serde_yaml_ng::Value::Bool(value) => Some(value.to_string()),
                serde_yaml_ng::Value::Number(value) => Some(value.to_string()),
                _ => None,
            })
            .collect(),
        Some(serde_yaml_ng::Value::String(text)) => text
            .split(',')
            .map(str::trim)
            .filter(|part| !part.is_empty())
            .map(String::from)
            .collect(),
        _ => Vec::new(),
    }
}

/// Build the canonical item used to render a single-file/region destination.
///
/// Directory-form agents never take this path: they copy the repository bytes
/// verbatim. A single-file agent gets a translated document, so the source
/// `SKILL.md` frontmatter is split off first and its known fields are carried
/// over; otherwise the rendered file would contain the source frontmatter
/// *and* the adapter's new frontmatter (a duplicate/invalid block) and lose
/// `applies_to`, `tags`, `tools` and native overlays.
fn item_for_asset(
    meta: &AssetMeta,
    kind: ItemKind,
    raw_entry: &str,
    plan: &mut InstallPlan,
) -> Result<Item> {
    let mut description = meta.description.clone();
    let mut applies_to = Vec::new();
    let mut tags = Vec::new();
    let mut tools = Vec::new();
    let mut native = BTreeMap::new();
    let mut body = raw_entry.to_string();

    match split_frontmatter_block(raw_entry)
        .and_then(|(frontmatter, rest)| parse_frontmatter_value(frontmatter).map(|v| (v, rest)))
    {
        Some((value, rest)) => {
            if description.is_empty() {
                description = yaml_string(value.get("description")).unwrap_or_default();
            }
            applies_to = yaml_string_list(value.get("applies_to"));
            tags = yaml_string_list(value.get("tags"));
            tools = yaml_string_list(value.get("tools"));
            if let Some(serde_yaml_ng::Value::Mapping(map)) = value.get("native") {
                for (key, value) in map {
                    if let Some(key) = key.as_str() {
                        native.insert(key.to_string(), value.clone());
                    }
                }
            }
            body = rest.trim().to_string();
        }
        None => {
            plan.warnings.push(format!(
                "{}/{}: the entry frontmatter could not be parsed; the single-file agent receives the body as-is",
                meta::kind_key(meta.kind),
                meta.id
            ));
        }
    }

    Item::new(
        kind,
        Frontmatter {
            name: meta.id.clone(),
            description,
            applies_to,
            tags,
            scope: vec![Scope::Global, Scope::Project],
            agents: supported_agents_of(meta),
            tools,
            native,
        },
        body,
    )
    .map_err(|error| internal(format!("cannot represent the asset {}: {error}", meta.id)))
}

fn push_write(
    plan: &mut InstallPlan,
    agent: AgentId,
    scope: Scope,
    project_id: &str,
    root: &Path,
    manifest_key: String,
    contents: Vec<u8>,
    asset_type: AssetKind,
    asset_id: &str,
    form: &str,
    tracked: &str,
) {
    let path = root.join(Path::new(&manifest_key));
    plan.writes.push(InstallWrite {
        agent: agent.as_str().to_string(),
        scope: scope_str(scope).to_string(),
        project_id: project_id.to_string(),
        path: path.to_string_lossy().into_owned(),
        form: form.to_string(),
        tracked: tracked.to_string(),
        action: String::new(),
        contents,
        asset_type,
        asset_id: asset_id.to_string(),
        manifest_key,
    });
}

fn record_target(
    plan: &mut InstallPlan,
    asset_type: AssetKind,
    asset_id: &str,
    agent: AgentId,
    in_supported_agents: bool,
    available: bool,
    reason: Option<String>,
) {
    plan.targets.push(TargetAvailability {
        asset_type,
        asset_id: asset_id.to_string(),
        agent: agent.as_str().to_string(),
        in_supported_agents,
        available,
        reason,
    });
}

enum SkillRender {
    Directory {
        relative_dir: PathBuf,
        files: Vec<(String, Vec<u8>)>,
    },
    Single {
        manifest_key: String,
        form: &'static str,
        tracked: &'static str,
        contents: Vec<u8>,
    },
    Skip(String),
}

/// Decide what one skill looks like for one agent.
///
/// Directory-form agents get the full tree. Single-file/whole-file agents get
/// the translated entry, but only when the skill has no attachments: with
/// attachments the agent is skipped entirely (Q2 B), never partially installed.
/// The form an agent/kind/scope/project pair already uses, taken from the
/// ledger. This keeps a dual-form agent (Cursor, Windsurf, Cline) on the shape
/// it was first installed with instead of re-deciding from whatever files
/// happen to exist later. Discovery is only the first-time hint.
fn preferred_form(
    kind: AssetKind,
    agent: AgentId,
    scope: Scope,
    project_id: &str,
    install_map: &[InstallMapEntry],
) -> Option<ContentForm> {
    for entry in install_map {
        if entry.asset_type != kind {
            continue;
        }
        for target in &entry.targets {
            if target.agent == agent.as_str()
                && target.scope == scope_str(scope)
                && target.project_id == project_id
            {
                return Some(match target.form.as_str() {
                    FORM_SINGLE_FILE => ContentForm::SingleFile,
                    _ => ContentForm::Directory,
                });
            }
        }
    }
    None
}

fn render_skill_for_agent(
    agent_id: AgentId,
    meta: &AssetMeta,
    item: &Item,
    collected: &AssetTree,
    source_dir: &Path,
    scope: Scope,
    project_root: &Path,
    form_preference: Option<ContentForm>,
) -> Result<SkillRender> {
    let agent = adapters::by_id(agent_id);
    if !agent.supported_kinds().contains(&ItemKind::Skill) {
        return Ok(SkillRender::Skip(format!(
            "skill/{}: {} does not support skills",
            meta.id,
            agent.display_name()
        )));
    }
    if agent.experimental_read_only() {
        return Ok(SkillRender::Skip(format!(
            "skill/{}: {} is experimental and read-only",
            meta.id,
            agent.display_name()
        )));
    }
    if !agent.supported_scopes().contains(&scope) {
        return Ok(SkillRender::Skip(format!(
            "skill/{}: {} does not support {} scope",
            meta.id,
            agent.display_name(),
            scope_str(scope)
        )));
    }
    let form =
        form_preference.or_else(|| existing_form(agent, ItemKind::Skill, scope, project_root));
    let rendered = agent.render(ItemKind::Skill, std::slice::from_ref(item), scope, form);
    let Some(file) = rendered.into_iter().next() else {
        return Ok(SkillRender::Skip(format!(
            "skill/{}: {} renders no skill destination",
            meta.id,
            agent.display_name()
        )));
    };

    if is_asset_directory_target(&file.relative_path, &meta.id, &collected.entry) {
        let Some(relative_dir) = file.relative_path.parent() else {
            return Ok(SkillRender::Skip(format!(
                "skill/{}: the rendered skill path has no directory",
                meta.id
            )));
        };
        let mut files = Vec::new();
        for asset_file in &collected.files {
            let source_path = source_dir.join(Path::new(&asset_file.relative_path));
            let bytes = fs::read(&source_path).map_err(|source| {
                internal(format!(
                    "cannot read the skill file {}: {source}",
                    source_path.display()
                ))
            })?;
            files.push((asset_file.relative_path.clone(), bytes));
        }
        return Ok(SkillRender::Directory {
            relative_dir: relative_dir.to_path_buf(),
            files,
        });
    }

    if collected.files.len() > 1 {
        return Ok(SkillRender::Skip(format!(
            "skill/{}: {} accepts a single file and this skill has {} attachment(s); skipped — install it to a directory-form agent, or edit supportedAgents to exclude {}",
            meta.id,
            agent.display_name(),
            collected.files.len() - 1,
            agent_id.as_str()
        )));
    }

    let (form, tracked) = match file.form {
        ContentForm::SingleFile => (FORM_SINGLE_FILE, "region"),
        ContentForm::Directory => (FORM_WHOLE_FILE, "whole"),
    };
    Ok(SkillRender::Single {
        manifest_key: writer::slash_path(&file.relative_path),
        form,
        tracked,
        contents: file.contents.into_bytes(),
    })
}

fn plan_skill(
    store_root: &Path,
    plan: &mut InstallPlan,
    id: &str,
    targets: &[AgentId],
    availability_targets: &[AgentId],
    scope: Scope,
    project_root: &Path,
    project_id: &str,
    install_map: &[InstallMapEntry],
) -> Result<()> {
    let Some(meta) = ready_meta(store_root, plan, AssetKind::Skill, id)? else {
        return Ok(());
    };

    let collected = tree::collect_tree(store_root, AssetKind::Skill, id)?;
    let source_dir = store_root.join(tree::asset_dir_rel(AssetKind::Skill, id));
    let entry_path = source_dir.join(&collected.entry);
    let entry_text = fs::read_to_string(&entry_path).map_err(|source| {
        internal(format!(
            "cannot read the skill entry {}: {source}",
            entry_path.display()
        ))
    })?;
    let mut item_plan = InstallPlan::default();
    let item = item_for_asset(&meta, ItemKind::Skill, &entry_text, &mut item_plan)?;
    plan.warnings.extend(item_plan.warnings);
    let supported = supported_agents_of(&meta);

    for agent_id in availability_targets {
        let selected = targets.contains(agent_id);
        let record = |plan: &mut InstallPlan,
                      in_supported_agents: bool,
                      available: bool,
                      reason: Option<String>| {
            record_target(
                plan,
                AssetKind::Skill,
                id,
                *agent_id,
                in_supported_agents,
                available,
                reason.clone(),
            );
            if selected && !available {
                if let Some(reason) = reason {
                    plan.skipped.push(reason);
                }
            }
        };

        if !supported.contains(agent_id) {
            let reason = format!(
                "skill/{id}: {} is not in this asset's supportedAgents; edit supportedAgents in the asset detail to include it",
                agent_id.as_str()
            );
            record(plan, false, false, Some(reason));
            continue;
        }
        let agent = adapters::by_id(*agent_id);
        if !agent.supported_kinds().contains(&ItemKind::Skill) {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "skill/{id}: {} does not support skills",
                    agent.display_name()
                )),
            );
            continue;
        }
        if agent.experimental_read_only() {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "skill/{id}: {} is experimental and read-only",
                    agent.display_name()
                )),
            );
            continue;
        }
        if !agent.supported_scopes().contains(&scope) {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "skill/{id}: {} does not support {} scope",
                    agent.display_name(),
                    scope_str(scope)
                )),
            );
            continue;
        }
        let Some(root) = agent.root(scope, project_root) else {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "skill/{id}: {} has no resolvable {} root on this machine",
                    agent.display_name(),
                    scope_str(scope)
                )),
            );
            continue;
        };

        let form_preference =
            preferred_form(AssetKind::Skill, *agent_id, scope, project_id, install_map);
        match render_skill_for_agent(
            *agent_id,
            &meta,
            &item,
            &collected,
            &source_dir,
            scope,
            project_root,
            form_preference,
        )? {
            SkillRender::Directory {
                relative_dir,
                files,
            } => {
                if selected {
                    for (relative, bytes) in files {
                        let manifest_key = writer::slash_path(&relative_dir.join(&relative));
                        push_write(
                            plan,
                            *agent_id,
                            scope,
                            project_id,
                            &root,
                            manifest_key,
                            bytes,
                            AssetKind::Skill,
                            id,
                            FORM_DIRECTORY,
                            "whole",
                        );
                    }
                }
                record(plan, true, true, None);
            }
            SkillRender::Single {
                manifest_key,
                form,
                tracked,
                contents,
            } => {
                if selected {
                    push_write(
                        plan,
                        *agent_id,
                        scope,
                        project_id,
                        &root,
                        manifest_key,
                        contents,
                        AssetKind::Skill,
                        id,
                        form,
                        tracked,
                    );
                }
                record(plan, true, true, None);
            }
            SkillRender::Skip(reason) => record(plan, true, false, Some(reason)),
        }
    }
    Ok(())
}

fn plan_agent(
    store_root: &Path,
    plan: &mut InstallPlan,
    id: &str,
    targets: &[AgentId],
    availability_targets: &[AgentId],
    scope: Scope,
    project_root: &Path,
    project_id: &str,
) -> Result<()> {
    let Some(meta) = ready_meta(store_root, plan, AssetKind::Agent, id)? else {
        return Ok(());
    };

    let collected = tree::collect_tree(store_root, AssetKind::Agent, id)?;
    let source_dir = store_root.join(tree::asset_dir_rel(AssetKind::Agent, id));
    let entry_path = source_dir.join(&collected.entry);
    let entry_bytes = fs::read(&entry_path).map_err(|source| {
        internal(format!(
            "cannot read the agent entry {}: {source}",
            entry_path.display()
        ))
    })?;
    // Only the item name matters here: every existing subagent adapter
    // renders one file named after it, and the entry bytes are copied
    // verbatim rather than re-rendered.
    let mut item_plan = InstallPlan::default();
    let item = item_for_asset(&meta, ItemKind::Subagent, "", &mut item_plan)?;
    plan.warnings.extend(item_plan.warnings);
    let supported = supported_agents_of(&meta);

    for agent_id in availability_targets {
        let selected = targets.contains(agent_id);
        let record = |plan: &mut InstallPlan,
                      in_supported_agents: bool,
                      available: bool,
                      reason: Option<String>| {
            record_target(
                plan,
                AssetKind::Agent,
                id,
                *agent_id,
                in_supported_agents,
                available,
                reason.clone(),
            );
            if selected && !available {
                if let Some(reason) = reason {
                    plan.skipped.push(reason);
                }
            }
        };

        if !supported.contains(agent_id) {
            let reason = format!(
                "agent/{id}: {} is not in this asset's supportedAgents; edit supportedAgents in the asset detail to include it",
                agent_id.as_str()
            );
            record(plan, false, false, Some(reason));
            continue;
        }
        let agent = adapters::by_id(*agent_id);
        if !agent.supported_kinds().contains(&ItemKind::Subagent) {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} does not support subagents",
                    agent.display_name()
                )),
            );
            continue;
        }
        if agent.experimental_read_only() {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} is experimental and read-only",
                    agent.display_name()
                )),
            );
            continue;
        }
        if !agent.supported_scopes().contains(&scope) {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} does not support {} scope",
                    agent.display_name(),
                    scope_str(scope)
                )),
            );
            continue;
        }
        let Some(root) = agent.root(scope, project_root) else {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} has no resolvable {} root on this machine",
                    agent.display_name(),
                    scope_str(scope)
                )),
            );
            continue;
        };

        let rendered = agent.render(
            ItemKind::Subagent,
            std::slice::from_ref(&item),
            scope,
            Some(ContentForm::Directory),
        );
        let Some(file) = rendered.into_iter().next() else {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} renders no subagent destination",
                    agent.display_name()
                )),
            );
            continue;
        };
        if file.relative_path.extension().and_then(|ext| ext.to_str()) != Some("md") {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} stores subagents as {}, which is not the markdown AGENT.md asset; skipped",
                    agent.display_name(),
                    file.relative_path.display()
                )),
            );
            continue;
        }
        // The same Q2 B policy as skills: a single-file subagent cannot carry
        // attachments, so skip it entirely rather than claim a partial install.
        if collected.files.len() > 1 {
            record(
                plan,
                true,
                false,
                Some(format!(
                    "agent/{id}: {} accepts a single file and this agent asset has {} attachment(s); skipped",
                    agent.display_name(),
                    collected.files.len() - 1
                )),
            );
            continue;
        }

        if selected {
            let manifest_key = writer::slash_path(&file.relative_path);
            push_write(
                plan,
                *agent_id,
                scope,
                project_id,
                &root,
                manifest_key,
                entry_bytes.clone(),
                AssetKind::Agent,
                id,
                FORM_WHOLE_FILE,
                "whole",
            );
        }
        record(plan, true, true, None);
    }
    Ok(())
}

/// Re-check every install-map target against this machine's files.
///
/// Read-only: a missing or modified file is reported, never deleted or
/// rewritten. The verifier only answers the question the page needs before a
/// reinstall or uninstall — "is what the ledger says still on disk?".
pub fn verify_installed(local: &GlobalLocal) -> Result<Vec<InstalledTargetState>> {
    let mut states = Vec::new();
    for entry in &local.install_map {
        for target in &entry.targets {
            let mut missing = false;
            let mut modified = false;
            for file in &target.files {
                if target.form == "mcp-object" {
                    match crate::assets::mcp_install::read_server_entry(
                        &target.agent,
                        &target.scope,
                        Path::new(&target.path),
                        &file.manifest_key,
                    ) {
                        Ok(Some(current)) => {
                            let key = crate::assets::mcp_install::server_manifest_key(&current);
                            if writer::content_digest(key.as_bytes()) != file.digest {
                                modified = true;
                            }
                        }
                        Ok(None) => missing = true,
                        Err(_) => modified = true,
                    }
                    continue;
                }

                let absolute = if target.form == FORM_DIRECTORY {
                    PathBuf::from(&target.path).join(&file.path)
                } else {
                    PathBuf::from(&target.path)
                };
                match fs::read(&absolute) {
                    Err(source) if source.kind() == std::io::ErrorKind::NotFound => {
                        missing = true;
                    }
                    Err(_) => modified = true,
                    Ok(bytes) => {
                        let digest = if file.tracked == "region" || target.form == FORM_SINGLE_FILE
                        {
                            let text = String::from_utf8_lossy(&bytes);
                            let region = writer::managed_region(&text).unwrap_or_default();
                            writer::content_digest(region.as_bytes())
                        } else {
                            writer::content_digest(&bytes)
                        };
                        if digest != file.digest {
                            modified = true;
                        }
                    }
                }
            }

            states.push(InstalledTargetState {
                asset_type: entry.asset_type,
                asset_id: entry.asset_id.clone(),
                agent: target.agent.clone(),
                scope: target.scope.clone(),
                project_id: target.project_id.clone(),
                path: target.path.clone(),
                form: target.form.clone(),
                status: if missing {
                    "missing".to_string()
                } else if modified {
                    "modified".to_string()
                } else {
                    "ok".to_string()
                },
                detail: None,
            });
        }
    }
    Ok(states)
}

/// Write an [`InstallPlan`] and update the asset-level ledger.
///
/// Directory trees go through [`writer::write_asset_tree`]; whole files and
/// managed regions go through [`crate::materialize::writer::write_item`], but
/// with the bytes variant of the manifest digest so a directory attachment
/// never has to round-trip through `String`.
pub fn apply_install(
    store_root: &Path,
    state_root: &Path,
    plan: &InstallPlan,
    local: &mut GlobalLocal,
    trust: Option<&TrustEntry>,
) -> Result<InstallOutcome> {
    // The pull path follows whatever source an asset was installed from; a
    // new entry with no history falls back to the global store.
    apply_install_with_source(
        store_root, state_root, state_root, plan, local, None, trust,
    )
}

/// The ledger source of one asset entry: the explicit request source, or the
/// entry already recorded for this asset, or the global store for a new one.
pub(crate) fn resolve_entry_source(
    existing: &[InstallMapEntry],
    source: Option<(&str, &str)>,
    kind: AssetKind,
    id: &str,
) -> (String, String) {
    if let Some((scope, project_id)) = source {
        return (scope.to_string(), project_id.to_string());
    }
    existing
        .iter()
        .find(|entry| entry.asset_type == kind && entry.asset_id == id)
        .map(|entry| {
            (
                entry.source_scope.clone(),
                entry.source_project_id.clone(),
            )
        })
        .unwrap_or_else(|| ("global".to_string(), String::new()))
}

/// As [`apply_install`], with an explicit manifest root.
///
/// The ledger (`global.local.json`) always derives from the canonical
/// `state_root`; the materialization manifests and staging live under
/// `manifest_root`. A project install passes
/// `<data dir>/agent-sync/state/projects/<projectId>`, so two projects that
/// install the same asset never share one manifest.
pub fn apply_install_in(
    store_root: &Path,
    state_root: &Path,
    manifest_root: &Path,
    plan: &InstallPlan,
    local: &mut GlobalLocal,
    source_scope: &str,
    source_project_id: &str,
    trust: Option<&TrustEntry>,
) -> Result<InstallOutcome> {
    apply_install_with_source(
        store_root,
        state_root,
        manifest_root,
        plan,
        local,
        Some((source_scope, source_project_id)),
        trust,
    )
}

fn apply_install_with_source(
    store_root: &Path,
    state_root: &Path,
    manifest_root: &Path,
    plan: &InstallPlan,
    local: &mut GlobalLocal,
    source: Option<(&str, &str)>,
    trust: Option<&TrustEntry>,
) -> Result<InstallOutcome> {
    let mut outcome = InstallOutcome {
        installed: Vec::new(),
        warnings: plan.warnings.clone(),
        blocked: Vec::new(),
        needs_confirm: false,
        trust: None,
        merge: Vec::new(),
    };
    if plan.writes.is_empty() && plan.mcp_writes.is_empty() {
        return Ok(outcome);
    }

    let repo_status = repo::open(store_root)?;
    let candidate = TrustEntry {
        remote: repo_status.remote.clone().unwrap_or_default(),
        commit: repo_status.head.clone().unwrap_or_default(),
        digest: plan_digest(plan),
    };
    // The trust gate only applies to a remote store: a purely local store has
    // no third party whose content could change underneath the user.
    if !candidate.remote.is_empty() && trust != Some(&candidate) {
        outcome.needs_confirm = true;
        outcome.trust = Some(candidate);
        return Ok(outcome);
    }

    let mut assets: Vec<AssetAccumulator> = Vec::new();
    let mut written: BTreeMap<String, (String, u64)> = BTreeMap::new();

    apply_directory_groups(
        store_root,
        manifest_root,
        plan,
        &mut assets,
        &mut written,
        &mut outcome,
    )?;
    apply_single_writes(
        store_root,
        manifest_root,
        plan,
        &mut assets,
        &mut written,
        &mut outcome,
    )?;

    // MCP is the same lifecycle: write shared config objects, record their
    // provenance in the v2 manifest and return their install-map targets.
    let mcp_entries = crate::assets::mcp_install::apply_mcp_writes(
        store_root,
        manifest_root,
        plan,
        source,
        &local.install_map,
        &mut outcome,
    )?;

    // Build the install-map entries, resolving each asset's version and
    // content digest from the repository metadata one final time.
    let mut installed = Vec::new();
    for asset in assets {
        if asset.targets.is_empty() {
            continue;
        }
        let meta = meta::read(store_root, asset.asset_type, &asset.asset_id)?.ok_or_else(|| {
            AgentSyncError::new(
                AgentSyncErrorCode::AssetNotFound,
                format!(
                    "the {} metadata disappeared while installing",
                    asset_label(asset.asset_type, &asset.asset_id)
                ),
            )
        })?;
        let (entry_scope, entry_project) = resolve_entry_source(
            &local.install_map,
            source,
            asset.asset_type,
            &asset.asset_id,
        );
        installed.push(InstallMapEntry {
            asset_type: asset.asset_type,
            asset_id: asset.asset_id,
            source_scope: entry_scope,
            source_project_id: entry_project,
            version: meta.version.clone(),
            content_digest: meta.content_digest.clone().unwrap_or_default(),
            targets: asset
                .targets
                .into_iter()
                .map(|target| {
                    let entry = if target.form == FORM_DIRECTORY {
                        target
                            .entry
                            .or_else(|| Some(default_entry(asset.asset_type, &meta)))
                    } else {
                        target.entry
                    };
                    let mut files = target.files;
                    files.sort_by(|a, b| a.path.cmp(&b.path));
                    InstalledTarget {
                        agent: target.agent,
                        scope: target.scope,
                        project_id: target.project_id,
                        path: target.path,
                        form: target.form,
                        entry,
                        files,
                    }
                })
                .collect(),
        });
    }

    installed.extend(mcp_entries);

    // A managed-region rewrite changes the file every contributor shares, so
    // every contributor's recorded digest must move with it. New and existing
    // targets differ only in which ledger entry they live in.
    for write in &plan.writes {
        if write.form != FORM_SINGLE_FILE {
            continue;
        }
        let digest = writer::content_digest(&write.contents);
        let size = write.contents.len() as u64;
        // A blocked write never reached the file; its ledger must not move.
        if written.get(&write.path) != Some(&(digest.clone(), size)) {
            continue;
        }
        let (write_scope, write_project) = resolve_entry_source(
            &local.install_map,
            source,
            write.asset_type,
            &write.asset_id,
        );
        for entry in local.install_map.iter_mut() {
            // Only the entry this run writes updates: the same asset id can be
            // ledgered separately per source, and the other source did not
            // touch this region now.
            if entry.source_scope != write_scope || entry.source_project_id != write_project {
                continue;
            }
            for target in entry.targets.iter_mut() {
                if target.form == FORM_SINGLE_FILE
                    && target.agent == write.agent
                    && target.scope == write.scope
                    && target.project_id == write.project_id
                    && target.path == write.path
                {
                    for file in target.files.iter_mut() {
                        if file.manifest_key == write.manifest_key {
                            file.digest = digest.clone();
                            file.size = size;
                        }
                    }
                }
            }
        }
    }

    if installed.is_empty() {
        outcome.installed = installed;
        return Ok(outcome);
    }

    for entry in &installed {
        merge_install_entry(local, entry);
    }
    if !candidate.remote.is_empty() {
        local
            .trust
            .retain(|existing| existing.remote != candidate.remote);
        local.trust.push(candidate);
    }

    let local_path = global_local_path(state_root);
    local::write_global_atomic(&local_path, local)?;

    outcome.installed = installed;
    Ok(outcome)
}

/// Merge one asset's plan result into the ledger at the target level.
///
/// Replacing the whole asset entry would silently forget a target installed
/// earlier and not touched by this run (for example an agent removed from the
/// target set). Targets this run did not write are kept; only a matching
/// `(agent, scope, project, path, form)` target is updated. Removing a target
/// is a deliberate uninstall, not an install side effect.
fn merge_install_entry(local: &mut GlobalLocal, entry: &InstallMapEntry) {
    let Some(existing) = local.install_map.iter_mut().find(|existing| {
        existing.asset_type == entry.asset_type
            && existing.asset_id == entry.asset_id
            && existing.source_scope == entry.source_scope
            && existing.source_project_id == entry.source_project_id
    }) else {
        local.install_map.push(entry.clone());
        return;
    };
    existing.version = entry.version.clone();
    existing.content_digest = entry.content_digest.clone();
    for target in &entry.targets {
        match existing.targets.iter_mut().find(|old| {
            old.agent == target.agent
                && old.scope == target.scope
                && old.project_id == target.project_id
                && old.path == target.path
                && old.form == target.form
        }) {
            Some(old) => *old = target.clone(),
            None => existing.targets.push(target.clone()),
        }
    }
}

struct TargetAccumulator {
    agent: String,
    scope: String,
    project_id: String,
    path: String,
    form: String,
    entry: Option<String>,
    files: Vec<InstallFile>,
}

struct AssetAccumulator {
    asset_type: AssetKind,
    asset_id: String,
    targets: Vec<TargetAccumulator>,
}

fn asset_accumulator<'a>(
    assets: &'a mut Vec<AssetAccumulator>,
    kind: AssetKind,
    id: &str,
) -> &'a mut AssetAccumulator {
    if let Some(index) = assets
        .iter()
        .position(|asset| asset.asset_type == kind && asset.asset_id == id)
    {
        return &mut assets[index];
    }
    assets.push(AssetAccumulator {
        asset_type: kind,
        asset_id: id.to_string(),
        targets: Vec::new(),
    });
    assets.last_mut().expect("just pushed")
}

fn record_file(
    assets: &mut Vec<AssetAccumulator>,
    write: &InstallWrite,
    path: String,
    form: &str,
    entry: Option<String>,
    file: InstallFile,
) {
    let asset = asset_accumulator(assets, write.asset_type, &write.asset_id);
    let target = match asset.targets.iter_mut().find(|target| {
        target.agent == write.agent
            && target.scope == write.scope
            && target.project_id == write.project_id
            && target.path == path
    }) {
        Some(target) => target,
        None => {
            asset.targets.push(TargetAccumulator {
                agent: write.agent.clone(),
                scope: write.scope.clone(),
                project_id: write.project_id.clone(),
                path: path.clone(),
                form: form.to_string(),
                entry: entry.clone(),
                files: Vec::new(),
            });
            asset.targets.last_mut().expect("just pushed")
        }
    };
    target.files.push(file);
}

fn apply_directory_groups(
    _store_root: &Path,
    state_root: &Path,
    plan: &InstallPlan,
    assets: &mut Vec<AssetAccumulator>,
    written: &mut BTreeMap<String, (String, u64)>,
    outcome: &mut InstallOutcome,
) -> Result<()> {
    let mut groups: Vec<DirectoryGroup> = Vec::new();
    for write in &plan.writes {
        if write.form != FORM_DIRECTORY {
            continue;
        }
        let Some(agent_id) = parse_agent(&write.agent) else {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: format!("unknown agent {:?}", write.agent),
            });
            continue;
        };
        let Some(scope) = scope_from_str(&write.scope) else {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: format!("unknown scope {:?}", write.scope),
            });
            continue;
        };
        let key = format!(
            "{}\0{}\0{}\0{}\0{}",
            write.agent,
            write.scope,
            write.project_id,
            meta::kind_key(write.asset_type),
            write.asset_id
        );
        let group = match groups.iter().position(|group| group.key == key) {
            Some(index) => &mut groups[index],
            None => {
                groups.push(DirectoryGroup {
                    key,
                    agent: agent_id,
                    scope,
                    project_id: write.project_id.clone(),
                    asset_type: write.asset_type,
                    files: Vec::new(),
                });
                groups.last_mut().expect("just pushed")
            }
        };
        group.files.push(PendingFile {
            manifest_key: write.manifest_key.clone(),
            contents: write.contents.clone(),
            write_path: write.path.clone(),
            asset_type: write.asset_type,
            asset_id: write.asset_id.clone(),
            entry: None,
        });
    }

    for group in groups {
        // The asset directory is the common ancestor of every file it owns.
        // The entry always sits at the root of the tree, so this is exactly
        // `skills/<id>` (or the agent's equivalent), never a nested folder.
        let keys: Vec<String> = group
            .files
            .iter()
            .map(|file| file.manifest_key.clone())
            .collect();
        let Some(relative_dir) = common_directory(&keys) else {
            for file in &group.files {
                outcome.blocked.push(BlockedFile {
                    path: file.write_path.clone(),
                    reason: "cannot determine the asset directory from its manifest keys"
                        .to_string(),
                });
            }
            continue;
        };
        let Some(root) = split_root(
            Path::new(&group.files[0].write_path),
            &group.files[0].manifest_key,
        ) else {
            for file in &group.files {
                outcome.blocked.push(BlockedFile {
                    path: file.write_path.clone(),
                    reason: "the destination path does not end with its manifest key".to_string(),
                });
            }
            continue;
        };

        let manifest = AgentManifest::load(state_root, group.agent).map_err(map_writer_error)?;
        let prefix = format!("{}/", writer::slash_path(&relative_dir));
        let mut allowed = Vec::new();
        for file in &group.files {
            if !Path::new(&file.write_path).starts_with(&root) {
                outcome.blocked.push(BlockedFile {
                    path: file.write_path.clone(),
                    reason: "the destination is outside the agent root".to_string(),
                });
                continue;
            }
            match check_whole_file(
                &root,
                &manifest,
                &group.project_id,
                ManifestKind::for_asset(group.asset_type),
                &file.manifest_key,
                &file.contents,
            ) {
                Ok(()) => {
                    let relative = file
                        .manifest_key
                        .strip_prefix(&prefix)
                        .unwrap_or(&file.manifest_key)
                        .to_string();
                    allowed.push((relative, file.contents.clone()));
                }
                Err(reason) => outcome.blocked.push(BlockedFile {
                    path: file.write_path.clone(),
                    reason,
                }),
            }
        }
        if allowed.is_empty() {
            continue;
        }
        let written_files = writer::write_asset_tree(
            &root,
            state_root,
            group.agent,
            group.scope,
            &group.project_id,
            group.asset_type,
            &relative_dir,
            &allowed,
        )?;
        let target_path = root.join(&relative_dir);
        for file in &written_files {
            let absolute = root
                .join(Path::new(&file.path))
                .to_string_lossy()
                .into_owned();
            written.insert(absolute, (file.digest.clone(), file.size));
            let relative = file
                .path
                .strip_prefix(&prefix)
                .unwrap_or(&file.path)
                .to_string();
            let Some(write) = group
                .files
                .iter()
                .find(|candidate| candidate.manifest_key == file.path)
            else {
                continue;
            };
            record_file(
                assets,
                &InstallWrite {
                    agent: group.agent.as_str().to_string(),
                    scope: scope_str(group.scope).to_string(),
                    project_id: group.project_id.clone(),
                    path: target_path.to_string_lossy().into_owned(),
                    form: FORM_DIRECTORY.to_string(),
                    tracked: "whole".to_string(),
                    action: "noop".to_string(),
                    contents: Vec::new(),
                    asset_type: write.asset_type,
                    asset_id: write.asset_id.clone(),
                    manifest_key: write.manifest_key.clone(),
                },
                target_path.to_string_lossy().into_owned(),
                FORM_DIRECTORY,
                write.entry.clone(),
                InstallFile {
                    path: relative,
                    tracked: "whole".to_string(),
                    digest: file.digest.clone(),
                    size: file.size,
                    manifest_key: file.path.clone(),
                },
            );
        }
    }
    Ok(())
}

/// The deepest directory shared by every relative file path.
fn common_directory(keys: &[String]) -> Option<PathBuf> {
    let mut iter = keys.iter();
    let first = Path::new(iter.next()?).parent()?.to_path_buf();
    let mut common: Vec<std::path::Component> = first.components().collect();
    for key in iter {
        let parent = Path::new(key).parent()?;
        let components: Vec<std::path::Component> = parent.components().collect();
        let shared = common
            .iter()
            .zip(&components)
            .take_while(|(left, right)| left.as_os_str() == right.as_os_str())
            .count();
        common.truncate(shared);
    }
    if common.is_empty() {
        return None;
    }
    Some(common.iter().collect())
}

struct DirectoryGroup {
    key: String,
    agent: AgentId,
    scope: Scope,
    project_id: String,
    asset_type: AssetKind,
    files: Vec<PendingFile>,
}

struct PendingFile {
    manifest_key: String,
    contents: Vec<u8>,
    write_path: String,
    asset_type: AssetKind,
    asset_id: String,
    entry: Option<String>,
}

fn apply_single_writes(
    _store_root: &Path,
    state_root: &Path,
    plan: &InstallPlan,
    assets: &mut Vec<AssetAccumulator>,
    written: &mut BTreeMap<String, (String, u64)>,
    outcome: &mut InstallOutcome,
) -> Result<()> {
    for write in &plan.writes {
        if write.form == FORM_DIRECTORY {
            continue;
        }
        let Some(agent_id) = parse_agent(&write.agent) else {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: format!("unknown agent {:?}", write.agent),
            });
            continue;
        };
        if scope_from_str(&write.scope).is_none() {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: format!("unknown scope {:?}", write.scope),
            });
            continue;
        }
        let target = Path::new(&write.path);
        let Some(root) = split_root(target, &write.manifest_key) else {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: "the destination path does not end with its manifest key".to_string(),
            });
            continue;
        };
        let mut manifest = AgentManifest::load(state_root, agent_id).map_err(map_writer_error)?;
        let manifest_path = AgentManifest::path_for_agent(state_root, agent_id);
        let kind = ManifestKind::for_asset(write.asset_type);
        let digest = writer::content_digest(&write.contents);
        let size = write.contents.len() as u64;

        if let Some((existing_digest, _)) = written.get(&write.path) {
            if *existing_digest != digest {
                outcome.blocked.push(BlockedFile {
                    path: write.path.clone(),
                    reason: "another asset writes different content to this file".to_string(),
                });
                continue;
            }
        } else if write.form == FORM_SINGLE_FILE {
            let text = match String::from_utf8(write.contents.clone()) {
                Ok(text) => text,
                Err(_) => {
                    outcome.blocked.push(BlockedFile {
                        path: write.path.clone(),
                        reason: "a managed region must be UTF-8 text".to_string(),
                    });
                    continue;
                }
            };
            crate::materialize::writer::write_item(
                &root,
                Path::new(&write.manifest_key),
                ContentForm::SingleFile,
                &text,
            )
            .map_err(map_writer_error)?;
            manifest.record_in(
                &write.project_id,
                kind,
                &write.manifest_key,
                TrackedContent::ManagedRegion,
                text.trim(),
            );
            manifest
                .save(&manifest_path)
                .map_err(|error| map_writer_error(error))?;
            written.insert(write.path.clone(), (digest.clone(), size));
        } else {
            if let Err(reason) = check_whole_file(
                &root,
                &manifest,
                &write.project_id,
                kind,
                &write.manifest_key,
                &write.contents,
            ) {
                outcome.blocked.push(BlockedFile {
                    path: write.path.clone(),
                    reason,
                });
                continue;
            }
            let text = match String::from_utf8(write.contents.clone()) {
                Ok(text) => text,
                Err(_) => {
                    outcome.blocked.push(BlockedFile {
                        path: write.path.clone(),
                        reason: "agent configuration files must be UTF-8 text".to_string(),
                    });
                    continue;
                }
            };
            crate::materialize::writer::write_item(
                &root,
                Path::new(&write.manifest_key),
                ContentForm::Directory,
                &text,
            )
            .map_err(map_writer_error)?;
            manifest.record_bytes_in(
                &write.project_id,
                kind,
                &write.manifest_key,
                TrackedContent::Whole,
                write.contents.as_slice(),
            );
            manifest
                .save(&manifest_path)
                .map_err(|error| map_writer_error(error))?;
            written.insert(write.path.clone(), (digest.clone(), size));
        }

        record_file(
            assets,
            write,
            write.path.clone(),
            &write.form,
            if write.asset_type == AssetKind::Agent {
                Some("AGENT.md".to_string())
            } else {
                None
            },
            InstallFile {
                path: write.manifest_key.clone(),
                tracked: write.tracked.clone(),
                digest,
                size,
                manifest_key: write.manifest_key.clone(),
            },
        );
    }
    Ok(())
}

/// Reject overwriting a whole file the user changed after installation (or
/// one that already exists with different content and was never written by
/// the app). Identical content is adopted: a scan-then-install of the same
/// file must not look like a conflict.
fn check_whole_file(
    root: &Path,
    manifest: &AgentManifest,
    project_id: &str,
    kind: ManifestKind,
    manifest_key: &str,
    contents: &[u8],
) -> std::result::Result<(), String> {
    let target = root.join(Path::new(manifest_key));
    let existing = match fs::read(&target) {
        Ok(existing) => existing,
        Err(source) if source.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(source) => {
            return Err(format!(
                "cannot read the existing file {}: {source}",
                target.display()
            ));
        }
    };
    if existing == contents
        || manifest.owns_bytes_in(
            project_id,
            kind,
            manifest_key,
            TrackedContent::Whole,
            &existing,
        )
    {
        return Ok(());
    }
    Err(format!(
        "{} exists and was modified (or was not written by agent-sync); refusing to overwrite it",
        target.display()
    ))
}

fn split_root(path: &Path, manifest_key: &str) -> Option<PathBuf> {
    if !path.is_absolute() {
        return None;
    }
    let target: Vec<_> = path.components().collect();
    let suffix: Vec<_> = Path::new(manifest_key).components().collect();
    if suffix.is_empty() || suffix.len() >= target.len() {
        return None;
    }
    let start = target.len() - suffix.len();
    for (left, right) in target[start..].iter().zip(&suffix) {
        if left.as_os_str() != right.as_os_str() {
            return None;
        }
    }
    let mut root = PathBuf::new();
    for component in &target[..start] {
        root.push(component.as_os_str());
    }
    Some(root)
}

fn global_local_path(state_root: &Path) -> PathBuf {
    match state_root.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join("global.local.json"),
        _ => state_root.join("global.local.json"),
    }
}

fn plan_digest(plan: &InstallPlan) -> String {
    let mut hasher = Sha256::new();
    for write in &plan.writes {
        hasher.update(write.agent.as_bytes());
        hasher.update([0]);
        hasher.update(write.scope.as_bytes());
        hasher.update([0]);
        hasher.update(write.project_id.as_bytes());
        hasher.update([0]);
        hasher.update(write.manifest_key.as_bytes());
        hasher.update([0]);
        hasher.update((write.contents.len() as u64).to_le_bytes());
        hasher.update(&write.contents);
    }
    // MCP commands are a remote-code-execution surface, so the transport and
    // target must be part of the trust digest. The candidate may hold
    // credentials; only the server/agent/path identity and the summary enter
    // the digest.
    for write in &plan.mcp_writes {
        hasher.update(write.server.as_bytes());
        hasher.update([0]);
        hasher.update(write.agent.as_bytes());
        hasher.update([0]);
        hasher.update(write.scope.as_bytes());
        hasher.update([0]);
        hasher.update(write.project_id.as_bytes());
        hasher.update([0]);
        hasher.update(write.path.as_bytes());
        hasher.update([0]);
        hasher.update(write.summary.as_bytes());
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        write!(&mut hex, "{byte:02x}").expect("hex write");
    }
    format!("sha256:{hex}")
}

fn map_writer_error(error: crate::error::Error) -> AgentSyncError {
    let code = match error {
        crate::error::Error::PathEscape { .. } | crate::error::Error::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, error.to_string())
}
