# AI Config Sync

The AI config sync page keeps this machine's AI tool assets — skills, MCP
server definitions and subagents — in one git repository, and installs assets
from that repository into the agent tools installed here. The page is at
`/ai-config` (sidebar: **AI config sync**) and has three tabs: **Global**,
**Project** and **Check report**.

Only the global scope is implemented. The project tab explains that project
level sync is not part of this release; there is no project repository, no
worktree and no per-project selection yet.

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
An existing store's `.gitignore` is removed only when every line in it is one of
the patterns older builds generated; user content is left alone.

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

Each metadata file is the single source of truth for that asset. Schema 2 adds
`files[]` (`relativePath`, `digest`, `size`), `exclude[]` and `include[]`.
`contentDigest` is a cache derived from `files[]`: a file that disagrees with
its own index is treated as damaged/`pending`. A schema 1 metadata file is still
readable; the next scan or publish upgrades it. `files[]` is sorted by path and
holds asset-relative, `/`-separated paths; an MCP asset's index is its single
`<id>.toml` file. The asset state shown in the list is derived from the metadata
and `HEAD`; it is never persisted, so a publish does not add a third "state"
commit.

## Workflow

### Initialize

**Initialize** clones the given remote, or creates a local repository when the
field is empty. A cloned v2 repository is reused as-is; `remote` is recorded in
`global.local.json` either way.

### Scan

**Scan this machine** reads the global directories of the installed agent
tools and writes the winners directly into the repository working tree. The
source bytes are copied verbatim; nothing is re-rendered.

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
   `.DS_Store`, `node_modules/`, and a legacy `.skillignore`);
2. `meta.include[]` re-admits a built-in-ignored file;
3. `meta.exclude[]` then removes files and wins over `include`.

Only publishable files are copied into the repository, so `.env` never lands in
the working tree and never takes part in the digest — a skill with a local
`.env` no longer looks conflicted. The entry file (`SKILL.md`, `AGENT.md`,
`<id>.toml`) can never be excluded, and an empty asset is refused. `include`
only bypasses the built-in ignore; the checker's sensitive-file rule still
blocks a re-admitted `.env` unless the publish explicitly allows secrets.

The scan creates or refreshes `meta/<type>/<id>.json` in the working tree. A
new asset starts at version `0.0.0`; an existing asset keeps its version. The
scan refreshes `files[]` and `contentDigest` and preserves the user's
`exclude[]`, `include[]`, `name`, `description` and `remark`. The report lists
each file as added / modified / removed / unchanged, lists the excluded files
with the rule and layer that matched, and records where each asset was found.

Sources are ranked per agent. For skills and agents, a lower-priority source
whose publishable file digest differs is reported as a conflict. MCP compares a
normalized transport signature (command, args, URL, bearer); `env`, `agents` and
`scope` are source-local, so differently wired copies of the same server are not
a conflict — the highest-priority source is used. Symbolic links, nested `.git`
trees and oversized files are skipped with a reason, and an asset marked
`deleted` in the repository is never re-imported.

Because the scan writes into the working tree, the repository is dirty from
the scan until the publish. Pull and push therefore require the unpublished
change to be published or aborted first.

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

The install panel lists the repository assets for the selected agent targets.
The selection starts empty: with nothing selected, install plans no write and
no delete.

**Install** materializes an asset per target:

- a directory skill/agent is copied file by file under the agent's skills or
  agents directory;
- a single-file target (for example `CLAUDE.md` or `.cursorrules`) receives a
  managed region, shared by every asset that targets it;
- an agent asset is written as `<id>.md` (no directory).

What was written is recorded in `global.local.json` (`installMap`): asset,
version, content digest, target form, every file and its manifest key. The
manifest under `state/` is the deletion authority; `installMap` is the
per-asset ledger.

When the repository has a remote, the first install into a new commit asks for
confirmation. The trust record binds the remote, the commit and the digest of
the planned writes; any change to one of them asks again.

### Uninstall

Uninstall removes the files recorded for the selected assets, but only when
both the manifest entry and the installed digest still match. A file modified
on this machine is never deleted silently: with `normal` the asset is left
whole and the call returns `blocked`; the user can then choose **keep** (leave
the files, drop the ledger) or **force** (delete anyway). Removing one asset
from a shared managed region re-renders the region from the remaining
installed assets, so the other assets' content stays.

### Pull and schedule

**Pull** fetches the repository, scans every changed file of the installed
assets, and materializes only when the trust record still matches. An incoming
commit with a new remote/commit pair returns `needs_confirm` and only updates
the repository; the user confirms through the install panel, which writes the
changes with a fresh trust entry.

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
  reports/last-check.json
  global.local.json     machine-local ledger: installed selection, targets,
                        installMap, sourceMap, trust, schedule, lastSync
```

`sourceMap` records where each asset was discovered: per source an `agent`,
`scope`, `root`, `relativePath` and `priority`. The full path is
`root + relativePath`; it is stored only on this machine and never in the
repository. The scan refreshes it, so it answers "which agent and folder did
this asset come from" without rescanning to rediscover it.

`global.local.json` is machine-local and is never committed. It is written
atomically, and a corrupt file is moved aside rather than trusted.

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

- **Project scope (P2)** is not implemented. The Project tab is a placeholder.
- **MCP selection is not materialized.** Install warns for MCP selections and
  pull only updates the repository; MCP files are not written into agent
  configs by this release.
- **MCP credentials are not detected or redacted.** The checker warns that an
  MCP definition may carry account passwords or tokens, but scanning cannot
  guarantee detection; the user must review before publishing.
- **`kept_by_user` is not yet excluded from scans.** A file kept during
  uninstall can be imported again by a later scan.
- **Deleting an asset** is not exposed in the UI; the engine supports the
  tombstone path but no command calls it.
- **Binary and oversized files** cannot be secret-scanned; pull asks for
  confirmation before writing them.

## Origin

The crate derives from the `core/` crate of
[shaic](https://github.com/dariocurr/shaic) v0.3.0 (MIT). The v2 asset layer is
new; the v1 store, adapters and materializer are reused where they still fit.
The MIT notice and upstream license stay in `licenses/shaic-LICENSE.txt`, and
`agent-sync-core/UPSTREAM.md` records the port.

## Tests

```bash
cd src-tauri
cargo check -p agent-sync-core
cargo test -p agent-sync-core
```

The suite uses temporary repositories and a local bare remote; no real agent
directory and no network is touched.
