//! The archive formats the compression dialog offers.
//!
//! `parse` is case-insensitive and accepts the long `gzip` / `bzip2` aliases,
//! while `id` and `suffix` always report the short canonical form so that the
//! derived output name and the settings stay stable.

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
pub fn parse(format: &str) -> Option<ArchiveFormat> {
    match format.trim().to_ascii_lowercase().as_str() {
        "7z" => Some(ArchiveFormat::SevenZ),
        "zip" => Some(ArchiveFormat::Zip),
        "tar" => Some(ArchiveFormat::Tar),
        "gz" | "gzip" => Some(ArchiveFormat::Gzip),
        "bz2" | "bzip2" => Some(ArchiveFormat::Bzip2),
        "xz" => Some(ArchiveFormat::Xz),
        _ => None,
    }
}

impl ArchiveFormat {
    /// The canonical id, always the short form.
    pub fn id(self) -> &'static str {
        match self {
            ArchiveFormat::SevenZ => "7z",
            ArchiveFormat::Zip => "zip",
            ArchiveFormat::Tar => "tar",
            ArchiveFormat::Gzip => "gz",
            ArchiveFormat::Bzip2 => "bz2",
            ArchiveFormat::Xz => "xz",
        }
    }

    /// The output suffixes this format claims, compared case-insensitively.
    /// One entry per format today; the slice leaves room for a second alias
    /// (`.tgz`) without changing the signature.
    pub fn suffix(self) -> &'static [&'static str] {
        match self {
            ArchiveFormat::SevenZ => &[".7z"],
            ArchiveFormat::Zip => &[".zip"],
            ArchiveFormat::Tar => &[".tar"],
            ArchiveFormat::Gzip => &[".gz"],
            ArchiveFormat::Bzip2 => &[".bz2"],
            ArchiveFormat::Xz => &[".xz"],
        }
    }

    /// GZIP, BZIP2 and XZ are single streams: exactly one input file, no
    /// directories and no multiple inputs.
    pub fn is_stream(self) -> bool {
        matches!(
            self,
            ArchiveFormat::Gzip | ArchiveFormat::Bzip2 | ArchiveFormat::Xz
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_short_ids_case_insensitively() {
        for (input, expected) in [
            ("7z", ArchiveFormat::SevenZ),
            ("7Z", ArchiveFormat::SevenZ),
            ("zip", ArchiveFormat::Zip),
            ("Zip", ArchiveFormat::Zip),
            ("tar", ArchiveFormat::Tar),
            ("TAR", ArchiveFormat::Tar),
            ("gz", ArchiveFormat::Gzip),
            ("xz", ArchiveFormat::Xz),
            ("bz2", ArchiveFormat::Bzip2),
        ] {
            assert_eq!(parse(input), Some(expected), "input {input:?}");
        }
    }

    #[test]
    fn parses_the_long_aliases() {
        assert_eq!(parse("gzip"), Some(ArchiveFormat::Gzip));
        assert_eq!(parse("GZip"), Some(ArchiveFormat::Gzip));
        assert_eq!(parse("bzip2"), Some(ArchiveFormat::Bzip2));
        assert_eq!(parse("BZip2"), Some(ArchiveFormat::Bzip2));
    }

    #[test]
    fn trims_surrounding_whitespace() {
        assert_eq!(parse(" 7z "), Some(ArchiveFormat::SevenZ));
    }

    #[test]
    fn rejects_unknown_and_compound_formats() {
        assert_eq!(parse(""), None);
        assert_eq!(parse("rar"), None);
        assert_eq!(parse("tar.gz"), None);
        assert_eq!(parse("tgz"), None);
    }

    #[test]
    fn ids_suffixes_and_stream_flags_are_canonical() {
        assert_eq!(ArchiveFormat::SevenZ.id(), "7z");
        assert_eq!(ArchiveFormat::SevenZ.suffix(), &[".7z"]);
        assert_eq!(ArchiveFormat::Zip.id(), "zip");
        assert_eq!(ArchiveFormat::Zip.suffix(), &[".zip"]);
        assert_eq!(ArchiveFormat::Tar.id(), "tar");
        assert_eq!(ArchiveFormat::Tar.suffix(), &[".tar"]);
        assert_eq!(ArchiveFormat::Gzip.id(), "gz");
        assert_eq!(ArchiveFormat::Gzip.suffix(), &[".gz"]);
        assert_eq!(ArchiveFormat::Bzip2.id(), "bz2");
        assert_eq!(ArchiveFormat::Bzip2.suffix(), &[".bz2"]);
        assert_eq!(ArchiveFormat::Xz.id(), "xz");
        assert_eq!(ArchiveFormat::Xz.suffix(), &[".xz"]);

        assert!(!ArchiveFormat::SevenZ.is_stream());
        assert!(!ArchiveFormat::Zip.is_stream());
        assert!(!ArchiveFormat::Tar.is_stream());
        assert!(ArchiveFormat::Gzip.is_stream());
        assert!(ArchiveFormat::Bzip2.is_stream());
        assert!(ArchiveFormat::Xz.is_stream());
    }
}
