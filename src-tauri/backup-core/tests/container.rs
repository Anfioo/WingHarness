//! Round-trip, tamper and limit coverage for the `.whz` container.

use std::fs;
use std::path::{Path, PathBuf};

use backup_core::container::{prepare, verify_header, write, Archive};
use backup_core::models::{
    AppInfo, ArchiveScope, BackupManifest, BackupScope, BackupTier, CancelToken, Compression,
    ManifestFile, ManifestItem, ManifestSource, ManifestTotals, PreparedFile, RestoreAction,
    Sensitivity, Source, SourceFile,
};
use backup_core::BackupErrorCode;

const PASSWORD: &str = "a-long-enough-password";
const MIB: usize = 1024 * 1024;

fn app_info() -> AppInfo {
    AppInfo {
        version: "0.0.30".to_string(),
        identifier: "com.anfioo.wingharness".to_string(),
        build: "release".to_string(),
    }
}

fn manifest_from(prepared: &[PreparedFile]) -> BackupManifest {
    let files: Vec<ManifestFile> = prepared
        .iter()
        .map(|file| ManifestFile {
            path: file.package_path.clone(),
            size: file.size,
            sha256: file.sha256.clone(),
            compression: file.compression,
            compressed_size: file.compressed_size,
            chunks: file.chunks,
            nonce_prefix: file.nonce_prefix.clone(),
        })
        .collect();
    let bytes = files.iter().map(|file| file.size).sum();
    BackupManifest {
        format: 1,
        app: app_info(),
        created_at: "2026-11-30T00:00:00Z".to_string(),
        tier: BackupTier::Standard,
        scope: ArchiveScope::App,
        source: ManifestSource {
            data_dir: "D:/data".to_string(),
            default_dir: "D:/data".to_string(),
            home: "C:/Users/test".to_string(),
            downloads_dir: "C:/Users/test/Downloads".to_string(),
            scoop_root: None,
            scoop_global_root: None,
            codeg_data_dir: "D:/data/codeg".to_string(),
            project_root: None,
        },
        totals: ManifestTotals {
            items: 1,
            files: files.len() as u64,
            bytes,
        },
        items: vec![ManifestItem {
            id: "test.item".to_string(),
            group: "test".to_string(),
            scope: BackupScope::DataDir,
            source: Some("dir".to_string()),
            target: Some("dir".to_string()),
            restore_action: RestoreAction::Copy,
            sensitivity: Sensitivity::Normal,
            required: true,
            replace: Some("directory".to_string()),
            sha256: None,
            size: bytes,
            note: "Test item.".to_string(),
            files,
        }],
    }
}

fn source_file(name: &str, bytes: Vec<u8>) -> SourceFile {
    SourceFile {
        item_id: "test.item".to_string(),
        package_path: format!("dir/{name}"),
        source: Source::Bytes(bytes),
    }
}

fn write_archive(directory: &Path, files: &[SourceFile]) -> (PathBuf, BackupManifest) {
    let cancel = CancelToken::new();
    let prepared = prepare(files, &cancel, &mut |_| {}).expect("prepare");
    let manifest = manifest_from(&prepared);
    let path = directory.join("archive.whz");
    write(&path, PASSWORD, &manifest, files, &cancel, &mut |_| {}).expect("write");
    (path, manifest)
}

fn open(path: &Path) -> backup_core::BackupResult<Archive> {
    Archive::open(path, PASSWORD)
}

fn read_all(archive: &mut Archive, package_path: &str) -> Vec<u8> {
    let mut out = Vec::new();
    archive
        .read_file(package_path, &mut out)
        .unwrap_or_else(|error| panic!("read {package_path}: {error}"));
    out
}

/// SplitMix64 output; high-entropy bytes so DEFLATE cannot shrink them.
fn noise(len: usize) -> Vec<u8> {
    let mut state = 0x9e37_79b9_7f4a_7c15u64;
    let mut out = Vec::with_capacity(len);
    while out.len() < len {
        state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut value = state;
        value = (value ^ (value >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        value = (value ^ (value >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        value ^= value >> 31;
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.truncate(len);
    out
}

#[test]
fn round_trips_empty_small_and_cross_chunk_files() {
    let temp = tempfile::tempdir().expect("tempdir");
    let empty = Vec::new();
    let one = vec![0x42u8];
    let one_mib = noise(MIB);
    let cross = noise(5 * MIB / 2);

    let files = vec![
        source_file("empty.bin", empty.clone()),
        source_file("one.bin", one.clone()),
        source_file("mib.bin", one_mib.clone()),
        source_file("cross.bin", cross.clone()),
    ];
    let cancel = CancelToken::new();
    let prepared = prepare(&files, &cancel, &mut |_| {}).expect("prepare");
    let manifest = manifest_from(&prepared);
    let path = temp.path().join("archive.whz");
    write(&path, PASSWORD, &manifest, &files, &cancel, &mut |_| {}).expect("write");

    let mut archive = open(&path).expect("open");
    for (name, data) in [
        ("empty.bin", &empty),
        ("one.bin", &one),
        ("mib.bin", &one_mib),
        ("cross.bin", &cross),
    ] {
        let out = read_all(&mut archive, &format!("dir/{name}"));
        assert_eq!(&out, data, "{name} did not round-trip");
    }

    let prepared_for = |name: &str| {
        prepared
            .iter()
            .find(|file| file.package_path.ends_with(name))
            .expect("prepared file")
    };
    assert_eq!(prepared_for("empty.bin").chunks, 0);
    assert_eq!(prepared_for("empty.bin").compressed_size, 0);
    assert_eq!(prepared_for("mib.bin").compressed_size, MIB as u64);
    assert_eq!(prepared_for("mib.bin").chunks, 1);
    assert_eq!(prepared_for("cross.bin").compression, Compression::None);
    assert_eq!(
        prepared_for("cross.bin").compressed_size,
        (5 * MIB / 2) as u64
    );
    assert_eq!(prepared_for("cross.bin").chunks, 3);

    // Random access is repeatable.
    let first = read_all(&mut archive, "dir/cross.bin");
    let second = read_all(&mut archive, "dir/cross.bin");
    assert_eq!(first, second);
}

#[test]
fn reads_files_in_any_order_after_a_seek() {
    let temp = tempfile::tempdir().expect("tempdir");
    let first = noise(1024);
    let middle = noise(3 * MIB);
    let last = noise(4096);
    let files = vec![
        source_file("first.bin", first.clone()),
        source_file("middle.bin", middle.clone()),
        source_file("last.bin", last.clone()),
    ];
    let (path, _) = write_archive(temp.path(), &files);
    let mut archive = open(&path).expect("open");

    // Reading backwards forces the payload offset to be recomputed from the
    // manifest instead of continuing where the previous read stopped.
    assert_eq!(read_all(&mut archive, "dir/last.bin"), last);
    assert_eq!(read_all(&mut archive, "dir/first.bin"), first);
    assert_eq!(read_all(&mut archive, "dir/middle.bin"), middle);
    assert_eq!(read_all(&mut archive, "dir/first.bin"), first);
}

#[test]
fn a_large_mixed_database_round_trips_across_compressed_chunks() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("mail.db");
    let mut data = noise(3 * MIB);
    for page in data.chunks_mut(4096) {
        page[2000..].fill(0);
    }
    fs::write(&path, &data).unwrap();
    let mut file = source_file("mail.db", Vec::new());
    file.source = Source::Path(path);
    let (archive, manifest) = write_archive(temp.path(), &[file]);
    let record = &manifest.items[0].files[0];
    assert_eq!(record.compression, Compression::Deflate);
    assert!(record.chunks > 1);
    assert_eq!(read_all(&mut open(&archive).unwrap(), "dir/mail.db"), data);
}

#[test]
fn compresses_text_and_skips_already_compressed_extensions() {
    let temp = tempfile::tempdir().expect("tempdir");
    let text = b"hello wingharness\n".repeat(4_000);
    let image_like = text.clone();
    let files = vec![
        source_file("notes.txt", text.clone()),
        source_file("photo.jpg", image_like.clone()),
    ];
    let cancel = CancelToken::new();
    let prepared = prepare(&files, &cancel, &mut |_| {}).expect("prepare");

    let text_prepared = &prepared[0];
    assert_eq!(text_prepared.compression, Compression::Deflate);
    assert!(text_prepared.compressed_size < text_prepared.size);
    let image_prepared = &prepared[1];
    assert_eq!(image_prepared.compression, Compression::None);
    assert_eq!(image_prepared.compressed_size, image_prepared.size);

    let manifest = manifest_from(&prepared);
    let path = temp.path().join("archive.whz");
    write(&path, PASSWORD, &manifest, &files, &cancel, &mut |_| {}).expect("write");
    let mut archive = open(&path).expect("open");
    assert_eq!(read_all(&mut archive, "dir/notes.txt"), text);
    assert_eq!(read_all(&mut archive, "dir/photo.jpg"), image_like);
}

#[test]
fn a_wrong_password_is_rejected() {
    let temp = tempfile::tempdir().expect("tempdir");
    let files = vec![source_file("one.bin", vec![1, 2, 3])];
    let (path, _) = write_archive(temp.path(), &files);

    let error = match Archive::open(&path, "the-wrong-password") {
        Ok(_) => panic!("a wrong password must not open the archive"),
        Err(error) => error,
    };
    assert_eq!(error.code, BackupErrorCode::WrongPassword);
}

#[test]
fn header_and_manifest_tampering_is_rejected() {
    let temp = tempfile::tempdir().expect("tempdir");
    let files = vec![source_file("one.bin", noise(64))];
    let (path, _) = write_archive(temp.path(), &files);
    let original = fs::read(&path).expect("read archive");

    // magic(7) + version(2) + kdf(1) + m/t/p(12) + salt_len(1) + salt(32)
    // + verifier_nonce(24) puts verifier_ct_len at 79 and verifier_ct at 83.
    let verifier_ct_at = 83;
    // header end = 83 + 33 (verifier) + 24 (manifest nonce) + 8 (ct len) = 148.
    let manifest_ct_at = 148;

    let mut bad_magic = original.clone();
    bad_magic[0] ^= 0x01;
    assert_eq!(
        tampered_error(temp.path(), "magic.whz", &bad_magic).code,
        BackupErrorCode::Corrupt
    );

    let mut newer_version = original.clone();
    newer_version[7..9].copy_from_slice(&2u16.to_le_bytes());
    assert_eq!(
        tampered_error(temp.path(), "version.whz", &newer_version).code,
        BackupErrorCode::UnsupportedVersion
    );

    let mut bad_verifier = original.clone();
    bad_verifier[verifier_ct_at] ^= 0x01;
    assert_eq!(
        tampered_error(temp.path(), "verifier.whz", &bad_verifier).code,
        BackupErrorCode::WrongPassword
    );

    let mut bad_manifest = original.clone();
    bad_manifest[manifest_ct_at] ^= 0x01;
    assert_eq!(
        tampered_error(temp.path(), "manifest.whz", &bad_manifest).code,
        BackupErrorCode::Corrupt
    );

    let mut bad_chunk = original.clone();
    let last = bad_chunk.len() - 1;
    bad_chunk[last] ^= 0x01;
    let chunk_path = temp.path().join("chunk.whz");
    fs::write(&chunk_path, &bad_chunk).expect("write chunk archive");
    let mut archive = open(&chunk_path).expect("open chunk archive");
    let error = match archive.read_file("dir/one.bin", &mut Vec::new()) {
        Ok(_) => panic!("a tampered chunk must not decrypt"),
        Err(error) => error,
    };
    assert_eq!(error.code, BackupErrorCode::Corrupt);

    // The payload end recorded in the header no longer fits the file, so the
    // truncation is caught as soon as the archive is opened.
    assert_eq!(
        tampered_error(
            temp.path(),
            "truncated-payload.whz",
            &original[..original.len() - 1]
        )
        .code,
        BackupErrorCode::Corrupt
    );

    assert_eq!(
        tampered_error(temp.path(), "truncated-header.whz", &original[..20]).code,
        BackupErrorCode::Corrupt
    );
}

fn tampered_error(directory: &Path, name: &str, bytes: &[u8]) -> backup_core::BackupError {
    let path = directory.join(name);
    if !path.exists() {
        fs::write(&path, bytes).expect("write tampered archive");
    }
    match Archive::open(&path, PASSWORD) {
        Ok(_) => panic!("a tampered archive must not open"),
        Err(error) => error,
    }
}

#[test]
fn verify_header_reads_parameters_without_a_password() {
    let temp = tempfile::tempdir().expect("tempdir");
    let files = vec![source_file("one.bin", vec![0u8; 32])];
    let (path, _) = write_archive(temp.path(), &files);

    let info = verify_header(&path).expect("verify header");
    assert_eq!(info.format_version, 1);
    assert_eq!(info.kdf_id, 1);
    assert_eq!(info.m_cost_kib, 65_536);
    assert_eq!(info.t_cost, 3);
    assert_eq!(info.p_cost, 4);
    assert_eq!(
        info.archive_size,
        fs::metadata(&path).expect("metadata").len()
    );
}

#[test]
fn every_file_gets_its_own_nonce_prefix() {
    let files = vec![
        source_file("one.bin", vec![1u8; 16]),
        source_file("two.bin", vec![2u8; 16]),
    ];
    let cancel = CancelToken::new();
    let prepared = prepare(&files, &cancel, &mut |_| {}).expect("prepare");
    assert_ne!(prepared[0].nonce_prefix, prepared[1].nonce_prefix);
}

#[test]
fn a_source_changed_after_prepare_fails_the_write() {
    let temp = tempfile::tempdir().expect("tempdir");
    let source_path = temp.path().join("source.txt");
    fs::write(&source_path, b"original").expect("write source");
    let files = vec![SourceFile {
        item_id: "test.item".to_string(),
        package_path: "dir/source.txt".to_string(),
        source: Source::Path(source_path.clone()),
    }];

    let cancel = CancelToken::new();
    let prepared = prepare(&files, &cancel, &mut |_| {}).expect("prepare");
    let manifest = manifest_from(&prepared);

    fs::write(&source_path, b"CHANGED!").expect("change source");
    let path = temp.path().join("archive.whz");
    let error = write(&path, PASSWORD, &manifest, &files, &cancel, &mut |_| {})
        .expect_err("a changed source must fail the write");
    assert_eq!(error.code, BackupErrorCode::Io);
    assert_eq!(error.detail.as_deref(), Some("dir/source.txt"));
    assert!(!path.exists(), "the archive must not appear");
    assert!(
        !temp.path().join("archive.whz.part").exists(),
        "the .part file must be removed"
    );
}

#[test]
fn reading_an_unknown_file_is_not_found() {
    let temp = tempfile::tempdir().expect("tempdir");
    let files = vec![source_file("one.bin", vec![1, 2, 3])];
    let (path, _) = write_archive(temp.path(), &files);
    let mut archive = open(&path).expect("open");
    let error = match archive.read_file("dir/missing.bin", &mut Vec::new()) {
        Ok(_) => panic!("an unknown path must not read"),
        Err(error) => error,
    };
    assert_eq!(error.code, BackupErrorCode::NotFound);
}

#[test]
fn a_cancelled_prepare_stops_before_writing() {
    let files = vec![source_file("one.bin", vec![1, 2, 3])];
    let cancel = CancelToken::new();
    cancel.cancel();
    let error = prepare(&files, &cancel, &mut |_| {}).expect_err("cancelled prepare");
    assert_eq!(error.code, BackupErrorCode::Cancelled);
}
