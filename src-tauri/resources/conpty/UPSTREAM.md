# Microsoft Windows Console ConPTY

- Source: [Microsoft.Windows.Console.ConPTY 1.25.260930003](https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.260930003)
- Copyright (c) Microsoft Corporation. All rights reserved.
- License: [MIT](../../../licenses/Microsoft-ConPTY-LICENSE.txt), distributed as `resources/conpty/LICENSE.txt`.

These are the original signed `conpty.dll` and `OpenConsole.exe` files, obtained
from the [OpenIDEA](https://github.com/l0ng-ai/openidea) runtime mirror under
`crates/ide-core/resources/conpty`. No OpenIDEA loader code is included. The
Authenticode signatures and the mirror's six SHA-256 checksums were verified on
import. The expected per-file hashes are pinned in `src/conpty.rs`.

To update, use a single official NuGet release. For each of `x64`, `arm64`, and
`x86`, keep `runtimes/win-<arch>/native/conpty.dll` together with
`build/native/runtimes/<arch>/OpenConsole.exe` in `<arch>/`. Verify the Microsoft
signatures, refresh the license, versions, and checksums together, then run
`cargo test --lib conpty::tests` from `src-tauri` on Windows. The tests use the
packaged resource layout and exercise Sixel passthrough in a real PTY.
