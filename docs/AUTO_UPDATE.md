# Auto Update Configuration

This guide explains the release and auto-update flow used by this project.

## Overview

This project uses GitHub Releases as the updater backend. During the release workflow, GitHub Actions replaces the updater placeholders in `src-tauri/tauri.conf.json` so the application points to:

```text
https://github.com/<owner>/<repo>/releases/latest/download/latest.json
https://wingharness.dpdns.org/WingHarness/latest/latest.json
https://gitee.com/anfioo/WingHarness/releases/download/latest/latest.json
```

The endpoints are tried in order. The second and third are the R2 and Gitee mirrors for users who cannot reach GitHub; the `r2-sync` and `gitee-sync` workflows keep their fixed `latest.json` files pointing at the newest release.

## Windows packaging

`pnpm tauri build` (or `pnpm tauri:build`) compiles once and produces four files.
The default directory is `src-tauri/target/release/bundle/`. For x64:

| File | Purpose |
| --- | --- |
| `nsis/WingHarness_<version>_x64-setup.exe` | Existing NSIS installer |
| `msi/WingHarness_<version>_x64_en-US.msi` | Windows Installer, deployable with `msiexec` |
| `portable/WingHarness_<version>_x64-portable.zip` | No installation; extract with Explorer |
| `portable/WingHarness_<version>_x64-portable.7z` | The same files compressed with 7z |

- **Build machine**: Use Windows with the MSVC toolchain. Tauri downloads and caches WiX and NSIS on first use. WiX requires the Windows VBScript feature. Install 7-Zip in its default directory or put `7z.exe` on `PATH`. Both archives are tested with `7z t`. `--no-bundle` skips both installers and archives.
- **Local builds**: The plain command needs no private key and offers manual updates only without a signing configuration. `pnpm tauri:build:ps` reads `.key/wingharness.key` and `.key/wingharness.key.pub` and generates one `.sig` for each installer. These are Tauri updater signatures, not Windows Authenticode signatures.
- **Portable builds**: The WebView2 Runtime is required. Quit any running instance, extract the entire `WingHarness/` folder to a writable location and run `wingharness.exe`. Do not move the executable alone. The archives and installers share the same single instance and data directory (`%APPDATA%\com.anfioo.wingharness` by default, or the existing custom directory); data does not travel with the archive. The update window offers release notes, skipping a version or opening the download page. Quit and extract a new ZIP or 7z over the old application files; no installer is launched.
- **Releases**: GitHub Actions uploads all four files and the installer signatures to the same draft. In `latest.json`, `windows-x86_64` still points to NSIS, while `windows-x86_64-nsis` and `windows-x86_64-msi` serve matching installers. Neither portable archive is an updater installer. Avoid installing both installer types together. The NSIS uninstall hook for Archive Explorer integration does not run for MSI or portable builds; disable the integration in the app before uninstalling or deleting those builds.

## Prerequisites

1. Generate a signing key pair for secure updates
2. Add the signing secrets to GitHub Actions
3. Release from the default branch (the one `origin/HEAD` points at, `main` by default)
4. Publish releases with tags in the `vX.Y.Z` format

## Step 1: Generate Signing Keys

Run the following command to generate a key pair:

```bash
pnpm tauri signer generate -w ~/.tauri/myapp.key
```

This will output:
- **Private key**: Saved to `~/.tauri/myapp.key`
- **Public key**: A string starting with `dW50cnVzdGVkIGNvbW1lbnQ6...`

Keep the private key secret.

## Step 2: Configure GitHub Secrets

Add the following secrets to your GitHub repository under Settings → Secrets and variables → Actions:

1. `TAURI_SIGNING_PRIVATE_KEY` - Content of `~/.tauri/myapp.key`
2. `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` - Password you set, if any
3. `TAURI_SIGNING_PUBLIC_KEY` - Public key generated in Step 1

## Step 3: Keep Version Files in Sync

The release script expects these files to share the same version:

- `package.json`
- `src-tauri/tauri.conf.json`
- `src-tauri/Cargo.toml`

Use the release script as the single release entrypoint instead of editing only one file manually.

## Step 4: Create a Release

Run:

```bash
pnpm release:version
```

The script performs release preflight checks before it makes changes:
- Ensures the working tree is clean
- Verifies the version files (`package.json`, `tauri.conf.json`, `Cargo.toml`, and `Cargo.lock` when present) are consistent
- On the release branch, checks that the target tag does not already exist locally or on `origin`

Then it:
- Updates all version files together
- On the release branch: creates a release commit, creates a `vX.Y.Z` tag, and optionally pushes the branch and tag
- On any other branch: stops after updating the version files — nothing is staged, committed, tagged or pushed, so a feature branch can bump versions without triggering a release

The GitHub Actions workflow is triggered by `v*` tags. It creates a **draft**
release first, with the body generated from the conventional commits since the
previous tag, then uploads the build artifacts into that draft.

## Step 5: Review and Publish the Draft

The release stays a draft until you publish it. After GitHub Actions finishes:

1. Open the draft in GitHub Releases and review the generated notes.
2. Verify that it contains the updater assets:
   - `latest.json`
   - Both Windows installers (NSIS and MSI) and their respective `.sig` files
   - Both portable archives (ZIP and 7z)
3. Publish the draft.

Until the draft is published it is invisible to the updater endpoint, so clients
cannot discover the update. If `latest.json` is missing from the published
release, updater clients cannot discover updates either.

### Keeping `latest.json` in step with the notes

The `latest.json` asset carries the release notes the update window shows, and
Tauri writes it during the build. If you edit the draft's body afterwards, the
manifest still has the old text. The `release-json` workflow refreshes it:

- automatically when the draft is published, and again whenever a published
  release is edited;
- on demand through Actions → **release-json** → **Run workflow**. The tag input
  is optional: an empty value picks the newest draft, then the latest published
  release.

GitHub does not trigger workflows for edits to draft releases, so a draft's
manifest can only be refreshed by the manual run (or by publishing, which
triggers the automatic update). A `release` event runs the workflow from the
release's tagged commit, so the automatic path only applies to tags created
after this workflow reached `main`. Only the `notes` field is rewritten;
`version`, `pub_date` and the platform URLs and signatures stay exactly as the
build wrote them.

## How It Works

1. The app checks the updater endpoints on startup or during a manual check. The
   check walks them in order (`check_for_update`) and the About window's spinner
   names the mirror it is waiting on — GitHub, Cloudflare or Gitee
2. If a newer version is available, a dedicated update window opens, showing the new version, publish date and release notes (the `notes` field of `latest.json`)
3. Installed releases offer two choices: install now, or skip this version. Portable builds and local builds without an updater key show **View downloads** instead of **Install now**
4. A skipped version no longer prompts on startup; a newer release prompts again. A manual check from the About window always forces the prompt, even for a skipped version
5. If no update is available, the manual flow reports that the app is up to date. If the check fails, the UI reports an error with the underlying cause attached to the toast (network, 404, signing, ...), which keeps "update failed" diagnosable
6. During download, the window shows the percentage, the transferred / total size and the current speed; closing the window while downloading only hides it, the download and install continue
7. After installation, the app relaunches automatically

A development build can check updates and read the release notes, but the update
window offers neither **skip this version** nor **install now**: there is no
signed installer to run. The check reads the published manifests directly
because the updater plugin is not registered in dev builds.

Both the check and the download follow Settings → **Proxy**: `none` goes direct,
`system` uses the OS proxy, and `custom` uses the configured address. The
updater builds a fresh client each time, so a change applies to the next check
without a restart.

## Dev Builds (keeping the developer menu)

Packaged builds leave "Reload" and "Developer Tools" out of the right-click menu by default (end users should not lose editing state to a stray click, and release builds ship without the inspector). Pass `-DevBuild` to keep them:

```powershell
.\scripts\build.ps1 -DevBuild
```

The switch sets `BUILD_DEV=1` (injected into the frontend at build time) and appends `--features devtools` to `tauri build`. When invoking `pnpm tauri build` directly, set `BUILD_DEV=1` and add `--features devtools` yourself.

## Troubleshooting

**Update check fails:**
- Check that `latest.json` exists in the latest release assets
- Confirm the signing keys are configured correctly

**No update detected:**
- Confirm the installed app version is lower than the latest release version
- Confirm the release tag uses the `vX.Y.Z` format

**Signature verification fails:**
- Make sure `TAURI_SIGNING_PRIVATE_KEY` matches `TAURI_SIGNING_PUBLIC_KEY`
- Rebuild and republish the release after correcting secrets

## Related Files

- `.github/workflows/release.yml`
- `.github/workflows/release-json.yml`
- `scripts/release-version.mjs`
- `scripts/tauri.mjs`, `scripts/build.ps1`, `scripts/package-portable.mjs`
- `src-tauri/tauri.conf.json`
