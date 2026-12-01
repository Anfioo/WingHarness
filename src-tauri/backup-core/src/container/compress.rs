//! Per-file DEFLATE, with the skip list from plan §5.1.

use std::io::{Read, Write};

use flate2::write::DeflateEncoder;
use flate2::Compression as FlateLevel;

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::models::Compression;

/// Files this large are stored as-is; recompressing them costs time and memory
/// without a useful ratio.
const MAX_COMPRESS_BYTES: u64 = 256 * 1024 * 1024;

/// Extensions already compressed by their own format.
const SKIP_EXTENSIONS: &[&str] = &[
    "7z", "zip", "gz", "jpg", "jpeg", "png", "webp", "pdf", "mp4", "mkv", "exe", "dll", "woff2",
];

/// Whether `path` should be DEFLATE-compressed at its current `size`.
pub fn should_compress(path: &str, size: u64) -> bool {
    if size > MAX_COMPRESS_BYTES {
        return false;
    }
    let name = path.rsplit('/').next().unwrap_or(path);
    let Some((_, extension)) = name.rsplit_once('.') else {
        return true;
    };
    if extension.is_empty() {
        return true;
    }
    let extension = extension.to_ascii_lowercase();
    !SKIP_EXTENSIONS.contains(&extension.as_str())
}

/// Compress `bytes`, falling back to `none` when DEFLATE does not make it
/// smaller. The returned bytes are always the bytes that go into the container.
///
/// The writer streams instead of calling this whole-buffer helper, but the
/// container keeps it as the single definition of the fallback rule.
#[allow(dead_code)]
pub fn compress(bytes: &[u8]) -> (Compression, Vec<u8>) {
    if bytes.is_empty() {
        return (Compression::None, bytes.to_vec());
    }
    let mut encoder = DeflateEncoder::new(Vec::new(), FlateLevel::default());
    if encoder.write_all(bytes).is_err() {
        return (Compression::None, bytes.to_vec());
    }
    match encoder.finish() {
        Ok(compressed) if compressed.len() < bytes.len() => (Compression::Deflate, compressed),
        _ => (Compression::None, bytes.to_vec()),
    }
}

/// Reverse [`compress`]. A malformed DEFLATE stream is `corrupt`.
#[allow(dead_code)]
pub fn decompress(compression: Compression, bytes: &[u8]) -> BackupResult<Vec<u8>> {
    if compression == Compression::None {
        return Ok(bytes.to_vec());
    }
    let mut decoder = flate2::read::DeflateDecoder::new(bytes);
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).map_err(|_| {
        BackupError::new(
            BackupErrorCode::Corrupt,
            "The backup archive contains an invalid compressed stream.",
        )
    })?;
    Ok(out)
}
