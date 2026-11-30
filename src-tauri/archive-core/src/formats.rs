//! The archive formats the compression dialog offers.
//!
//! A0 stub; B3 implements `parse`.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveFormat {
    SevenZ,
    Zip,
    Tar,
    Gzip,
    Bzip2,
    Xz,
}

/// Map a request's format string onto the enum.
pub fn parse(_format: &str) -> Option<ArchiveFormat> {
    None
}
