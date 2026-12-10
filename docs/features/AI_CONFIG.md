# AI Config Sync

The AI config sync page keeps this machine's AI tool assets — skills, MCP
server definitions and subagents — in one git repository, and installs assets
from that repository into the agent tools installed here. The page is at
`/ai-config` (sidebar: **AI config sync**) and has eight tabs: **Assets**,
**Install**, **Projects**, **Project assets**, **Decision**, **Installed**,
**Check report** and **History**.

The assets tab is a workspace: a searchable asset list on the left and an
inspector on the right. The inspector carries the publish, install and
uninstall actions for the selected asset and shows every target it is
installed to. The **Install** tab chooses one agent plus a source and a target, then the
source's assets, reviews the preflight plan and installs; its selection
survives switching tabs. The decision tab uses the same list/inspector layout for scan
candidates. The **Project assets** tab is the same workspace over one project
store, and its status card adds the project branch's push action.

The **History** tab draws the repository as a board: one column per history,
one card per asset path. The backend returns a flat `git log --all --date-order`
list; the tab finds each history's origin — the main store plus one per project
branch — and gives each one a column, HEAD first. A column starts at its origin
(the initialization commit, or the oldest commit when there is none) and then
carries one card per asset path, sorted by kind and id. A card is that path's
chain, oldest first: metadata, supported-agents edits, releases, forks and
merges. Commits that speak about no asset go to an **Other commits** card, and a
column whose commits are all filtered away says so.

A fork or merge is joined to the release it copied: the tab resolves the commit's
source relation to the source branch's release of the same version and draws a
dashed wire from that release to the fork, its stroke blending the source
history's colour into the fork's. The wire is measured from the rendered cards,
not computed from the model, so a card's real height is always the anchor. When
the source commit is not in the loaded log, the wire becomes a red dashed stub
from the column's edge, the node carries a warning icon and the column a red
border; the footer counts the unresolved sources. Hiding a branch removes its
column and every wire that touches it.

The toolbar searches subjects, ids, hashes, authors and refs, filters by kind,
hides metadata-only commits and shows how many commits survive. The branch chips
toggle each history's column — hiding every column shows an explicit empty
state. The path select highlights one asset path across every branch, and
clicking any node does the same while showing that commit in the footer; a
second click clears both. The fork-lines switch hides the wires, and the
endpoint switch attaches them to the version nodes or to the path cards. The
footer shows the selected commit's full hash (copyable), subject, author,
absolute and relative time, parents, refs and related commits. A related commit
chip clears the filters, unhides the branch, scrolls the board to the target and
flashes it. With nothing selected, the footer summarises the visible branches,
paths, drawn lines and warnings. The header legend names the event markers and
the missing-source warning. Nothing checks out, reverts or cherry-picks. An
uninitialized repository, an empty one, a load failure and a single-commit
repository each get their own state.

File rows are previewable in both places. An asset's file row opens a dialog
with the file content and its committed diff; a decision candidate's change or
file row opens the content its scan source holds plus a **Changes** tab with
the repository-vs-source unified diff. The two dialogs share the same loading,
error and binary/oversized handling.

An install has two independent dimensions: the **source** is the main store or
one registered project, and the **target** is the global agent directories or
one registered project. Every combination is allowed. The project tab maintains
a machine-local registry (`id`, `name`, `root`); the project id is immutable and
is recorded on every target and ledger entry. Saving a project creates its own
store — a worktree on a project branch — before the registry record is written.
Pull fast-forwards the main store and every registered project worktree, but
only the main store's installed assets are followed.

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
deleted tombstone may have an empty index and no digest. There is no
`updatedAt` field: the metadata carries `createdAt` only, and the inspector's
"Updated" value comes from the latest commit. The asset state shown in the list
is derived from the metadata and `HEAD`; it is never persisted, so a publish
does not add a third "state" commit.

## Workflow

### Initialize

**Initialize** clones the given remote, or creates a local repository when the
field is empty. A cloned v2 repository is reused as-is; `remote` is recorded in
`global.local.json` either way. The remote is optional: it is only a backup or
sync target. A filesystem path is a valid remote as well as an https, ssh or git
URL, so a store can sync through a folder or a network share. Initialization
pushes the first commit when a remote is configured, but nothing else does —
every later publish, import, fork and merge stays local until the user presses
**Push**. With no remote, Push and Pull are disabled and a pull is a no-op; the
local workflow — publish, install, fork and merge — works end to end.

A clone fetches every remote branch but checks out only the default branch.
Initialization therefore takes over each project branch: a branch whose tip
carries the schema 2 marker and `.gitattributes`, and whose name is a valid
project id, gets a local branch `<id>` tracking `origin/<id>` and a worktree at
`<data dir>/agent-sync/repo-<id>`. The registry records it with an empty `root`
— **Not bound** — so the store is immediately browsable while the user still has
to pick the real project folder. A branch that was already adopted is reused, so
a repeated initialization changes nothing. The result reports every discovered
project branch as `adopted`, `created` (a local branch already existed without a
worktree) or `skipped` (with the reason: an invalid id, a directory that is not
a store, or a branch checked out elsewhere). A branch that is not a project
store is not listed at all, and a local-only repository has no project branches.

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

OpenCode is the one agent with a JSONC config. Its shared file is
`<project>/opencode.jsonc` (falling back to `opencode.json`, then
`.opencode/opencode.jsonc`, then `.opencode/opencode.json`) for a project, and
`$XDG_CONFIG_HOME/opencode/opencode.jsonc` (or `opencode.json`) globally. This
matches `opencode mcp add`: the project root wins over `.opencode/`, `.jsonc`
wins over `.json` within a directory, and when none exists the engine creates
the root `<project>/opencode.json`. Servers live under `mcp.servers`, each as
`{ "type": "local", "command": [cmd, ...args], "environment": { ... } }` (or
`type: "remote"` with a `url`), with the command array written multi-line.
Reads accept `//` and `/* */` comments and trailing commas. A write rewrites
`mcp.servers` entry by entry, so unchanged entries keep their exact bytes and
every comment — around `mcp`, inside `servers`, and between entries — plus
`mcp`'s other keys (`timeout`, …), indentation and key order survive. The same
tolerant parser is used for every JSON config; only OpenCode's files are
spliced this way, and a document whose structure cannot be followed falls back
to a pretty-printed rewrite.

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
only `files[]` and `contentDigest` change. Before writing anything,
import re-reads the winning source and verifies every indexed file digest; a
source that changed after the scan is refused with a "scan again" error and
nothing is written.

`removed` means the repository has the asset but this scan found no source for
it. It is display-only: the files are never deleted and the candidate cannot be
imported. Ignoring a candidate writes only the index. A decision survives a
re-scan only while the candidate digest is unchanged: `ignore` stays ignored,
and `imported` stays imported once its content matches the repository
(`unchanged`). Any content change returns the candidate to `pending`.

Import moves the candidate into the **History** section immediately, without a
re-scan. The Decision tab separates **Awaiting decision** (pending,
new/changed/conflict) from **History** (imported, ignored and unchanged
candidates); history rows can still be previewed. The candidate file preview
has a **Changes** tab with the unified diff of the repository copy (`a/`)
against the winning candidate source (`b/`); identical content shows "No
differences", and a binary or oversized file is an explicit error.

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
a conflict — the highest-priority source is used. The repository file
`mcp/<id>.toml` holds only the server itself (`name`, command/args or URL,
`env`); `scope` and `agents` describe where one machine found it and are never
written to the store. Symbolic links, nested `.git`
trees and oversized files are skipped with a reason, and an asset marked
`deleted` in the repository is never re-imported.

Because only import writes into the working tree, the repository stays
untouched through any number of scans. Import does not commit or push; the
working tree is dirty from the import until the publish, and pull and push
require the unpublished change to be published or aborted first.

**Project scan** uses the same engine with the project scope. The Decision tab
switches between **Global** and **Project**; with the project scope selected,
the project dropdown comes from the registry and only that project's
project-level directories are read (`.claude/skills`, the project MCP configs,
and so on). The result is a `ScanIndex` with the same shape, written to
`<data dir>/agent-sync/scan/<projectId>/index.json` — a different file from the
global index, so decisions in one scope never touch the other. Decisions and
import behave identically; a project import writes the candidate into the
project store's working tree (`repo-<projectId>`), and the candidate's sources
carry `scope: "project"`. Publishing that imported asset from the project
assets tab commits it to the project branch.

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

A publish checks only the files that differ from `HEAD` below the asset prefix
(new or modified). Removed files carry no content and are not read, and an
unchanged attachment is never re-scanned, so publishing a large asset costs
proportionally to what changed. The **Check report** tab still runs the full
tree check. The push-time outgoing-diff secret scan is unchanged.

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

Both commits are local. Publishing never pushes; the repo card's **Push** (or
the project card's) is the only upload path, so a local store with no remote
works end to end.

The asset files are first copied to a staging snapshot under
`state/staging/<kind>/<id>-<version>/`, so a failed asset commit can be retried
against the same version. A retry reuses that version only while the working
tree still matches what the version records — either directly or because the
snapshot is byte-identical to the current files. If the user edited files
between attempts, the retry does **not** restore the old snapshot: it publishes
a fresh version with the new content and discards the abandoned snapshot.
**Abort** undoes the unpublished metadata commit and clears the snapshot.
Publishing an unchanged, ready asset is a no-op: no version bump and no empty
metadata commit.

Renaming or deleting attachments is covered by `removed`: the publish set is
the current tree and `removed` is `HEAD − publish set`; both go into the same
asset commit, so nothing is left behind.

### Install

Installing is a three-step flow over one card layout, with a stepper in the
header: **Setup** chooses exactly **one agent** and the **source** (the main
store or one registered project) and the **target** (the global agent
directories or one registered project); **Assets** chooses the source's assets;
**Preflight** reviews the plan and installs. The selection survives switching
tabs. A step already reached stays clickable after going back; a step not yet
reached cannot be skipped. Changing the source clears the selection and returns
the stepper to Setup.

The source and target are picked through two selectable cards, **Global** and
**Project**. A selected card shows its store: the library path, the branch, the
HEAD commit and whether the working tree is clean. The Global card reads the
main repository's status; a Project card reads that project's own store
(`repo-<projectId>`) and says so when the store does not exist yet. A project
with an empty `root` is listed as **Not bound** and cannot be selected; binding
its folder in the projects tab makes it usable without touching the store.

Any source/target combination is allowed. A same-store install (global →
global, project X → X) only materializes. A cross-store install first copies the
asset and then materializes it from the target store:

- global → project: fork into the project store and commit
  `fork[main](<type>/<id>): v<version>`;
- project A → project B: fork from A into B and commit
  `fork[A](<type>/<id>): v<version>`;
- project → global: merge into the main store as a release — the project bumps
  one patch version, the main store commits `merge[<project>](<type>/<id>):
  v<version>` with that version, and the project records it as its base.

The cross-store action is labelled on the preflight — **Fork** when the target
is a project, **Merge** when it is the main store — and the primary button
carries the same label instead of **Install**/**Update**. The merge preview
lists each asset with its action and its version change (`v3 → v4`), read from
the same decision the install takes.

The source asset must be `ready` and published (`version != 0.0.0`). A missing
target is created. When the target already carries the same content the copy is
a `noop`; a target that still sits on the version it was forked from may be
overwritten; a target that advanced (a local project publish) or has local
changes is refused instead of silently overwritten. A skipped fork or merge is
an install error, not a warning. Forked project metadata records
`baseGlobalVersion = source version`; merged main metadata clears it
(`baseGlobalVersion = null`).

The preflight reads the asset's **source** store, so the first global → project
install shows the asset even though the project store does not carry it yet. The
plan reports, per asset, whether the chosen agent can install it. The asset list
greys a rejected row and shows the engine's reason inline under the row (not in
`supportedAgents`, an unsupported scope, an unsupported MCP transport, an
attachment rule, and so on); a row that is not ready is disabled with its
state. Each row also shows the asset's `supportedAgents` — for a project source
from its summary, for the global store from the availability plan, which the
engine answers for every agent. The list has a search box, a select-all
checkbox, and a footer with the selected count and **Back** / **Next**. Only a
selectable row can be checked.

Every planned write carries an action — `create`, `update` or `noop` — computed
from the target file's current bytes (and, for a managed region, its current
marker block). The preflight opens with a summary bar (source → target, the
agent, the asset count, the file count and the cross-store action) and lists
every planned write with its action badge, grouped by target agent and
directory; a `noop` row is muted. When the whole selection is already up to
date it says that nothing needs writing. An asset already recorded in the
ledger shows **Update** instead of **Install**. MCP server objects keep their
own `create`/`update`/`noop` action.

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
version, content digest, the source (`global` or a project id) and one target
per `(agent, scope, projectId, path, form)`. The ledger is keyed by
`(assetType, assetId, sourceScope, sourceProjectId)`, so the same id from two
sources is recorded independently and a later install of one source never
rewrites the other's targets. An install only adds or updates the targets it
wrote; a target it did not touch stays in the ledger (removing a target is an
explicit uninstall). The manifest under `state/` is the deletion authority;
`installMap` is the per-asset ledger. Version 4 is the only accepted shape; any
other version is a clear error rather than a silent empty ledger. The status
response re-checks every target against the disk and the panel shows `ok` /
`modified` / `missing`, plus a `target removed` marker for a target whose agent
is no longer selected. That check is read-only: it never deletes or rewrites
anything. A successful install also adds the chosen agent to
`install_targets` (a deduplicated union), which is what pull follows.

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

### Project stores

Each project works on a store of its own. Saving the project creates
`<data dir>/agent-sync/repo-<projectId>` as a git worktree of the main
repository before the registry record is written, so a project whose store
cannot be created never appears in the registry. The worktree starts detached
at the main store's HEAD, moves to an orphan branch named after the project id,
clears the copied files, and commits only `.agent-sync-store.json` and
`.gitattributes` as `chore: initialize project store <projectId>`. The project
branch therefore carries only the assets that were forked into it, not the main
store's history.

- The project id is validated against `[a-z0-9][a-z0-9-]{1,63}` and a reserved
  branch word; the same check runs when the project is saved and before the
  store is created.
- A branch already checked out in another worktree, a branch that exists
  without a worktree, and a `repo-<projectId>` directory that is not a valid
  schema 2 store are all explicit errors; the app never guesses or repairs them.
- An existing valid store is reused; nothing is deleted or recreated.
- An adopted project starts unbound: its registry record carries an empty
  `root`. Its store — assets, commits and status — is still browsable, but the
  project cannot be an install target or a project-scan source until **Bind
  project folder** records a root. Binding only writes the `root`; it never
  creates, rebuilds or moves the store. A project added by hand still creates
  its store when it is saved.

**Forking** copies each selected asset's publishable files from the source
store into the target project store and commits **once**, as
`fork[<source>](<type>/<id>): v<version>` — `<source>` is `main` for a fork
from the main store and the source project id for a project-to-project fork.
The forked metadata records `baseGlobalVersion` = the source version; `name`,
`description`, `remark`, `supportedAgents`, `exclude` and `include` are carried
over unchanged.

A re-fork follows these rules:

- the target already carries the same content → `noop`, no commit;
- the target still sits on its `baseGlobalVersion` (it has not been published
  from the project) → it is overwritten with the source version and
  `baseGlobalVersion` follows it;
- the target advanced (its version differs from its base) → the fork is
  refused rather than overwriting the project's own publish;
- the target carries local changes → the fork is refused.

A source asset that is not ready or has never been published is a refused
fork, and a skipped fork is an install error.

The fork commit stays local (`pushed: false`). Uploading the project branch is
the explicit **Push** action on the project card; a fork never talks to the
remote.

**Merging** is a release, not a copy: the project and the main store end on
the same version. The main store may be overwritten only while its version
still equals the source's `baseGlobalVersion`; a main store that moved on, or
one with local changes, is refused. A missing main asset is created at the
source version without a bump, and identical content is a `noop` that writes
nothing and bumps nothing. Otherwise a merge makes three commits:

1. the project bumps the asset one patch version with unchanged content and
   commits `meta(<type>/<id>): v<old> -> v<new>`;
2. the main store receives that version and its files through one merge commit,
   `merge[<projectId>](<type>/<id>): v<new>`, with `baseGlobalVersion` cleared;
3. the project records the merged version as its new `baseGlobalVersion` and
   commits `meta(<type>/<id>): base v<new>`.

The metadata is written before the content is copied, and a failure while
updating the main store restores the paths it touched, so a retry never starts
from a half-applied asset. The merge commit stays local, exactly like a fork;
only the explicit **Push** uploads. Merging is what a project → global install
runs before materializing the global target. Because the project records the
merged version as its base, the next project publish can merge again instead of
tripping the "main moved on" rule. The install outcome reports the merge
action, the source version and the version both stores now carry.

Project-scoped materialization is isolated per project: the manifests and
staging snapshots live under `<data dir>/agent-sync/state/projects/<projectId>/`
(`<agent>.toml`, `staging/...`), so two projects that install the same asset
never share one manifest. The global ledger still records every project target
with its `projectId`, and uninstall reads the per-project manifest to prove it
wrote the file.

The **Project assets** tab shows one project at a time. Its status card carries
the worktree path, the branch, HEAD, whether the worktree is clean, how many
commits are not pushed yet, and a **Push** button for the project branch; with
no remote the button is disabled and its tooltip explains that the branch stays
local. Below it is the same workspace
the global assets tab uses, over the project store: search and kind filters,
the inspector's publish (the normal two-commit publish with the project store
as the root and `<state>/projects/<projectId>/` as its staging root), install
and `supportedAgents` editing, recent commits, and a clickable file list that
previews content and diff. Installing a project asset into the project applies
the re-fork rules above. Project assets cannot be uninstalled from this
workspace yet; the **Installed** tab still removes project targets. Removing a
project worktree or branch is deliberately not available yet (TODO); the
project tab's remove only drops the registry record.

Deletion of a project worktree or branch and automatic re-fork after a
main-store pull are deferred. Promoting a project branch back is available one
asset at a time through the project → global install (the merge above), not as
a whole-branch operation.

### Uninstall

The **Installed** tab lists every asset in the install ledger, grouped by the
global target and by project (each project shows its registered root). Every
row shows the target agent, scope, path and the verified `ok`/`modified`/
`missing` state. Selecting an asset opens the same safe-delete dialog as the
install flow. A workspace's uninstall dialog passes its own source, so
uninstalling there removes only that source's targets and drops the entry; the
**Installed** tab passes no source, so it removes every target of the asset —
global and project alike — and the tab says so explicitly. An asset id installed
from two sources therefore has two independent ledger entries. The dialog
deduplicates its target list by `(agent, scope, projectId, path)`, so a
destination shared by two entries is shown once. Whether an asset counts as
installed is asset-level: any recorded target makes the workspace offer
**Update** instead of **Install**, even when that target belongs to another
source or project.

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

**Pull** fetches every branch of the remote. The main store is fast-forwarded
and its installed assets are followed as before. Every registered project
store — bound or not — is then fast-forwarded to `origin/<projectId>` when its
worktree is clean and its branch tracks the remote. A dirty worktree or a branch
that diverged from the remote is skipped and reported with its reason; the app
never resets, rebases or force-merges it. Pull never pushes, and a project
branch still reaches the remote only through the explicit **Push**. The result
dialog lists each branch as updated, already up to date or skipped. With no
remote, pull is a no-op and the main Push/Pull buttons and the project Push
button are disabled with a tooltip; the schedule runs through the same path and
also does nothing.

It scans every changed file of the installed assets, and materializes only when
the trust record still matches. An incoming
commit with a new remote/commit pair returns `needs_confirm` and only updates
the repository; the user confirms through the install tab, which writes the
changes with a fresh trust entry. A pull rewrites the ledger entry of each asset
it follows under that asset's recorded source, so a project-sourced asset is
not duplicated as a global one.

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
  repo/                 the main store (a git clone or a local repository)
  repo-<projectId>/     one worktree per project, on branch <projectId>
  state/                per-agent manifests and publish staging snapshots
  state/projects/<projectId>/  one project's manifests and staging
  scan/index.json       the global scan index
  scan/<projectId>/index.json  one project's scan index
  projects/<id>.local.json  per-project record of the registry
  reports/last-check.json
  global.local.json     machine-local ledger: installed selection, targets,
                        installMap, sourceMap, projects, trust, schedule,
                        lastSync (schema 3)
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
shared file. A project install writes its own manifest under
`state/projects/<projectId>/<agent>.toml`; the global manifest never records a
project target, and two projects never share one file. MCP entries are keyed by server name and hash the redacted server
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
atomically and only accepts schema 3; a missing file falls back to the defaults,
while a present file that cannot be parsed (including an older shape or schema

1. is reported as an error and left in place, never silently defaulted or
   migrated. Its `projects` list is the registry the project tab edits; each record
   carries the project `branch` and, once the store exists, its `worktreePath`.
   Each registered project also gets a record at
   `<data dir>/agent-sync/projects/<id>.local.json` with its immutable id and
   root; nothing is written into the project directory until an install actually
   targets it. Removing a project deletes that record but leaves the project's
   files, worktree and branch alone (TODO).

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

- **Project level logic is partial.** The registry, the project store
  (worktree and orphan branch), forking, project installation, project
  scanning/decisions/import, project publishing, the project assets workspace
  and the per-project manifests work. Removing a project worktree or branch is
  not available yet (TODO), the project workspace does not offer uninstall (use
  the Installed tab), a main-store pull does not re-fork automatically, and a
  project branch is promoted back only one asset at a time (project → global),
  never as a whole branch.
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
