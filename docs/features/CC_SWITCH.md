# CC Switch

The **CC Switch** page manages providers for 19 AI coding CLIs. It sits in the
sidebar under **Agent**; the list of enabled apps, their version checks and their
config-directory overrides live in **Settings → App configuration**.

A provider is one endpoint — a base URL, a key, a default model — and switching
means writing it into the CLI's own configuration file. Nothing here is a proxy:
after a switch the CLI talks to the provider directly, which is why the config
file, and not this app, is the source of truth at runtime.

The module reads the same SQLite schema as
[cc-switch](https://github.com/farion1231/cc-switch) (MIT) and can import from its
database. It writes inside `~/.cc-switch` only when you export providers or
turn on selection sync to CC Switch.

## Supported apps

| Id               | Display name       | Config written                                                            | Mode          |
| ---------------- | ------------------ | ------------------------------------------------------------------------- | ------------- |
| `claude`         | Claude Code        | `~/.claude/settings.json` (JSON)                                          | Floor + apply |
| `claude-desktop` | Claude Desktop     | `%APPDATA%\Claude-3p\configLibrary\<profile>.json` and `_meta.json`       | Floor + apply |
| `codex`          | Codex              | `~/.codex/config.toml` (TOML), `~/.codex/auth.json`                       | Floor + apply |
| `gemini`         | Gemini CLI         | `~/.gemini/settings.json`, `~/.gemini/.env`                               | Floor + apply |
| `grokbuild`      | Grok Build         | `~/.grok/config.toml` (TOML)                                              | Floor + apply |
| `agy`            | Antigravity CLI    | `~/.gemini/config/config.json` (gateway block)                            | Floor + apply |
| `opencode`       | OpenCode           | `~/.config/opencode/opencode.jsonc` or `.json`                            | Additive      |
| `openclaw`       | OpenClaw           | `~/.openclaw/openclaw.json`                                               | Additive      |
| `hermes`         | Hermes             | `~/.hermes/config.yaml` (YAML)                                            | Additive      |
| `pi`             | Pi                 | `~/.pi/agent/models.json`                                                 | Additive      |
| `mcode`          | MiniMax Code       | `~/.minimax/config.yaml` (YAML)                                           | Additive      |
| `kimi`           | Kimi Code          | `~/.kimi-code/config.toml` (TOML)                                         | Additive      |
| `dsh`            | DeepSeek Harness   | `~/.dsh/cordis.patch.yml` (YAML)                                          | Additive      |
| `omp`            | Oh My Pi           | `~/.omp/agent/models.yml` (YAML)                                          | Additive      |
| `copilot`        | GitHub Copilot CLI | `~/.copilot/providers.json`                                               | Additive      |
| `workbuddy`      | WorkBuddy          | `~/.workbuddy-ai/models.json` (China edition: `~/.workbuddy/models.json`) | Additive      |
| `codebuddy`      | CodeBuddy          | `~/.codebuddy/models.json` (one entry per provider)                       | Additive      |
| `zcode`          | Z.ai ZCode         | `~/.zcode/v2/provider_config.json`                                        | Additive      |
| `qoder`          | Qoder CLI          | `~/.qoder/settings.json` (China edition: `~/.qoder-cn`)                   | Additive      |

All 19 apps are visible by default and can be switched off in Settings; at least
one stays on. A config-directory override in Settings applies to detection,
writing and the browse dialog alike. Qoder and WorkBuddy add an edition selector
(international / mainland China) because their directory names depend on it.

**Floor + apply** means the switch first removes the keys that describe a
connection or credentials from the existing file — for Claude, every `env` key
prefixed `ANTHROPIC_`, `AWS_` or `VERTEX_REGION_`, the `CLAUDE_CODE_*` selectors,
and top-level `apiKeyHelper` / `apiBaseUrl` / `model` / `fallbackModel` and
friends; for Codex, `model_provider`, `openai_base_url`, `model`, the reasoning
effort keys and the whole `[model_providers.custom]` table — and then writes the
provider's values. Without that step the previous provider's token would linger
and could still be picked up by the CLI.

**Additive** apps only write their own node (`provider.<id>`,
`models.providers.<id>`, `custom_provider.<id>`, …) and leave everything else
alone. Array-based apps (WorkBuddy, CodeBuddy, Copilot) replace only the entries
they own, tracked by an ownership field (`ccSwitchProviderId` / owner name).

Writes are atomic (temporary file + rename) but **nothing is backed up**: there
is no "switch back" archive, only the next switch. If a hand edit matters, make it
in git.

## A provider

```json
{ "id": "…", "name": "work", "settingsConfig": { … }, "websiteUrl": "…",
  "category": "…", "sortIndex": 0, "notes": "…",
  "meta": { "providerType": "…", "apiKeyField": "…" }, "icon": "…", "iconColor": "…" }
```

`settingsConfig` is shaped per app:

| App              | Shape                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------- |
| Claude           | `{ env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN or ANTHROPIC_API_KEY, ANTHROPIC_MODEL, … } }`        |
| Claude Desktop   | `{ env: { ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, ANTHROPIC_MODEL? } }`, turned into a direct profile |
| Codex            | `{ config: "<config.toml text>", auth: { … } }`                                                         |
| Gemini           | `{ env: { GOOGLE_GEMINI_BASE_URL, GEMINI_API_KEY, GEMINI_MODEL }, config: { model: { name } } }`        |
| Grok Build       | `{ config: "<config.toml text>" }`                                                                      |
| OpenCode         | V1 `{ npm, options: { baseURL, apiKey }, models }` or a V2 native node                                  |
| OpenClaw         | `{ baseUrl, apiKey, api, models }`                                                                      |
| Hermes           | `{ base_url, api_key, model, models }`                                                                  |
| Pi               | `{ baseUrl, apiKey, models, … }`                                                                        |
| MiniMax Code     | `{ options: { baseURL, apiKey }, models }`                                                              |
| Kimi Code        | `{ provider: { type, base_url, api_key }, models }`                                                     |
| DeepSeek Harness | `{ options: { baseURL, apiKey }, models }`                                                              |
| Antigravity      | `{ env: { GOOGLE_GEMINI_BASE_URL, GEMINI_API_KEY, GEMINI_MODEL }, gateway: { … } }`                     |
| Oh My Pi         | `{ baseUrl, apiKey, models, … }`                                                                        |
| Copilot          | `{ provider: { baseUrl, apiKey, models } }`                                                             |
| WorkBuddy        | `{ url, apiKey, models: [ … ] }`                                                                        |
| CodeBuddy        | one models.json entry: `{ name, vendor, url, apiKey, … }`                                               |
| ZCode            | `{ options: { baseURL, apiKey }, models }`                                                              |
| Qoder            | `{ baseUrl, apiKey, models, … }`                                                                        |

Every app has its own form under `src/pages/cc-switch/forms/`, built on the shared
`kit.tsx` fields, with a raw JSON (or text) editor for fields the form does not
cover. Unknown fields are preserved as written.

**Codex specifics.** The provider's key is written into
`[model_providers.custom].experimental_bearer_token`, because Codex no longer
reads third-party keys from `auth.json`; `auth.json` is written whole only when
the provider carries official-login state instead of a key. **Claude Desktop**
only accepts direct Anthropic-compatible upstreams: base URL and auth token are
required, and the profile is registered in `configLibrary/_meta.json` after the
write.

## Importing

| Source                 | What it does                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Live config**        | Reads the app's current configuration. Additive apps import every provider found; switch-style apps import one provider named "默认（本机配置）" (`default`) |
| **cc-switch database** | Opens `~/.cc-switch/cc-switch.db` read-only (or a picked `.db`) and reads its `providers` table, which shares this schema                                    |
| **JSON**               | Accepts `{ data: { <app>: { list: [...] } } }`, a bare array, or a single object; preview marks each entry as new or update                                  |

Live import runs on every one of the 19 apps. The additive reader runs first;
when it finds nothing, the default reader runs and yields a single row. Saving
never changes the current provider and never writes the CLI configuration — the
user switches afterwards. The manual `ccs_import_live_config` command is the
exception: for switch-style apps it imports the `default` row and activates it;
additive apps import their rows without touching the current pointer.

On first run the app seeds a `claude-official` entry once (marker file
`official-seeded`); a live import at startup also only covers Claude Code, so a
fresh install never creates 19 apps' worth of providers.

Duplicate copies a provider with a new UUID, the name suffixed " Copy", and at
the end of the order. Editing a provider keeps its primary key, so `is_current`
and the sort position survive; editing the current provider re-applies it
immediately.

## Migrating older provider shapes

The first launch after an upgrade converts the six legacy shapes — `grokbuild`,
`opencode`, `openclaw`, `hermes`, `pi` and `mcode` — through
`<data dir>/ccs/config-shape-v2`, a one-time marker. The conversion touches only
`settings_config`; `id`, `name`, `sort_index` and `is_current` are preserved, and
OpenCode rows additionally get `meta.opencodeConfigFormat = "v1"`.

A row whose shape cannot be recognized is left verbatim, so the raw editor can
still fix it. If conversion or the marker write fails, the failure is logged and
startup continues; the marker is absent, so the next launch retries.

## Deleting a provider

Deleting a switch-style provider only removes the database row; its values stay in
the live config until the next switch clears the floor keys.

For additive apps the app performs a **safe cleanup**: it removes only the nodes
it can attribute to the provider — OpenCode's `provider` / `providers` maps,
OpenClaw's `models.providers.<id>`, Hermes' `custom_providers` list and
`providers` map, Pi's `providers.<id>`, MiniMax Code's `custom_provider.<id>`,
Kimi's `providers.<id>` plus its owned models, DeepSeek Harness' home patch and
parseable `profiles/*` patches, Copilot's provider and model entries, WorkBuddy's
owned entries in both edition files, CodeBuddy's `models.json` entry (refused when
that entry is the selected model), ZCode's rule plus its order, model-rule and
default-selection references, and Qoder's `providers.<id>` (the default model
falls back to `auto`). When a node cannot be determined, only the database row is
removed and the page tells the user to clean up manually.

## Model lists and version checks

`ccs_fetch_models` asks the provider's base URL for its model list, for every
app: the backend reads the endpoint and credential from each app's own
`settingsConfig` shape (env keys for Claude/Claude Desktop/Gemini/Antigravity,
the config.toml model table for Codex/Grok, `options` for
OpenCode/MiniMax/DeepSeek Harness/ZCode, provider nodes for Kimi/Copilot, and
the flat fields of the rest). The candidate URLs are derived from the base: a
`/vN` suffix yields `{base}/models` (and `{base}/v1/models` when N is not 1),
everything else yields `{base}/v1/models`, and known Anthropic-compatible
suffixes additionally try the root. `google-generative-ai` bases use
`{base}/v1beta/models` and accept the native `models/<id>` names. An explicit
`modelsUrl` in `settingsConfig` wins. The auth header follows the `apiFormat` —
`Authorization: Bearer` by default, `x-api-key` for `anthropic-messages` and
Qoder's `api-key` auth, `x-goog-api-key` for `google-generative-ai`. 15 s
timeout; 404/405 falls through to the next candidate. A single model field has
the fetch action beside it, and the fetched ids appear in that field's
dropdown. A model list has one fetch button above it, and every row's model-id
input offers the same dropdown so a fetched id can be picked in place.

`ccs_get_tool_versions` runs `<command> --version` for each enabled app
concurrently with a 10 s timeout and extracts a semver from whatever it prints.
A command that runs but prints nothing parseable is reported as installed but
broken, which is a different state from "not installed". Claude Desktop,
WorkBuddy and ZCode have no common CLI and render "—" instead.

## Data layout

```
<data dir>/ccs/
├── ccs.db                 # SQLite; providers table (id, app_type, …, is_current)
├── providers.json.migrated# former JSON store, renamed once
├── config-shape-v2        # one-time legacy-shape migration marker
└── official-seeded        # one-time seed marker
```

The `providers` table matches official cc-switch field for field, which is what
makes importing from its database a straight read. App-level settings (visible
apps, config directories, Qoder/WorkBuddy editions) are stored in the app's own
`config.json` under `ccs`.

## One-click provider import and export

**Settings → CC Switch → Application configuration** has two manual actions.
Both use `~/.cc-switch/cc-switch.db` and run immediately, without a file picker,
provider selection or confirmation. If both buttons are disabled, open CC Switch
once to create the database, then reopen this section. Only one transfer can run
at a time. Neither action depends on the selection sync switches or schedules
background work.

- **Import now** opens the official database read-only and imports providers for
  all supported apps, even hidden ones. For a matching **app + provider ID**,
  CC Switch wins: WingHarness copies the name, full configuration (API keys,
  endpoints and models), website, category, notes, icon, color and metadata.
  It skips unchanged entries without rewriting them and appends new ones in
  CC Switch order within each app. The toast reports added, updated and skipped
  counts or says the list is up to date. An open Providers page refreshes without
  applying the official selection. To choose individual providers or a different
  database, use **Import** on the Providers page instead.
- **Export now** writes all saved providers, including those for hidden apps, to
  CC Switch. Matching entries use the WingHarness configuration, including API
  keys. The toast reports additions and updates. If CC Switch has the database
  locked, quit it and try again. Reopen CC Switch if its list hasn't refreshed.

Both actions keep destination-only providers, existing sort positions, failover
flags and the current selection. They never change app visibility, config
directories, sync settings, `settings.json` or CLI files. Each batch runs in one
SQLite transaction and rolls back on failure. The transfer command returns only
counts; provider credentials stay in the databases.

## Syncing with official cc-switch

Settings → CC Switch → Application configuration has two independent switches
that keep the current provider in step with the official cc-switch database
(`~/.cc-switch/cc-switch.db`). Both are disabled while that default database is
missing; `ccs_get_ccswitch_db` reports its path and whether it exists. Only the
default path is supported.

**Sync to CC Switch on switch** (`syncCcSwitchDb`) — every switch in this app
also flips the `is_current` flag in the official database and points
`~/.cc-switch/settings.json` at the same provider. cc-switch keeps its
device-level current provider in that file under `currentProvider<App>`
(`currentProviderClaude`, `currentProviderCodex`, …) and reads it before the
database column, so writing the column alone changes nothing it displays. The
write is skipped when the database has no provider with the same id for the app,
since flipping the flag blind would clear its current selection; a missing
`settings.json` is left alone for the same reason — cc-switch then falls back to
the column.

**Adopt the CC Switch selection on open** (`syncFromCcSwitch`) — when the
provider page opens, or the app tab changes, the app reads the official side's
current provider — the `settings.json` pointer while that id still exists in the
database, otherwise the `is_current` column — and, if it differs and this app has
a provider with the same id, switches to it and writes the CLI config file. This
direction wins over the local selection: it overwrites this app's current
provider.

Both directions are best-effort. A failed write is logged and otherwise ignored;
switching inside cc-switch reaches this app only when the second switch is on
and the page is opened again.

## Commands

| Group              | Commands                                                                                                                                                                                                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Providers          | `ccs_get_providers`, `ccs_get_current_provider`, `ccs_add_provider`, `ccs_update_provider`, `ccs_delete_provider`, `ccs_duplicate_provider`, `ccs_switch_provider`, `ccs_sync_from_ccswitch`, `ccs_update_sort_order`                                                                         |
| Import and export  | `ccs_import_live_config`, `ccs_import_preview`, `ccs_import_save`, `ccs_pick_import_file`, `ccs_import_from_ccswitch`, `ccs_export_to_ccswitch`                                                                                                                                               |
| Apps and settings  | `ccs_get_tool_versions`, `ccs_get_visible_apps`, `ccs_set_app_visible`, `ccs_get_settings`, `ccs_save_settings`, `ccs_get_config_dir`, `ccs_set_config_dir`, `ccs_browse_directory`, `ccs_get_resolved_dirs`, `ccs_get_ccswitch_db`, `ccs_set_sync_ccswitch_db`, `ccs_set_sync_from_ccswitch` |
| Editors and extras | `ccs_editor_base`, `ccs_editor_delta`, `ccs_fetch_models`, `ccs_get_claude_switches`, `ccs_set_skip_onboarding`, `ccs_set_plugin_integration`, `ccs_get_codex_switches`, `ccs_set_codex_session_compression`                                                                                  |

`ccs_switch_provider` returns the provider that was applied and the config file
that was written, which is the fastest way to see whether the override sent the
write somewhere unexpected. `ccs_editor_base` and `ccs_editor_delta` are used by
the Claude and Codex dialogs only; the other apps save `settings_config`
directly.

## Limits

- **No backup and no rollback.** A switch overwrites the connection keys in the
  real config file.
- **No gateway, routing or failover.** Every provider is treated as a direct
  upstream; this app does not start a proxy.
- **No OAuth, quota or preset catalog** beyond the single Claude official seed
  row. Logins and presets are left to each CLI.
- The raw editor is the only validation for Hermes, Pi, MiniMax Code and the
  YAML/TOML apps; a malformed value surfaces when the CLI reads it.
- YAML comments are not preserved for Hermes, MiniMax Code, DeepSeek Harness and
  Oh My Pi (the file is rewritten as YAML). OpenCode, OpenClaw, Pi and Qoder keep
  comments through the JSONC editor.
- DeepSeek Harness writes only the home patch, not the per-profile copies, and
  Qoder's projection replaces the provider map wholesale, so comments inside that
  map are lost; file-level trivia survives.
- ZCode token limits are preserved in the raw configuration but the model-limit
  rules are not synchronized; Agy's reasoning-effort variants are not expanded.
- The Copilot official-login card is not imported; only BYOK cards from
  `providers.json` are.
- With a config-directory override the CLI may be reading a different file than
  the one that was written.
- The cc-switch sync only targets the default paths; a running cc-switch can hold
  the database write lock, and the sync is then silently skipped. It also keeps
  its settings in memory, so a switch made here reaches a running cc-switch only
  after it restarts, and its next save can overwrite the pointer.

## Wiring this module into another app

1. Add the `ccs` module (and its embedded SQLite schema) to `src-tauri` and
   expose the commands from `invoke.rs`, `build.rs` and
   `capabilities/default.json`.
2. Copy `src/pages/cc-switch`, including `app-meta.ts` and `forms/` — they are
   the single source of the app list and provider forms in the frontend.
3. Add the app configuration section to Settings.
4. If the icon set from cc-switch is carried over, keep its attribution in
   `THIRD_PARTY_NOTICES`.

## Troubleshooting

| Symptom                                                            | Likely cause                                                                                            |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| Switching succeeds but the CLI still uses the old endpoint         | The config-directory override points elsewhere; compare `ccs_get_resolved_dirs` with what the CLI reads |
| The previous provider's token is still in `settings.json`          | The key is not on the floor list — only known connection keys are cleared                               |
| Codex authentication fails after a switch                          | The key went to `[model_providers.custom].experimental_bearer_token`; `model_provider` must be `custom` |
| Importing from cc-switch fails                                     | `~/.cc-switch/cc-switch.db` is missing, or cc-switch has it locked                                      |
| A version shows as installed but broken                            | The command ran but printed nothing parseable, or timed out at 10 s                                     |
| The version column is empty for Claude Desktop / WorkBuddy / ZCode | Those apps have no common CLI; "—" is expected                                                          |
| The model list is empty                                            | The base URL or key field is empty or misnamed, or every candidate URL returned 404                     |
| Deleting a provider leaves a stale node                            | The node could not be attributed; the page asks for a manual cleanup                                    |
| An old provider still shows after upgrading                        | Its legacy shape could not be recognized; edit it in the raw editor                                     |
