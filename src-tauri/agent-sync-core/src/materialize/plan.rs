use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::adapters::common::canonical_item_name;
use crate::adapters::subagent;
use crate::adapters::{Agent, DiscoveredContent};
use crate::assets::{meta as asset_meta, AssetKind, InstalledSelection};
use crate::error::{Error, Result};
use crate::model::{AgentId, ContentForm, Frontmatter, Item, ItemKind, Scope};
use crate::security::path_guard;
use crate::store::Store;

use super::mcp::ReconcileReport;
use super::writer::{self, Manifest, TrackedContent, WriteAction};

#[derive(Debug, Clone)]
pub struct PlannedWrite {
    pub relative_path: PathBuf,
    pub action: WriteAction,
    pub contents: String,
    pub form: ContentForm,
}

#[derive(Debug, Clone)]
pub struct PlannedDelete {
    pub relative_path: PathBuf,
}

#[derive(Debug, Default)]
pub struct MaterializePlan {
    pub writes: Vec<PlannedWrite>,
    pub deletes: Vec<PlannedDelete>,
    pub skipped: Vec<String>,
    /// Things that went wrong but didn't stop the plan — a store item that
    /// wouldn't parse, two items fighting over one path, a delete that had to
    /// be abandoned.
    ///
    /// Returned as data rather than printed. This is a library: the TUI runs
    /// on an alternate screen that a stray `eprintln!` corrupts mid-frame,
    /// and a print is impossible to assert on in a test. Plain `String`s
    /// rather than a typed enum to match the `skipped` field they sit beside
    /// — the two are the same kind of thing (a human-readable note about one
    /// agent/scope pass) and every consumer does the same thing with both,
    /// which is print them.
    pub warnings: Vec<String>,
}

impl MaterializePlan {
    pub fn is_empty(&self) -> bool {
        self.writes.iter().all(|w| w.action == WriteAction::NoOp) && self.deletes.is_empty()
    }

    /// Writes that would actually change something on disk.
    pub fn changed_writes(&self) -> impl Iterator<Item = &PlannedWrite> {
        self.writes.iter().filter(|w| w.action != WriteAction::NoOp)
    }
}

/// What `apply` actually did, plus anything it had to give up on.
#[derive(Debug, Default)]
pub struct ApplyReport {
    pub writes: Vec<PlannedWrite>,
    /// Same contract as `MaterializePlan::warnings`: non-fatal problems
    /// (a delete refused by the path guard, a file edited between planning
    /// and applying) surfaced as data for the caller to display.
    pub warnings: Vec<String>,
}

/// Compute what would change for one agent+scope, without writing anything.
/// This is what `sync --dry-run` and the Diff Preview TUI screen both render.
pub fn plan_materialize(
    agent: &dyn Agent,
    store: &Store,
    scope: Scope,
    project_root: &Path,
) -> Result<MaterializePlan> {
    plan_materialize_inner(agent, store, scope, project_root, None)
}

/// [`plan_materialize`], restricted to the assets the user selected.
///
/// Two differences from the unfiltered pass, both deliberate:
///
/// - only the selected skills/agents are read, by id, so an unselected asset
///   simply never enters the render — it is not treated as "removed";
/// - no deletes are produced at all. Deletes belong to an explicit uninstall;
///   deriving them from "did not render this round" would delete the
///   unselected assets' files, which is exactly the accident the empty
///   selection hard-stop exists to prevent.
///
/// An empty selection returns an empty plan before touching the store, the
/// manifest or the filesystem.
pub fn plan_materialize_selected(
    agent: &dyn Agent,
    store: &Store,
    scope: Scope,
    project_root: &Path,
    selection: &InstalledSelection,
) -> Result<MaterializePlan> {
    if selection_is_empty(selection) {
        return Ok(MaterializePlan::default());
    }
    plan_materialize_inner(agent, store, scope, project_root, Some(selection))
}

fn selection_is_empty(selection: &InstalledSelection) -> bool {
    selection.skills.is_empty() && selection.mcp.is_empty() && selection.agents.is_empty()
}

fn plan_materialize_inner(
    agent: &dyn Agent,
    store: &Store,
    scope: Scope,
    project_root: &Path,
    selection: Option<&InstalledSelection>,
) -> Result<MaterializePlan> {
    let mut plan = MaterializePlan::default();

    if !agent.supported_scopes().contains(&scope) {
        plan.skipped.push(format!(
            "{} does not support {scope:?} scope",
            agent.display_name()
        ));
        return Ok(plan);
    }
    if agent.experimental_read_only() {
        plan.skipped.push(format!(
            "{} is experimental/read-only — not materialized in v1",
            agent.display_name()
        ));
        return Ok(plan);
    }

    // No resolvable root (no home directory for a global scope) means skip,
    // never guess a path — writing an agent's config into whatever directory
    // the user happens to be in is worse than doing nothing.
    let Some(root) = agent.root(scope, project_root) else {
        plan.skipped.push(format!(
            "{} has no resolvable {scope:?} root on this machine (no home directory) — skipped",
            agent.display_name()
        ));
        return Ok(plan);
    };
    let manifest_path = Manifest::path_for(agent.id(), scope);
    let manifest = Manifest::load(&manifest_path);
    let mut rendered_paths: Vec<String> = Vec::new();
    // Which (kind, item) first claimed each relative path this round. Two
    // kinds can render into the same directory with the same file-naming
    // rule — Cursor/Windsurf/Cline treat Skill and Rule as one on-disk shape
    // — so a Skill and a Rule both named `deploy` produce the same path, and
    // whichever kind ran last used to silently overwrite the other (with the
    // manifest then recording only the survivor, so the loser's content was
    // gone with no trace and no message).
    let mut claimed_paths: BTreeMap<String, String> = BTreeMap::new();

    for &kind in agent.supported_kinds() {
        // Cursor / Windsurf / Cline collapse Skill+Rule into one SingleFile
        // path (`.cursorrules` etc.). Rendering each kind separately would
        // make the last kind wipe the earlier one — fold Skills into the
        // Rule pass when that form is live.
        let discovered = agent.discover_existing(kind, scope, project_root);
        let existing_form = determine_existing_form(&discovered);
        let collapses = collapses_skill_into_rule(agent)
            && existing_form == Some(ContentForm::SingleFile);
        if kind == ItemKind::Skill && collapses {
            continue;
        }

        // A selection plan renders only the kinds the selection mentions. The
        // Rule pass is the vehicle for selected skills on the collapsing
        // single-file agents, so it stays even though "rules" is not a
        // selectable asset kind. The unfiltered pass keeps folding skills into
        // the Rule pass exactly as it always has.
        let kind_selected = match selection {
            None => true,
            Some(selection) => match kind {
                ItemKind::Skill => !selection.skills.is_empty(),
                ItemKind::Subagent => !selection.agents.is_empty(),
                _ => false,
            },
        };
        let folds_skills = kind == ItemKind::Rule
            && collapses
            && selection.is_none_or(|selection| !selection.skills.is_empty());
        if !kind_selected && !folds_skills {
            continue;
        }

        let mut items = if kind_selected {
            items_for(
                store,
                kind,
                agent,
                scope,
                &mut plan.warnings,
                selection,
            )?
        } else {
            Vec::new()
        };
        if folds_skills {
            items.extend(items_for(
                store,
                ItemKind::Skill,
                agent,
                scope,
                &mut plan.warnings,
                selection,
            )?);
        }
        // Never write a Cursor `.cursor/agents/` copy that would shadow Claude
        // markdown (on disk or this sync). Skipped items drop out of
        // rendered_paths so a previously tracked Cursor file is deleted.
        // Untracked hand-written Cursor copies are warned — we do not delete
        // files we never wrote.
        if kind == ItemKind::Subagent && agent.id() == AgentId::Cursor {
            let skipped: Vec<Item> = items
                .iter()
                .filter(|i| subagent::cursor_should_skip_subagent(i, scope, project_root))
                .cloned()
                .collect();
            items.retain(|i| !subagent::cursor_should_skip_subagent(i, scope, project_root));
            for item in skipped {
                let rel = subagent::cursor_agents_dir().join(format!("{}.md", item.name()));
                let rel_key = rel.to_string_lossy().into_owned();
                let full = project_root.join(&rel);
                if full.is_file() && !manifest.tracked_paths().any(|p| p == rel_key.as_str()) {
                    plan.warnings.push(format!(
                        "{rel_key} exists but was not written by shaic and would shadow                          Claude's agent of the same id — remove it by hand"
                    ));
                }
            }
        }
        // Directory empties are handled by the delete pass below. A
        // SingleFile managed region lives inside a file shaic must never
        // unlink, so an empty item set still has to splice an empty region
        // or stale content stays there forever.
        //
        // A selected pass is different: it only renders what was selected, so
        // "no items loaded" usually means every selected id failed to load
        // (and was warned about). Splicing an empty region there would wipe
        // content the user never asked to remove.
        if selection.is_some() && items.is_empty() {
            continue;
        }
        let rendered = if items.is_empty() {
            if existing_form != Some(ContentForm::SingleFile) {
                continue;
            }
            agent.render(kind, &[], scope, existing_form)
        } else {
            agent.render(kind, &items, scope, existing_form)
        };

        for file in rendered {
            let path_key = file.relative_path.to_string_lossy().into_owned();
            let claim = claim_label(kind, &file.relative_path);
            if let Some(first) = claimed_paths.get(&path_key) {
                // Keep the first claim, deterministically: `supported_kinds()`
                // is a fixed-order constant, so which one survives doesn't
                // depend on filesystem or hash iteration order. The user
                // resolves it by renaming one of the two.
                plan.warnings.push(format!(
                    "{path_key} is rendered by both {first} and {claim} — keeping {first}; \
                     rename one of them so both can materialize"
                ));
                continue;
            }
            claimed_paths.insert(path_key.clone(), claim);

            let target = root.join(&file.relative_path);
            let action = writer::classify(&target, file.form, &file.contents);
            rendered_paths.push(path_key);
            plan.writes.push(PlannedWrite {
                relative_path: file.relative_path,
                action,
                contents: file.contents,
                form: file.form,
            });
        }
    }

    // Safe-delete candidates: manifest-tracked paths that are no longer part
    // of this round's render output, and whose on-disk content still matches
    // shaic's last recorded write (untouched since). Managed-region entries
    // can never qualify — see `Manifest::safe_to_delete` — so a legacy
    // single-file target that dropped out of the render output is read once
    // and then left alone.
    //
    // A selection plan never deletes: an asset the user did not select must
    // not lose its files just because it was not rendered this round.
    if selection.is_none() {
        for tracked in manifest.tracked_paths() {
            if rendered_paths.iter().any(|p| p == tracked) {
                continue;
            }
            let full = root.join(tracked);
            match std::fs::read_to_string(&full) {
                Ok(on_disk) => {
                    if manifest.safe_to_delete(tracked, &on_disk) {
                        plan.deletes.push(PlannedDelete {
                            relative_path: PathBuf::from(tracked),
                        });
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) => plan
                    .skipped
                    .push(format!("could not check {tracked} for delete: {e}")),
            }
        }
    }

    Ok(plan)
}

/// The store's items of `kind` that target this agent+scope, plus a warning
/// per file that couldn't be read.
///
/// Uses `list_items_with_skips` rather than `list_items` so a single corrupt
/// item file is *reported* instead of quietly vanishing from the plan: an
/// item silently missing from a render pass is indistinguishable from one the
/// user deleted on purpose, right up until its agent file gets cleaned up.
fn items_for(
    store: &Store,
    kind: ItemKind,
    agent: &dyn Agent,
    scope: Scope,
    warnings: &mut Vec<String>,
    selection: Option<&InstalledSelection>,
) -> Result<Vec<Item>> {
    if let Some(selection) = selection {
        let ids = match kind {
            ItemKind::Skill => &selection.skills,
            ItemKind::Subagent => &selection.agents,
            // Rules and commands are not selectable asset kinds; the v2
            // selection never asks for them directly.
            _ => return Ok(Vec::new()),
        };
        return items_for_selected(store, kind, agent, scope, ids, warnings);
    }

    let (items, skipped) = store.list_items_with_skips(kind)?;
    warnings.extend(
        skipped
            .into_iter()
            .map(|(_, message)| format!("could not read {message}")),
    );
    Ok(items
        .into_iter()
        .filter(|i| {
            i.frontmatter.scope.contains(&scope) && item_targets_agent(i, agent, kind, scope)
        })
        .collect())
}

/// Load selected asset ids for one kind.
///
/// The asset id is authoritative: a copied `SKILL.md`/`AGENT.md` may carry a
/// different frontmatter `name`, but the materialized file must be named after
/// the id the user selected. `supported_agents` in the metadata, when present,
/// is the targeting authority too — it is the set installation intersects
/// with the chosen targets.
fn items_for_selected(
    store: &Store,
    kind: ItemKind,
    agent: &dyn Agent,
    scope: Scope,
    ids: &[String],
    warnings: &mut Vec<String>,
) -> Result<Vec<Item>> {
    let mut ids: Vec<&String> = ids.iter().collect();
    ids.sort();
    ids.dedup();

    let mut items = Vec::new();
    for id in ids {
        if crate::model::validate_name(id).is_err() {
            warnings.push(format!("{kind:?} {id:?} isn't a valid asset id — skipped"));
            continue;
        }
        let mut item = match load_selected_item(store, kind, id) {
            Ok(Some(item)) => item,
            Ok(None) => {
                warnings.push(format!(
                    "selected {kind:?} {id:?} was not found in the store — skipped"
                ));
                continue;
            }
            Err(error) => {
                warnings.push(format!("could not read selected {kind:?} {id:?}: {error}"));
                continue;
            }
        };

        item.frontmatter.name = id.clone();
        if let Some(meta) = asset_meta_for(store.root(), kind, id, warnings) {
            item.frontmatter.name = meta.id.clone();
            let agents: Vec<AgentId> = meta
                .supported_agents
                .iter()
                .filter_map(|name| agent_from_str(name))
                .collect();
            if !agents.is_empty() {
                item.frontmatter.agents = agents;
            }
        }

        if item.frontmatter.scope.contains(&scope) && item_targets_agent(&item, agent, kind, scope) {
            items.push(item);
        }
    }
    Ok(items)
}

fn asset_meta_for(
    store_root: &Path,
    kind: ItemKind,
    id: &str,
    warnings: &mut Vec<String>,
) -> Option<crate::assets::AssetMeta> {
    let asset_kind = match kind {
        ItemKind::Skill => AssetKind::Skill,
        ItemKind::Subagent => AssetKind::Agent,
        _ => return None,
    };
    match asset_meta::read(store_root, asset_kind, id) {
        Ok(meta) => meta,
        Err(error) => {
            warnings.push(format!(
                "could not read the metadata of {kind:?} {id:?}: {error}"
            ));
            None
        }
    }
}

/// Read one selected item from the v2 store layout.
///
/// Skills already live where the v1 `Store` expects them. Agent assets live
/// at `agents/<id>/AGENT.md`, which the v1 `Store` does not know about, so
/// that path is read and parsed directly before falling back to the store.
fn load_selected_item(store: &Store, kind: ItemKind, id: &str) -> Result<Option<Item>> {
    if kind == ItemKind::Subagent {
        let entry = store.root().join("agents").join(id).join("AGENT.md");
        if entry.is_file() {
            let raw = std::fs::read_to_string(&entry).map_err(|source| Error::Io {
                path: entry.clone(),
                source,
            })?;
            return Ok(Some(item_from_asset_entry(ItemKind::Subagent, id, &raw)));
        }
    }
    match store.load_item(kind, id) {
        Ok(item) => Ok(Some(item)),
        Err(Error::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// Parse an asset entry, falling back to a minimal item when the frontmatter
/// is absent or holds fields this build does not know. The body is what gets
/// rendered; the metadata supplies the name and targeting separately.
fn item_from_asset_entry(kind: ItemKind, id: &str, raw: &str) -> Item {
    if let Ok(item) = crate::store::parse_item(kind, raw) {
        return item;
    }
    let body = strip_frontmatter(raw);
    let frontmatter = Frontmatter {
        name: id.to_string(),
        description: String::new(),
        applies_to: Vec::new(),
        tags: Vec::new(),
        scope: vec![Scope::Global, Scope::Project],
        agents: match kind {
            ItemKind::Subagent => ItemKind::SUBAGENT_AGENTS.to_vec(),
            _ => AgentId::ALL.to_vec(),
        },
        tools: Vec::new(),
        native: BTreeMap::new(),
    };
    // `id` is validated by the caller, and `Item::new` only rejects names that
    // are not a single plain path component.
    Item::new(kind, frontmatter, body)
        .expect("a validated asset id is always a valid item name")
}

fn strip_frontmatter(raw: &str) -> String {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let rest = match raw.strip_prefix("---\r\n").or_else(|| raw.strip_prefix("---\n")) {
        Some(rest) => rest,
        None => return raw.to_string(),
    };
    if let Some(index) = rest.find("\r\n---\r\n") {
        return rest[index + "\r\n---\r\n".len()..].trim_start().to_string();
    }
    if let Some(index) = rest.find("\n---\n") {
        return rest[index + "\n---\n".len()..].trim_start().to_string();
    }
    raw.to_string()
}

fn agent_from_str(value: &str) -> Option<AgentId> {
    AgentId::ALL
        .iter()
        .copied()
        .find(|agent| agent.as_str() == value)
}

/// Whether `item` should materialize for `agent`. Usually this is just
/// `agents.contains(agent)`. Project `AGENTS.md` is special: Codex and
/// OpenCode share one managed region, so a multi-agent sync must write the
/// union of rules aimed at either writer — otherwise the last agent wipes
/// the other's rules from disk while they remain in the store.
fn item_targets_agent(item: &Item, agent: &dyn Agent, kind: ItemKind, scope: Scope) -> bool {
    if item.frontmatter.agents.contains(&agent.id()) {
        return true;
    }
    kind == ItemKind::Rule
        && scope == Scope::Project
        && matches!(agent.id(), AgentId::Codex | AgentId::OpenCode)
        && item
            .frontmatter
            .agents
            .iter()
            .any(|a| matches!(a, AgentId::Codex | AgentId::OpenCode))
}

/// How a rendered path's owner is named in a collision warning. The item name
/// is recovered from the path the same way every reverse direction in the
/// crate does it (`canonical_item_name`), since `RenderedFile` doesn't carry
/// one; a path that isn't item-shaped (a combined `.cursorrules`) is
/// identified by kind alone.
fn claim_label(kind: ItemKind, relative_path: &Path) -> String {
    match canonical_item_name(relative_path) {
        Some(name) => format!("{kind:?} {name:?}"),
        None => format!("{kind:?}"),
    }
}

fn determine_existing_form(discovered: &[DiscoveredContent]) -> Option<ContentForm> {
    let has_dir = discovered.iter().any(|d| d.form == ContentForm::Directory);
    let has_single = discovered.iter().any(|d| d.form == ContentForm::SingleFile);
    match (has_dir, has_single) {
        (true, _) => Some(ContentForm::Directory),
        (false, true) => Some(ContentForm::SingleFile),
        (false, false) => None,
    }
}

/// Cursor / Windsurf / Cline treat Skill and Rule as the same on-disk shape
/// for SingleFile legacy paths — rendering them in separate kind passes
/// would make the second wipe the first.
fn collapses_skill_into_rule(agent: &dyn Agent) -> bool {
    matches!(
        agent.id(),
        AgentId::Cursor | AgentId::Windsurf | AgentId::Cline
    )
}

/// Pull an agent's on-disk items for `kind`+`scope` back into the canonical
/// store — the same idea as `reconcile_mcp`, via `Agent::reconcile_existing`
/// (the inverse of `render`, which most agents can only support for some
/// kinds; see each adapter for exactly which). New or changed items are
/// saved; an item whose parsed content already exactly matches the store's
/// copy is left untouched. Callers must only invoke this from `shaic import`
/// / TUI import — never from `sync` or a `--dry-run`/Diff Preview path —
/// since it writes into the store immediately rather than returning a plan
/// to review first.
pub fn reconcile_items(
    agent: &dyn Agent,
    store: &Store,
    kind: ItemKind,
    scope: Scope,
    project_root: &Path,
    force: bool,
) -> Result<ReconcileReport> {
    let mut report = ReconcileReport::default();
    // `discover_unowned` already yields nothing without a root, so this used
    // to be a silent no-op — the user saw a clean reconcile for an agent that
    // was never even looked at. Say so instead.
    if agent.root(scope, project_root).is_none() {
        report.warnings.push(format!(
            "{} has no resolvable {scope:?} root on this machine (no home directory) — \
             nothing was pulled from it",
            agent.display_name()
        ));
        return Ok(report);
    }
    for mut candidate in agent.reconcile_existing(kind, scope, project_root) {
        let name = candidate.name().to_string();
        // Distinguish "no store copy yet" from "store copy exists but is
        // unreadable" (corrupt frontmatter, etc.) — treating the latter as
        // the former would silently narrow the item's scope to just this
        // one on save, discarding whatever scopes the (unreadable) existing
        // copy actually covered.
        let existing = match store.load_item_with_warnings(kind, &name) {
            Ok((item, parse_warnings)) => {
                report.warnings.extend(parse_warnings);
                Some(item)
            }
            Err(Error::Io { source, .. }) if source.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => {
                report.rejected.push((
                    name,
                    format!("existing store copy unreadable, refusing to reconcile: {e}"),
                ));
                continue;
            }
        };
        if kind == ItemKind::Subagent && existing.is_some() && !force {
            report.rejected.push((
                name,
                "subagent already in store — refuse overwrite (pass force to replace)".to_string(),
            ));
            continue;
        }
        if let Some(existing) = &existing {
            // Keep every scope the store already had this item materializing
            // into, plus this one — so pulling a change made via one agent
            // doesn't quietly drop the item from scopes it already covered.
            let mut scopes = existing.frontmatter.scope.clone();
            if !scopes.contains(&scope) {
                scopes.push(scope);
            }
            candidate.frontmatter.scope = scopes;
            // Most on-disk formats can't carry description/tags/applies_to
            // at all (a heading-only Rule section, for instance) — a
            // `reconcile_existing` impl that can't recover a field always
            // leaves it empty, never a deliberate "clear this" signal, so an
            // empty field here means "inherit whatever the store already
            // had" rather than "wipe it".
            if candidate.frontmatter.description.is_empty() {
                candidate.frontmatter.description = existing.frontmatter.description.clone();
            }
            if candidate.frontmatter.tags.is_empty() {
                candidate.frontmatter.tags = existing.frontmatter.tags.clone();
            }
            if candidate.frontmatter.applies_to.is_empty() {
                candidate.frontmatter.applies_to = existing.frontmatter.applies_to.clone();
            }
            // Same as MCP reconcile: on-disk formats can't express per-agent
            // targeting, so an empty/default `agents` from parse must not
            // expand a restricted item to every agent.
            candidate.frontmatter.agents = existing.frontmatter.agents.clone();
            if kind == ItemKind::Subagent {
                // Force is last-wins for Subagent: disk tools (incl. empty)
                // replace the store allowlist. Native for the importing agent
                // is replaced or cleared; other agents' overlays stay.
                let mut native = existing.frontmatter.native.clone();
                let incoming = std::mem::take(&mut candidate.frontmatter.native);
                let key = agent.id().as_str();
                match incoming.get(key) {
                    Some(v) => {
                        native.insert(key.to_string(), v.clone());
                    }
                    None => {
                        native.remove(key);
                    }
                }
                candidate.frontmatter.native = native;
            }
        }
        if existing.as_ref() == Some(&candidate) {
            continue;
        }
        match store.save_item(&candidate) {
            Ok(()) => report.pulled.push(name),
            Err(e) => report.rejected.push((name, e.to_string())),
        }
    }
    Ok(report)
}

/// Execute a previously computed plan: perform each non-no-op write, apply
/// safe deletes, and update the provenance manifest to match.
pub fn apply(
    agent: &dyn Agent,
    plan: &MaterializePlan,
    scope: Scope,
    project_root: &Path,
) -> Result<ApplyReport> {
    // Unreachable in practice: a plan for an agent+scope with no resolvable
    // root is always empty, and `plan_materialize` already recorded the skip
    // note the user sees. Nothing to apply, and nowhere safe to apply it.
    let Some(root) = agent.root(scope, project_root) else {
        return Ok(ApplyReport::default());
    };
    let manifest_path = Manifest::path_for(agent.id(), scope);
    let mut manifest = Manifest::load(&manifest_path);
    let mut report = ApplyReport::default();

    let write_error = run_writes(&root, plan, &mut manifest, &mut report);
    // Deletes are computed from a complete render; a pass that couldn't
    // finish writing hasn't earned the right to remove anything.
    if write_error.is_none() {
        run_deletes(&root, plan, &mut manifest, &mut report);
    }

    // Save the manifest even when a write failed. Propagating the error
    // straight out used to skip this entirely, so every file the pass *had*
    // already written stayed unrecorded — permanently untracked, and
    // therefore never cleanable by any later sync. Recording what actually
    // landed is correct regardless of how the pass ended.
    let saved = manifest.save(&manifest_path);
    match write_error {
        Some(e) => {
            if let Err(save_error) = saved {
                report
                    .warnings
                    .push(format!("could not record what was written: {save_error}"));
            }
            Err(e)
        }
        None => {
            saved?;
            Ok(report)
        }
    }
}

/// Perform the plan's writes, recording each one in `manifest`. Returns the
/// first error rather than propagating it, so the caller can still persist
/// the manifest for everything written before it.
fn run_writes(
    root: &Path,
    plan: &MaterializePlan,
    manifest: &mut Manifest,
    report: &mut ApplyReport,
) -> Option<Error> {
    for write in &plan.writes {
        if write.action == WriteAction::NoOp {
            continue;
        }
        let action =
            match writer::write_item(root, &write.relative_path, write.form, &write.contents) {
                Ok((_target, action)) => action,
                Err(e) => return Some(e),
            };
        // Track single-file writes too, not just directory ones. Without
        // this, `common::is_still_shaic_owned` could never recognize shaic's
        // own single-file output, so the next reconcile read a legacy
        // `.cursorrules`/`.windsurfrules`/`.clinerules` back in as brand-new
        // *Rule* content — including the Skill items folded into that same
        // render pass — creating a phantom duplicate item that then
        // double-wrote the file forever. The tracked value is the managed
        // *region*, never the whole file, because everything outside the
        // markers is the user's to edit.
        let tracked = TrackedContent::for_form(write.form);
        let recorded = match write.form {
            ContentForm::Directory => write.contents.as_str(),
            ContentForm::SingleFile => write.contents.trim(),
        };
        manifest.record(&write.relative_path.to_string_lossy(), tracked, recorded);
        report.writes.push(PlannedWrite {
            action,
            ..write.clone()
        });
    }
    None
}

fn run_deletes(
    root: &Path,
    plan: &MaterializePlan,
    manifest: &mut Manifest,
    report: &mut ApplyReport,
) {
    for delete in &plan.deletes {
        let full = root.join(&delete.relative_path);
        let guarded = match path_guard::ensure_within(root, &full) {
            Ok(p) => p,
            Err(e) => {
                report.warnings.push(format!(
                    "refusing to delete {} ({e}); will retry next sync",
                    full.display()
                ));
                continue;
            }
        };
        if let Err(e) = path_guard::reject_if_symlink(&guarded) {
            report.warnings.push(format!(
                "refusing to delete {} ({e}); will retry next sync",
                guarded.display()
            ));
            continue;
        }
        // Re-check ownership against what's on disk *now*, not against what
        // planning saw. A plan is shown to the user and waits for a
        // confirmation; in that window the file can be edited, and deleting
        // it then destroys an edit shaic explicitly promised never to touch.
        // The read is cheap next to the consequence of skipping it.
        let tracked_key = delete.relative_path.to_string_lossy().into_owned();
        match std::fs::read_to_string(&guarded) {
            Ok(on_disk) if !manifest.safe_to_delete(&tracked_key, &on_disk) => {
                report.warnings.push(format!(
                    "{} changed since this was planned — leaving it alone",
                    guarded.display()
                ));
                continue;
            }
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                report.warnings.push(format!(
                    "could not re-check {} before deleting it ({e}); will retry next sync",
                    guarded.display()
                ));
                continue;
            }
            // Already gone: nothing to remove, but the manifest entry should
            // still go, which the `remove_file` arm below handles.
            _ => {}
        }
        match std::fs::remove_file(&guarded) {
            Ok(()) => manifest.forget(&tracked_key),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => manifest.forget(&tracked_key),
            Err(e) => report.warnings.push(format!(
                "could not delete {} ({e}); will retry next sync",
                guarded.display()
            )),
        }
    }
}
