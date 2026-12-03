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
`.agent-sync-store.json` marker (`schema: 2`) and a `.gitignore`; both are
written by the initial commit. A repository with a missing or v1 marker is
refused — the page asks for a new repository instead of migrating the old one.

```text
<repo>/
  .agent-sync-store.json
  .gitignore
  meta/skill/<id>.json        metadata, one file per asset
  meta/mcp/<id>.json
  meta/agent/<id>.json
  skills/<id>/SKILL.md + attachments
  agents/<id>/AGENT.md + attachments
  mcp/<id>.toml
```

`meta.content_digest` is the digest of the committed asset tree. The asset
state shown in the list is derived from the metadata and `HEAD`; it is never
persisted, so a publish does not add a third "state" commit.

## Workflow

### Initialize

**Initialize** clones the given remote, or creates a local repository when the
field is empty. A cloned v2 repository is reused as-is; `remote` is recorded in
`global.local.json` either way.

### Scan

**Scan this machine** reads the global directories of the installed agent
tools and copies the winners into the repository working tree as drafts. The
source bytes are copied verbatim; nothing is re-rendered.

- Skills: `skills/` under the Claude Code, Codex and OpenCode global roots.
  A directory without `SKILL.md` is skipped and reported.
- Agents: markdown subagents under `agents/` (and OpenCode's singular
  `agent/`). Codex TOML subagents cannot be an `AGENT.md` payload and are not
  imported.
- MCP: the server entries of the agent tool's own configuration file; each
  server becomes one `mcp/<id>.toml`.

Sources are ranked per agent; a lower-priority source with a different digest
is reported as a conflict. `.gitignore` and an asset's `.skillignore` are
honoured, symbolic links and oversized files are skipped with a reason, and an
asset marked `deleted` in the repository is never re-imported.

A draft has no metadata until its first publish: the asset list shows it with
version `0.0.0` and the `local_changes` state, so it can be checked and
published. **Overwrite with this machine** replaces a conflicting draft with
the local copy.

### Check

The checker runs per file over the asset's publish set:

- **Blocked**: `.env` files, PEM private keys, `sk-` API keys and AWS `AKIA`
  access key IDs.
- **Warnings**: other suspicious content, including binary files that cannot
  be scanned.
- **Ignored**: files excluded by the repository or asset ignore rules.
- **Scanned**: every file the checker read.

The report is stored as `reports/last-check.json` and the **Check report** tab
shows the latest one. Blocked findings disable publishing; warnings need an
explicit "I reviewed the warnings" confirmation in the publish dialog. Running
a publish always runs the check again; the dialog can never bypass it.

### Publish

A publish is always two commits, in this order:

1. **metadata** — version bump (patch by default), new `content_digest`,
   `deleted: false`;
2. **asset** — the asset tree, added and removed strictly from the publish
   set (`git add -- <paths>`, `git rm --ignore-unmatch -- <removed>`).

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
                        installMap, trust, schedule, ignoreOverrides, lastSync
```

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
- **Assets with ignored attachments** can be reported as a scan conflict on
  every scan: the scanner's candidate digest covers files that the repository
  ignore rules exclude, while the published tree digest does not. This is a
  known porting item.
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
