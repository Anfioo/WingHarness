//! The two-pass archive writer.
//!
//! [`prepare`] scans every source file once, hashing it and measuring the
//! compressed size so the manifest can be written before the payload.
//! [`write`] streams the sources a second time, verifies each hash against the
//! manifest, and writes `header | encrypted manifest | encrypted chunks` to a
//! sibling `.part` file that is renamed into place only on success.

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use flate2::write::DeflateEncoder;
use flate2::Compression as FlateLevel;
use sha2::{Digest, Sha256};

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::manifest::validate_for_write;
use crate::models::{
    BackupManifest, BackupPhase, BackupTaskKind, CancelToken, Compression, ManifestFile,
    PreparedFile, Progress, Source, SourceFile,
};

use super::compress::should_compress;
use super::crypto::{derive_key, random_bytes, random_nonce, seal};
use super::decode_nonce_prefix;
use super::header::{
    build_chunk_aad, chunk_count, chunk_nonce, Header, KdfParams, CHUNK_SIZE, FORMAT_VERSION,
    KDF_ID_ARGON2ID, KEY_LEN, MAX_MANIFEST_CT_LEN, NONCE_PREFIX_LEN, SALT_LEN, VERIFIER_PLAINTEXT,
};

/// Pre-scan every source file: hash, compression choice, compressed size,
/// chunk count and nonce prefix. Runs before `write` so the manifest can be
/// written ahead of the payload.
pub fn prepare(
    files: &[SourceFile],
    cancel: &CancelToken,
    progress: &mut dyn FnMut(Progress),
) -> BackupResult<Vec<PreparedFile>> {
    check_cancel(cancel)?;

    let total = files.len() as u64;
    let mut sizes = Vec::with_capacity(files.len());
    let mut bytes_total = 0u64;
    for file in files {
        let size = source_size(&file.source)?;
        sizes.push(size);
        bytes_total = bytes_total.saturating_add(size);
    }

    let mut bytes_done = 0u64;
    let mut prepared = Vec::with_capacity(files.len());
    for (index, file) in files.iter().enumerate() {
        check_cancel(cancel)?;

        let compress = should_compress(&file.package_path, sizes[index]);
        let (size, sha256, compressed_raw) = measure_source(&file.source, compress)
            .map_err(|error| error.with_detail(&file.package_path))?;
        let (compression, compressed_size) = if compress && compressed_raw < size {
            (Compression::Deflate, compressed_raw)
        } else {
            (Compression::None, size)
        };

        prepared.push(PreparedFile {
            item_id: file.item_id.clone(),
            package_path: file.package_path.clone(),
            size,
            sha256,
            compression,
            compressed_size,
            chunks: chunk_count(compressed_size),
            nonce_prefix: BASE64.encode(random_bytes(NONCE_PREFIX_LEN)),
        });

        bytes_done = bytes_done.saturating_add(size);
        progress(Progress {
            task: BackupTaskKind::Create,
            phase: BackupPhase::Prepare,
            item_id: Some(file.item_id.clone()),
            current: index as u64 + 1,
            total,
            bytes_done,
            bytes_total,
        });
    }

    Ok(prepared)
}

/// Write a complete archive to `path` (`.whz.part` then rename). The source
/// files are hashed a second time and any change fails the write.
pub fn write(
    path: &Path,
    password: &str,
    manifest: &BackupManifest,
    files: &[SourceFile],
    cancel: &CancelToken,
    progress: &mut dyn FnMut(Progress),
) -> BackupResult<()> {
    check_cancel(cancel)?;
    validate_for_write(manifest)?;

    let ordered = ordered_manifest_files(manifest);
    if ordered.len() != files.len() {
        return Err(BackupError::invalid_input(
            "The manifest does not describe every source file.",
        ));
    }
    for ((item_id, manifest_file), source_file) in ordered.iter().zip(files.iter()) {
        if *item_id != source_file.item_id || manifest_file.path != source_file.package_path {
            return Err(BackupError::invalid_input(
                "The manifest file order does not match the source files.",
            ));
        }
    }

    let total_files = files.len() as u64;
    let mut bytes_total = 0u64;
    for file in files {
        bytes_total = bytes_total.saturating_add(source_size(&file.source)?);
    }

    let salt = random_bytes(SALT_LEN);
    let params = KdfParams::DEFAULT;
    let key = derive_key(password.as_bytes(), &salt, params)?;
    let verifier_nonce = random_nonce();
    let manifest_nonce = random_nonce();
    let mut header = Header {
        format_version: FORMAT_VERSION,
        kdf_id: KDF_ID_ARGON2ID,
        m_cost_kib: params.m_cost_kib,
        t_cost: params.t_cost,
        p_cost: params.p_cost,
        salt,
        verifier_nonce,
        verifier_ct: Vec::new(),
        manifest_nonce,
        manifest_ct_len: 0,
    };
    header.verifier_ct = seal(
        &key,
        &verifier_nonce,
        &header.verifier_aad(),
        VERIFIER_PLAINTEXT,
    )?;

    let manifest_json = serde_json::to_vec(manifest)?;
    if manifest_json.len() as u64 + 16 > MAX_MANIFEST_CT_LEN {
        return Err(BackupError::new(
            BackupErrorCode::TooLarge,
            "The backup manifest is too large.",
        ));
    }
    let manifest_ct = seal(
        &key,
        &manifest_nonce,
        &header.manifest_aad(),
        &manifest_json,
    )?;
    header.manifest_ct_len = manifest_ct.len() as u64;

    let header_bytes = header.serialize();
    let header_prefix = header.header_prefix();

    let part_path = part_path(path);
    let mut guard = PartGuard::new(part_path.clone());
    let mut out = File::create(&part_path).map_err(|error| {
        BackupError::io(format!("Could not create the backup archive: {error}"))
            .with_detail(part_path.display().to_string())
    })?;
    out.write_all(&header_bytes)?;
    out.write_all(&manifest_ct)?;

    let mut bytes_done = 0u64;
    for (index, ((item_id, manifest_file), source_file)) in
        ordered.iter().zip(files.iter()).enumerate()
    {
        check_cancel(cancel)?;
        let nonce_prefix = decode_nonce_prefix(&manifest_file.nonce_prefix)?;
        let (sha256, size) = write_file(
            &mut out,
            &key,
            &header_prefix,
            item_id,
            manifest_file,
            &nonce_prefix,
            &source_file.source,
            cancel,
        )
        .map_err(|error| error.with_detail(&manifest_file.path))?;
        if size != manifest_file.size || !sha256.eq_ignore_ascii_case(&manifest_file.sha256) {
            return Err(source_changed().with_detail(&manifest_file.path));
        }

        bytes_done = bytes_done.saturating_add(size);
        progress(Progress {
            task: BackupTaskKind::Create,
            phase: BackupPhase::Write,
            item_id: Some((*item_id).to_string()),
            current: index as u64 + 1,
            total: total_files,
            bytes_done,
            bytes_total,
        });
    }

    check_cancel(cancel)?;
    out.sync_all()?;
    drop(out);
    fs::rename(&part_path, path).map_err(|error| {
        BackupError::io(format!("Could not finalize the backup archive: {error}"))
            .with_detail(path.display().to_string())
    })?;
    guard.disarm();
    Ok(())
}

/// Stream one source file into the payload, returning its digest and length.
fn write_file(
    out: &mut File,
    key: &[u8; KEY_LEN],
    header_prefix: &[u8],
    item_id: &str,
    file: &ManifestFile,
    nonce_prefix: &[u8; NONCE_PREFIX_LEN],
    source: &Source,
    cancel: &CancelToken,
) -> BackupResult<(String, u64)> {
    let result = write_file_inner(
        out,
        key,
        header_prefix,
        item_id,
        file,
        nonce_prefix,
        source,
        cancel,
    );
    if cancel.is_cancelled() {
        return Err(super::cancelled_error());
    }
    result
}

fn write_file_inner(
    out: &mut File,
    key: &[u8; KEY_LEN],
    header_prefix: &[u8],
    item_id: &str,
    file: &ManifestFile,
    nonce_prefix: &[u8; NONCE_PREFIX_LEN],
    source: &Source,
    cancel: &CancelToken,
) -> BackupResult<(String, u64)> {
    let reader = open_reader(source)?;
    let mut hashing = HashingReader::new(reader);

    match file.compression {
        Compression::None => {
            let mut remaining = file.compressed_size;
            let mut buffer = vec![0u8; CHUNK_SIZE as usize];
            for index in 0..file.chunks {
                check_cancel(cancel)?;
                let len = remaining.min(CHUNK_SIZE) as usize;
                hashing
                    .read_exact(&mut buffer[..len])
                    .map_err(|_| source_changed())?;
                let nonce = chunk_nonce(nonce_prefix, index);
                let aad = build_chunk_aad(header_prefix, item_id, &file.path, index);
                let ciphertext = seal(key, &nonce, &aad, &buffer[..len])?;
                out.write_all(&ciphertext)?;
                remaining -= len as u64;
            }
            let mut extra = [0u8; 1];
            if hashing.read(&mut extra)? != 0 {
                return Err(source_changed());
            }
            Ok(hashing.finish())
        }
        Compression::Deflate => {
            let mut sink = ChunkSink::new(
                out,
                key,
                header_prefix,
                item_id,
                &file.path,
                *nonce_prefix,
                cancel,
            );
            deflate(&mut hashing, &mut sink)?;
            let compressed = sink.finish()?;
            let (sha256, size) = hashing.finish();
            if compressed != file.compressed_size || sink.chunk_index != file.chunks {
                return Err(source_changed());
            }
            Ok((sha256, size))
        }
    }
}

/// A bounded writer that encrypts the compressed stream in 1 MiB chunks.
struct ChunkSink<'a> {
    out: &'a mut File,
    key: &'a [u8; KEY_LEN],
    header_prefix: &'a [u8],
    item_id: &'a str,
    package_path: &'a str,
    nonce_prefix: [u8; NONCE_PREFIX_LEN],
    buffer: Vec<u8>,
    written: u64,
    chunk_index: u64,
    cancel: &'a CancelToken,
}

impl<'a> ChunkSink<'a> {
    fn new(
        out: &'a mut File,
        key: &'a [u8; KEY_LEN],
        header_prefix: &'a [u8],
        item_id: &'a str,
        package_path: &'a str,
        nonce_prefix: [u8; NONCE_PREFIX_LEN],
        cancel: &'a CancelToken,
    ) -> Self {
        Self {
            out,
            key,
            header_prefix,
            item_id,
            package_path,
            nonce_prefix,
            buffer: Vec::with_capacity(CHUNK_SIZE as usize),
            written: 0,
            chunk_index: 0,
            cancel,
        }
    }

    fn flush_chunk(&mut self) -> BackupResult<()> {
        if self.buffer.is_empty() {
            return Ok(());
        }
        if self.cancel.is_cancelled() {
            return Err(super::cancelled_error());
        }
        let index = self.chunk_index;
        let nonce = chunk_nonce(&self.nonce_prefix, index);
        let aad = build_chunk_aad(self.header_prefix, self.item_id, self.package_path, index);
        let ciphertext = seal(self.key, &nonce, &aad, &self.buffer)?;
        self.out.write_all(&ciphertext)?;
        self.written += self.buffer.len() as u64;
        self.chunk_index += 1;
        self.buffer.clear();
        Ok(())
    }

    /// Flush the final partial chunk and return the compressed byte count.
    fn finish(&mut self) -> BackupResult<u64> {
        self.flush_chunk()?;
        Ok(self.written)
    }
}

impl Write for ChunkSink<'_> {
    fn write(&mut self, mut data: &[u8]) -> io::Result<usize> {
        let total = data.len();
        while !data.is_empty() {
            if self.cancel.is_cancelled() {
                return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
            }
            let room = CHUNK_SIZE as usize - self.buffer.len();
            let take = room.min(data.len());
            self.buffer.extend_from_slice(&data[..take]);
            data = &data[take..];
            if self.buffer.len() == CHUNK_SIZE as usize {
                self.flush_chunk()
                    .map_err(|error| io::Error::new(io::ErrorKind::Other, error.to_string()))?;
            }
        }
        Ok(total)
    }

    fn flush(&mut self) -> io::Result<()> {
        // A mid-stream flush must not end the current chunk early: the reader
        // derives each chunk's length from `compressedSize` and `chunks`.
        Ok(())
    }
}

/// The manifest's files in payload order, paired with their item id.
fn ordered_manifest_files(manifest: &BackupManifest) -> Vec<(&str, &ManifestFile)> {
    let mut files = Vec::new();
    for item in &manifest.items {
        for file in &item.files {
            files.push((item.id.as_str(), file));
        }
    }
    files
}

/// One source's length without reading it.
fn source_size(source: &Source) -> BackupResult<u64> {
    match source {
        Source::Path(path) => fs::metadata(path)
            .map(|metadata| metadata.len())
            .map_err(|error| {
                BackupError::io(format!("Could not read a backup source file: {error}"))
                    .with_detail(path.display().to_string())
            }),
        Source::Bytes(bytes) => Ok(bytes.len() as u64),
    }
}

fn open_reader(source: &Source) -> BackupResult<Box<dyn Read + '_>> {
    match source {
        Source::Path(path) => File::open(path)
            .map(|file| Box::new(file) as Box<dyn Read>)
            .map_err(|error| {
                BackupError::io(format!("Could not open a backup source file: {error}"))
            }),
        Source::Bytes(bytes) => Ok(Box::new(io::Cursor::new(bytes.as_slice()))),
    }
}

/// Both passes must feed DEFLATE identical blocks. In particular, zlib-rs can
/// produce a different length for the same bytes with different write sizes.
fn deflate(reader: &mut impl Read, sink: impl Write) -> io::Result<()> {
    let mut encoder = DeflateEncoder::new(sink, FlateLevel::default());
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        encoder.write_all(&buffer[..read])?;
    }
    encoder.finish()?;
    Ok(())
}

/// Hash and, when asked, measure the compressed size of a source without
/// keeping either the source or its compressed form in memory.
fn measure_source(source: &Source, compress: bool) -> BackupResult<(u64, String, u64)> {
    let reader = open_reader(source)?;
    let mut hashing = HashingReader::new(reader);

    let compressed = if compress {
        let mut sink = CountingSink::default();
        deflate(&mut hashing, &mut sink)?;
        sink.count
    } else {
        io::copy(&mut hashing, &mut io::sink())?;
        0
    };

    let (sha256, size) = hashing.finish();
    Ok((size, sha256, compressed))
}

/// A reader that hashes everything it hands out.
struct HashingReader<R> {
    inner: R,
    hasher: Sha256,
    count: u64,
}

impl<R: Read> HashingReader<R> {
    fn new(inner: R) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            count: 0,
        }
    }

    fn finish(self) -> (String, u64) {
        let digest = self.hasher.finalize();
        (hex_lower(&digest), self.count)
    }
}

impl<R: Read> Read for HashingReader<R> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let read = self.inner.read(buffer)?;
        if read > 0 {
            self.hasher.update(&buffer[..read]);
            self.count += read as u64;
        }
        Ok(read)
    }
}

/// A writer that only counts the bytes handed to it.
#[derive(Default)]
struct CountingSink {
    count: u64,
}

impl Write for CountingSink {
    fn write(&mut self, buffer: &[u8]) -> io::Result<usize> {
        self.count += buffer.len() as u64;
        Ok(buffer.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Deletes the `.part` file unless the write completed.
struct PartGuard {
    path: Option<PathBuf>,
}

impl PartGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }

    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for PartGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = fs::remove_file(path);
        }
    }
}

fn part_path(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(".part");
    PathBuf::from(name)
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn check_cancel(cancel: &CancelToken) -> BackupResult<()> {
    if cancel.is_cancelled() {
        Err(super::cancelled_error())
    } else {
        Ok(())
    }
}

fn source_changed() -> BackupError {
    BackupError::io("A source file changed between the pre-scan and the write.")
}
