//! Safe uninstallation with digest matching and region re-rendering.
//!
//! Deletion authorization comes from the per-agent manifest and the
//! install-map ledger together: a file is removed only when the manifest
//! records it as a whole file the app wrote, the on-disk bytes still match the
//! digest the install map recorded, and the path is inside the agent root the
//! target names. Anything that no longer matches enters `uninstall_blocked`
//! and the user chooses one of the two exits:
//!
//! - `keep`: leave every file where it is, forget the manifest entries and
//!   drop the asset from `installed` / `installMap` (`kept_by_user`);
//! - `force`: delete the files anyway.
//!
//! Managed regions are never unlinked. They belong to the `(agent, scope,
//! file)` materialization plan, not to one asset, so removing one asset
//! re-renders the region from the remaining install-map selection — every
//! other asset's content stays, and the file's hand-written text outside the
//! markers is preserved.

use std::fs;
use std::path::{Path, PathBuf};

use crate::adapters::{self, Agent};
use crate::assets::{
    AgentSyncError, AgentSyncErrorCode, AssetKind, BlockedFile, GlobalLocal, InstallMapEntry,
    InstallSourceRequest, InstalledSelection, Result, UninstallMode, UninstallOutcome,
    UninstallRequest, install, local, mcp_install, meta,
};
use crate::materialize::writer::{self, AgentManifest, ManifestKind, TrackedContent};
use crate::model::{AgentId, ContentForm, Scope};

/// The install-map target form of a copied directory tree.
const FORM_DIRECTORY: &str = "directory";
/// The install-map target form of a merged MCP server object.
const FORM_MCP_OBJECT: &str = "mcp-object";
/// The install-map target form of a shared file carrying a managed region.
const FORM_SINGLE_FILE: &str = "single-file";
/// The install-map file tracking kind of a managed region.
const TRACKED_REGION: &str = "region";

fn map_writer_error(error: crate::error::Error) -> AgentSyncError {
    let code = match error {
        crate::error::Error::PathEscape { .. } | crate::error::Error::SymlinkEscape(_) => {
            AgentSyncErrorCode::PathEscape
        }
        _ => AgentSyncErrorCode::Internal,
    };
    AgentSyncError::new(code, error.to_string())
}

fn parse_agent(value: &str) -> Option<AgentId> {
    AgentId::ALL
        .iter()
        .copied()
        .find(|agent| agent.as_str() == value)
}

fn scope_str(scope: Scope) -> String {
    match scope {
        Scope::Global => "global".to_string(),
        Scope::Project => "project".to_string(),
    }
}

fn scope_from_str(value: &str) -> Option<Scope> {
    match value {
        "global" => Some(Scope::Global),
        "project" => Some(Scope::Project),
        _ => None,
    }
}

fn asset_label(kind: AssetKind, id: &str) -> String {
    format!("{}/{}", meta::kind_key(kind), id)
}

/// The requested assets in the page's grouping order, deduplicated.
fn requested_assets(selection: &InstalledSelection) -> Vec<(AssetKind, String)> {
    let mut out: Vec<(AssetKind, String)> = Vec::new();
    for (kind, ids) in [
        (AssetKind::Skill, &selection.skills),
        (AssetKind::Mcp, &selection.mcp),
        (AssetKind::Agent, &selection.agents),
    ] {
        let mut ids: Vec<&String> = ids.iter().collect();
        ids.sort();
        ids.dedup();
        for id in ids {
            out.push((kind, id.clone()));
        }
    }
    out
}

/// The identity of one ledger entry: the asset plus the store it came from.
#[derive(Debug, Clone, PartialEq, Eq)]
struct EntryKey {
    kind: AssetKind,
    id: String,
    source_scope: String,
    source_project_id: String,
}

fn entry_key(entry: &InstallMapEntry) -> EntryKey {
    EntryKey {
        kind: entry.asset_type,
        id: entry.asset_id.clone(),
        source_scope: entry.source_scope.clone(),
        source_project_id: entry.source_project_id.clone(),
    }
}

fn is_processed(processed: &[EntryKey], entry: &InstallMapEntry) -> bool {
    processed.iter().any(|key| {
        key.kind == entry.asset_type
            && key.id == entry.asset_id
            && key.source_scope == entry.source_scope
            && key.source_project_id == entry.source_project_id
    })
}

/// The `(sourceScope, sourceProjectId)` pair a request is limited to. `None`
/// means every source of the asset.
fn requested_source(source: Option<&InstallSourceRequest>) -> Result<Option<(String, String)>> {
    let Some(source) = source else {
        return Ok(None);
    };
    match source.scope.as_str() {
        "global" => Ok(Some(("global".to_string(), String::new()))),
        "project" => {
            let id = source
                .project_id
                .as_deref()
                .filter(|id| !id.trim().is_empty())
                .ok_or_else(|| {
                    AgentSyncError::new(
                        AgentSyncErrorCode::InvalidInput,
                        "a project source needs a projectId",
                    )
                })?
                .to_string();
            Ok(Some(("project".to_string(), id)))
        }
        other => Err(AgentSyncError::new(
            AgentSyncErrorCode::InvalidInput,
            format!("unknown install source scope {other:?}"),
        )),
    }
}

fn source_matches(entry: &InstallMapEntry, source: Option<&(String, String)>) -> bool {
    match source {
        None => true,
        Some((scope, project_id)) => {
            entry.source_scope == *scope && entry.source_project_id == *project_id
        }
    }
}

/// Rebuild the still-installed selection from the install map.
///
/// The install map is the "what is actually on disk" ledger, so it is the
/// authority for re-rendering a region after one asset leaves; `installed` is
/// only the user's checkboxes and may legitimately lag behind it.
fn remaining_selection(local: &GlobalLocal, processed: &[EntryKey]) -> InstalledSelection {
    let mut selection = InstalledSelection::default();
    for entry in &local.install_map {
        if is_processed(processed, entry) {
            continue;
        }
        match entry.asset_type {
            AssetKind::Skill => selection.skills.push(entry.asset_id.clone()),
            AssetKind::Mcp => selection.mcp.push(entry.asset_id.clone()),
            AssetKind::Agent => selection.agents.push(entry.asset_id.clone()),
        }
    }
    selection.skills.sort();
    selection.skills.dedup();
    selection.mcp.sort();
    selection.mcp.dedup();
    selection.agents.sort();
    selection.agents.dedup();
    selection
}

/// Drop an asset id from `installed` only when no ledger entry for it
/// survives. Uninstalling one source of an asset must not stop pull from
/// following the other source.
fn remove_from_installed(local: &mut GlobalLocal, processed: &[EntryKey]) {
    for key in processed {
        if local
            .install_map
            .iter()
            .any(|entry| entry.asset_type == key.kind && entry.asset_id == key.id)
        {
            continue;
        }
        let installed = &mut local.installed;
        match key.kind {
            AssetKind::Skill => installed.skills.retain(|id| id != &key.id),
            AssetKind::Mcp => installed.mcp.retain(|id| id != &key.id),
            AssetKind::Agent => installed.agents.retain(|id| id != &key.id),
        }
    }
}

/// `<data dir>/agent-sync/global.local.json`, the same location the install
/// path writes. `state_root` is `<data dir>/agent-sync/state`.
fn global_local_path(state_root: &Path) -> PathBuf {
    match state_root.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent.join("global.local.json"),
        _ => state_root.join("global.local.json"),
    }
}

/// The deepest directory whose suffix is exactly `manifest_key`.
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

/// The project root an adapter needs to resolve the same agent root the
/// install map recorded. Global targets never consult it.
fn project_root_for(agent: &dyn Agent, scope: Scope, root: &Path) -> PathBuf {
    if scope == Scope::Global {
        return PathBuf::new();
    }
    let mut candidates = vec![root.to_path_buf()];
    if let Some(parent) = root.parent() {
        candidates.push(parent.to_path_buf());
    }
    for candidate in candidates {
        if agent.root(Scope::Project, &candidate).as_deref() == Some(root) {
            return candidate;
        }
    }
    root.to_path_buf()
}

/// One whole file the uninstall will remove (or whose stale record it will
/// forget).
struct Deletion {
    agent: AgentId,
    project_id: String,
    kind: ManifestKind,
    root: PathBuf,
    manifest_key: String,
    absolute: PathBuf,
    /// Set for directory-form targets so the emptied asset directory is
    /// pruned after the files are gone.
    directory_target: Option<PathBuf>,
    exists: bool,
}

/// One managed region that must be re-rendered after its contributing asset
/// is gone.
#[derive(Debug, Clone, PartialEq, Eq)]
struct RegionTarget {
    agent: AgentId,
    scope: Scope,
    project_id: String,
    kind: ManifestKind,
    root: PathBuf,
    manifest_key: String,
    absolute: PathBuf,
}

/// Lazily loaded one-file-per-agent manifests under the v2 state root.
///
/// Global manifests live directly under the state root; a project target's
/// manifest lives under `<state>/projects/<projectId>/`, so two projects that
/// install the same asset never share one manifest.
struct AgentManifestBook<'a> {
    state_root: &'a Path,
    entries: Vec<(AgentId, String, AgentManifest)>,
}

impl<'a> AgentManifestBook<'a> {
    fn new(state_root: &'a Path) -> Self {
        Self {
            state_root,
            entries: Vec::new(),
        }
    }

    fn root_for(&self, project_id: &str) -> PathBuf {
        if project_id.is_empty() {
            self.state_root.to_path_buf()
        } else {
            self.state_root.join("projects").join(project_id)
        }
    }

    fn get(&mut self, agent: AgentId, project_id: &str) -> Result<&mut AgentManifest> {
        let index = match self
            .entries
            .iter()
            .position(|(entry_agent, entry_project, _)| {
                *entry_agent == agent && entry_project == project_id
            }) {
            Some(index) => index,
            None => {
                let root = self.root_for(project_id);
                let manifest = AgentManifest::load(&root, agent).map_err(map_writer_error)?;
                self.entries.push((agent, project_id.to_string(), manifest));
                self.entries.len() - 1
            }
        };
        Ok(&mut self.entries[index].2)
    }

    fn save_all(&self) -> Result<()> {
        for (agent, project_id, manifest) in &self.entries {
            let root = self.root_for(project_id);
            manifest
                .save(&AgentManifest::path_for_agent(&root, *agent))
                .map_err(map_writer_error)?;
        }
        Ok(())
    }
}

pub fn uninstall(
    store_root: &Path,
    state_root: &Path,
    request: &UninstallRequest,
    local: &mut GlobalLocal,
) -> Result<UninstallOutcome> {
    let mut outcome = UninstallOutcome {
        removed: Vec::new(),
        kept: Vec::new(),
        blocked: Vec::new(),
        warnings: Vec::new(),
    };

    let requested = requested_assets(&request.selection);
    if requested.is_empty() {
        return Ok(outcome);
    }

    let source = requested_source(request.source.as_ref())?;
    let mut book = AgentManifestBook::new(state_root);
    let mut processed: Vec<EntryKey> = Vec::new();
    let mut regions: Vec<RegionTarget> = Vec::new();

    for (kind, id) in &requested {
        // The same asset id can be ledgered once per source. With a source in
        // the request only that source's entry is processed; without one every
        // source of the asset is.
        let matching: Vec<InstallMapEntry> = local
            .install_map
            .iter()
            .filter(|entry| {
                entry.asset_type == *kind
                    && entry.asset_id == *id
                    && source_matches(entry, source.as_ref())
            })
            .cloned()
            .collect();
        if matching.is_empty() {
            outcome.warnings.push(format!(
                "{} is not installed on this machine; nothing to remove",
                asset_label(*kind, id)
            ));
            continue;
        }

        for entry in matching {
            let mut blocked: Vec<BlockedFile> = Vec::new();
            let mut deletions: Vec<Deletion> = Vec::new();
            let mut mcp_removals: Vec<(AgentId, Scope, String, PathBuf, String, String)> =
                Vec::new();
            let mut asset_regions: Vec<RegionTarget> = Vec::new();
            let mut kept: Vec<String> = Vec::new();
            let mut keep_manifest_keys: Vec<(AgentId, Scope, String, ManifestKind, String)> =
                Vec::new();

            for target in &entry.targets {
                let Some(agent) = parse_agent(&target.agent) else {
                    blocked.push(BlockedFile {
                        path: target.path.clone(),
                        reason: format!("unknown agent {:?}", target.agent),
                    });
                    continue;
                };
                let Some(scope) = scope_from_str(&target.scope) else {
                    blocked.push(BlockedFile {
                        path: target.path.clone(),
                        reason: format!("unknown scope {:?}", target.scope),
                    });
                    continue;
                };

                if target.form == FORM_MCP_OBJECT {
                    for file in &target.files {
                        let label = format!("{}#{}", target.path, file.manifest_key);
                        if request.mode == UninstallMode::Keep {
                            kept.push(label);
                            book.get(agent, &target.project_id)?.forget_in(
                                &target.project_id,
                                ManifestKind::Mcp,
                                &file.manifest_key,
                            );
                            continue;
                        }
                        let path = PathBuf::from(&target.path);
                        match mcp_install::read_server_entry(
                            &target.agent,
                            &target.scope,
                            &path,
                            &file.manifest_key,
                        ) {
                            Ok(None) => {
                                // Already gone: forgetting the record is the whole
                                // cleanup, and it is safe even if another target
                                // later blocks.
                                book.get(agent, &target.project_id)?.forget_in(
                                    &target.project_id,
                                    ManifestKind::Mcp,
                                    &file.manifest_key,
                                );
                                outcome.removed.push(label);
                            }
                            Ok(Some(entry)) => {
                                let key = mcp_install::server_manifest_key(&entry);
                                let digest = writer::content_digest(key.as_bytes());
                                let owns = book.get(agent, &target.project_id)?.owns_in(
                                    &target.project_id,
                                    ManifestKind::Mcp,
                                    &file.manifest_key,
                                    TrackedContent::Whole,
                                    &key,
                                );
                                if request.mode == UninstallMode::Force
                                    || (digest == file.digest && owns)
                                {
                                    mcp_removals.push((
                                        agent,
                                        scope,
                                        target.project_id.clone(),
                                        path,
                                        file.manifest_key.clone(),
                                        label,
                                    ));
                                } else {
                                    blocked.push(BlockedFile {
                                    path: label,
                                    reason:
                                        "the MCP server entry was modified on this machine (or was not written by agent-sync); refusing to remove it"
                                            .to_string(),
                                });
                                }
                            }
                            Err(error) => blocked.push(BlockedFile {
                                path: label,
                                reason: error.message,
                            }),
                        }
                    }
                    continue;
                }

                for file in &target.files {
                    let absolute = if target.form == FORM_DIRECTORY {
                        PathBuf::from(&target.path).join(&file.path)
                    } else {
                        PathBuf::from(&target.path)
                    };
                    let Some(root) = split_root(&absolute, &file.manifest_key) else {
                        blocked.push(BlockedFile {
                            path: absolute.display().to_string(),
                            reason: format!(
                                "the destination path does not end with its manifest key {:?}",
                                file.manifest_key
                            ),
                        });
                        continue;
                    };

                    // `keep` touches no file at all, so an unreadable file is
                    // still exactly what the user asked to leave alone.
                    if request.mode == UninstallMode::Keep {
                        kept.push(absolute.display().to_string());
                        keep_manifest_keys.push((
                            agent,
                            scope,
                            target.project_id.clone(),
                            ManifestKind::for_asset(entry.asset_type),
                            file.manifest_key.clone(),
                        ));
                        continue;
                    }

                    let bytes = match fs::read(&absolute) {
                        Ok(bytes) => Some(bytes),
                        Err(source) if source.kind() == std::io::ErrorKind::NotFound => None,
                        Err(source) => {
                            blocked.push(BlockedFile {
                                path: absolute.display().to_string(),
                                reason: format!(
                                    "cannot read the file before deleting it: {source}"
                                ),
                            });
                            continue;
                        }
                    };

                    let region = file.tracked == TRACKED_REGION || target.form == FORM_SINGLE_FILE;
                    match request.mode {
                        UninstallMode::Keep => unreachable!("handled above"),
                        _ if region => {
                            asset_regions.push(RegionTarget {
                                agent,
                                scope,
                                project_id: target.project_id.clone(),
                                kind: ManifestKind::for_asset(entry.asset_type),
                                root,
                                manifest_key: file.manifest_key.clone(),
                                absolute,
                            });
                        }
                        UninstallMode::Force => {
                            deletions.push(Deletion {
                                agent,
                                project_id: target.project_id.clone(),
                                kind: ManifestKind::for_asset(entry.asset_type),
                                root,
                                manifest_key: file.manifest_key.clone(),
                                absolute: absolute.clone(),
                                directory_target: (target.form == FORM_DIRECTORY)
                                    .then(|| PathBuf::from(&target.path)),
                                exists: bytes.is_some(),
                            });
                        }
                        UninstallMode::Normal => {
                            let Some(bytes) = bytes else {
                                // The record is stale: nothing is on disk, so
                                // forgetting it is the whole cleanup.
                                deletions.push(Deletion {
                                    agent,
                                    project_id: target.project_id.clone(),
                                    kind: ManifestKind::for_asset(entry.asset_type),
                                    root,
                                    manifest_key: file.manifest_key.clone(),
                                    absolute: absolute.clone(),
                                    directory_target: (target.form == FORM_DIRECTORY)
                                        .then(|| PathBuf::from(&target.path)),
                                    exists: false,
                                });
                                continue;
                            };
                            let digest_matches = writer::content_digest(&bytes) == file.digest;
                            let owns = book.get(agent, &target.project_id)?.owns_bytes_in(
                                &target.project_id,
                                ManifestKind::for_asset(entry.asset_type),
                                &file.manifest_key,
                                TrackedContent::Whole,
                                &bytes,
                            );
                            if digest_matches && owns {
                                deletions.push(Deletion {
                                    agent,
                                    project_id: target.project_id.clone(),
                                    kind: ManifestKind::for_asset(entry.asset_type),
                                    root,
                                    manifest_key: file.manifest_key.clone(),
                                    absolute: absolute.clone(),
                                    directory_target: (target.form == FORM_DIRECTORY)
                                        .then(|| PathBuf::from(&target.path)),
                                    exists: true,
                                });
                            } else {
                                blocked.push(BlockedFile {
                                path: absolute.display().to_string(),
                                reason: if digest_matches {
                                    "the manifest does not record this file, so agent-sync cannot prove it wrote it"
                                        .to_string()
                                } else {
                                    "the file was modified on this machine — refusing to delete it"
                                        .to_string()
                                },
                            });
                            }
                        }
                    }
                }
            }

            // A blocked asset is kept whole: nothing was deleted yet, so the
            // ledger and the files stay consistent and the user can pick an exit.
            if request.mode == UninstallMode::Normal && !blocked.is_empty() {
                outcome.blocked.extend(blocked);
                continue;
            }

            for (agent, scope, project_id, path, server, label) in mcp_removals {
                if let Err(error) =
                    mcp_install::remove_server(agent.as_str(), &scope_str(scope), &path, &server)
                {
                    blocked.push(BlockedFile {
                        path: label,
                        reason: error.message,
                    });
                    continue;
                }
                book.get(agent, &project_id)?
                    .forget_in(&project_id, ManifestKind::Mcp, &server);
                outcome.removed.push(label);
            }

            // A failed MCP removal keeps the asset in the ledger, like a failed
            // file deletion does.
            if !blocked.is_empty() {
                outcome.blocked.extend(blocked);
                continue;
            }

            if request.mode == UninstallMode::Keep {
                outcome.warnings.extend(
                    blocked
                        .iter()
                        .map(|file| format!("{}: {}", file.path, file.reason)),
                );
                for (agent, project_id, kind, key) in keep_manifest_keys
                    .into_iter()
                    .map(|(agent, _scope, project_id, kind, key)| (agent, project_id, kind, key))
                {
                    book.get(agent, &project_id)?
                        .forget_in(&project_id, kind, &key);
                }
                outcome.kept.extend(kept);
                processed.push(entry_key(&entry));
                continue;
            }

            let mut directory_targets: Vec<(PathBuf, PathBuf)> = Vec::new();
            for deletion in deletions {
                if deletion.exists {
                    if let Err(source) = fs::remove_file(&deletion.absolute) {
                        blocked.push(BlockedFile {
                            path: deletion.absolute.display().to_string(),
                            reason: format!("cannot delete the file: {source}"),
                        });
                        continue;
                    }
                }
                outcome
                    .removed
                    .push(deletion.absolute.display().to_string());
                book.get(deletion.agent, &deletion.project_id)?.forget_in(
                    &deletion.project_id,
                    deletion.kind,
                    &deletion.manifest_key,
                );
                if let Some(directory) = deletion.directory_target {
                    directory_targets.push((deletion.root, directory));
                }
            }

            // A failed delete keeps the asset in the ledger; the files that did
            // disappear are already gone and their stale manifest entries are
            // re-cleaned on the next attempt.
            if !blocked.is_empty() {
                outcome.blocked.extend(blocked);
                continue;
            }

            for (root, directory) in directory_targets {
                prune_empty_dirs(&root, &directory);
            }
            for region in asset_regions {
                if !regions.contains(&region) {
                    regions.push(region);
                }
            }
            processed.push(entry_key(&entry));
        }
    }

    if !regions.is_empty() {
        let remaining = remaining_selection(local, &processed);
        let remaining_map: Vec<InstallMapEntry> = local
            .install_map
            .iter()
            .filter(|entry| !is_processed(&processed, entry))
            .cloned()
            .collect();
        for region in &regions {
            re_render_region(
                store_root,
                state_root,
                &mut book,
                region,
                &remaining,
                &remaining_map,
                &mut outcome,
            )?;
        }
    }

    if !processed.is_empty() {
        local
            .install_map
            .retain(|entry| !is_processed(&processed, entry));
        remove_from_installed(local, &processed);
        book.save_all()?;
        let path = global_local_path(state_root);
        local::write_global_atomic(&path, local)?;
    }

    Ok(outcome)
}

/// Re-render one managed region from the remaining selection.
///
/// The region write comes from the v2 install planner, so every remaining
/// asset contributes exactly as a fresh install would render it, using the v2
/// metadata and asset tree. The plan's own deletes are ignored: an uninstall
/// only changes the region it names.
fn re_render_region(
    store_root: &Path,
    state_root: &Path,
    book: &mut AgentManifestBook<'_>,
    region: &RegionTarget,
    remaining: &InstalledSelection,
    install_map: &[InstallMapEntry],
    outcome: &mut UninstallOutcome,
) -> Result<()> {
    let agent = adapters::by_id(region.agent);
    let project_root = project_root_for(agent, region.scope, &region.root);
    let project_root = (region.scope == Scope::Project).then_some(project_root.as_path());
    let targets = [region.agent.as_str().to_string()];
    let plan = install::plan_install_with_ledger(
        store_root,
        state_root,
        remaining,
        &targets,
        project_root,
        install_map,
        Some(region.project_id.as_str()).filter(|id| !id.is_empty()),
    )
    .map_err(|error| {
        error.with_detail(format!(
            "re-rendering the managed region {}",
            region.absolute.display()
        ))
    })?;
    outcome.warnings.extend(plan.warnings);

    let planned = plan.writes.iter().find(|write| {
        write.form == FORM_SINGLE_FILE && Path::new(&write.path) == region.absolute.as_path()
    });
    let contents = match planned {
        Some(write) => write.contents.clone(),
        None if !plan.blocked.is_empty() => {
            // A contributor could not be re-rendered. Writing an empty or
            // partial union would wipe content the user still has installed.
            outcome.warnings.extend(
                plan.blocked
                    .iter()
                    .map(|blocked| format!("{}: {}", blocked.path, blocked.reason)),
            );
            outcome.warnings.push(format!(
                "left {} unchanged because a contributing asset could not be re-rendered",
                region.absolute.display()
            ));
            return Ok(());
        }
        None => Vec::new(),
    };
    let contents = String::from_utf8_lossy(&contents).into_owned();

    // Do not create a file just to hold an empty region when nothing is left
    // and the target never existed.
    if contents.trim().is_empty() && !region.absolute.is_file() {
        book.get(region.agent, &region.project_id)?.forget_in(
            &region.project_id,
            region.kind,
            &region.manifest_key,
        );
        return Ok(());
    }

    writer::write_item(
        &region.root,
        Path::new(&region.manifest_key),
        ContentForm::SingleFile,
        &contents,
    )
    .map_err(map_writer_error)?;
    book.get(region.agent, &region.project_id)?.record_in(
        &region.project_id,
        region.kind,
        &region.manifest_key,
        TrackedContent::ManagedRegion,
        contents.trim(),
    );
    Ok(())
}

/// Remove `directory` and its empty parents, stopping before `root`.
fn prune_empty_dirs(root: &Path, directory: &Path) {
    if directory == root || !directory.starts_with(root) || !directory.is_dir() {
        return;
    }
    if let Ok(entries) = fs::read_dir(directory) {
        for entry in entries.flatten() {
            if entry
                .file_type()
                .map(|file_type| file_type.is_dir())
                .unwrap_or(false)
            {
                prune_empty_dirs(root, &entry.path());
            }
        }
    }
    let _ = fs::remove_dir(directory);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn absolute(path: &str) -> PathBuf {
        std::env::temp_dir()
            .join("wingharness-agent-sync-test")
            .join(path)
    }

    #[test]
    fn split_root_strips_the_manifest_key() {
        let base = absolute(".claude");
        let root = split_root(&base.join("skills/web-search"), "skills/web-search").unwrap();
        assert_eq!(root, base);
    }

    #[test]
    fn split_root_rejects_a_mismatch() {
        assert!(split_root(&absolute(".claude/x"), "skills/web-search").is_none());
    }

    #[test]
    fn split_root_rejects_relative_paths() {
        assert!(split_root(Path::new(".cursorrules"), ".cursorrules").is_none());
    }

    #[test]
    fn project_root_matches_the_adapter_root() {
        let project = absolute("project");
        let claude = adapters::by_id(AgentId::ClaudeCode);
        assert_eq!(
            project_root_for(claude, Scope::Project, &project.join(".claude")),
            project
        );

        let cursor = adapters::by_id(AgentId::Cursor);
        assert_eq!(project_root_for(cursor, Scope::Project, &project), project);
    }
}
