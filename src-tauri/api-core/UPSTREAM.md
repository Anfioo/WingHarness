# Origin: api-core/src/kivo

Adapted from [Kivo](https://github.com/TrisH0x2A/Kivo), an HTTP client whose
import / export / cURL and code-generation capabilities this crate extends.

- Upstream version at import: **0.4.1**
- Upstream commit: **10a6e48** (2026-10-09)
- License: MIT — Copyright (c) 2026 TrisH0x2A. The full text is in
  `licenses/Kivo-LICENSE.txt`.
- Imported files:
  - `src-tauri/api-core/src/kivo/models.rs` ← `desktop/src/storage/models/mod.rs`
  - `src-tauri/api-core/src/kivo/import.rs` ← `desktop/src/storage/import/mod.rs`
  - `src-tauri/api-core/src/kivo/export.rs` ← `desktop/src/storage/export/mod.rs`
  - `src/lib/api-core/kivo/http-ui.js` ← `src/lib/http-ui.js`

## Divergences at import

- Each copied file carries an MIT attribution header.
- The four `crate::storage::models` paths in `import.rs` and `export.rs` were
  rewritten to `super::models`; `models.rs` is otherwise byte-identical.
- The three `@/lib/*.js` imports in `http-ui.js` were rewritten to
  `./kivo-shims.js`; every other line is byte-identical.
- `serde_yaml = "0.9"` was added to `api-core` for the copied importer and
  exporter.

## Status

The copied files are kept verbatim for fidelity and do not describe this app's
workspace model. `kivo/mod.rs` and `kivo/bridge.rs` adapt between the copied
Kivo models and this crate's first-party `WorkspaceTree` / `RequestDef`.
Do not re-sync by copying upstream files over this directory without reviewing
the attribution headers and local path rewrites.
