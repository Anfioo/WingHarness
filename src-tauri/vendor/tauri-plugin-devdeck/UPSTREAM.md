# tauri-plugin-devdeck

- Project: [n0t4u404/tauri-plugin-devdeck](https://github.com/n0t4u404/tauri-plugin-devdeck)
- Version: 1.0.0
- License: MIT — see [LICENSE](./LICENSE) and
  [licenses/devdeck-LICENSE.txt](../../../licenses/devdeck-LICENSE.txt)
- Vendored: 2026-12-01

This directory is the published `tauri-plugin-devdeck` 1.0.0 crate, copied
unchanged from the local Cargo registry cache. It is kept in-tree because the
crate and its upstream repository were both removed: `crates.io` no longer has
an index entry or a download for it, so a clean machine cannot resolve
`tauri-plugin-devdeck = "1.0.0"` and the release build fails before compiling.
The local Cargo cache was the only remaining copy.

The only edits are the removal of Cargo's registry metadata files
(`.cargo-ok`, `.cargo_vcs_info.json`, `Cargo.lock`); no source file differs from
the published crate.

The plugin is development-only: `src-tauri/src/lib.rs` registers it under
`#[cfg(debug_assertions)]`, the frontend imports it behind
`import.meta.env.DEV`, and release builds never reference it. If the upstream
project returns, this directory can be replaced by a registry dependency again.
