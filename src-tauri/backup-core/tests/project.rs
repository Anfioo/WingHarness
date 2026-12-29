//! The project package end to end: the catalog plans only `.wh/db`, the create
//! pipeline writes a package that carries no source, and the restore puts the
//! database workspace back without touching the project's files.
//!
//! The restore target is the project root recorded in the manifest; a project
//! archive cannot be pointed at a different root with the frozen restore
//! contract. See the lane's `## 待协调` entry.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use backup_core::container::Archive;
use backup_core::create::{self, CreateHooks, CreateInput};
use backup_core::models::{
    AppInfo, ArchiveScope, BackupPaths, BackupTier, CancelToken, PlanInput, RestorePaths,
};
use backup_core::{catalog, restore};
use tempfile::TempDir;

const PASSWORD: &str = "correct horse battery";

fn app_info() -> AppInfo {
    AppInfo {
        version: "0.0.30".to_string(),
        identifier: "com.anfioo.wingharness".to_string(),
        build: "test".to_string(),
    }
}

fn write(path: &Path, bytes: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, bytes).unwrap();
}

fn backup_paths(root: &Path) -> BackupPaths {
    let data = root.join("data");
    let home = root.join("home");
    BackupPaths {
        data_dir: data.clone(),
        default_dir: root.join("default"),
        backup_dir: root.join("backup"),
        home: home.clone(),
        downloads_dir: home.join("Downloads"),
        scoop_root: None,
        scoop_global_root: None,
        codeg_data_dir: data.join("codeg"),
        ccs_dir: data.join("ccs"),
        mise_config: home.join(".config/mise/config.toml"),
        scoop_config: home.join(".config/scoop/config.json"),
    }
}

fn restore_paths(paths: &BackupPaths, project_root: &Path) -> RestorePaths {
    RestorePaths {
        data_dir: paths.data_dir.clone(),
        default_dir: paths.default_dir.clone(),
        backup_dir: paths.backup_dir.clone(),
        home: paths.home.clone(),
        scoop_root: paths.scoop_root.clone(),
        scoop_global_root: paths.scoop_global_root.clone(),
        project_root: Some(project_root.display().to_string()),
    }
}

/// Every file below `base`, keyed by its path relative to `base`.
fn snapshot(base: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(base: &Path, current: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for entry in fs::read_dir(current).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(base, &path, out);
            } else {
                let relative = path
                    .strip_prefix(base)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.insert(relative, fs::read(&path).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    if base.is_dir() {
        walk(base, base, &mut out);
    }
    out
}

struct NoopHooks;

impl CreateHooks for NoopHooks {
    fn before_sqlite(&mut self, _item_id: &str) {}
}

fn seed_project(project: &Path) -> BTreeMap<String, Vec<u8>> {
    write(
        &project.join(".wh/db/data-sources.toml"),
        b"[[source]]\nid = \"local\"\n",
    );
    write(&project.join(".wh/db/query/a.sql"), b"SELECT 1;\n");
    write(
        &project.join(".wh/db/history.json"),
        br#"{"version":1,"entries":[]}"#,
    );
    write(&project.join(".wh/db/windows.json"), br#"{"windows":[]}"#);
    write(
        &project.join(".wh/db/settings.json"),
        br#"{"pageSize":100}"#,
    );
    write(
        &project.join("src/main.rs"),
        b"fn main() { println!(\"hi\"); }\n",
    );
    snapshot(&project.join(".wh/db"))
}

#[tokio::test]
async fn project_package_holds_only_the_workspace_and_restores_it_in_place() {
    let root = TempDir::new().unwrap();
    let project = root.path().join("project");
    let paths = backup_paths(root.path());
    let original = seed_project(&project);
    let source_before = fs::read(project.join("src/main.rs")).unwrap();

    let project_root = project.display().to_string();
    let plan = catalog::plan(&PlanInput {
        tier: BackupTier::Standard,
        project_root: Some(project_root.clone()),
        paths: paths.clone(),
        scoop_inventory: None,
    })
    .expect("plan a project package");
    assert_eq!(plan.scope, ArchiveScope::Project);
    assert_eq!(plan.items.len(), 1);
    assert_eq!(plan.items[0].id, "project.db");
    assert!(plan.items[0].selectable);
    assert!(plan.items[0].default_selected);
    let selected: Vec<String> = plan
        .items
        .iter()
        .filter(|item| item.selectable)
        .map(|item| item.id.clone())
        .collect();

    let package = root.path().join("project.whz");
    let entry = create::run(
        CreateInput {
            path: package.clone(),
            tier: BackupTier::Standard,
            selected_ids: selected.clone(),
            password: PASSWORD.to_string(),
            confirm_secrets: false,
            project_root: Some(project_root.clone()),
            ui_settings: None,
            scoop_inventory: None,
        },
        &paths,
        &app_info(),
        &mut NoopHooks,
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("create the project package");
    assert_eq!(entry.scope, ArchiveScope::Project);
    assert_eq!(entry.project_root.as_deref(), Some(project_root.as_str()));
    assert!(package.is_file());

    let mut archive = Archive::open(&package, PASSWORD).expect("open the package");
    let manifest = archive.manifest().clone();
    assert_eq!(manifest.scope, ArchiveScope::Project);
    assert_eq!(
        manifest.source.project_root.as_deref(),
        Some(project_root.as_str())
    );
    assert_eq!(manifest.items.len(), 1);
    let item = &manifest.items[0];
    assert_eq!(item.id, "project.db");
    assert!(!item.files.is_empty());
    for file in &item.files {
        assert!(
            file.path.starts_with(".wh/db/"),
            "the package must only hold the workspace, found {}",
            file.path
        );
        assert!(!file.path.contains("src/"));
    }
    let packed_path = item
        .files
        .iter()
        .find(|file| file.path.ends_with("data-sources.toml"))
        .expect("the workspace file is packed")
        .path
        .clone();
    let mut packed = Vec::new();
    archive
        .read_file(&packed_path, &mut packed)
        .expect("read the packed workspace file");
    assert_eq!(
        packed,
        *original.get("data-sources.toml").expect("seeded file")
    );

    // Modify the workspace the way a fresh machine might: one file replaced,
    // one deleted, and a stray temporary file. The restore replaces the whole
    // directory, so all three go away.
    write(&project.join(".wh/db/data-sources.toml"), b"changed");
    fs::remove_file(project.join(".wh/db/query/a.sql")).unwrap();
    write(&project.join(".wh/db/junk.tmp"), b"scratch");

    let dry_run = restore::preflight(
        &package,
        PASSWORD,
        &restore_paths(&paths, &project),
        &app_info(),
    )
    .await
    .expect("preflight");
    assert_eq!(dry_run.scope, ArchiveScope::Project);
    assert_eq!(dry_run.items.len(), 1);
    assert_eq!(dry_run.items[0].id, "project.db");
    assert!(!dry_run.items[0].conflicts.is_empty());

    let report = restore::apply(
        &package,
        PASSWORD,
        &selected,
        &restore_paths(&paths, &project),
        &app_info(),
        &CancelToken::new(),
        &mut |_| {},
    )
    .await
    .expect("apply");
    assert_eq!(report.applied.len(), 1);
    assert_eq!(report.applied[0].id, "project.db");

    assert_eq!(snapshot(&project.join(".wh/db")), original);
    assert_eq!(
        fs::read(project.join("src/main.rs")).unwrap(),
        source_before
    );

    // The replaced directory is kept as a `.whbak` next to it.
    assert_eq!(report.backups.len(), 1);
    assert!(report.backups[0].contains(".whbak-"));
    assert!(Path::new(&report.backups[0]).exists());
    assert!(Path::new(&report.report_path).is_file());

    // The cleanup sweep can remove that pre-restore copy.
    let cleanup = backup_core::cleanup::cleanup(
        backup_core::models::CleanupWhat::PreRestore,
        &paths.backup_dir,
        Path::new(&report.report_path),
    )
    .expect("clean up the pre-restore copy");
    assert_eq!(cleanup.deleted, vec![report.backups[0].clone()]);
    assert!(!Path::new(&report.backups[0]).exists());
}
