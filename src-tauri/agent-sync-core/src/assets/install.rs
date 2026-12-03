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

use crate::adapters::{self, Agent};
use crate::assets::{
    local, meta, repo, tree, AgentSyncError, AgentSyncErrorCode, AssetKind, AssetMeta, AssetState,
    BlockedFile, GlobalLocal, InstallFile, InstallMapEntry, InstallOutcome, InstallPlan,
    InstallWrite, InstalledSelection, InstalledTarget, Result, TrustEntry,
};
use crate::materialize::writer::{self, Manifest, TrackedContent};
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
    _state_root: &Path,
    selection: &InstalledSelection,
    targets: &[String],
    project_root: Option<&Path>,
) -> Result<InstallPlan> {
    let mut plan = InstallPlan {
        writes: Vec::new(),
        deletes: Vec::new(),
        warnings: Vec::new(),
        skipped: Vec::new(),
    };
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
    let target_agents = normalize_targets(targets, &mut plan);
    if target_agents.is_empty() {
        plan.warnings
            .push("no known install targets were selected".to_string());
        return Ok(plan);
    }

    for id in sorted_unique(&selection.skills) {
        plan_skill(
            store_root,
            &mut plan,
            id,
            &target_agents,
            scope,
            project,
        )?;
    }
    for id in sorted_unique(&selection.agents) {
        plan_agent(
            store_root,
            &mut plan,
            id,
            &target_agents,
            scope,
            project,
        )?;
    }
    for id in sorted_unique(&selection.mcp) {
        plan.warnings.push(format!(
            "mcp/{id}: MCP assets are materialized by the MCP planner, not by the selection installer"
        ));
    }

    coalesce_region_writes(&mut plan);
    Ok(plan)
}

/// A managed region is owned by the `(agent, scope, file)` plan, not by one
/// asset: several selected skills can render into the same `.cursorrules`.
/// Each contributing asset still gets its own `InstallWrite` so the install
/// map can record "this asset contributes to that file", but all of them carry
/// the same combined region — otherwise the second asset would look like a
/// conflicting write to the same path.
fn coalesce_region_writes(plan: &mut InstallPlan) {
    let mut groups: BTreeMap<(String, String, String), Vec<usize>> = BTreeMap::new();
    for (index, write) in plan.writes.iter().enumerate() {
        if write.form == FORM_SINGLE_FILE {
            groups
                .entry((
                    write.agent.clone(),
                    write.scope.clone(),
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

fn supported_targets(
    meta: &AssetMeta,
    targets: &[AgentId],
    plan: &mut InstallPlan,
    kind: AssetKind,
) -> Vec<AgentId> {
    let supported: Vec<AgentId> = if meta.supported_agents.is_empty() {
        AgentId::ALL.to_vec()
    } else {
        meta.supported_agents
            .iter()
            .filter_map(|name| parse_agent(name))
            .collect()
    };
    let chosen: Vec<AgentId> = targets
        .iter()
        .copied()
        .filter(|agent| supported.contains(agent))
        .collect();
    if chosen.is_empty() {
        plan.skipped.push(format!(
            "{}: none of the install targets support this asset",
            asset_label(kind, &meta.id)
        ));
    }
    chosen
}

fn existing_form(
    agent: &dyn Agent,
    kind: ItemKind,
    scope: Scope,
    project_root: &Path,
) -> Option<ContentForm> {
    let discovered = agent.discover_existing(kind, scope, project_root);
    let has_dir = discovered.iter().any(|item| item.form == ContentForm::Directory);
    let has_single = discovered.iter().any(|item| item.form == ContentForm::SingleFile);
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

fn item_for_asset(meta: &AssetMeta, kind: ItemKind, body: String) -> Result<Item> {
    let agents = if meta.supported_agents.is_empty() {
        AgentId::ALL.to_vec()
    } else {
        meta.supported_agents
            .iter()
            .filter_map(|name| parse_agent(name))
            .collect()
    };
    Item::new(
        kind,
        Frontmatter {
            name: meta.id.clone(),
            description: meta.description.clone(),
            applies_to: Vec::new(),
            tags: Vec::new(),
            scope: vec![Scope::Global, Scope::Project],
            agents,
            tools: Vec::new(),
            native: BTreeMap::new(),
        },
        body,
    )
    .map_err(|error| internal(format!("cannot represent the asset {}: {error}", meta.id)))
}

fn push_write(
    plan: &mut InstallPlan,
    agent: AgentId,
    scope: Scope,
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
        path: path.to_string_lossy().into_owned(),
        form: form.to_string(),
        tracked: tracked.to_string(),
        contents,
        asset_type,
        asset_id: asset_id.to_string(),
        manifest_key,
    });
}

fn plan_skill(
    store_root: &Path,
    plan: &mut InstallPlan,
    id: &str,
    targets: &[AgentId],
    scope: Scope,
    project_root: &Path,
) -> Result<()> {
    let Some(meta) = ready_meta(store_root, plan, AssetKind::Skill, id)? else {
        return Ok(());
    };
    let chosen = supported_targets(&meta, targets, plan, AssetKind::Skill);
    if chosen.is_empty() {
        return Ok(());
    }

    let collected = tree::collect_tree(store_root, AssetKind::Skill, id)?;
    let source_dir = store_root.join(tree::asset_dir_rel(AssetKind::Skill, id));
    let entry_name = collected.entry.clone();
    let entry_path = source_dir.join(&entry_name);
    let entry_text = fs::read_to_string(&entry_path).map_err(|source| {
        internal(format!(
            "cannot read the skill entry {}: {source}",
            entry_path.display()
        ))
    })?;
    let item = item_for_asset(&meta, ItemKind::Skill, entry_text)?;

    for agent_id in chosen {
        let agent = adapters::by_id(agent_id);
        if !agent.supported_kinds().contains(&ItemKind::Skill) {
            plan.skipped.push(format!(
                "skill/{id}: {} does not support skills",
                agent.display_name()
            ));
            continue;
        }
        let Some(root) = agent.root(scope, project_root) else {
            plan.skipped.push(format!(
                "skill/{id}: {} has no resolvable {scope:?} root on this machine",
                agent.display_name()
            ));
            continue;
        };

        let form = existing_form(agent, ItemKind::Skill, scope, project_root);
        let rendered = agent.render(ItemKind::Skill, std::slice::from_ref(&item), scope, form);
        let Some(file) = rendered.into_iter().next() else {
            plan.skipped.push(format!(
                "skill/{id}: {} renders no skill destination",
                agent.display_name()
            ));
            continue;
        };

        if is_asset_directory_target(&file.relative_path, id, &entry_name) {
            let Some(relative_dir) = file.relative_path.parent() else {
                plan.skipped
                    .push(format!("skill/{id}: the rendered skill path has no directory"));
                continue;
            };
            for asset_file in &collected.files {
                let source_path = source_dir.join(Path::new(&asset_file.relative_path));
                let bytes = fs::read(&source_path).map_err(|source| {
                    internal(format!(
                        "cannot read the skill file {}: {source}",
                        source_path.display()
                    ))
                })?;
                let manifest_key = writer::slash_path(&relative_dir.join(&asset_file.relative_path));
                push_write(
                    plan,
                    agent_id,
                    scope,
                    &root,
                    manifest_key,
                    bytes,
                    AssetKind::Skill,
                    id,
                    FORM_DIRECTORY,
                    "whole",
                );
            }
        } else {
            if collected.files.len() > 1 {
                plan.warnings.push(format!(
                    "skill/{id}: {} attachment(s) are not installed for {} (single-file form)",
                    collected.files.len() - 1,
                    agent.display_name()
                ));
            }
            let manifest_key = writer::slash_path(&file.relative_path);
            let (form, tracked) = match file.form {
                ContentForm::SingleFile => (FORM_SINGLE_FILE, "region"),
                ContentForm::Directory => (FORM_WHOLE_FILE, "whole"),
            };
            push_write(
                plan,
                agent_id,
                scope,
                &root,
                manifest_key,
                file.contents.into_bytes(),
                AssetKind::Skill,
                id,
                form,
                tracked,
            );
        }
    }
    Ok(())
}

fn plan_agent(
    store_root: &Path,
    plan: &mut InstallPlan,
    id: &str,
    targets: &[AgentId],
    scope: Scope,
    project_root: &Path,
) -> Result<()> {
    let Some(meta) = ready_meta(store_root, plan, AssetKind::Agent, id)? else {
        return Ok(());
    };
    let chosen = supported_targets(&meta, targets, plan, AssetKind::Agent);
    if chosen.is_empty() {
        return Ok(());
    }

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
    let item = item_for_asset(&meta, ItemKind::Subagent, String::new())?;

    for agent_id in chosen {
        let agent = adapters::by_id(agent_id);
        if !agent.supported_kinds().contains(&ItemKind::Subagent) {
            plan.skipped.push(format!(
                "agent/{id}: {} does not support subagents",
                agent.display_name()
            ));
            continue;
        }
        let Some(root) = agent.root(scope, project_root) else {
            plan.skipped.push(format!(
                "agent/{id}: {} has no resolvable {scope:?} root on this machine",
                agent.display_name()
            ));
            continue;
        };

        let rendered = agent.render(
            ItemKind::Subagent,
            std::slice::from_ref(&item),
            scope,
            Some(ContentForm::Directory),
        );
        let Some(file) = rendered.into_iter().next() else {
            plan.skipped.push(format!(
                "agent/{id}: {} renders no subagent destination",
                agent.display_name()
            ));
            continue;
        };
        if file.relative_path.extension().and_then(|ext| ext.to_str()) != Some("md") {
            plan.warnings.push(format!(
                "agent/{id}: {} stores subagents as {}, which is not the markdown AGENT.md asset — skipped",
                agent.display_name(),
                file.relative_path.display()
            ));
            continue;
        }
        if collected.files.len() > 1 {
            plan.warnings.push(format!(
                "agent/{id}: {} attachment(s) are not installed for {} (agent assets materialize only their entry)",
                collected.files.len() - 1,
                agent.display_name()
            ));
        }

        let manifest_key = writer::slash_path(&file.relative_path);
        push_write(
            plan,
            agent_id,
            scope,
            &root,
            manifest_key,
            entry_bytes.clone(),
            AssetKind::Agent,
            id,
            FORM_WHOLE_FILE,
            "whole",
        );
    }
    Ok(())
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
    let mut outcome = InstallOutcome {
        installed: Vec::new(),
        warnings: plan.warnings.clone(),
        blocked: Vec::new(),
        needs_confirm: false,
        trust: None,
    };
    if plan.writes.is_empty() {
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
        state_root,
        plan,
        &mut assets,
        &mut written,
        &mut outcome,
    )?;
    apply_single_writes(
        store_root,
        state_root,
        plan,
        &mut assets,
        &mut written,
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
        installed.push(InstallMapEntry {
            asset_type: asset.asset_type,
            asset_id: asset.asset_id,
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
                        path: target.path,
                        form: target.form,
                        entry,
                        files,
                    }
                })
                .collect(),
        });
    }

    if installed.is_empty() {
        outcome.installed = installed;
        return Ok(outcome);
    }

    for entry in &installed {
        local.install_map.retain(|existing| {
            !(existing.asset_type == entry.asset_type && existing.asset_id == entry.asset_id)
        });
        local.install_map.push(entry.clone());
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

struct TargetAccumulator {
    agent: String,
    scope: String,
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
        target.agent == write.agent && target.scope == write.scope && target.path == path
    }) {
        Some(target) => target,
        None => {
            asset.targets.push(TargetAccumulator {
                agent: write.agent.clone(),
                scope: write.scope.clone(),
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
            "{}\0{}\0{}\0{}",
            write.agent,
            write.scope,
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
                    reason: "cannot determine the asset directory from its manifest keys".to_string(),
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

        let manifest_path = Manifest::path_for_root(state_root, group.agent, group.scope);
        let manifest = Manifest::load(&manifest_path);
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
            match check_whole_file(&root, &manifest, &file.manifest_key, &file.contents) {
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
                    path: target_path.to_string_lossy().into_owned(),
                    form: FORM_DIRECTORY.to_string(),
                    tracked: "whole".to_string(),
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
        let Some(scope) = scope_from_str(&write.scope) else {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: format!("unknown scope {:?}", write.scope),
            });
            continue;
        };
        let target = Path::new(&write.path);
        let Some(root) = split_root(target, &write.manifest_key) else {
            outcome.blocked.push(BlockedFile {
                path: write.path.clone(),
                reason: "the destination path does not end with its manifest key".to_string(),
            });
            continue;
        };
        let manifest_path = Manifest::path_for_root(state_root, agent_id, scope);
        let mut manifest = Manifest::load(&manifest_path);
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
            manifest.record(&write.manifest_key, TrackedContent::ManagedRegion, text.trim());
            manifest
                .save(&manifest_path)
                .map_err(|error| map_writer_error(error))?;
            written.insert(write.path.clone(), (digest.clone(), size));
        } else {
            if let Err(reason) =
                check_whole_file(&root, &manifest, &write.manifest_key, &write.contents)
            {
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
            manifest.record_bytes(&write.manifest_key, TrackedContent::Whole, write.contents.as_slice());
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
    manifest: &Manifest,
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
        || manifest.owns_bytes(manifest_key, TrackedContent::Whole, &existing)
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
        hasher.update(write.manifest_key.as_bytes());
        hasher.update([0]);
        hasher.update((write.contents.len() as u64).to_le_bytes());
        hasher.update(&write.contents);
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
