//! Terminal preferences and profiles stored in `config::dir()/terminal/terminal.json`.
//!
//! The global appearance and the profile list share one file so a backup of the
//! data directory carries both. Writes go through a temporary file and a rename
//! so a crash never leaves a half-written JSON behind; a file that cannot be
//! parsed is moved aside to `.bak-<unix>` and replaced by the defaults.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const PROFILE_LIMIT: usize = 64;
const DEFAULT_FONT_FAMILY: &str = "Consolas";

const MIN_FONT_SIZE: f64 = 6.0;
const MAX_FONT_SIZE: f64 = 72.0;
const MIN_LINE_HEIGHT: f64 = 1.0;
const MAX_LINE_HEIGHT: f64 = 3.0;
const MIN_COLUMN_WIDTH: f64 = 0.5;
const MAX_COLUMN_WIDTH: f64 = 2.0;
const MIN_FONT_WEIGHT: u16 = 100;
const MAX_FONT_WEIGHT: u16 = 900;
const MIN_TAB_STOP_WIDTH: u16 = 1;
const MAX_TAB_STOP_WIDTH: u16 = 16;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalSettings {
    pub appearance: TerminalAppearancePrefs,
    pub profiles: Vec<TerminalProfile>,
    pub default_profile_id: String,
}

/// Global appearance; every field is a concrete value (no Option).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalAppearancePrefs {
    pub font_family: String,
    pub fallback_font_family: String,
    pub font_size: f64,
    pub line_height: f64,
    pub column_width: f64,
    pub font_weight: u16,
    pub font_weight_bold: u16,
    pub tab_stop_width: u16,
    pub auto_wrap: bool,
    pub highlight_current_line: bool,
}

/// One profile; appearance fields are Option and inherit from `appearance` when null.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalProfile {
    pub id: String,
    pub name: String,
    pub command_line: String,
    pub starting_directory: String,
    pub icon: String,
    pub tab_title: String,
    pub tab_color: String,
    pub hidden: bool,
    pub color_scheme: String,
    pub font_family: Option<String>,
    pub fallback_font_family: Option<String>,
    pub font_size: Option<f64>,
    pub line_height: Option<f64>,
    pub column_width: Option<f64>,
    pub font_weight: Option<u16>,
    pub font_weight_bold: Option<u16>,
}

impl Default for TerminalSettings {
    fn default() -> Self {
        Self {
            appearance: TerminalAppearancePrefs::default(),
            profiles: Vec::new(),
            default_profile_id: String::new(),
        }
    }
}

impl Default for TerminalAppearancePrefs {
    fn default() -> Self {
        Self {
            font_family: DEFAULT_FONT_FAMILY.to_string(),
            fallback_font_family: String::new(),
            font_size: 14.0,
            line_height: 1.0,
            column_width: 1.0,
            font_weight: 400,
            font_weight_bold: 700,
            tab_stop_width: 4,
            auto_wrap: true,
            highlight_current_line: true,
        }
    }
}

impl Default for TerminalProfile {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            command_line: String::new(),
            starting_directory: String::new(),
            icon: String::new(),
            tab_title: String::new(),
            tab_color: String::new(),
            hidden: false,
            color_scheme: String::new(),
            font_family: None,
            fallback_font_family: None,
            font_size: None,
            line_height: None,
            column_width: None,
            font_weight: None,
            font_weight_bold: None,
        }
    }
}

fn clamp_number(value: f64, min: f64, max: f64, fallback: f64) -> f64 {
    if !value.is_finite() {
        return fallback;
    }
    value.clamp(min, max)
}

/// Round a weight to the nearest hundred and keep it inside the accepted range.
fn clamp_weight(value: u16) -> u16 {
    let clamped = value.clamp(MIN_FONT_WEIGHT, MAX_FONT_WEIGHT);
    let rounded = ((f64::from(clamped) / 100.0).round() as u16) * 100;
    rounded.clamp(MIN_FONT_WEIGHT, MAX_FONT_WEIGHT)
}

fn normalize_optional_string(value: &mut Option<String>) {
    if let Some(text) = value.take() {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            *value = Some(trimmed.to_string());
        }
    }
}

fn normalize_optional_range(value: &mut Option<f64>, min: f64, max: f64) {
    if let Some(number) = *value {
        if !number.is_finite() || number < min || number > max {
            *value = None;
        }
    }
}

fn normalize_optional_weight(value: &mut Option<u16>) {
    if let Some(weight) = *value {
        if !(MIN_FONT_WEIGHT..=MAX_FONT_WEIGHT).contains(&weight) {
            *value = None;
        } else {
            *value = Some(clamp_weight(weight));
        }
    }
}

fn is_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|byte| byte.is_ascii_hexdigit())
}

impl TerminalAppearancePrefs {
    fn normalize(&mut self) {
        self.font_family = self.font_family.trim().to_string();
        if self.font_family.is_empty() {
            self.font_family = DEFAULT_FONT_FAMILY.to_string();
        }
        self.fallback_font_family = self.fallback_font_family.trim().to_string();
        self.font_size = clamp_number(self.font_size, MIN_FONT_SIZE, MAX_FONT_SIZE, 14.0);
        self.line_height = clamp_number(self.line_height, MIN_LINE_HEIGHT, MAX_LINE_HEIGHT, 1.0);
        self.column_width =
            clamp_number(self.column_width, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH, 1.0);
        self.font_weight = clamp_weight(self.font_weight);
        self.font_weight_bold = clamp_weight(self.font_weight_bold);
        self.tab_stop_width = self
            .tab_stop_width
            .clamp(MIN_TAB_STOP_WIDTH, MAX_TAB_STOP_WIDTH);
    }
}

impl TerminalProfile {
    fn normalize(&mut self, index: usize) {
        self.id = self.id.trim().to_string();
        if self.id.is_empty() {
            self.id = format!("profile-{}", index + 1);
        }
        self.name = self.name.trim().to_string();
        self.command_line = self.command_line.trim().to_string();
        self.starting_directory = self.starting_directory.trim().to_string();
        self.icon = self.icon.trim().to_string();
        self.tab_title = self.tab_title.trim().to_string();
        self.tab_color = self.tab_color.trim().to_string();
        if is_hex_color(&self.tab_color) {
            self.tab_color = self.tab_color.to_ascii_lowercase();
        } else {
            self.tab_color.clear();
        }
        self.color_scheme = self.color_scheme.trim().to_ascii_lowercase();
        normalize_optional_string(&mut self.font_family);
        normalize_optional_string(&mut self.fallback_font_family);
        normalize_optional_range(&mut self.font_size, MIN_FONT_SIZE, MAX_FONT_SIZE);
        normalize_optional_range(&mut self.line_height, MIN_LINE_HEIGHT, MAX_LINE_HEIGHT);
        normalize_optional_range(&mut self.column_width, MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH);
        normalize_optional_weight(&mut self.font_weight);
        normalize_optional_weight(&mut self.font_weight_bold);
    }
}

impl TerminalSettings {
    /// Returns `config::dir()/terminal/terminal.json`.
    pub fn path() -> PathBuf {
        crate::config::dir().join("terminal").join("terminal.json")
    }

    /// Reads and normalizes; on corrupt JSON backs up to `.bak-<unix second>`
    /// and falls back to the defaults.
    pub fn load() -> Self {
        Self::load_from(&Self::path())
    }

    fn load_from(path: &Path) -> Self {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(_) => return Self::default(),
        };
        match serde_json::from_slice::<Self>(super::strip_bom(&bytes)) {
            Ok(mut settings) => {
                settings.normalize();
                settings
            }
            Err(_) => {
                backup_corrupt(path);
                Self::default()
            }
        }
    }

    /// Replaces the stored profile with the same id without touching the rest
    /// of the settings. Used by the profile editor window so an appearance edit
    /// made in another window cannot be overwritten by a stale profile save.
    pub fn save_profile(profile: TerminalProfile) -> Result<Self, String> {
        Self::save_profile_to(&Self::path(), profile)
    }

    fn save_profile_to(path: &Path, profile: TerminalProfile) -> Result<Self, String> {
        let mut settings = Self::load_from(path);
        let id = profile.id.trim().to_string();
        let existing = settings
            .profiles
            .iter_mut()
            .find(|item| !id.is_empty() && item.id == id)
            .ok_or_else(|| "profile not found".to_string())?;
        *existing = profile;
        settings.save_to(path)
    }

    /// Normalizes and atomically writes `.tmp` -> `sync_all` -> `rename`.
    pub fn save(&self) -> Result<Self, String> {
        self.save_to(&Self::path())
    }

    fn save_to(&self, path: &Path) -> Result<Self, String> {
        let mut normalized = self.clone();
        normalized.normalize();

        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Failed to create {}: {error}", parent.display()))?;
        }

        let json = serde_json::to_vec_pretty(&normalized)
            .map_err(|error| format!("Failed to encode terminal settings: {error}"))?;

        let temp = with_suffix(path, ".tmp");
        {
            let mut file = fs::File::create(&temp)
                .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
            file.write_all(&json)
                .map_err(|error| format!("Failed to write {}: {error}", temp.display()))?;
            file.sync_all()
                .map_err(|error| format!("Failed to flush {}: {error}", temp.display()))?;
        }

        fs::rename(&temp, path)
            .map_err(|error| format!("Failed to replace {}: {error}", path.display()))?;
        Ok(normalized)
    }

    /// Trim strings, validate `tab_color` (#rrggbb), clamp numbers, dedupe ids,
    /// clear dangling `default_profile_id`.
    pub fn normalize(&mut self) {
        self.appearance.normalize();
        self.profiles.truncate(PROFILE_LIMIT);
        for (index, profile) in self.profiles.iter_mut().enumerate() {
            profile.normalize(index);
        }
        let mut seen = HashSet::new();
        self.profiles
            .retain(|profile| seen.insert(profile.id.clone()));
        self.default_profile_id = self.default_profile_id.trim().to_string();
        if !self.default_profile_id.is_empty()
            && !self
                .profiles
                .iter()
                .any(|profile| profile.id == self.default_profile_id)
        {
            self.default_profile_id.clear();
        }
    }
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut text = path.as_os_str().to_os_string();
    text.push(suffix);
    PathBuf::from(text)
}

fn backup_corrupt(path: &Path) {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let backup = with_suffix(path, &format!(".bak-{stamp}"));
    let _ = fs::rename(path, backup);
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("wh-terminal-config-{tag}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn file(&self) -> PathBuf {
            self.0.join("terminal").join("terminal.json")
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn sample_profile(id: &str) -> TerminalProfile {
        TerminalProfile {
            id: id.to_string(),
            name: "Pwsh".to_string(),
            command_line: "pwsh.exe".to_string(),
            ..TerminalProfile::default()
        }
    }

    #[test]
    fn defaults_match_the_documented_values() {
        let settings = TerminalSettings::default();
        let appearance = &settings.appearance;
        assert_eq!(appearance.font_family, "Consolas");
        assert_eq!(appearance.fallback_font_family, "");
        assert_eq!(appearance.font_size, 14.0);
        assert_eq!(appearance.line_height, 1.0);
        assert_eq!(appearance.column_width, 1.0);
        assert_eq!(appearance.font_weight, 400);
        assert_eq!(appearance.font_weight_bold, 700);
        assert_eq!(appearance.tab_stop_width, 4);
        assert!(appearance.auto_wrap);
        assert!(appearance.highlight_current_line);
        assert!(settings.profiles.is_empty());
        assert_eq!(settings.default_profile_id, "");
    }

    #[test]
    fn partial_json_falls_back_to_defaults_and_round_trips_camel_case() {
        let settings: TerminalSettings = serde_json::from_str("{}").unwrap();
        assert_eq!(settings, TerminalSettings::default());

        let mut settings = TerminalSettings::default();
        settings.appearance.font_size = 16.0;
        settings.profiles.push(sample_profile("p1"));
        settings.default_profile_id = "p1".to_string();
        let json = serde_json::to_string(&settings).unwrap();
        for key in [
            "\"fallbackFontFamily\"",
            "\"highlightCurrentLine\"",
            "\"defaultProfileId\"",
            "\"commandLine\"",
            "\"fontWeightBold\"",
        ] {
            assert!(json.contains(key), "missing {key} in {json}");
        }
        let back: TerminalSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(back, settings);
    }

    #[test]
    fn appearance_is_clamped_and_trimmed() {
        let mut settings = TerminalSettings::default();
        settings.appearance.font_family = "   ".to_string();
        settings.appearance.fallback_font_family = " JetBrainsMono Nerd Font Mono ".to_string();
        settings.appearance.font_size = 100.0;
        settings.appearance.line_height = 0.5;
        settings.appearance.column_width = 5.0;
        settings.appearance.font_weight = 450;
        settings.appearance.font_weight_bold = 20;
        settings.appearance.tab_stop_width = 99;
        settings.normalize();
        assert_eq!(settings.appearance.font_family, "Consolas");
        assert_eq!(
            settings.appearance.fallback_font_family,
            "JetBrainsMono Nerd Font Mono"
        );
        assert_eq!(settings.appearance.font_size, 72.0);
        assert_eq!(settings.appearance.line_height, 1.0);
        assert_eq!(settings.appearance.column_width, 2.0);
        assert_eq!(settings.appearance.font_weight, 500);
        assert_eq!(settings.appearance.font_weight_bold, 100);
        assert_eq!(settings.appearance.tab_stop_width, 16);

        settings.appearance.font_size = f64::NAN;
        settings.normalize();
        assert_eq!(settings.appearance.font_size, 14.0);
    }

    #[test]
    fn profiles_are_normalized_deduped_and_capped() {
        let mut settings = TerminalSettings::default();
        let mut first = sample_profile("  ");
        first.name = "  Pwsh  ".to_string();
        first.command_line = " pwsh.exe ".to_string();
        first.tab_color = " #AABBCC ".to_string();
        first.color_scheme = " Campbell ".to_string();
        first.font_family = Some("  ".to_string());
        first.fallback_font_family = Some(" JetBrains Mono ".to_string());
        first.font_size = Some(1.0);
        first.line_height = Some(1.2);
        first.font_weight = Some(450);
        first.font_weight_bold = Some(950);

        let mut duplicate = sample_profile("profile-1");
        duplicate.name = "Duplicate".to_string();
        let mut bad_color = sample_profile("p2");
        bad_color.tab_color = "red".to_string();

        settings.profiles.push(first);
        settings.profiles.push(duplicate);
        settings.profiles.push(bad_color);
        settings.default_profile_id = " missing ".to_string();
        settings.normalize();

        assert_eq!(settings.profiles.len(), 2);
        let kept = &settings.profiles[0];
        assert_eq!(kept.id, "profile-1");
        assert_eq!(kept.name, "Pwsh");
        assert_eq!(kept.command_line, "pwsh.exe");
        assert_eq!(kept.tab_color, "#aabbcc");
        assert_eq!(kept.color_scheme, "campbell");
        assert_eq!(kept.font_family, None);
        assert_eq!(kept.fallback_font_family.as_deref(), Some("JetBrains Mono"));
        assert_eq!(kept.font_size, None);
        assert_eq!(kept.line_height, Some(1.2));
        assert_eq!(kept.font_weight, Some(500));
        assert_eq!(kept.font_weight_bold, None);
        assert_eq!(settings.profiles[1].tab_color, "");
        assert_eq!(settings.default_profile_id, "");

        settings.default_profile_id = " p2 ".to_string();
        settings.normalize();
        assert_eq!(settings.default_profile_id, "p2");

        let mut many = TerminalSettings::default();
        for index in 0..80 {
            many.profiles.push(sample_profile(&format!("p{index}")));
        }
        many.normalize();
        assert_eq!(many.profiles.len(), PROFILE_LIMIT);
    }

    #[test]
    fn a_missing_file_loads_the_defaults() {
        let scratch = Scratch::new("missing");
        assert_eq!(
            TerminalSettings::load_from(&scratch.file()),
            TerminalSettings::default()
        );
    }

    #[test]
    fn a_corrupt_file_is_backed_up_and_replaced_by_defaults() {
        let scratch = Scratch::new("corrupt");
        let path = scratch.file();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"{ not json").unwrap();

        assert_eq!(
            TerminalSettings::load_from(&path),
            TerminalSettings::default()
        );
        assert!(!path.exists());

        let backups: Vec<_> = fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with("terminal.json.bak-"))
            .collect();
        assert_eq!(backups.len(), 1, "{backups:?}");
    }

    #[test]
    fn save_writes_atomically_and_round_trips() {
        let scratch = Scratch::new("save");
        let path = scratch.file();

        let mut settings = TerminalSettings::default();
        settings.appearance.font_size = 18.0;
        settings.profiles.push(sample_profile("p1"));
        settings.default_profile_id = "p1".to_string();

        let saved = settings.save_to(&path).unwrap();
        assert_eq!(saved, settings);
        assert!(path.exists());
        assert!(!with_suffix(&path, ".tmp").exists());

        let loaded = TerminalSettings::load_from(&path);
        assert_eq!(loaded, settings);
    }

    #[test]
    fn appearance_boundaries_are_clamped_or_fall_back() {
        let mut settings = TerminalSettings::default();
        settings.appearance.font_family = " JetBrains Mono ".to_string();
        settings.appearance.fallback_font_family = "  ".to_string();
        settings.appearance.font_size = 6.0;
        settings.appearance.line_height = 3.0;
        settings.appearance.column_width = 0.5;
        settings.appearance.font_weight = 900;
        settings.appearance.font_weight_bold = 150;
        settings.appearance.tab_stop_width = 0;
        settings.normalize();
        assert_eq!(settings.appearance.font_family, "JetBrains Mono");
        assert_eq!(settings.appearance.fallback_font_family, "");
        assert_eq!(settings.appearance.font_size, 6.0);
        assert_eq!(settings.appearance.line_height, 3.0);
        assert_eq!(settings.appearance.column_width, 0.5);
        assert_eq!(settings.appearance.font_weight, 900);
        assert_eq!(settings.appearance.font_weight_bold, 200);
        assert_eq!(settings.appearance.tab_stop_width, 1);

        settings.appearance.font_size = 73.0;
        settings.appearance.line_height = 4.0;
        settings.appearance.column_width = 0.4;
        settings.appearance.font_weight = 50;
        settings.appearance.font_weight_bold = 950;
        settings.appearance.tab_stop_width = 17;
        settings.normalize();
        assert_eq!(settings.appearance.font_size, 72.0);
        assert_eq!(settings.appearance.line_height, 3.0);
        assert_eq!(settings.appearance.column_width, 0.5);
        assert_eq!(settings.appearance.font_weight, 100);
        assert_eq!(settings.appearance.font_weight_bold, 900);
        assert_eq!(settings.appearance.tab_stop_width, 16);

        settings.appearance.line_height = f64::INFINITY;
        settings.appearance.column_width = f64::NAN;
        settings.appearance.font_weight = 0;
        settings.normalize();
        assert_eq!(settings.appearance.line_height, 1.0);
        assert_eq!(settings.appearance.column_width, 1.0);
        assert_eq!(settings.appearance.font_weight, 100);
    }

    #[test]
    fn profile_optional_fields_keep_boundaries_and_drop_invalid_values() {
        let mut settings = TerminalSettings::default();
        let mut profile = sample_profile("p1");
        profile.font_size = Some(6.0);
        profile.line_height = Some(3.0);
        profile.column_width = Some(0.5);
        profile.font_weight = Some(100);
        profile.font_weight_bold = Some(900);
        profile.fallback_font_family = Some("  ".to_string());
        settings.profiles.push(profile);

        let mut invalid = sample_profile("p2");
        invalid.font_size = Some(72.1);
        invalid.line_height = Some(f64::NAN);
        invalid.column_width = Some(0.49);
        invalid.font_weight = Some(99);
        invalid.font_weight_bold = Some(901);
        settings.profiles.push(invalid);
        settings.normalize();

        let kept = &settings.profiles[0];
        assert_eq!(kept.font_size, Some(6.0));
        assert_eq!(kept.line_height, Some(3.0));
        assert_eq!(kept.column_width, Some(0.5));
        assert_eq!(kept.font_weight, Some(100));
        assert_eq!(kept.font_weight_bold, Some(900));
        assert_eq!(kept.fallback_font_family, None);

        let dropped = &settings.profiles[1];
        assert_eq!(dropped.font_size, None);
        assert_eq!(dropped.line_height, None);
        assert_eq!(dropped.column_width, None);
        assert_eq!(dropped.font_weight, None);
        assert_eq!(dropped.font_weight_bold, None);
    }

    #[test]
    fn empty_profile_ids_are_filled_and_collisions_dropped() {
        let mut settings = TerminalSettings::default();
        let mut blank = sample_profile("  ");
        blank.name = "First".to_string();
        let mut named = sample_profile("profile-1");
        named.name = "Takeover".to_string();
        let mut second = sample_profile("");
        second.name = "Second".to_string();
        settings.profiles.push(blank);
        settings.profiles.push(named);
        settings.profiles.push(second);
        settings.normalize();

        // The blank id becomes `profile-1`, so the later explicit `profile-1`
        // duplicate is dropped and the following blank becomes `profile-3`.
        assert_eq!(settings.profiles.len(), 2);
        assert_eq!(settings.profiles[0].name, "First");
        assert_eq!(settings.profiles[0].id, "profile-1");
        assert_eq!(settings.profiles[1].name, "Second");
        assert_eq!(settings.profiles[1].id, "profile-3");
    }

    #[test]
    fn save_profile_replaces_only_the_matching_profile() {
        let scratch = Scratch::new("save-profile");
        let path = scratch.file();
        let mut settings = TerminalSettings::default();
        settings.appearance.font_size = 18.0;
        settings.profiles.push(sample_profile("p1"));
        let mut second = sample_profile("p2");
        second.name = "Git Bash".to_string();
        settings.profiles.push(second);
        settings.default_profile_id = "p2".to_string();
        settings.save_to(&path).unwrap();

        let updated = TerminalProfile {
            id: "p1".to_string(),
            name: "  Windows PowerShell ".to_string(),
            tab_color: " #AABBCC ".to_string(),
            color_scheme: " Campbell ".to_string(),
            font_size: Some(16.0),
            ..TerminalProfile::default()
        };
        let saved = TerminalSettings::save_profile_to(&path, updated).unwrap();
        assert_eq!(saved.appearance.font_size, 18.0);
        assert_eq!(saved.profiles.len(), 2);
        assert_eq!(saved.profiles[0].name, "Windows PowerShell");
        assert_eq!(saved.profiles[0].tab_color, "#aabbcc");
        assert_eq!(saved.profiles[0].color_scheme, "campbell");
        assert_eq!(saved.profiles[0].font_size, Some(16.0));
        assert_eq!(saved.profiles[1].name, "Git Bash");
        assert_eq!(saved.default_profile_id, "p2");
        assert_eq!(TerminalSettings::load_from(&path), saved);

        let error =
            TerminalSettings::save_profile_to(&path, sample_profile("missing")).unwrap_err();
        assert_eq!(error, "profile not found");
        let blank = TerminalSettings::save_profile_to(&path, sample_profile("  ")).unwrap_err();
        assert_eq!(blank, "profile not found");
        assert_eq!(TerminalSettings::load_from(&path), saved);
    }

    #[test]
    fn load_from_accepts_a_bom_and_fills_missing_appearance_fields() {
        let scratch = Scratch::new("bom");
        let path = scratch.file();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, b"\xef\xbb\xbf{\"appearance\":{\"fontSize\":20}}").unwrap();

        let loaded = TerminalSettings::load_from(&path);
        assert_eq!(loaded.appearance.font_size, 20.0);
        assert_eq!(loaded.appearance.font_family, "Consolas");
        assert_eq!(loaded.appearance.tab_stop_width, 4);
        assert!(loaded.profiles.is_empty());
    }

    #[test]
    fn save_normalizes_before_writing() {
        let scratch = Scratch::new("normalize-save");
        let path = scratch.file();
        let mut settings = TerminalSettings::default();
        settings.appearance.font_size = 100.0;
        let mut profile = sample_profile(" p1 ");
        profile.tab_color = " #AABBCC ".to_string();
        settings.profiles.push(profile);
        settings.default_profile_id = " missing ".to_string();

        let saved = settings.save_to(&path).unwrap();
        assert_eq!(saved.appearance.font_size, 72.0);
        assert_eq!(saved.profiles[0].id, "p1");
        assert_eq!(saved.profiles[0].tab_color, "#aabbcc");
        assert_eq!(saved.default_profile_id, "");

        let reloaded = TerminalSettings::load_from(&path);
        assert_eq!(reloaded, saved);
    }
}
