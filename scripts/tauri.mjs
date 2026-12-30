#!/usr/bin/env node
// Thin wrapper around the Tauri CLI.
//
// `dev` gets one extra config merged in: `src-tauri/tauri.dev.conf.json`
// overrides the app identifier, which is what the single-instance plugin and
// the `%APPDATA%` data directory key off. Without it a dev build and an
// installed build count as the same app, so starting one while the other runs
// just exits with code 0. The same file also selects the `dev-plugins`
// capability, and the wrapper enables the matching `dev-instrumentation` Cargo
// feature (devdeck, CrabNebula DevTools, tauri-pilot). Packaged builds keep the
// real identifier and do not compile any of the development plugins.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Absolute, so the command does not depend on the working directory.
const devConfig = path.join(root, "src-tauri", "tauri.dev.conf.json");
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");

const args = process.argv.slice(2);
const forwarded =
  args[0] === "dev"
    ? ["dev", "--config", devConfig, "--features", "dev-instrumentation", ...args.slice(1)]
    : args;

const windowsBuild = process.platform === "win32" && ["build", "bundle"].includes(args[0]);
const config = JSON.parse(readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
if (
  windowsBuild &&
  config.plugins.updater.pubkey === "__TAURI_UPDATER_PUBKEY__" &&
  !process.env.TAURI_SIGNING_PRIVATE_KEY &&
  !args.some((arg) => arg === "-c" || arg === "--config" || arg.startsWith("--config="))
) {
  // A plain local build has neither CI's endpoint substitutions nor the
  // signing config supplied by build.ps1. Do not ship invalid URL placeholders.
  forwarded.splice(
    1,
    0,
    "--config",
    JSON.stringify({
      plugins: { updater: { pubkey: "", endpoints: [] } },
      bundle: { createUpdaterArtifacts: false },
    })
  );
}

const { status, error } = spawnSync(process.execPath, [cli, ...forwarded], { stdio: "inherit" });
if (error) throw error;
if (status !== 0) process.exit(status ?? 1);

if (
  windowsBuild &&
  !args.some((arg) => ["--no-bundle", "--debug", "-d", "--help", "-h"].includes(arg))
) {
  const { packagePortable } = await import("./package-portable.mjs");
  packagePortable(root, config, args);
}
