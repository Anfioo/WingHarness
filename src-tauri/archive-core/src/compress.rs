//! The six compression formats, their arguments and the output validation.
//!
//! `validate` refuses the request shapes 7-Zip cannot honor (a stream format
//! with more than one input, a password on a format without encryption, a
//! compound TAR suffix). `resolve_output` derives or accepts the output path
//! and appends the `(n)` collision suffix from `targets`. `build_args` is a
//! pure function that assembles the child's argument list, so the tests can
//! check every format without starting a real 7-Zip.

use std::path::{Component, Path, PathBuf};

use crate::error::{ArchiveError, ArchiveResult};
use crate::formats::{self, ArchiveFormat};
use crate::models::ArchiveCompressRequest;
use crate::targets;

/// The level and thread bounds the dialog offers. A stale or hand-edited value
/// is clamped instead of rejected so compression still runs.
const MIN_LEVEL: u8 = 1;
const MAX_LEVEL: u8 = 9;
const DEFAULT_LEVEL: u8 = 5;
const MIN_THREADS: u16 = 1;
const MAX_THREADS: u16 = 256;

/// Suffixes that would turn one pass into a two-step TAR+stream pipeline. The
/// dialog only builds one archive per task, so such an output is refused.
const COMPOUND_SUFFIXES: &[&str] = &[".tar.gz", ".tgz", ".tar.bz2", ".tbz2", ".tar.xz", ".txz"];

/// Refuse formats, passwords and outputs that cannot work together.
pub fn validate(request: &ArchiveCompressRequest, inputs: &[PathBuf]) -> ArchiveResult<()> {
    if inputs.is_empty() {
        return Err(ArchiveError::invalid_input(
            "inputs",
            "At least one input path is required.",
        ));
    }
    for input in inputs {
        if !input.is_absolute() {
            return Err(ArchiveError::invalid_input(
                "inputs",
                format!("The input path must be absolute: {}", input.display()),
            ));
        }
        if !input.exists() {
            return Err(ArchiveError::not_found(format!(
                "The input path does not exist: {}",
                input.display()
            )));
        }
    }

    let format = parse_request_format(request)?;

    if format.is_stream() && inputs.len() > 1 {
        return Err(ArchiveError::invalid_input(
            "inputs",
            format!(
                "{} compression accepts exactly one input. Create a TAR archive first, then compress that file.",
                format_name(format)
            ),
        ));
    }

    ensure_password_supported(request, format)?;

    if let Some(output) = explicit_output(request) {
        validate_output(output, format)?;
    }

    Ok(())
}

/// The output path: the request's own, or a sibling named after the input.
///
/// A relative explicit output is resolved against [`workdir`]; an existing
/// path gets the `(n)` collision suffix from [`targets`].
pub fn resolve_output(
    request: &ArchiveCompressRequest,
    inputs: &[PathBuf],
) -> ArchiveResult<PathBuf> {
    let format = parse_request_format(request)?;

    let candidate = match explicit_output(request) {
        Some(output) => {
            let path = PathBuf::from(output);
            if path.is_absolute() {
                path
            } else {
                workdir(inputs).join(path)
            }
        }
        None => {
            let first = inputs.first().ok_or_else(|| {
                ArchiveError::invalid_input("inputs", "At least one input path is required.")
            })?;
            let directory = first.parent().map(Path::to_path_buf).unwrap_or_default();
            let name = if inputs.len() > 1 {
                format!("archive{}", format.suffix()[0])
            } else {
                default_output_name(first, format)
            };
            directory.join(name)
        }
    };

    Ok(targets::with_collision_suffix(&candidate))
}

/// The common ancestor of every input; the child runs with it as its cwd so the
/// archive stores relative paths.
///
/// The cwd is always strictly above each input: a single input yields its
/// parent directory, and a directory listed beside its own contents yields the
/// directory's parent. Inputs on different drives share no ancestor, so the
/// first input's parent is used and [`build_args`] leaves the foreign input
/// absolute.
pub fn workdir(inputs: &[PathBuf]) -> PathBuf {
    let Some(first) = inputs.first() else {
        return PathBuf::new();
    };

    let mut common = components_of(first);
    for input in &inputs[1..] {
        let components = components_of(input);
        let shared = common
            .iter()
            .zip(components.iter())
            .take_while(|(left, right)| left == right)
            .count();
        common.truncate(shared);
    }

    // Never let the cwd be an input itself: the input's relative path would be
    // empty, and "." would duplicate the whole folder inside the archive.
    let normalized_inputs: Vec<PathBuf> = inputs
        .iter()
        .map(|input| components_of(input).iter().collect())
        .collect();
    while !common.is_empty() {
        let candidate: PathBuf = common.iter().collect();
        if !normalized_inputs.iter().any(|input| input == &candidate) {
            break;
        }
        let shorter: Vec<Component<'_>> = common[..common.len() - 1].to_vec();
        let parent: PathBuf = shorter.iter().collect();
        // A drive root has no parent; keep it rather than dropping the prefix.
        if !parent.is_absolute() {
            break;
        }
        common = shorter;
    }

    let result: PathBuf = common.iter().collect();
    if result.as_os_str().is_empty() {
        return first.parent().map(Path::to_path_buf).unwrap_or_default();
    }
    result
}

/// The `7z` arguments for one compression run.
///
/// Order: `a`, output, inputs, then the switches. Inputs are relative to
/// [`workdir`] so no absolute drive path is stored inside the archive; an input
/// on another drive stays absolute because no relative form exists.
pub fn build_args(
    request: &ArchiveCompressRequest,
    output: &Path,
    inputs: &[PathBuf],
) -> ArchiveResult<Vec<String>> {
    let format = parse_request_format(request)?;
    ensure_password_supported(request, format)?;

    let cwd = workdir(inputs);
    let mut args: Vec<String> = Vec::with_capacity(9 + inputs.len());
    args.push("a".to_string());
    args.push(output.to_string_lossy().into_owned());
    for input in inputs {
        args.push(relative_input(input, &cwd));
    }

    args.push("-y".to_string());
    args.push("-bso1".to_string());
    args.push("-bse1".to_string());
    args.push("-bsp2".to_string());
    args.push(format!("-t{}", format_switch(format)));
    if format != ArchiveFormat::Tar {
        args.push(format!("-mx={}", level(request)));
    }
    args.push(format!("-mmt={}", threads(request)));

    match format {
        ArchiveFormat::SevenZ => args.push("-m0=lzma2".to_string()),
        ArchiveFormat::Zip => {
            args.push("-m0=deflate".to_string());
            // ZIP defaults to weak ZipCrypto; AES-256 whenever it is encrypted.
            if password(request).is_some() {
                args.push("-mem=AES256".to_string());
            }
        }
        _ => {}
    }

    if let Some(password) = password(request) {
        args.push(format!("-p{password}"));
    }

    Ok(args)
}

fn parse_request_format(request: &ArchiveCompressRequest) -> ArchiveResult<ArchiveFormat> {
    formats::parse(&request.format).ok_or_else(|| {
        ArchiveError::invalid_input(
            "format",
            format!("Unsupported archive format: {}", request.format),
        )
    })
}

/// The non-empty password, if the request has one. An empty string counts as
/// "no password"; a whitespace-only string is a password and is kept verbatim.
fn password(request: &ArchiveCompressRequest) -> Option<&str> {
    request
        .password
        .as_deref()
        .filter(|password| !password.is_empty())
}

fn accepts_password(format: ArchiveFormat) -> bool {
    matches!(format, ArchiveFormat::SevenZ | ArchiveFormat::Zip)
}

fn ensure_password_supported(
    request: &ArchiveCompressRequest,
    format: ArchiveFormat,
) -> ArchiveResult<()> {
    if password(request).is_some() && !accepts_password(format) {
        return Err(ArchiveError::invalid_input(
            "password",
            format!(
                "{} compression does not support a password. Only 7z and zip can be encrypted.",
                format_name(format)
            ),
        ));
    }
    Ok(())
}

/// The explicit output, trimmed, unless it is missing or blank.
fn explicit_output(request: &ArchiveCompressRequest) -> Option<&str> {
    request
        .output
        .as_deref()
        .map(str::trim)
        .filter(|output| !output.is_empty())
}

fn validate_output(output: &str, format: ArchiveFormat) -> ArchiveResult<()> {
    if COMPOUND_SUFFIXES
        .iter()
        .any(|suffix| ends_with_ignore_case(output, suffix))
    {
        return Err(ArchiveError::invalid_input(
            "output",
            "Compound TAR output (.tar.gz/.tgz, .tar.bz2/.tbz2, or .tar.xz/.txz) is not supported yet. Create a .tar archive first, then compress that one file.",
        ));
    }
    if !format
        .suffix()
        .iter()
        .any(|suffix| ends_with_ignore_case(output, suffix))
    {
        return Err(ArchiveError::invalid_input(
            "output",
            format!(
                "The output file name must end with {} for {} format.",
                format.suffix()[0],
                format_name(format)
            ),
        ));
    }
    Ok(())
}

fn default_output_name(first: &Path, format: ArchiveFormat) -> String {
    let stem = first
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "archive".to_string());
    format!("{stem}{}", format.suffix()[0])
}

/// The canonical `-t` value, which differs from the id for the streams.
fn format_switch(format: ArchiveFormat) -> &'static str {
    match format {
        ArchiveFormat::SevenZ => "7z",
        ArchiveFormat::Zip => "zip",
        ArchiveFormat::Tar => "tar",
        ArchiveFormat::Gzip => "gzip",
        ArchiveFormat::Bzip2 => "bzip2",
        ArchiveFormat::Xz => "xz",
    }
}

/// The uppercase name used in error messages.
fn format_name(format: ArchiveFormat) -> &'static str {
    match format {
        ArchiveFormat::SevenZ => "7z",
        ArchiveFormat::Zip => "ZIP",
        ArchiveFormat::Tar => "TAR",
        ArchiveFormat::Gzip => "GZIP",
        ArchiveFormat::Bzip2 => "BZIP2",
        ArchiveFormat::Xz => "XZ",
    }
}

fn level(request: &ArchiveCompressRequest) -> u8 {
    request
        .level
        .unwrap_or(DEFAULT_LEVEL)
        .clamp(MIN_LEVEL, MAX_LEVEL)
}

fn threads(request: &ArchiveCompressRequest) -> u16 {
    match request.threads {
        Some(value) => value.clamp(MIN_THREADS, MAX_THREADS),
        None => {
            let available = std::thread::available_parallelism()
                .map(|count| count.get())
                .unwrap_or(1);
            available.min(MAX_THREADS as usize) as u16
        }
    }
}

fn relative_input(input: &Path, cwd: &Path) -> String {
    let relative = input.strip_prefix(cwd).unwrap_or(input);
    if relative.as_os_str().is_empty() {
        ".".to_string()
    } else {
        relative.to_string_lossy().into_owned()
    }
}

/// The components of `path` with `.` dropped and `..` folded into a preceding
/// normal component, so two spellings of the same directory compare equal.
fn components_of(path: &Path) -> Vec<Component<'_>> {
    let mut components: Vec<Component<'_>> = Vec::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(components.last(), Some(Component::Normal(_))) {
                    components.pop();
                } else {
                    components.push(component);
                }
            }
            other => components.push(other),
        }
    }
    components
}

fn ends_with_ignore_case(name: &str, suffix: &str) -> bool {
    let Some(start) = name.len().checked_sub(suffix.len()) else {
        return false;
    };
    name.get(start..)
        .map(|tail| tail.eq_ignore_ascii_case(suffix))
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ArchiveErrorCode;
    use std::fs;
    use std::path::PathBuf;

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path =
                std::env::temp_dir().join(format!("wh-archive-compress-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn compress_request(format: &str) -> ArchiveCompressRequest {
        ArchiveCompressRequest {
            format: format.to_string(),
            output: None,
            password: None,
            level: None,
            // A fixed thread count keeps every argument test deterministic.
            threads: Some(1),
        }
    }

    fn args_for(request: &ArchiveCompressRequest, output: &str, inputs: &[&str]) -> Vec<String> {
        let inputs: Vec<PathBuf> = inputs.iter().map(PathBuf::from).collect();
        build_args(request, Path::new(output), &inputs).expect("build args")
    }

    fn has(args: &[String], value: &str) -> bool {
        args.iter().any(|arg| arg == value)
    }

    fn has_prefix(args: &[String], prefix: &str) -> bool {
        args.iter().any(|arg| arg.starts_with(prefix))
    }

    #[test]
    fn seven_z_args_use_lzma2_and_the_shared_switches() {
        let request = compress_request("7z");
        let args = args_for(&request, "C:/work/a.txt.7z", &["C:/work/a.txt"]);

        assert_eq!(args[0], "a");
        assert_eq!(args[1], "C:/work/a.txt.7z");
        assert_eq!(Path::new(&args[2]), Path::new("a.txt"));
        for switch in ["-y", "-bso1", "-bse1", "-bsp2", "-t7z"] {
            assert!(has(&args, switch), "missing {switch}: {args:?}");
        }
        assert!(has(&args, "-m0=lzma2"));
        assert!(has(&args, "-mx=5"));
        assert!(has(&args, "-mmt=1"));
        assert!(!has(&args, "-mem=AES256"));
        assert!(!has_prefix(&args, "-p"));
    }

    #[test]
    fn zip_args_use_deflate_and_aes_only_when_encrypted() {
        let plain = args_for(
            &compress_request("zip"),
            "C:/work/a.txt.zip",
            &["C:/work/a.txt"],
        );
        assert!(has(&plain, "-tzip"));
        assert!(has(&plain, "-m0=deflate"));
        assert!(!has(&plain, "-mem=AES256"));
        assert!(!has_prefix(&plain, "-p"));

        let mut request = compress_request("zip");
        request.password = Some("s3cret".to_string());
        let encrypted = args_for(&request, "C:/work/a.txt.zip", &["C:/work/a.txt"]);
        assert!(has(&encrypted, "-mem=AES256"));
        assert!(has(&encrypted, "-ps3cret"));
    }

    #[test]
    fn seven_z_takes_a_password_without_the_zip_aes_switch() {
        let mut request = compress_request("7z");
        request.password = Some("pw".to_string());
        let args = args_for(&request, "C:/work/a.txt.7z", &["C:/work/a.txt"]);
        assert!(has(&args, "-ppw"));
        assert!(!has(&args, "-mem=AES256"));
    }

    #[test]
    fn tar_only_packs_and_skips_the_level() {
        let args = args_for(
            &compress_request("tar"),
            "C:/work/a.txt.tar",
            &["C:/work/a.txt"],
        );
        assert!(has(&args, "-ttar"));
        assert!(!has_prefix(&args, "-mx="));
        assert!(!has_prefix(&args, "-m0="));
    }

    #[test]
    fn stream_formats_use_their_own_type_switches() {
        for (format, switch) in [("gz", "-tgzip"), ("bz2", "-tbzip2"), ("xz", "-txz")] {
            let args = args_for(
                &compress_request(format),
                "C:/work/a.txt.gz",
                &["C:/work/a.txt"],
            );
            assert!(has(&args, switch), "{format} is missing {switch}: {args:?}");
            assert!(!has_prefix(&args, "-m0="));
            // The level applies to the stream codec, not to packaging.
            assert!(has(&args, "-mx=5"));
        }
    }

    #[test]
    fn level_is_clamped_to_one_through_nine() {
        let mut request = compress_request("7z");

        request.level = Some(0);
        assert!(has(
            &args_for(&request, "C:/work/a.7z", &["C:/work/a"]),
            "-mx=1"
        ));

        request.level = Some(9);
        assert!(has(
            &args_for(&request, "C:/work/a.7z", &["C:/work/a"]),
            "-mx=9"
        ));

        request.level = Some(99);
        assert!(has(
            &args_for(&request, "C:/work/a.7z", &["C:/work/a"]),
            "-mx=9"
        ));

        request.level = None;
        assert!(has(
            &args_for(&request, "C:/work/a.7z", &["C:/work/a"]),
            "-mx=5"
        ));
    }

    #[test]
    fn threads_are_clamped_and_default_to_the_cpu_count() {
        let mut request = compress_request("7z");

        request.threads = Some(0);
        assert!(has(
            &args_for(&request, "C:/work/a.7z", &["C:/work/a"]),
            "-mmt=1"
        ));

        request.threads = Some(999);
        assert!(has(
            &args_for(&request, "C:/work/a.7z", &["C:/work/a"]),
            "-mmt=256"
        ));

        request.threads = None;
        let expected = std::thread::available_parallelism()
            .map(|count| count.get())
            .unwrap_or(1)
            .min(MAX_THREADS as usize);
        let args = args_for(&request, "C:/work/a.7z", &["C:/work/a"]);
        assert!(has(&args, &format!("-mmt={expected}")), "{args:?}");
    }

    #[test]
    fn inputs_are_relative_to_the_common_ancestor() {
        let request = compress_request("zip");
        let args = args_for(
            &request,
            "C:/work/out.zip",
            &["C:/work/a.txt", "C:/work/sub/b.txt"],
        );

        assert_eq!(Path::new(&args[2]), Path::new("a.txt"));
        assert_eq!(Path::new(&args[3]), Path::new("sub").join("b.txt"));
    }

    #[test]
    fn a_foreign_drive_input_stays_absolute() {
        let request = compress_request("zip");
        let args = args_for(
            &request,
            "C:/work/out.zip",
            &["C:/work/a.txt", "D:/other/b.txt"],
        );

        assert_eq!(Path::new(&args[2]), Path::new("a.txt"));
        assert_eq!(Path::new(&args[3]), Path::new("D:/other/b.txt"));
    }

    #[test]
    fn rejects_an_empty_input_list() {
        let error = validate(&compress_request("zip"), &[]).unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);
    }

    #[test]
    fn rejects_relative_and_missing_inputs() {
        let request = compress_request("zip");

        let error = validate(&request, &[PathBuf::from("relative.txt")]).unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);

        let missing =
            std::env::temp_dir().join(format!("wh-archive-missing-{}", uuid::Uuid::new_v4()));
        let error = validate(&request, &[missing]).unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::NotFound);
    }

    #[test]
    fn rejects_more_than_one_input_for_a_stream_format() {
        let temp = TempDir::new();
        let first = temp.path().join("a.txt");
        let second = temp.path().join("b.txt");
        fs::write(&first, b"a").unwrap();
        fs::write(&second, b"b").unwrap();

        let request = compress_request("gz");
        let error = validate(&request, &[first.clone(), second]).unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);
        assert!(error.message.contains("exactly one input"), "{error}");
        assert!(error.message.contains("TAR"), "{error}");

        validate(&request, &[first]).expect("one input is valid");
    }

    #[test]
    fn rejects_passwords_for_formats_without_encryption() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        for format in ["tar", "gz", "bz2", "xz"] {
            let mut request = compress_request(format);
            request.password = Some("pw".to_string());
            let error = validate(&request, &[input.clone()]).unwrap_err();
            assert_eq!(error.code, ArchiveErrorCode::InvalidInput, "{format}");
            assert!(
                error.message.contains("does not support a password"),
                "{format}: {error}"
            );
        }
    }

    #[test]
    fn accepts_passwords_for_7z_and_zip() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        for format in ["7z", "zip"] {
            let mut request = compress_request(format);
            request.password = Some("pw".to_string());
            validate(&request, &[input.clone()]).expect("format accepts a password");
        }
    }

    #[test]
    fn an_empty_password_counts_as_unset() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        let mut request = compress_request("tar");
        request.password = Some(String::new());
        validate(&request, &[input]).expect("an empty password is not a password");
    }

    #[test]
    fn rejects_compound_tar_output_suffixes() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        for output in [
            "C:/out/a.tar.gz",
            "C:/out/a.tgz",
            "C:/out/a.tar.bz2",
            "C:/out/a.tar.xz",
        ] {
            let mut request = compress_request("gz");
            request.output = Some(output.to_string());
            let error = validate(&request, &[input.clone()]).unwrap_err();
            assert_eq!(error.code, ArchiveErrorCode::InvalidInput, "{output}");
            assert!(error.message.contains("Compound"), "{output}: {error}");
        }
    }

    #[test]
    fn requires_the_output_suffix_to_match_the_format() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        let mut request = compress_request("zip");
        request.output = Some("C:/out/a.7z".to_string());
        let error = validate(&request, &[input.clone()]).unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);
        assert!(error.message.contains(".zip"), "{error}");

        // The suffix match is case-insensitive.
        request.output = Some("C:/out/a.ZIP".to_string());
        validate(&request, &[input]).expect("uppercase suffix is valid");
    }

    #[test]
    fn a_relative_matching_output_is_valid() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        let mut request = compress_request("zip");
        request.output = Some("out/a.zip".to_string());
        validate(&request, &[input]).expect("relative output is valid");
    }

    #[test]
    fn unknown_formats_are_invalid_input() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();

        let request = compress_request("rar");
        let error = validate(&request, &[input]).unwrap_err();
        assert_eq!(error.code, ArchiveErrorCode::InvalidInput);
        assert!(error.message.contains("Unsupported"), "{error}");
    }

    #[test]
    fn derived_output_sits_beside_a_single_file_or_folder() {
        let request = compress_request("zip");

        assert_eq!(
            resolve_output(&request, &[PathBuf::from("C:/work/a.txt")]).unwrap(),
            PathBuf::from("C:/work/a.txt.zip")
        );
        assert_eq!(
            resolve_output(&request, &[PathBuf::from("C:/work/dir")]).unwrap(),
            PathBuf::from("C:/work/dir.zip")
        );
    }

    #[test]
    fn derived_output_for_several_inputs_is_archive_dot_suffix() {
        let request = compress_request("7z");
        let output = resolve_output(
            &request,
            &[
                PathBuf::from("C:/work/a.txt"),
                PathBuf::from("C:/work/b.txt"),
            ],
        )
        .unwrap();
        assert_eq!(output, PathBuf::from("C:/work/archive.7z"));
    }

    #[test]
    fn explicit_output_wins_and_a_relative_one_uses_the_workdir() {
        let request = compress_request("7z");

        let mut absolute = request.clone();
        absolute.output = Some("C:/elsewhere/x.7z".to_string());
        assert_eq!(
            resolve_output(&absolute, &[PathBuf::from("C:/work/a.txt")]).unwrap(),
            PathBuf::from("C:/elsewhere/x.7z")
        );

        let mut relative = compress_request("7z");
        relative.output = Some("out/x.7z".to_string());
        assert_eq!(
            resolve_output(&relative, &[PathBuf::from("C:/work/a.txt")]).unwrap(),
            PathBuf::from("C:/work/out/x.7z")
        );
    }

    #[test]
    fn an_existing_output_gets_the_collision_suffix() {
        let temp = TempDir::new();
        let input = temp.path().join("a.txt");
        fs::write(&input, b"a").unwrap();
        fs::write(temp.path().join("a.txt.zip"), b"x").unwrap();

        let output = resolve_output(&compress_request("zip"), &[input]).unwrap();
        assert_eq!(output, temp.path().join("a.txt (1).zip"));
    }

    #[test]
    fn workdir_is_the_shared_parent_of_files() {
        assert_eq!(
            workdir(&[
                PathBuf::from("C:/work/a.txt"),
                PathBuf::from("C:/work/b.txt")
            ]),
            PathBuf::from("C:/work")
        );
    }

    #[test]
    fn workdir_is_the_common_ancestor_across_subdirectories() {
        assert_eq!(
            workdir(&[
                PathBuf::from("C:/work/a.txt"),
                PathBuf::from("C:/work/sub/b.txt")
            ]),
            PathBuf::from("C:/work")
        );
    }

    #[test]
    fn workdir_of_one_input_is_its_parent() {
        assert_eq!(
            workdir(&[PathBuf::from("C:/work/dir")]),
            PathBuf::from("C:/work")
        );
    }

    #[test]
    fn workdir_stays_above_a_directory_listed_beside_its_contents() {
        assert_eq!(
            workdir(&[
                PathBuf::from("C:/work/dir"),
                PathBuf::from("C:/work/dir/a.txt")
            ]),
            PathBuf::from("C:/work")
        );
    }

    #[test]
    fn workdir_falls_back_to_the_first_parent_across_drives() {
        assert_eq!(
            workdir(&[
                PathBuf::from("C:/work/a.txt"),
                PathBuf::from("D:/other/b.txt")
            ]),
            PathBuf::from("C:/work")
        );
    }

    #[test]
    fn workdir_of_no_inputs_is_empty() {
        assert_eq!(workdir(&[]), PathBuf::new());
    }

    #[test]
    #[ignore = "spawns a real 7-Zip child and writes a real archive"]
    fn compresses_a_file_with_the_real_tool() {
        let temp = TempDir::new();
        let input = temp.path().join("hello.txt");
        fs::write(&input, b"hello archive").unwrap();
        let output = temp.path().join("hello.zip");

        let Ok(status) = crate::detect::detect(None) else {
            return;
        };
        let Some(exe) = status.path.filter(|_| status.minimum_ok) else {
            return;
        };

        let request = compress_request("zip");
        let args = build_args(&request, &output, &[input.clone()]).expect("build args");
        let cwd = workdir(&[input]);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let mut on_progress = |_: f32, _: &str| {};
        let mut on_line = |_: &str| {};

        let outcome = crate::proc::run(
            Path::new(&exe),
            &args,
            Some(&cwd),
            &cancel,
            &mut on_progress,
            &mut on_line,
        )
        .expect("run 7-Zip");

        assert_eq!(outcome.code, Some(0), "stderr: {}", outcome.stderr_tail);
        assert!(output.is_file(), "the archive was not created");
    }
}
