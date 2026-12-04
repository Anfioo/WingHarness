# AI Config Sync

The AI config sync page keeps this machine's AI tool assets — skills, MCP
server definitions and subagents — in one git repository, and installs assets
from that repository into the agent tools installed here. The page is at
`/ai-config` (sidebar: **AI config sync**) and has six tabs: **Assets**,
**Install**, **Projects**, **Decision**, **Installed** and **Check report**.

The assets tab is a workspace: a searchable asset list on the left and an
inspector on the right. The inspector carries the publish, install and
uninstall actions for the selected asset and shows every target it is
installed to. The **Install** tab chooses assets, scope and target agents,
reviews the preflight plan and installs; its selection survives switching
tabs. The decision tab uses the same list/inspector layout for scan
candidates.

Installs can target the global agent directories or one registered project.
The project tab maintains a machine-local registry (`id`, `name`, `root`); the
project id is immutable and is recorded on every project target. Project-level
scanning, a project branch and a worktree are not part of this release, and
pulling only follows global targets.

## Repository

The repository is a normal git repository, cloned to or created under
`<data dir>/agent-sync/repo`. A v2 repository carries a
`.agent-sync-store.json` marker (`schema: 2`) and a `.gitattributes` with
`* -text`; both are written by the initial commit, and the store's local
`core.autocrlf` is set to `false`. File digests are byte hashes, so those two
settings are what keep a checkout on another machine identical. A repository
with a missing or v1 marker is refused — the page asks for a new repository
instead of migrating the old one.

The repository has **no generated `.gitignore`**. Built-in ignores live only in
the app's evaluator, and publishing commits an explicit, path-limited file set
with `git add -f`, so an inherited global exclude can never drop an asset file.
A store whose root carries a `.gitignore`, or lacks `.gitattributes`, is an
older layout: it is refused with a clear error and never migrated in place.

```text
<repo>/
  .agent-sync-store.json
  .gitattributes
  meta/skill/<id>.json        metadata, one file per asset
  meta/mcp/<id>.json
  meta/agent/<id>.json
  skills/<id>/SKILL.md + attachments
  agents/<id>/AGENT.md + attachments
  mcp/<id>.toml
```

Each metadata file is the single source of truth for that asset. Only schema 2
is accepted, and it requires `files[]` (`relativePath`, `digest`, `size`),
`exclude[]` and `include[]`; a schema 1 file, or one without a file index, is
rejected with a clear error rather than upgraded. `contentDigest` is a cache
derived from `files[]`: a file that disagrees with its own index is treated as
damaged/`pending`. `files[]` is sorted by path and holds asset-relative,
`/`-separated paths; an MCP asset's index is its single `<id>.toml` file, and a
deleted tombstone may have an empty index and no digest. The asset state shown
in the list is derived from the metadata and `HEAD`; it is never persisted, so a
publish does not add a third "state" commit.

## Workflow

### Initialize

**Initialize** clones the given remote, or creates a local repository when the
field is empty. A cloned v2 repository is reused as-is; `remote` is recorded in
`global.local.json` either way.

### Scan

**Scan this machine** (in the **Decision** tab) reads the global directories of
the installed agent tools and writes a machine-local index at
`<data dir>/agent-sync/scan/index.json`. It never writes the repository: no
asset file, no metadata and no `AssetState` changes. A newly discovered asset
therefore shows as `new`, not as a local change, until the user imports it.
The source bytes are copied verbatim on import; nothing is re-rendered.

- Skills: `skills/` under the Claude Code, Codex and OpenCode global roots.
  A directory without `SKILL.md` is skipped and reported.
- Agents: markdown subagents under `agents/` (and OpenCode's singular
  `agent/`). Codex TOML subagents cannot be an `AGENT.md` payload and are not
  imported.
- MCP: the server entries of the agent tool's own configuration file; each
  server becomes one `mcp/<id>.toml`.

There is no separate draft area and no `.skillignore`. One app-side evaluator
decides the publishable set for scan, check and publish:

1. built-in ignores (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`,
   `.DS_Store`, `node_modules/`, and a stray `.skillignore`);
2. `meta.include[]` re-admits a built-in-ignored file;
3. `meta.exclude[]` then removes files and wins over `include`.

Only publishable files are copied into the repository on import, so `.env`
never lands in the working tree and never takes part in the digest — a skill
with a local `.env` no longer looks conflicted. The entry file (`SKILL.md`,
`AGENT.md`, `<id>.toml`) can never be excluded, and an empty asset is refused.
`include` only bypasses the built-in ignore; the checker's sensitive-file rule
still blocks a re-admitted `.env` unless the publish explicitly allows secrets.

The index lists each candidate with its kind, id, status (`new`, `changed`,
`unchanged`, `conflict`, `removed`), decision (`pending`, `imported`,
`ignore`), winning source, every source (`agent`, `scope`, `root`,
`relativePath`), the repository version it compares with, the candidate
digest, the publishable files, the per-file changes, the excluded files and
any conflicts. Import creates or refreshes `meta/<type>/<id>.json` in the
working tree: a new asset starts at version `0.0.0`; an existing asset keeps
its version, `name`, `description`, `remark`, `exclude` and `include`, and
only `files[]` / `contentDigest` / `updatedAt` change. Before writing anything,
import re-reads the winning source and verifies every indexed file digest; a
source that changed after the scan is refused with a "scan again" error and
nothing is written.

`removed` means the repository has the asset but this scan found no source for
it. It is display-only: the files are never deleted and the candidate cannot be
imported. Ignoring a candidate writes only the index. An ignored candidate
stays ignored on a re-scan while its digest is unchanged; a changed candidate
returns to `pending`. Import marks the candidate `imported`, and the next scan
judges it again from the repository content (`unchanged` once the import
matches).

`supportedAgents` has two rules. A brand-new asset records the deduplicated
union of every agent whose source produced it (for example Codex + Claude
Code → `["claude-code", "codex"]`), not only the winner. An existing asset
keeps the value it already has, including an empty value, which means "every
agent"; neither a scan nor an import narrows or widens what the user chose.
The asset detail edits the list and saves it as a metadata-only commit
(`meta(skill/<id>): supported agents: …`) with a patch bump, without staging
asset files.

Sources are ranked per agent. For skills and agents, a lower-priority source
whose publishable file digest differs is reported as a conflict. MCP compares a
normalized transport signature (command, args, URL, bearer); `env`, `agents` and
`scope` are source-local, so differently wired copies of the same server are not
a conflict — the highest-priority source is used. Symbolic links, nested `.git`
trees and oversized files are skipped with a reason, and an asset marked
`deleted` in the repository is never re-imported.

Because only import writes into the working tree, the repository stays
untouched through any number of scans. Import does not commit or push; the
working tree is dirty from the import until the publish, and pull and push
require the unpublished change to be published or aborted first.

### Check

The checker runs per file over the asset's publish set:

- **Blocked**: `.env` files, PEM private keys, `sk-` API keys and AWS `AKIA`
  access key IDs. A file re-admitted through `include[]` is still checked and
  still blocked here; publishing it needs the explicit allow-secrets switch.
- **Warnings**: other suspicious content, including binary files that cannot
  be scanned. Every MCP asset also carries a warning that `env`, `command`,
  `args` or `url` may contain account passwords or tokens and that scanning
  cannot guarantee detection.
- **Excluded**: files the built-in or `exclude[]` rules left out.
- **Scanned**: every file the checker read.

The report is stored as `reports/last-check.json` and the **Check report** tab
shows the latest one. Blocked findings disable publishing; warnings need an
explicit "I reviewed the warnings" confirmation in the publish dialog. Running
a publish always runs the check again; the dialog can never bypass it.

### Publish

A publish is always two commits, in this order:

1. **metadata** — version bump (patch by default), the rebuilt `files[]` index,
   the matching `contentDigest`, `deleted: false`, and the user's
   `exclude`/`include` preserved;
2. **asset** — the asset tree, added and removed strictly from the publish
   set (`git add -f -- <paths>`, `git rm --ignore-unmatch -- <removed>`). The
   `-f` is path-limited and never `-A`: the evaluator already chose the set, so
   no inherited ignore may drop a file, and no unrelated file is staged.

After the asset commit the publisher verifies that the `HEAD` tree is exactly
`files[]`; a mismatch leaves the asset `pending` and the retry completes the
same version.

The asset files are first copied to a staging snapshot under
`state/staging/<kind>/<id>-<version>/`, so a failed asset commit can be retried
against the same version without re-reading the source directory. If the asset
commit failed, the asset list shows `pending` and the publish dialog retries
the same version; **Abort** undoes the unpublished metadata commit and clears
the snapshot. A push failure leaves the commit local: the repo card's **Push**
(and the publish result's retry) uploads it later (`committed_unpushed`).

Renaming or deleting attachments is covered by `removed`: the publish set is
the current tree and `removed` is `HEAD − publish set`; both go into the same
asset commit, so nothing is left behind.

### Install

The install tab lists the repository assets. The selection starts empty:
with nothing selected, install plans no write and no delete. Before writing,
the dialog asks the engine for a preflight plan: asset × agent × scope × path,
the skipped targets and their reasons, MCP objects, and per-agent availability.
The target list always shows every agent. Each agent can show more than one tag
under its name, one per outcome. Assets the plan can install are a green
supported tag. Assets inside `supportedAgents` that another capability rejects
(attachments, scope, transport) are a grey unsupported tag; clicking it lists
each one as `kind/id` followed by the engine's reason. Assets outside that set
are a red disabled tag; clicking it lists each one as `kind/id` and says the
agent is not enabled in the asset. Only an agent with a green tag can have its
checkbox toggled. With no asset selected, or before a plan exists, every agent
is a single red tag. The UI disables an agent from that result, not from a
separate guess.

**Install target** is either the global agent directories or one registered
project. A project request names the immutable project id; the command layer
resolves its root from `global.local.json.projects` and passes it to the
engine. `installMap.targets[]` records `scope` and `projectId` next to the
actual destination path, so the same asset can be installed globally and into
several projects.

**Install** materializes an asset per target:

- a directory skill/agent is copied file by file under the agent's skills or
  agents directory, including every attachment;
- a single-file/whole-file target (Cursor `.mdc`/`.cursorrules`, Copilot
  instructions, an agent `<id>.md`) is translated: the source `SKILL.md`
  frontmatter is split off, known fields (`description`, `applies_to`, `tags`,
  `tools`, native overlays) are carried over, and the adapter writes its own
  single frontmatter block;
- a **single-file agent never receives a partial skill**. When the skill has
  attachments, the agent is skipped entirely with an explicit reason — no
  entry, no ledger target, no false "installed";
- a managed region (`.cursorrules`, a legacy rules file) is planned as the
  union of the assets already installed into that `(agent, scope, project,
file)` plus the new selection. Installing C after A+B rewrites A+B+C; every
  contributor's ledger digest follows the merged region.

`meta.supportedAgents` (empty = all) is the first filter, followed by the
agent's supported kinds/scopes and read-only flag, then the attachment rule
and, for MCP, the transport capability table. A skipped reason says which
agent does not support the asset and that `supportedAgents` can be edited.

What was written is recorded in `global.local.json` (`installMap`): asset,
version, content digest, and one target per `(agent, scope, projectId, path,
form)`. An install only adds or updates the targets it wrote; a target it did
not touch stays in the ledger (removing a target is an explicit uninstall).
The manifest under `state/` is the deletion authority; `installMap` is the
per-asset ledger. Version 4 is the only accepted shape; any other version is a
clear error rather than a silent empty ledger. The status response re-checks every target against the disk
and the panel shows `ok` / `modified` / `missing`, plus a `target removed`
marker for a target whose agent is no longer selected. That check is read-only:
it never deletes or rewrites anything.

**MCP** goes through the same plan, trust gate, ledger and outcome. For each
selected server the engine filters `meta.supportedAgents`, checks the agent's
transport capability (stdio/HTTP), and merges only the managed keys into the
agent's JSON or TOML config. Unknown keys (`enabled`, `timeout`, `headers`,
`auth`, other servers) are preserved, a `.bak` copy is written first, and the
write is atomic. The target is recorded with `form: "mcp-object"`, the config
file as `path` and the server name as `entry`. `env` and secret values are
written as-is in this round; the plan and the UI warn that these values are
written unchanged, and the trust gate still shows the transport
(command/args or URL, never env values).

When the repository has a remote, the first install into a new commit asks for
confirmation. The trust record binds the remote, the commit and the digest of
the planned writes (including MCP objects); any change to one of them asks
again.

### Uninstall

The **Installed** tab lists every asset in the install ledger, grouped by the
global target and by project (each project shows its registered root). Every
row shows the target agent, scope, path and the verified `ok`/`modified`/
`missing` state. Selecting an asset opens the same safe-delete dialog as the
install flow. An asset's ledger is per asset, so uninstalling it removes all
of its targets — global and project alike; the tab says so explicitly.

Uninstall removes the files recorded for the selected assets, but only when
both the manifest entry and the installed digest still match. A file modified
on this machine is never deleted silently: with `normal` the asset is left
whole and the call returns `blocked`; the user can then choose **keep** (leave
the files, drop the ledger) or **force** (delete anyway). Removing one asset
from a shared managed region re-renders the region from the remaining
installed assets, so the other assets' content stays. An MCP target removes
only its server object: the manifest must own it and its redacted digest must
still match, so a hand-edited server is blocked and can be kept or forced. The
rest of the shared config file is untouched.

### Pull and schedule

**Pull** fetches the repository, scans every changed file of the installed
assets, and materializes only when the trust record still matches. An incoming
commit with a new remote/commit pair returns `needs_confirm` and only updates
the repository; the user confirms through the install tab, which writes the
changes with a fresh trust entry.

An installed MCP server is followed like a file asset: a changed server that
still matches the trust record is merged again, and a changed transport asks
for confirmation. A remote **deletion** only produces a `deleted` change
record; no local file or server object is removed, and target removal and
stale-file cleanup are deliberately deferred (TODO). Only the explicit
uninstall path deletes anything.

The schedule is stored in `global.local.json`. While the app runs, a one-minute
tick asks the engine whether the configured interval has elapsed; a due tick
pulls and materializes only changes covered by the stored trust record. An
unconfirmed change updates the repository and is not written to any agent
directory.

## Data locations

Everything lives under the configured data directory:

```text
<data dir>/agent-sync/
  repo/                 the git clone
  state/                per-agent manifests and publish staging snapshots
  projects/<id>.local.json  per-project record of the registry
  reports/last-check.json
  global.local.json     machine-local ledger: installed selection, targets,
                        installMap, sourceMap, projects, trust, schedule,
                        lastSync
```

`state/` holds the provenance manifests, not the install ledger. There is a
single file per agent, split by target and asset kind:

```toml
version = 4

[global.skills]                # the global target
"skills/shadcn/SKILL.md" = "whole:…"

[global.mcp]
agentmemory = "whole:…"

[projects.demo.skills]         # project "demo"
"skills/shadcn/SKILL.md" = "whole:…"
```

A `whole:` value covers the entire file the app wrote; `region:` covers only
the managed block between `<!-- shaic:begin -->` and `<!-- shaic:end -->` in a
shared file. MCP entries are keyed by server name and hash the redacted server
object (env removed). Uninstall uses these digests to prove the app wrote the
file and that it was not edited since. Only this shape is read; an older file
is an error and can simply be removed. The asset, version, destination path
and project id live in `global.local.json.installMap`, not here.

`sourceMap` records where each asset was discovered: per source an `agent`,
`scope`, `root`, `relativePath` and `priority`. The full path is
`root + relativePath`; it is stored only on this machine and never in the
repository. The scan refreshes it, so it answers "which agent and folder did
this asset come from" without rescanning to rediscover it.

`global.local.json` is machine-local and is never committed. It is written
atomically. Only a missing file falls back to the defaults: a present file that
cannot be parsed (including an older shape with missing fields) is reported as
an error and left in place, never silently defaulted or moved aside. Its
`projects` list is the registry the project tab edits. Each registered project
also gets a record at `<data dir>/agent-sync/projects/<id>.local.json` with its
immutable id and root; nothing is written into the project directory until an
install actually targets it. Removing a project deletes that record but leaves
the project's files alone.

## Security

- The checker and the push-time scan are the only gates; publishing with
  `allowSecrets` overrides blocked findings at the engine level, while the UI
  only offers that switch for warnings. Pushing retried commits is always
  strict.
- Pull re-scans every changed file after the fast-forward, so a secret that
  arrives from the remote is blocked before materialization.
- Trust is bound to the remote, the commit and the planned write digest. A
  changed remote, commit or write set invalidates it.
- The app never stores credentials for the remote; git uses the machine's own
  credential helper or SSH agent.

There is no OS-level file protection: an edit made outside the app is detected
at uninstall time (digest mismatch) but nothing prevents it. Protection is
inside the app only; no git hook is installed.

## Known limitations

- **Project level logic is partial.** The registry, project target and ledger
  work; project scanning, its branch/worktree and project pull do not exist
  yet.
- **Deletion is deferred.** A remote deletion, a removed install target and a
  stale file are recorded/displayed but never deleted by an install or pull.
  Only the explicit uninstall removes files or MCP objects.
- **MCP credentials are written as-is.** `env`/secret values are not vaulted,
  redacted or converted to agent-native references in this round
  (**TODO: MCP credential policy**). The checker warns that an MCP definition
  may carry account passwords or tokens, and scanning cannot guarantee
  detection; the user must review before publishing.
- **Single-file agents and attachments.** A skill with attachments is skipped
  for a single-file agent instead of being bundled or partially installed.
- **The MCP public-config shape is version-dependent.** HTTP is enabled only
  for the agents whose format is known (Claude Code, Cursor, Copilot, Codex,
  OpenCode); Windsurf HTTP skips explicitly rather than guessing.
- **`kept_by_user` is not yet excluded from scans.** A file kept during
  uninstall can be imported again by a later scan.
- **Deleting an asset** is not exposed in the UI; the engine supports the
  tombstone path but no command calls it.
- **Binary and oversized files** cannot be secret-scanned; pull asks for
  confirmation before writing them.

## Origin

The crate derives from the `core/` crate of
[shaic](https://github.com/dariocurr/shaic) v0.3.0 (MIT). The v2 asset layer is
the application path and accepts only the current on-disk formats; the v1 store
and materializer remain behind the legacy CLI APIs and are never used to read
the app's state. The MIT notice and upstream license stay in
`licenses/shaic-LICENSE.txt`, and `agent-sync-core/UPSTREAM.md` records the
port.

## Tests

```bash
cd src-tauri
cargo check -p agent-sync-core
cargo test -p agent-sync-core
```

The suite uses temporary repositories and a local bare remote; no real agent
directory and no network is touched.
