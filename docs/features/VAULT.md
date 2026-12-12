# Vault

The credential vault keeps the secrets of five features in one encrypted file
under the data directory:

| Module   | Stored secrets                                                                   |
| -------- | -------------------------------------------------------------------------------- |
| Servers  | profile `password`, key `passphrase`, inline `privateKey`                        |
| Mail     | account IMAP / SMTP password or app password                                     |
| Database | saved `secrets.json` passwords and the `user:password` of a URL-only data source |
| FRP      | profile `token` and the `secretKey` of STCP / XTCP tunnels                       |
| Browser  | website login `password` (optionally with a `username`) per origin               |

The feature is a standalone window at **`/vault-window`** with the Tauri label
`vault`. It is opened from **Settings → Data → Open vault** (and from any secret
field's "In vault" badge or eye button, which also points the window at that
entry). It has no sidebar entry.

The engine is a workspace crate, `src-tauri/vault-core`, with no Tauri
dependency. The root crate hands it the data directory once at startup; the four
module crates and the browser module read and write secrets through its free
functions and never own a Tauri state for it. The feature is original to
WingHarness and has no upstream project.

## Vault file

Everything lives in one directory, `<data dir>/vault`, so a future backup can
carry it as one unit:

```
<data dir>/vault/
├── vault.whv          # the encrypted entries (format v1)
├── vault.whv.bak      # the previous ciphertext, rotated on every save
└── migration.json     # non-secret completion marker written by the repair script
```

`vault.whv` is a plaintext header followed by one record per entry:

```
header (authenticated as AAD)
  magic "WHVLT1\0" (7 bytes), format_version u16le = 1, kdf_id u8 = 1
  argon2id m_cost_kib u32le, t_cost u32le, p_cost u32le, salt_len u8, salt
  verifier_nonce [24], verifier_ct_len u32le, verifier_ct
  entry_count u32le
entry (one per credential)
  nonce [24] | ct_len u32le | XChaCha20-Poly1305 ciphertext
```

- KDF: Argon2id v19, 64 MiB, 3 iterations, 4 lanes, 32-byte key.
- AEAD: XChaCha20-Poly1305 with a fresh 24-byte nonce per entry on every save.
- AAD binds the header: the verifier covers `header prefix || "verifier"`, and
  an entry covers `full header || "entry" || entry_index`. Tampering with the
  header, reordering entries or truncating the file therefore fails
  authentication rather than decrypting to something different.
- The verifier is a fixed plaintext (`whvault-verifier`); a password that
  reproduces it unlocks the vault. A verifier failure is reported as
  `wrong-password` (a wrong password and a damaged verifier are
  indistinguishable), while a failure after the verifier is `corrupt`.
- Every save re-encrypts **all** entries with new nonces and stages the bytes as
  `vault.whv.tmp` → flush → rename. The previous ciphertext becomes `.bak`.
  After a password change the new ciphertext is written to `.bak` as well, so
  the old password cannot open the backup.
- A file with a higher `format_version` is refused with `unsupported-version` and
  is never overwritten. A damaged file is not silently reset.

The shared byte layout is pinned by
[`src-tauri/vault-core/test-vectors.json`](../../src-tauri/vault-core/test-vectors.json);
the Rust tests and the repair script assert the same key, verifier and entry
ciphertext.

## Keys, unlocking and locking

- **The master key is derived from the vault password.** The password and the
  `vault.whv` file are enough to open the vault on any machine; no key is
  shipped in the installer.
- **Remember this device** stores the _derived key_, not the password, in the
  Windows credential vault (service `WingHarnessVault`, account `vault-key`).
  When it is present the engine unlocks at startup and module operations work
  without asking. That automatic unlock is unaffected by the vault window:
  opening the window still asks for the password once. "Lock and forget"
  (`vault_lock(forget = true)`) deletes the keychain entry.
- **Password policy:** at least 12 characters, entered twice at setup. There is
  no recovery key: if the password is forgotten, the vault cannot be opened.
  The remembered device key only saves entering the password; it cannot re-key
  the vault. Changing the password always requires the current one.
- **Locking** clears the key and every decrypted entry. Manual lock, the idle
  timer and application exit all call `vault_lock(false)`; only an explicit
  "forget this device" removes the keychain entry. The idle timeout is
  `autoLockMinutes` in `config.json` (`0` = never, otherwise 1–1440,
  default 10). The root crate checks it every 30 seconds and emits
  `vault:locked` with `reason: "idle"`; a manual lock emits
  `reason: "manual"`. Module reads that need a secret while locked fail with
  the module's `vault-locked` error, and the frontend shows the global unlock
  dialog and retries the operation once.
- **Window session.** Entering the password in the vault window opens a
  viewing session bound to that window's label. For the rest of the window's
  life, revealing, copying, editing and deleting entries need no further
  password. Closing the window ends the session only: the vault may stay
  unlocked for the modules (through the remembered device key or the idle
  timeout), and opening the window again asks for the password once more.
  Unlocking from the global dialog in another window does **not** open the
  vault window's session. `vault_status.session` reports it.
- **Reveal** (`vault_reveal`) requires the calling window's session, not a
  password. The plaintext lives in the row's React state only while it is
  shown; hiding, locking, the window losing visibility or the component going
  away drops it.

## First migration

The app forces the migration when it finds plaintext in scope: setting up the
vault password leads into the migration dialog, and the module pages keep
working with their vault-backed behavior afterwards.

Only the four modules that had plaintext storage are scanned — servers, mail,
database and FRP. The browser module has no plaintext predecessor (its accounts
arrive through the vault window's CSV import), so `vault_migration_status` and
`vault_migrate` deliberately keep their four-module wording.

Each module reads its plaintext, writes the vault, reads every value back, and
only then drops the source (rewrites its file, clears the SQLite column in one
transaction, or deletes `secrets.json`). A failure leaves that module's file
untouched; because the vault upserts by the deterministic id
(`module:owner:field`), retrying is safe. Existing vault entries win over an
older plaintext copy.

### One-shot repair script

[`migrate_current_data.py`](../../.dev/Plans/vault/migrate_current_data.py)
performs the same migration outside the app, for the transition build. It is not
part of the application build and is not shipped.

Requirements: Python 3.11+, `pip install argon2-cffi PyNaCl`. Close the app
first, then:

```powershell
python .dev/Plans/vault/migrate_current_data.py --dry-run
python .dev/Plans/vault/migrate_current_data.py
```

- The default data directory is
  `C:\Users\Anfioo\AppData\Roaming\com.anfioo.wingharness`; `--data-dir`
  overrides it.
- `--dry-run` only counts the plaintext credentials per module; it needs no
  password and writes nothing.
- The password is read with `getpass`, never from the command line. A new vault
  asks for it twice; an existing vault is verified before anything is written.
- The script checks `test-vectors.json` against its own crypto before writing,
  so a format drift fails the run.
- It writes the vault and verifies every entry by reading it back **before**
  rewriting any module file. A failing module keeps its plaintext and the
  script exits non-zero; running it again is safe.
- It never prints a secret. It writes no plaintext temporary file. `--dry-run`
  and the normal path both leave the data directory of an already-clean install
  unchanged.
- `--password-stdin` exists for automated tests only; normal use prompts.

The script does not read the Windows keychain, so it leaves the servers file's
`version` alone: the app still runs its v1 keychain migration on first start. A
v1 `privateKeyPath` file is read into the vault but not deleted — it is the
user's own file.

## Module behavior

| Module   | List / form                                                                                                                                                                                                | Writing                                                                                                                                                          | Deleting                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Servers  | `hasPassword`, `hasPassphrase`, `hasPrivateKey`; the fields show `••••••`, the "In vault" badge and whether the vault window is unlocked. The badge and the eye button open the vault window at that entry | Omitted or `null` keeps the stored value, an empty string clears it, a value replaces it; `copySecretsFrom` duplicates another profile's entries in the backend  | Deleting a profile removes its vault entries     |
| Mail     | The account form leaves the password field empty; the badge and eye button open the vault window at the stored entry                                                                                       | An empty password keeps the stored one; a non-empty one replaces it. Testing an existing account with an empty password uses the vault entry                     | Deleting an account removes its entry            |
| Database | `hasSavedPassword` comes from the vault; the URL password segment is hidden. The badge and eye button open the vault window at the entry                                                                   | `db_set_password` writes the vault; saving a URL-only source moves any `user:password` into the vault and rewrites the URL without the password                  | Deleting a data source removes its entry         |
| FRP      | `hasToken` / `hasSecretKey`; the UI masks both and shows the same badge and eye button                                                                                                                     | A token omitted or `null` is kept, an empty string clears it, a value replaces it; a secret tunnel's `secretKey` is kept when omitted and replaced when supplied | Deleting a profile or tunnel removes its entries |
| Browser  | The browser page's key button lists the accounts for the active origin; the vault window shows the `浏览器` group and each row's `password` / `password:<username>` field. Reveal, copy, edit and delete work like any other row | The browser panel creates and updates accounts; an edit with an empty password keeps the stored one. Importing a CSV writes the whole batch at once. A username change moves the entry to its new id and removes the old one | Deleting the row removes the account; the browser panel stops listing it |

Browser entries are organized by origin and field, not by a server or account
record:

- `ownerId` is the normalized origin (scheme + host + port), and `field` is
  `password` when the username is empty or `password:<username>` otherwise, so
  one origin can hold several accounts. Matching is exact everywhere.
- The vault window's generic editor can change a row's username without changing
  its `field`; the row keeps its id. The browser panel's next save of that
  account recomputes the field, writes the new entry and removes the old one, so
  no duplicate is left behind.
- The backup item `vault.file` is unchanged: browser credentials are carried in
  the same encrypted file as every other secret.

For a runtime that resolves environment templates (official `frpc`), the
generated `frpc.toml` references `{{ .Envs.WH_FRP_TOKEN }}` and
`{{ .Envs.WH_FRP_SECRET_<n> }}`, and `frp_start` / `frp_verify` pass the values
in the child process environment. The NFrp client the runtime installer
publishes does not resolve templates and sends the template text itself, so for
that runtime the app writes the values into `frpc.toml` directly; the file stays
in the per-profile directory under the user's own data directory.

A batch "start all" in the main FRP page asks for the vault password before
starting when any profile or tunnel actually has a stored secret. The tray
popup has no unlock dialog, so it reports the per-profile `vault-locked` error
instead.

## Exclusions

These remain outside the vault by the user's decision; only the future backup
feature encrypts them as a whole:

- MCP Hub server `env` values and client tokens
- API client auth, headers and environment variables
- Download (moin) `rpc_token`, task headers and signed URLs
- Codeg's token and third-party Codeg data
- Plugin persist files (Scoop)
- The `AngKorGit` keychain entries and `~/.ssh`
- The global proxy URL in `config.json`, Scoop proxy and mise registry tokens
- Clash profiles, subscriptions and `run/` output
- CC Switch `sk-*` providers and external CLI configuration

Server `known_hosts.json` is not a credential and stays as it is. Mail bodies,
notes and other non-credential content are not encrypted.

## Commands, events and errors

Twelve `vault_*` commands: `vault_status`, `vault_init`, `vault_unlock`,
`vault_lock`, `vault_list`, `vault_reveal`, `vault_set`, `vault_remove`,
`vault_change_password`, `vault_touch`, `vault_migration_status`,
`vault_migrate`. `vault_status` reads the current `autoLockMinutes` from
`config.json` on every call and recomputes `idleDeadline` from the same value.
It also reports `session`.

`vault_init`, `vault_unlock` and `vault_change_password` start the viewing
session when the caller is the `vault` window. `vault_reveal`, `vault_set` and
`vault_remove` take no password: the backend checks that the calling window owns
the session. The root crate ends the session on the `vault` window's
`WindowEvent::Destroyed` and emits `vault:changed`.

| Event           | Payload                                                             |
| --------------- | ------------------------------------------------------------------- |
| `vault:locked`  | `{ reason: "manual" \| "idle" }`                                    |
| `vault:changed` | `{}` after init / unlock / set / remove / change-password / migrate |

Errors serialize as `{ code, message, detail? }` with these codes:
`not-initialized`, `already-initialized`, `locked`, `wrong-password`,
`corrupt`, `invalid-password`, `not-found`, `unsupported-version`,
`keychain-unavailable`, `io`, `not-implemented`, `internal`. The module crates
and the browser module map the vault's `locked` to their own `vault-locked`,
which is the one the frontend's `isVaultLocked()` recognizes.

## Verification status

Automated coverage:

- `vault-core` tests: crypto round trip, wrong password, tampered header /
  entry / verifier / salt, truncation, trailing bytes, entry-count and
  KDF-boundary rejection, atomic write without `.tmp`, `.bak` rotation, re-key
  backup overwrite, version refusal, unlock / lock / idle / window session /
  change-password / deterministic upsert / owner removal, and the shared test
  vectors.
- Module tests: plaintext migration, idempotent retry, locked-vault behavior,
  list responses without secret values, URL password splitting, `frpc.toml`
  environment templates and vault-backed secret reads.
- Browser tests: origin normalization and exact matching, `password[:username]`
  field and entry-id uniqueness across accounts, the CSV parser (three headers,
  no header, quoting, BOM, CRLF, limits) and every import counter. The live
  `eval` fill is `#[ignore]`d because it needs a running app and a real page.
- `cargo test -p vault-core --test python_script_vault -- --ignored` opens a
  vault written by the Python repair script with the production Rust reader when
  the `WH_VAULT_TEST_*` variables point at the fixture.

Manual checks (require starting the desktop app, `frpc` 0.51+ or real external
services and were not run as part of the automation):

- The window's placement, its Settings entry, the module badges' focus
  requests, and the unlock / migration dialogs' interaction.
- Windows credential-manager remember / forget across a restart.
- A real SSH, IMAP/SMTP, database and FRP connection using vault values.
- `frpc verify` and a live STCP/XTCP tunnel with the environment templates.
- Reading the vault window, copying, editing and deleting entries by hand.
- The browser group: saving an account from the browser page, importing each
  browser's CSV and filling a real login form.

The synthetic migration fixture (server, mail, database and FRP samples with
sentinel values) produced a vault that the Rust reader opened, kept the previous
ciphertext in `.bak`, left no `.tmp` file, deleted `secrets.json`, cleared the
mail column and left no sentinel in any module file. That scan used test values,
not the user's real data; the real data directory is migrated by the app on
first start or by the repair script after the user confirms.

## Residual risks

- **Crash dumps.** Windows Error Reporting can capture process memory, including
  a revealed value. The app zeroes secrets on lock, avoids logging them and
  writes no plaintext temporary files, but it cannot prevent an OS-level dump.
- **Remember-this-device.** Anyone who can use the current Windows account can
  let the app auto-unlock module operations; viewing plaintext still needs the
  password once per vault window. Forgetting the device raises that boundary.
- **Excluded modules stay in plain text** (see [Exclusions](#exclusions));
  backups must encrypt the whole package.
- **The clipboard** can be read by other programs. The page tries to clear a
  copied value after 30 seconds, but that is best effort.
- **React state and DevTools.** A revealed value lives in React state until it is
  hidden; release builds have no DevTools.
- **A legacy `privateKeyPath` file** is read into the vault but left on disk, as
  it belongs to the user.
- **The open vault window** keeps its viewing session until it is closed.
  Closing it ends viewing access but is not the same as locking the vault:
  module operations may keep using the remembered device key or the unlocked
  state until the idle timeout.
- **The vault password** is unrecoverable; forgetting it means the five
  features' credentials have to be re-entered.
