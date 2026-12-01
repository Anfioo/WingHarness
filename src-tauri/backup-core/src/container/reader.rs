//! Reading a `.whz` archive: the plaintext header, password verification, the
//! encrypted manifest and random access to one payload file at a time.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use flate2::{Decompress, FlushDecompress, Status};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::error::{BackupError, BackupErrorCode, BackupResult};
use crate::manifest::validate_for_write;
use crate::models::{BackupManifest, Compression, HeaderInfo, ManifestFile};

use super::crypto::{derive_key, open};
use super::decode_nonce_prefix;
use super::header::{
    build_chunk_aad, chunk_nonce, Header, CHUNK_SIZE, KEY_LEN, NONCE_PREFIX_LEN, VERIFIER_PLAINTEXT,
};

/// The header is read through a buffer this large; a valid one is far smaller.
const HEADER_READ_LEN: u64 = 8 * 1024;

/// An opened archive. `open` derives the key, checks the verifier and decrypts
/// the manifest; `read_file` then streams one file out by package path.
pub struct Archive {
    path: PathBuf,
    key: Zeroizing<[u8; KEY_LEN]>,
    manifest: BackupManifest,
    header_prefix: Vec<u8>,
    files: HashMap<String, FileEntry>,
}

struct FileEntry {
    item_id: String,
    file: ManifestFile,
    offset: u64,
    nonce_prefix: [u8; NONCE_PREFIX_LEN],
}

/// Read the plaintext header only — no password needed.
pub fn verify_header(path: &Path) -> BackupResult<HeaderInfo> {
    let mut file = File::open(path).map_err(map_open_error)?;
    let archive_size = file
        .metadata()
        .map_err(|error| BackupError::io(format!("Could not inspect the backup archive: {error}")))?
        .len();
    let (header, _) = read_header(&mut file)?;
    Ok(HeaderInfo {
        format_version: header.format_version,
        kdf_id: header.kdf_id,
        m_cost_kib: header.m_cost_kib,
        t_cost: header.t_cost,
        p_cost: header.p_cost,
        archive_size,
    })
}

impl Archive {
    pub fn open(path: &Path, password: &str) -> BackupResult<Archive> {
        let mut file = File::open(path).map_err(map_open_error)?;
        let archive_size = file
            .metadata()
            .map_err(|error| {
                BackupError::io(format!("Could not inspect the backup archive: {error}"))
            })?
            .len();

        let (header, header_len) = read_header(&mut file)?;
        let required = (header_len as u64)
            .checked_add(header.manifest_ct_len)
            .ok_or_else(|| corrupt("The backup archive is truncated."))?;
        if required > archive_size {
            return Err(corrupt("The backup archive is truncated."));
        }

        let key = derive_key(password.as_bytes(), &header.salt, header.params())?;
        let verifier = open(
            &key,
            &header.verifier_nonce,
            &header.verifier_aad(),
            &header.verifier_ct,
        );
        match verifier {
            Ok(plaintext) if plaintext == VERIFIER_PLAINTEXT => {}
            _ => {
                return Err(BackupError::new(
                    BackupErrorCode::WrongPassword,
                    "The backup password is incorrect.",
                ))
            }
        }

        file.seek(SeekFrom::Start(header_len as u64))
            .map_err(|_| corrupt("The backup archive is truncated."))?;
        let mut manifest_ct = vec![0u8; header.manifest_ct_len as usize];
        file.read_exact(&mut manifest_ct)
            .map_err(|_| corrupt("The backup archive is truncated."))?;

        let manifest_json = open(
            &key,
            &header.manifest_nonce,
            &header.manifest_aad(),
            &manifest_ct,
        )?;
        let manifest: BackupManifest = serde_json::from_slice(&manifest_json)
            .map_err(|_| corrupt("The backup archive manifest is invalid."))?;
        validate_for_write(&manifest)?;

        let payload_offset = header_len as u64 + header.manifest_ct_len;
        let (files, payload_end) = index_files(&manifest, payload_offset)?;
        if payload_end > archive_size {
            return Err(corrupt("The backup archive is truncated."));
        }

        Ok(Archive {
            path: path.to_path_buf(),
            key,
            manifest,
            header_prefix: header.header_prefix(),
            files,
        })
    }

    pub fn manifest(&self) -> &BackupManifest {
        &self.manifest
    }

    pub fn read_file(&mut self, package_path: &str, sink: &mut dyn Write) -> BackupResult<u64> {
        let entry = self.files.get(package_path).ok_or_else(|| {
            BackupError::new(
                BackupErrorCode::NotFound,
                "The backup archive does not contain the requested file.",
            )
        })?;
        let item_id = entry.item_id.clone();
        let file = entry.file.clone();
        let offset = entry.offset;
        let nonce_prefix = entry.nonce_prefix;
        let key: &[u8; KEY_LEN] = &self.key;
        let header_prefix = &self.header_prefix;

        let mut handle = File::open(&self.path).map_err(map_open_error)?;
        handle
            .seek(SeekFrom::Start(offset))
            .map_err(|_| corrupt("The backup archive is truncated."))?;

        let mut hasher = Sha256::new();
        let mut written = 0u64;

        match file.compression {
            Compression::None => {
                let mut remaining = file.compressed_size;
                for index in 0..file.chunks {
                    let len = remaining.min(CHUNK_SIZE);
                    let plain = read_chunk(
                        &mut handle,
                        key,
                        header_prefix,
                        &item_id,
                        &file.path,
                        &nonce_prefix,
                        index,
                        len,
                    )?;
                    hasher.update(&plain);
                    sink.write_all(&plain)?;
                    written += plain.len() as u64;
                    remaining -= len;
                }
                if remaining != 0 {
                    return Err(corrupt("The backup archive is truncated."));
                }
            }
            Compression::Deflate => {
                written = read_deflate(
                    &mut handle,
                    key,
                    header_prefix,
                    &item_id,
                    &file,
                    &nonce_prefix,
                    &mut hasher,
                    sink,
                )?;
            }
        }

        if written != file.size {
            return Err(corrupt("The backup archive file has an unexpected size."));
        }
        let digest = hex_lower(&hasher.finalize());
        if !digest.eq_ignore_ascii_case(&file.sha256) {
            return Err(corrupt(
                "The backup archive file failed its integrity check.",
            ));
        }
        Ok(written)
    }
}

#[allow(clippy::too_many_arguments)]
fn read_deflate(
    handle: &mut File,
    key: &[u8; KEY_LEN],
    header_prefix: &[u8],
    item_id: &str,
    file: &ManifestFile,
    nonce_prefix: &[u8; NONCE_PREFIX_LEN],
    hasher: &mut Sha256,
    sink: &mut dyn Write,
) -> BackupResult<u64> {
    let mut decompressor = Decompress::new(false);
    let mut out = vec![0u8; 64 * 1024];
    let mut consumed = 0u64;
    let mut written = 0u64;
    let mut ended = false;

    for index in 0..file.chunks {
        if ended && index > 0 {
            return Err(corrupt("The backup archive has trailing compressed data."));
        }
        let len = (file.compressed_size - consumed).min(CHUNK_SIZE);
        let plain = read_chunk(
            handle,
            key,
            header_prefix,
            item_id,
            &file.path,
            nonce_prefix,
            index,
            len,
        )?;
        consumed += len;

        let mut input = plain.as_slice();
        while !input.is_empty() {
            let before_in = decompressor.total_in();
            let before_out = decompressor.total_out();
            let status = decompressor
                .decompress(input, &mut out, FlushDecompress::None)
                .map_err(|_| {
                    corrupt("The backup archive contains an invalid compressed stream.")
                })?;
            let used = (decompressor.total_in() - before_in) as usize;
            let produced = (decompressor.total_out() - before_out) as usize;
            if produced > 0 {
                hasher.update(&out[..produced]);
                sink.write_all(&out[..produced])?;
                written += produced as u64;
            }
            input = &input[used..];
            if status == Status::StreamEnd {
                ended = true;
                if !input.is_empty() {
                    return Err(corrupt("The backup archive has trailing compressed data."));
                }
            }
            if used == 0 && produced == 0 {
                return Err(corrupt(
                    "The backup archive contains an invalid compressed stream.",
                ));
            }
        }
    }

    if !ended || decompressor.total_in() != file.compressed_size {
        return Err(corrupt(
            "The backup archive contains an incomplete compressed stream.",
        ));
    }
    Ok(written)
}

/// Read and decrypt one payload chunk of `plain_len` bytes.
#[allow(clippy::too_many_arguments)]
fn read_chunk(
    handle: &mut File,
    key: &[u8; KEY_LEN],
    header_prefix: &[u8],
    item_id: &str,
    package_path: &str,
    nonce_prefix: &[u8; NONCE_PREFIX_LEN],
    index: u64,
    plain_len: u64,
) -> BackupResult<Vec<u8>> {
    let mut ciphertext = vec![0u8; plain_len as usize + 16];
    handle
        .read_exact(&mut ciphertext)
        .map_err(|_| corrupt("The backup archive is truncated."))?;
    let nonce = chunk_nonce(nonce_prefix, index);
    let aad = build_chunk_aad(header_prefix, item_id, package_path, index);
    open(key, &nonce, &aad, &ciphertext)
}

/// Build the payload index and return it with the payload's end offset.
fn index_files(
    manifest: &BackupManifest,
    payload_offset: u64,
) -> BackupResult<(HashMap<String, FileEntry>, u64)> {
    let mut files = HashMap::new();
    let mut offset = payload_offset;
    for item in &manifest.items {
        for file in &item.files {
            if files.contains_key(&file.path) {
                return Err(corrupt(
                    "The backup archive manifest lists the same file twice.",
                ));
            }
            let nonce_prefix = decode_nonce_prefix(&file.nonce_prefix)
                .map_err(|_| corrupt("The backup archive manifest is invalid."))?;
            files.insert(
                file.path.clone(),
                FileEntry {
                    item_id: item.id.clone(),
                    file: file.clone(),
                    offset,
                    nonce_prefix,
                },
            );
            // Each chunk stores its plaintext plus a 16-byte Poly1305 tag, so
            // the on-disk stride is larger than `compressedSize`.
            let ciphertext_len = file
                .compressed_size
                .checked_add(16 * file.chunks)
                .ok_or_else(|| corrupt("The backup archive is truncated."))?;
            offset = offset
                .checked_add(ciphertext_len)
                .ok_or_else(|| corrupt("The backup archive is truncated."))?;
        }
    }
    Ok((files, offset))
}

fn read_header(file: &mut File) -> BackupResult<(Header, usize)> {
    let mut head = Vec::new();
    Read::by_ref(file)
        .take(HEADER_READ_LEN)
        .read_to_end(&mut head)
        .map_err(|error| BackupError::io(format!("Could not read the backup archive: {error}")))?;
    Header::parse(&head)
}

fn map_open_error(error: io::Error) -> BackupError {
    if error.kind() == io::ErrorKind::NotFound {
        BackupError::new(
            BackupErrorCode::NotFound,
            "The backup archive was not found.",
        )
    } else {
        BackupError::io(format!("Could not open the backup archive: {error}"))
    }
}

fn corrupt(message: &str) -> BackupError {
    BackupError::new(BackupErrorCode::Corrupt, message)
}

fn hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}
