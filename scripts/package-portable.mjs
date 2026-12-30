import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import path from "node:path";

/** Package the restored, unpatched executable, not one extracted from an installer. */
export function packagePortable(root, config, args) {
  const targetIndex = args.findIndex((arg) => arg === "-t" || arg === "--target");
  const target =
    targetIndex >= 0
      ? args[targetIndex + 1]
      : (args.find((arg) => arg.startsWith("--target="))?.slice(9) ??
        process.env.CARGO_BUILD_TARGET);
  if (target && !target.includes("-windows-")) return;

  const metadata = execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], {
    cwd: path.join(root, "src-tauri"),
    encoding: "utf8",
  });
  const release = path.join(JSON.parse(metadata).target_directory, target ?? "", "release");
  const arch = target
    ? { x86_64: "x64", i686: "x86", aarch64: "arm64" }[target.split("-")[0]]
    : process.arch === "ia32"
      ? "x86"
      : process.arch;
  if (!arch) throw new Error(`Unsupported Windows target: ${target}`);

  const output = path.join(release, "bundle", "portable");
  const name = `${config.productName}_${config.version}_${arch}-portable`;
  const installed = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "7-Zip", "7z.exe");
  const sevenZip = existsSync(installed) ? installed : "7z.exe";
  mkdirSync(output, { recursive: true });
  // A fresh staging directory also keeps 7-Zip from updating an older archive
  // in place and retaining files removed from the current build.
  const stage = mkdtempSync(path.join(output, ".stage-"));
  try {
    const app = path.join(stage, config.productName);
    mkdirSync(app);
    // tauri-build already applied the base and Windows resource mappings. Never
    // sweep target/release: it contains build intermediates and other bundles.
    for (const entry of [`${config.mainBinaryName}.exe`, "resources"]) {
      cpSync(path.join(release, entry), path.join(app, entry), { recursive: true });
    }
    if (existsSync(path.join(release, "WebView2Loader.dll"))) {
      cpSync(path.join(release, "WebView2Loader.dll"), path.join(app, "WebView2Loader.dll"));
    }
    for (const entry of [
      "LICENSE",
      "licenses",
      "THIRD_PARTY_NOTICES.md",
      "THIRD_PARTY_NOTICES.zh-CN.md",
    ]) {
      cpSync(path.join(root, entry), path.join(app, entry), { recursive: true });
    }

    const options = { cwd: stage, stdio: "inherit" };
    for (const format of ["zip", "7z"]) {
      const archive = `${name}.${format}`;
      execFileSync(
        sevenZip,
        ["a", `-t${format}`, "-mx=5", "-mmt=2", archive, config.productName],
        options
      );
      execFileSync(sevenZip, ["t", archive], options);
    }
    for (const format of ["zip", "7z"]) {
      const archive = `${name}.${format}`;
      renameSync(path.join(stage, archive), path.join(output, archive));
      console.log(`Portable archive: ${path.join(output, archive)}`);
    }
  } catch (error) {
    if (error.code === "ENOENT" && error.path === sevenZip) {
      throw new Error("Install 7-Zip or put 7z.exe on PATH to build the portable archives.");
    }
    throw error;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
