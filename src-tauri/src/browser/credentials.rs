//! Website credentials in the vault: one entry per account, keyed by origin.
//!
//! An entry's `owner_id` is the normalized origin and its `field` is
//! `password` or `password:<username>`, so one origin can hold several
//! accounts. Only http and https addresses are accepted, and every comparison
//! is exact: scheme, host and port all have to match, which keeps a password
//! for `accounts.example.com` out of `evil.example.com`.
//!
//! The password never leaves the backend. The panel receives metadata only, and
//! [`fill`] injects the secret straight into the tab's page with `eval`. A CSV
//! import writes through one `set_many` call, so a failure leaves the vault
//! unchanged.

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use vault_core::engine;
use vault_core::models::{entry_id, VaultEntryView, VaultKind, VaultModule, VaultSetInput};
use vault_core::{VaultError, VaultErrorCode};

use super::BrowserError;

/// The longest password one account may store, in characters.
const MAX_PASSWORD_CHARS: usize = 4096;

/// The largest CSV file an import reads.
const MAX_FILE_BYTES: u64 = 10 * 1024 * 1024;

/// The longest single CSV field, in characters.
const MAX_FIELD_CHARS: usize = 8192;

/// The most data records one import accepts.
const MAX_RECORDS: usize = 10_000;

/// One parsed row beyond [`MAX_RECORDS`], so a header does not use up a slot.
const MAX_PARSED_ROWS: usize = MAX_RECORDS + 1;

/// The metadata the panel receives for one saved account. The password never
/// leaves the backend.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCredentialView {
    pub id: String,
    pub origin: String,
    pub username: Option<String>,
    pub label: String,
    pub updated_at: i64,
}

/// One account as the panel saves it.
///
/// `password` is required on create; on edit `None` keeps the stored value.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCredentialInput {
    pub id: Option<String>,
    pub origin: String,
    #[serde(default)]
    pub username: String,
    pub label: String,
    pub password: Option<String>,
}

/// What one CSV import did, counted per outcome.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CsvImportReport {
    pub total: u32,
    pub imported: u32,
    pub already_present: u32,
    pub duplicate_in_file: u32,
    pub invalid_url: u32,
    pub invalid_row: u32,
    pub truncated: bool,
}

/// A structured failure, serialized into a command's `Err` string.
fn error(code: &str, message: impl Into<String>) -> String {
    let message = message.into();
    serde_json::to_string(&BrowserError {
        code: code.to_string(),
        message: message.clone(),
        detail: None,
    })
    .unwrap_or(message)
}

/// Carries a vault failure onto the browser's error codes.
///
/// A locked vault is the one case the panel retries through the global unlock
/// dialog; everything else, including a vault that was never initialized, is an
/// internal failure.
fn vault_failure(failure: VaultError) -> String {
    let code = match failure.code {
        VaultErrorCode::Locked => "vault-locked",
        _ => "internal",
    };
    error(code, failure.message)
}

/// The normalized origin of `url`: scheme + host + port, http and https only.
///
/// The host is lowercased, a default port (80/443) is omitted and an IPv6 host
/// keeps its brackets, so the string is stable enough for exact comparison.
pub fn origin_of(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return None;
    }
    Some(parsed.origin().ascii_serialization())
}

/// The entry field an account lives under: `password` when the username is
/// empty, otherwise `password:<username>`.
pub fn field_for(username: &str) -> String {
    if username.is_empty() {
        "password".to_string()
    } else {
        format!("password:{username}")
    }
}

/// The label an account is shown under: the trimmed user label, or the host.
fn label_for(origin: &str, label: &str) -> String {
    let trimmed = label.trim();
    if !trimmed.is_empty() {
        return trimmed.to_string();
    }
    url::Url::parse(origin)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_else(|| origin.to_string())
}

/// Refuses to fill unless the tab is still on the credential's origin.
fn ensure_same_origin(tab_url: &str, credential_origin: &str) -> Result<(), String> {
    if origin_of(tab_url).as_deref() == Some(credential_origin) {
        Ok(())
    } else {
        Err(error(
            "origin-mismatch",
            "The tab is no longer on the site this account was saved for.",
        ))
    }
}

/// Every vault entry, or a `vault-locked` error while the vault is locked.
fn vault_entries() -> Result<Vec<VaultEntryView>, String> {
    engine::global()
        .map_err(vault_failure)?
        .list()
        .map_err(vault_failure)
}

/// The browser entry with `id`, refusing anything outside this module.
fn find_entry(id: &str) -> Result<VaultEntryView, String> {
    if !id.starts_with("browser:") {
        return Err(error("not-found", "The website credential does not exist."));
    }
    vault_entries()?
        .into_iter()
        .find(|entry| entry.id == id && entry.module == VaultModule::Browser)
        .ok_or_else(|| error("not-found", "The website credential does not exist."))
}

/// The metadata view of one vault entry.
fn view_of(entry: &VaultEntryView) -> BrowserCredentialView {
    BrowserCredentialView {
        id: entry.id.clone(),
        origin: entry.owner_id.clone(),
        username: entry.username.clone(),
        label: entry.label.clone(),
        updated_at: entry.updated_at,
    }
}

/// Builds the vault input for one browser account.
///
/// The value field is the vault's zeroizing string; the root crate does not
/// depend on `zeroize` directly, so it is filled through `DerefMut`.
fn set_input(
    owner: &str,
    field: &str,
    label: &str,
    username: Option<&str>,
    password: String,
) -> VaultSetInput {
    let mut input = VaultSetInput {
        id: None,
        module: VaultModule::Browser,
        owner_id: owner.to_string(),
        field: field.to_string(),
        kind: VaultKind::Password,
        label: label.to_string(),
        username: username.map(str::to_string),
        value: Default::default(),
    };
    *input.value = password;
    input
}

/// Wraps text in the vault's zeroizing string type, wiped when dropped.
///
/// The concrete type is borrowed from `VaultSetInput::value` through inference,
/// which keeps `zeroize` out of this crate's dependency list.
fn secret_text(text: String) -> impl std::ops::Deref<Target = String> {
    let mut input = VaultSetInput {
        id: None,
        module: VaultModule::Browser,
        owner_id: String::new(),
        field: String::new(),
        kind: VaultKind::Password,
        label: String::new(),
        username: None,
        value: Default::default(),
    };
    *input.value = text;
    input.value
}

/// The accounts saved for one origin.
pub fn list(origin: &str) -> Result<Vec<BrowserCredentialView>, String> {
    let origin = origin_of(origin).ok_or_else(|| {
        error(
            "invalid-input",
            "The site address is not a valid http or https URL.",
        )
    })?;

    let mut entries: Vec<VaultEntryView> = vault_entries()?
        .into_iter()
        .filter(|entry| entry.module == VaultModule::Browser && entry.owner_id == origin)
        .collect();
    entries.sort_by(|left, right| {
        left.username
            .cmp(&right.username)
            .then_with(|| right.updated_at.cmp(&left.updated_at))
    });

    Ok(entries.iter().map(view_of).collect())
}

/// Creates or updates one account.
///
/// On edit a missing password reuses the stored one. A username change moves
/// the entry to its new id and removes the old one only after the write
/// succeeded, so a failure never loses the account.
pub fn save(input: BrowserCredentialInput) -> Result<BrowserCredentialView, String> {
    let BrowserCredentialInput {
        id,
        origin,
        username,
        label,
        password,
    } = input;

    let origin = origin_of(&origin).ok_or_else(|| {
        error(
            "invalid-input",
            "The site address is not a valid http or https URL.",
        )
    })?;
    let username = username.trim();
    if let Some(value) = &password {
        if value.chars().count() > MAX_PASSWORD_CHARS {
            return Err(error(
                "invalid-input",
                "The password is longer than 4096 characters.",
            ));
        }
    }
    let label = label_for(&origin, &label);
    let stored_username = (!username.is_empty()).then(|| username.to_string());
    let field = field_for(username);
    let new_id = entry_id(VaultModule::Browser, &origin, &field);

    let (password, previous) = match id {
        None => {
            let value = password.ok_or_else(|| {
                error("invalid-input", "A password is required for a new account.")
            })?;
            if value.is_empty() {
                return Err(error("invalid-input", "The password cannot be empty."));
            }
            (value, None)
        }
        Some(id) => {
            let previous = find_entry(&id)?;
            if previous.owner_id != origin {
                return Err(error(
                    "not-found",
                    "The website credential does not exist for this site.",
                ));
            }
            let value = match password {
                Some(value) if value.is_empty() => {
                    return Err(error("invalid-input", "The password cannot be empty."));
                }
                Some(value) => value,
                None => engine::secret(VaultModule::Browser, &previous.owner_id, &previous.field)
                    .map_err(vault_failure)?
                    .map(|stored| stored.as_str().to_string())
                    .ok_or_else(|| {
                        error("not-found", "The saved password could not be read.")
                    })?,
            };
            (value, Some(previous))
        }
    };

    let entry = set_input(&origin, &field, &label, stored_username.as_deref(), password);
    engine::set_secret(entry).map_err(vault_failure)?;

    if let Some(previous) = previous {
        if previous.id != new_id {
            engine::global()
                .map_err(vault_failure)?
                .remove_secret(VaultModule::Browser, &previous.owner_id, &previous.field)
                .map_err(vault_failure)?;
        }
    }

    let entry = vault_entries()?
        .into_iter()
        .find(|entry| entry.id == new_id)
        .ok_or_else(|| {
            error(
                "internal",
                "The saved website credential could not be read back.",
            )
        })?;
    Ok(view_of(&entry))
}

/// Removes one account by its entry id.
pub fn remove(id: &str) -> Result<(), String> {
    let entry = find_entry(id)?;
    engine::global()
        .map_err(vault_failure)?
        .remove_secret(VaultModule::Browser, &entry.owner_id, &entry.field)
        .map_err(vault_failure)
}

/// The origin of one saved account, so the command can announce a removal.
pub fn origin_for_id(id: &str) -> Result<String, String> {
    find_entry(id).map(|entry| entry.owner_id)
}

/// Fills the login form of the tab with one saved account.
///
/// The tab is re-checked against the credential's origin first, and the secret
/// is read only after that check passed. The script is zeroized when it drops.
pub fn fill(app: &AppHandle, tab_id: &str, credential_id: &str) -> Result<(), String> {
    let webview = app
        .get_webview(&super::label_of(tab_id))
        .ok_or_else(|| error("not-found", format!("The tab '{tab_id}' has no webview.")))?;
    let current = webview.url().map_err(|cause| {
        error(
            "internal",
            format!("Failed to read the tab address: {cause}"),
        )
    })?;

    let entry = find_entry(credential_id)?;
    ensure_same_origin(current.as_str(), &entry.owner_id)?;

    let password = engine::secret(VaultModule::Browser, &entry.owner_id, &entry.field)
        .map_err(vault_failure)?
        .ok_or_else(|| error("not-found", "The saved password could not be read."))?;
    let username = entry.username.as_deref().filter(|name| !name.is_empty());

    let script = secret_text(fill_script(username, password.as_str()));
    webview.eval(script.as_str()).map_err(|cause| {
        error(
            "internal",
            format!("Failed to fill the login form: {cause}"),
        )
    })
}

/// The part of the fill script after the two injected values.
const FILL_SCRIPT_TAIL: &str = r#";
  const visible = (el) =>
    el && el.offsetParent !== null && !el.disabled && !el.readOnly;
  const inputs = [...document.querySelectorAll("input")].filter(visible);
  const set = (el, value) => {
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const before = (pw) =>
    inputs.filter((el) => inputs.indexOf(el) < inputs.indexOf(pw));
  const hint = (el) =>
    /user|email|login|account|phone/i.test(
      `${el.name} ${el.id} ${el.autocomplete} ${el.placeholder}`
    );
  const textish = (el) => ["text", "email", "tel", ""].includes(el.type);
  const pw = inputs.find((el) => el.type === "password");
  if (pw && pass) {
    const candidates = before(pw).filter(textish);
    const userField = [...candidates].reverse().find(hint) ?? candidates.at(-1);
    if (userField && user) set(userField, user);
    set(pw, pass);
    return;
  }
  if (!pw && user) {
    const userField = inputs.find((el) => textish(el) && hint(el));
    if (userField) set(userField, user);
  }
})();
"#;

/// Builds the self-executing script that writes one account into the page.
///
/// Both values are JSON string literals, so quotes and backslashes in them
/// cannot break out of the script. The script uses no Tauri API and never
/// submits a form.
fn fill_script(username: Option<&str>, password: &str) -> String {
    let user = username
        .filter(|name| !name.is_empty())
        .and_then(|name| serde_json::to_string(name).ok())
        .unwrap_or_else(|| "null".to_string());
    let pass = serde_json::to_string(password).unwrap_or_else(|_| "\"\"".to_string());

    let mut script = String::from("(() => {\n  const user = ");
    script.push_str(&user);
    script.push_str(";\n  const pass = ");
    script.push_str(&pass);
    script.push_str(FILL_SCRIPT_TAIL);
    script
}

// ------------------------------------------------------------------- CSV import

/// One parsed CSV record.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct CsvRow {
    fields: Vec<String>,
}

impl CsvRow {
    /// The field at `index`, or an empty string when the row is short.
    fn field(&self, index: usize) -> &str {
        self.fields.get(index).map(String::as_str).unwrap_or("")
    }
}

/// The parsed file, plus whether a limit stopped the parse early.
#[derive(Clone, Debug, Default)]
struct ParsedCsv {
    rows: Vec<CsvRow>,
    truncated: bool,
}

/// Incremental RFC 4180 parser state.
#[derive(Default)]
struct CsvParser {
    rows: Vec<CsvRow>,
    fields: Vec<String>,
    field: String,
    field_chars: usize,
    in_quotes: bool,
    field_started: bool,
    truncated: bool,
}

impl CsvParser {
    fn push_char(&mut self, character: char) {
        self.field_chars += 1;
        if self.field_chars > MAX_FIELD_CHARS {
            self.truncated = true;
            return;
        }
        self.field.push(character);
        self.field_started = true;
    }

    fn end_field(&mut self) {
        self.fields.push(std::mem::take(&mut self.field));
        self.field_chars = 0;
        self.field_started = false;
    }

    /// Ends the current record; `false` means the record cap stopped the parse.
    ///
    /// A blank line carries no data, so it is dropped here and never counts
    /// against the record cap.
    fn end_record(&mut self) -> bool {
        self.end_field();
        if self.fields.len() == 1 && self.fields[0].is_empty() {
            self.fields.clear();
            return true;
        }
        if self.rows.len() >= MAX_PARSED_ROWS {
            self.truncated = true;
            return false;
        }
        self.rows.push(CsvRow {
            fields: std::mem::take(&mut self.fields),
        });
        true
    }

    fn finish(&mut self) {
        if !self.truncated && (!self.field.is_empty() || !self.fields.is_empty()) {
            self.end_record();
        }
    }
}

/// Parses CSV text: UTF-8 (a BOM is allowed), RFC 4180 quoting, LF or CRLF.
///
/// A field longer than [`MAX_FIELD_CHARS`] or a file with more than
/// [`MAX_PARSED_ROWS`] records stops the parse and marks the result truncated;
/// whatever was parsed before the limit is kept.
fn parse_csv(text: &str) -> ParsedCsv {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut parser = CsvParser::default();
    let mut characters = text.chars().peekable();

    while let Some(character) = characters.next() {
        if parser.in_quotes {
            if character == '"' {
                if characters.peek() == Some(&'"') {
                    characters.next();
                    parser.push_char('"');
                } else {
                    parser.in_quotes = false;
                    parser.field_started = true;
                }
            } else {
                parser.push_char(character);
            }
        } else {
            match character {
                '"' if !parser.field_started => {
                    parser.in_quotes = true;
                    parser.field_started = true;
                }
                ',' => parser.end_field(),
                '\r' => {
                    if characters.peek() == Some(&'\n') {
                        characters.next();
                    }
                    if !parser.end_record() {
                        break;
                    }
                }
                '\n' => {
                    if !parser.end_record() {
                        break;
                    }
                }
                _ => parser.push_char(character),
            }
        }
        if parser.truncated {
            break;
        }
    }

    parser.finish();
    ParsedCsv {
        rows: parser.rows,
        truncated: parser.truncated,
    }
}

/// Which columns hold the account fields.
#[derive(Clone, Copy, Debug)]
struct Columns {
    url: usize,
    username: usize,
    password: usize,
    name: Option<usize>,
}

impl Columns {
    /// The layout of a headerless export: url, username, password.
    fn positional() -> Self {
        Self {
            url: 0,
            username: 1,
            password: 2,
            name: None,
        }
    }
}

/// Reads a header row into a column map, or `None` when it is not a header.
fn columns_of(row: &CsvRow) -> Option<Columns> {
    let mut url = None;
    let mut username = None;
    let mut password = None;
    let mut name = None;

    for (index, field) in row.fields.iter().enumerate() {
        let key = field.trim().to_ascii_lowercase();
        match key.as_str() {
            "url" | "origin" | "website" if url.is_none() => url = Some(index),
            "username" | "user" | "login" if username.is_none() => username = Some(index),
            "password" | "pass" if password.is_none() => password = Some(index),
            "name" if name.is_none() => name = Some(index),
            _ => {}
        }
    }

    Some(Columns {
        url: url?,
        username: username?,
        password: password?,
        name,
    })
}

/// The column map and the number of rows the header occupies.
fn header_of(rows: &[CsvRow]) -> Option<(Columns, usize)> {
    columns_of(rows.first()?).map(|columns| (columns, 1))
}

/// One account an import would write.
#[derive(Debug)]
struct PlannedRow {
    origin: String,
    field: String,
    username: Option<String>,
    label: String,
    password: String,
}

/// The report and the accounts a parsed file would write.
#[derive(Debug, Default)]
struct ImportPlan {
    report: CsvImportReport,
    rows: Vec<PlannedRow>,
}

/// Classifies every data row against the entries the vault already holds.
///
/// The order matters: an unusable URL, then an empty password, then a repeat
/// inside the file (first one wins), then an account the vault already has
/// (which is never overwritten).
fn plan_import(parsed: &ParsedCsv, existing: &HashSet<(String, String)>) -> ImportPlan {
    let (columns, skip) =
        header_of(&parsed.rows).unwrap_or_else(|| (Columns::positional(), 0));
    let mut report = CsvImportReport {
        truncated: parsed.truncated,
        ..Default::default()
    };
    let mut seen: HashSet<(String, String)> = HashSet::new();
    let mut rows: Vec<PlannedRow> = Vec::new();

    for row in parsed.rows.iter().skip(skip) {
        if report.total as usize >= MAX_RECORDS {
            report.truncated = true;
            break;
        }
        report.total += 1;

        let origin = match origin_of(row.field(columns.url).trim()) {
            Some(origin) => origin,
            None => {
                report.invalid_url += 1;
                continue;
            }
        };

        let username = row.field(columns.username).trim();
        let password = row.field(columns.password);
        if password.is_empty() || password.chars().count() > MAX_PASSWORD_CHARS {
            report.invalid_row += 1;
            continue;
        }

        let field = field_for(username);
        let key = (origin.clone(), field.clone());
        if !seen.insert(key.clone()) {
            report.duplicate_in_file += 1;
            continue;
        }
        if existing.contains(&key) {
            report.already_present += 1;
            continue;
        }

        let name = columns.name.map(|index| row.field(index)).unwrap_or("");
        rows.push(PlannedRow {
            label: label_for(&origin, name),
            origin,
            field,
            username: (!username.is_empty()).then(|| username.to_string()),
            password: password.to_string(),
        });
    }

    report.imported = rows.len() as u32;
    ImportPlan { report, rows }
}

/// Reads and validates the CSV file an import was asked to load.
fn read_csv(path: &Path) -> Result<String, String> {
    let metadata = std::fs::metadata(path)
        .map_err(|_| error("invalid-input", "The CSV file could not be read."))?;
    if !metadata.is_file() {
        return Err(error("invalid-input", "The CSV path is not a file."));
    }
    if metadata.len() > MAX_FILE_BYTES {
        return Err(error(
            "invalid-input",
            "The CSV file is larger than 10 MiB.",
        ));
    }
    let is_csv = path
        .extension()
        .and_then(|value| value.to_str())
        .map(|value| value.eq_ignore_ascii_case("csv"))
        .unwrap_or(false);
    if !is_csv {
        return Err(error("invalid-input", "The file is not a CSV file."));
    }

    let bytes = std::fs::read(path)
        .map_err(|_| error("invalid-input", "The CSV file could not be read."))?;
    String::from_utf8(bytes)
        .map_err(|_| error("invalid-input", "The CSV file is not valid UTF-8."))
}

/// Imports accounts from a CSV export, without overwriting existing entries.
pub fn import_csv(path: &Path) -> Result<CsvImportReport, String> {
    import_csv_with_origins(path).map(|(report, _)| report)
}

/// Imports a CSV export and reports the origins it wrote to.
///
/// The whole batch is one `set_many` call, so a failure leaves the vault as it
/// was. The origins are deduplicated and sorted for the change event.
pub fn import_csv_with_origins(
    path: &Path,
) -> Result<(CsvImportReport, Vec<String>), String> {
    let text = read_csv(path)?;
    let parsed = parse_csv(&text);

    let existing: HashSet<(String, String)> = vault_entries()?
        .into_iter()
        .filter(|entry| entry.module == VaultModule::Browser)
        .map(|entry| (entry.owner_id, entry.field))
        .collect();
    let plan = plan_import(&parsed, &existing);

    let mut origins: Vec<String> = plan.rows.iter().map(|row| row.origin.clone()).collect();
    origins.sort();
    origins.dedup();

    if !plan.rows.is_empty() {
        let inputs: Vec<VaultSetInput> = plan
            .rows
            .into_iter()
            .map(|row| {
                set_input(
                    &row.origin,
                    &row.field,
                    &row.label,
                    row.username.as_deref(),
                    row.password,
                )
            })
            .collect();
        engine::set_many(inputs).map_err(vault_failure)?;
    }

    Ok((plan.report, origins))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan_for(text: &str, existing: &[(&str, &str)]) -> ImportPlan {
        let existing: HashSet<(String, String)> = existing
            .iter()
            .map(|(origin, field)| (origin.to_string(), field.to_string()))
            .collect();
        plan_import(&parse_csv(text), &existing)
    }

    #[test]
    fn origin_omits_the_default_port_and_keeps_the_path_out() {
        assert_eq!(
            origin_of("https://example.com:443/login?next=1").as_deref(),
            Some("https://example.com")
        );
        assert_eq!(
            origin_of("http://example.com:80/a").as_deref(),
            Some("http://example.com")
        );
    }

    #[test]
    fn origin_keeps_a_non_default_port() {
        assert_eq!(
            origin_of("http://localhost:3000/a").as_deref(),
            Some("http://localhost:3000")
        );
    }

    #[test]
    fn origin_lowercases_the_host() {
        assert_eq!(
            origin_of("https://Example.COM/Path").as_deref(),
            Some("https://example.com")
        );
    }

    #[test]
    fn origin_keeps_the_brackets_of_an_ipv6_host() {
        assert_eq!(
            origin_of("http://[::1]:8080/x").as_deref(),
            Some("http://[::1]:8080")
        );
    }

    #[test]
    fn origin_rejects_other_schemes_and_unparsable_urls() {
        assert_eq!(origin_of("ftp://example.com"), None);
        assert_eq!(origin_of("file:///C:/secret.txt"), None);
        assert_eq!(origin_of("not a url"), None);
        assert_eq!(origin_of(""), None);
    }

    #[test]
    fn field_without_a_username_is_the_bare_password_field() {
        assert_eq!(field_for(""), "password");
    }

    #[test]
    fn field_with_a_username_adds_it_verbatim() {
        assert_eq!(field_for("alice"), "password:alice");
        assert_eq!(field_for("a:b"), "password:a:b");
        assert_eq!(field_for("alice smith"), "password:alice smith");
    }

    #[test]
    fn entry_id_matches_the_module_owner_and_field() {
        assert_eq!(
            entry_id(VaultModule::Browser, "https://example.com", &field_for("alice")),
            "browser:https://example.com:password:alice"
        );
    }

    #[test]
    fn accounts_on_one_origin_get_distinct_ids() {
        let origin = "https://example.com";
        let alice = entry_id(VaultModule::Browser, origin, &field_for("alice"));
        let bob = entry_id(VaultModule::Browser, origin, &field_for("bob"));
        let password_only = entry_id(VaultModule::Browser, origin, &field_for(""));

        assert_ne!(alice, bob);
        assert_ne!(alice, password_only);
        assert_ne!(bob, password_only);
        assert_eq!(password_only, "browser:https://example.com:password");
    }

    #[test]
    fn csv_imports_two_accounts_on_the_same_origin() {
        let plan = plan_for(
            "url,username,password\nhttps://a.com,alice,one\nhttps://a.com,bob,two\n",
            &[],
        );

        assert_eq!(plan.report.imported, 2);
        assert_eq!(plan.report.duplicate_in_file, 0);
        assert_eq!(plan.rows[0].field, "password:alice");
        assert_eq!(plan.rows[1].field, "password:bob");
        assert_ne!(
            entry_id(
                VaultModule::Browser,
                &plan.rows[0].origin,
                &plan.rows[0].field
            ),
            entry_id(
                VaultModule::Browser,
                &plan.rows[1].origin,
                &plan.rows[1].field
            )
        );
    }

    #[test]
    fn a_blank_label_falls_back_to_the_host() {
        assert_eq!(label_for("https://example.com", "  "), "example.com");
        assert_eq!(label_for("http://localhost:3000", ""), "localhost");
        assert_eq!(label_for("https://example.com", " Work "), "Work");
    }

    #[test]
    fn same_origin_is_accepted() {
        assert!(ensure_same_origin(
            "https://example.com/login?next=1",
            "https://example.com"
        )
        .is_ok());
        assert!(ensure_same_origin("http://localhost:3000/a", "http://localhost:3000").is_ok());
    }

    #[test]
    fn same_origin_rejects_a_different_scheme_or_port() {
        let failure =
            ensure_same_origin("http://example.com/login", "https://example.com").unwrap_err();
        let parsed: serde_json::Value = serde_json::from_str(&failure).unwrap();
        assert_eq!(parsed["code"], "origin-mismatch");

        let failure = ensure_same_origin("https://example.com:8443/login", "https://example.com")
            .unwrap_err();
        let parsed: serde_json::Value = serde_json::from_str(&failure).unwrap();
        assert_eq!(parsed["code"], "origin-mismatch");
    }

    #[test]
    fn a_different_origin_is_refused() {
        for url in [
            "http://example.com",
            "https://example.com:8443",
            "https://evil.com",
            "not a url",
            "",
        ] {
            let failure = ensure_same_origin(url, "https://example.com").unwrap_err();
            let parsed: serde_json::Value = serde_json::from_str(&failure).unwrap();
            assert_eq!(parsed["code"], "origin-mismatch", "{url}");
        }
    }

    #[test]
    fn the_fill_script_embeds_json_literals_and_no_tauri_api() {
        let script = fill_script(Some("a\"b"), "p\\w\"d");
        assert!(script.contains(r#"const user = "a\"b";"#));
        assert!(script.contains(r#"const pass = "p\\w\"d";"#));
        assert!(!script.contains("__TAURI"));
        assert!(!script.contains("submit("));
    }

    #[test]
    fn a_missing_username_is_injected_as_null() {
        let script = fill_script(None, "secret");
        assert!(script.contains("const user = null;"));
    }

    #[test]
    fn csv_reads_chrome_edge_and_firefox_headers() {
        for text in [
            "name,url,username,password\nWork,https://a.com,alice,one\n",
            "name,url,username,password,note\nWork,https://a.com,alice,one,x\n",
            "url,username,password\nhttps://a.com,alice,one\n",
        ] {
            let plan = plan_for(text, &[]);
            assert_eq!(plan.report.total, 1, "{text}");
            assert_eq!(plan.report.imported, 1, "{text}");
            assert_eq!(plan.rows[0].origin, "https://a.com");
            assert_eq!(plan.rows[0].field, "password:alice");
            assert_eq!(plan.rows[0].password, "one");
        }
    }

    #[test]
    fn csv_without_a_header_uses_the_first_three_columns() {
        let plan = plan_for("https://a.com,alice,one\n", &[]);
        assert_eq!(plan.report.imported, 1);
        assert_eq!(plan.rows[0].username.as_deref(), Some("alice"));
        assert_eq!(plan.rows[0].label, "a.com");
    }

    #[test]
    fn csv_keeps_commas_inside_quotes() {
        let plan = plan_for("url,username,password\nhttps://a.com,\"alice,smith\",\"p,w\"\n", &[]);
        assert_eq!(plan.rows[0].field, "password:alice,smith");
        assert_eq!(plan.rows[0].password, "p,w");
    }

    #[test]
    fn csv_keeps_newlines_inside_quotes() {
        let plan = plan_for(
            "url,username,password\nhttps://a.com,alice,\"line1\nline2\"\n",
            &[],
        );
        assert_eq!(plan.report.imported, 1);
        assert_eq!(plan.rows[0].password, "line1\nline2");
    }

    #[test]
    fn csv_unescapes_double_quotes() {
        let plan = plan_for(
            "url,username,password\nhttps://a.com,alice,\"say \"\"hi\"\"\"\n",
            &[],
        );
        assert_eq!(plan.rows[0].password, "say \"hi\"");
    }

    #[test]
    fn csv_handles_crlf_and_a_bom() {
        let plan = plan_for(
            "\u{feff}url,username,password\r\nhttps://a.com,alice,one\r\n",
            &[],
        );
        assert_eq!(plan.report.total, 1);
        assert_eq!(plan.rows[0].password, "one");
    }

    #[test]
    fn csv_counts_a_short_row_as_invalid() {
        let plan = plan_for("url,username,password\nhttps://a.com\n", &[]);
        assert_eq!(plan.report.total, 1);
        assert_eq!(plan.report.invalid_row, 1);
        assert_eq!(plan.report.imported, 0);
    }

    #[test]
    fn csv_rejects_an_invalid_url_and_an_empty_password() {
        let plan = plan_for(
            "url,username,password\nnot a url,alice,one\nhttps://a.com,alice,\n",
            &[],
        );
        assert_eq!(plan.report.invalid_url, 1);
        assert_eq!(plan.report.invalid_row, 1);
        assert_eq!(plan.report.imported, 0);
    }

    #[test]
    fn csv_keeps_the_first_of_a_duplicate_pair() {
        let plan = plan_for(
            "url,username,password\nhttps://a.com,alice,first\nhttps://a.com,alice,second\n",
            &[],
        );
        assert_eq!(plan.report.duplicate_in_file, 1);
        assert_eq!(plan.rows.len(), 1);
        assert_eq!(plan.rows[0].password, "first");
    }

    #[test]
    fn csv_counts_every_outcome() {
        let text = "\
url,username,password
https://a.com,alice,one
https://b.com,bob,two
https://c.com,carol,three
https://a.com,alice,again
https://d.com,dan,four
https://e.com,eve,five
ftp://f.com,frank,six
https://g.com,grace,
";
        let plan = plan_for(
            text,
            &[
                ("https://d.com", "password:dan"),
                ("https://e.com", "password:eve"),
            ],
        );

        assert_eq!(plan.report.total, 8);
        assert_eq!(plan.report.imported, 3);
        assert_eq!(plan.report.duplicate_in_file, 1);
        assert_eq!(plan.report.already_present, 2);
        assert_eq!(plan.report.invalid_url, 1);
        assert_eq!(plan.report.invalid_row, 1);
        assert!(!plan.report.truncated);
        assert_eq!(plan.rows.len(), 3);
    }

    #[test]
    fn a_repeat_of_an_existing_account_is_counted_twice() {
        // The first row is an account the vault already has; the second repeats
        // it inside the file. Both outcomes count, and neither overwrites.
        let plan = plan_for(
            "url,username,password\nhttps://a.com,alice,one\nhttps://a.com,alice,two\n",
            &[("https://a.com", "password:alice")],
        );

        assert_eq!(plan.report.total, 2);
        assert_eq!(plan.report.already_present, 1);
        assert_eq!(plan.report.duplicate_in_file, 1);
        assert_eq!(plan.report.imported, 0);
        assert!(plan.rows.is_empty());
    }

    #[test]
    fn csv_accepts_a_field_exactly_at_the_limit() {
        let username = "x".repeat(MAX_FIELD_CHARS);
        let text = format!("https://a.com,{username},one\n");
        let plan = plan_for(&text, &[]);

        assert!(!plan.report.truncated);
        assert_eq!(plan.report.imported, 1);
        assert_eq!(
            plan.rows[0].username.as_deref().unwrap().len(),
            MAX_FIELD_CHARS
        );
    }

    #[test]
    fn csv_rejects_a_password_over_the_password_limit() {
        let text = format!(
            "url,username,password\nhttps://a.com,alice,{}\n",
            "x".repeat(MAX_PASSWORD_CHARS + 1)
        );
        let plan = plan_for(&text, &[]);

        assert_eq!(plan.report.invalid_row, 1);
        assert_eq!(plan.report.imported, 0);
    }

    #[test]
    fn csv_file_limits_and_encoding_are_enforced() {
        let directory = std::env::temp_dir();
        let stamp = std::process::id();

        let oversized = directory.join(format!("wingharness-csv-oversized-{stamp}.csv"));
        let file = std::fs::File::create(&oversized).unwrap();
        // A sparse file reaches the size check without writing 10 MiB.
        file.set_len(MAX_FILE_BYTES + 1).unwrap();
        drop(file);
        let failure = read_csv(&oversized).unwrap_err();
        let parsed: serde_json::Value = serde_json::from_str(&failure).unwrap();
        assert_eq!(parsed["code"], "invalid-input");
        std::fs::remove_file(&oversized).ok();

        let binary = directory.join(format!("wingharness-csv-binary-{stamp}.csv"));
        std::fs::write(&binary, [0xff, 0xfe, 0x00]).unwrap();
        let failure = read_csv(&binary).unwrap_err();
        let parsed: serde_json::Value = serde_json::from_str(&failure).unwrap();
        assert_eq!(parsed["code"], "invalid-input");
        std::fs::remove_file(&binary).ok();

        let wrong_extension = directory.join(format!("wingharness-csv-{stamp}.txt"));
        std::fs::write(&wrong_extension, "url,username,password\n").unwrap();
        let failure = read_csv(&wrong_extension).unwrap_err();
        let parsed: serde_json::Value = serde_json::from_str(&failure).unwrap();
        assert_eq!(parsed["code"], "invalid-input");
        std::fs::remove_file(&wrong_extension).ok();
    }

    #[test]
    fn csv_stops_at_the_field_limit() {
        let text = format!("https://a.com,alice,{}\n", "x".repeat(MAX_FIELD_CHARS + 1));
        let plan = plan_for(&text, &[]);
        assert!(plan.report.truncated);
        assert_eq!(plan.report.total, 0);
    }

    #[test]
    fn csv_stops_at_the_record_limit() {
        let mut text = String::from("url,username,password\n");
        for index in 0..MAX_RECORDS + 1 {
            text.push_str(&format!("https://e{index}.com,user{index},pass\n"));
        }

        let plan = plan_for(&text, &[]);
        assert!(plan.report.truncated);
        assert_eq!(plan.report.total, MAX_RECORDS as u32);
        assert_eq!(plan.report.imported, MAX_RECORDS as u32);
    }

    #[test]
    fn a_trailing_blank_line_does_not_count_as_a_record() {
        let mut text = String::from("url,username,password\n");
        for index in 0..MAX_RECORDS {
            text.push_str(&format!("https://e{index}.com,user{index},pass\n"));
        }
        text.push('\n');

        let plan = plan_for(&text, &[]);
        assert!(!plan.report.truncated);
        assert_eq!(plan.report.total, MAX_RECORDS as u32);
    }

    #[test]
    #[ignore = "needs a running app window with a live tab webview"]
    fn fill_reaches_a_live_login_form() {
        // The unit suite cannot build a webview. The manual checklist in
        // plan.2 §6.3 exercises this path against a real login page.
    }
}
