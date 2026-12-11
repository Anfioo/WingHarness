//! JSONC helpers for shared agent config files.
//!
//! OpenCode's config accepts `//` line comments, `/* */` block comments and
//! trailing commas (`opencode.jsonc`). The helpers here make the readers
//! tolerant of that syntax and let a writer rewrite one managed object without
//! reformatting the rest of the document.
//!
//! Tolerant parsing is applied to every JSON config, not only to files with a
//! `.jsonc` extension: JSONC is a superset of JSON, so a strict document parses
//! identically, and a `.json` file a user hand-edited with a comment no longer
//! blocks the merge. Writing splices any existing document whose structure can
//! be followed, so a comment in a plain `.json` file survives too.

use serde_json::Value;

/// Return the document with comments and trailing commas replaced by spaces.
///
/// The result has exactly the same byte length as the input, so an offset found
/// in the cleaned text is also valid in the original document. Comment markers
/// inside a string (`"http://…"`) are left alone.
pub(crate) fn strip_jsonc(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = bytes.to_vec();
    let mut index = 0;
    let mut in_string = false;

    while index < bytes.len() {
        let byte = bytes[index];
        if in_string {
            if byte == b'\\' {
                // Skip the escaped byte; a trailing backslash just ends the loop.
                index += 2;
                continue;
            }
            if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }

        match byte {
            b'"' => {
                in_string = true;
                index += 1;
            }
            b'/' if bytes.get(index + 1) == Some(&b'/') => {
                out[index] = b' ';
                out[index + 1] = b' ';
                index += 2;
                while index < bytes.len() && !matches!(bytes[index], b'\n' | b'\r') {
                    out[index] = b' ';
                    index += 1;
                }
            }
            b'/' if bytes.get(index + 1) == Some(&b'*') => {
                out[index] = b' ';
                out[index + 1] = b' ';
                index += 2;
                while index < bytes.len() {
                    if bytes[index] == b'*' && bytes.get(index + 1) == Some(&b'/') {
                        out[index] = b' ';
                        out[index + 1] = b' ';
                        index += 2;
                        break;
                    }
                    if !matches!(bytes[index], b'\n' | b'\r') {
                        out[index] = b' ';
                    }
                    index += 1;
                }
            }
            _ => index += 1,
        }
    }

    remove_trailing_commas(&mut out);
    String::from_utf8(out).expect("JSONC stripping keeps the input valid UTF-8")
}

fn remove_trailing_commas(bytes: &mut [u8]) {
    let mut index = 0;
    let mut in_string = false;
    while index < bytes.len() {
        let byte = bytes[index];
        if in_string {
            if byte == b'\\' {
                index += 2;
                continue;
            }
            if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }
        if byte == b'"' {
            in_string = true;
            index += 1;
            continue;
        }
        if byte == b',' {
            let mut next = index + 1;
            while next < bytes.len() && matches!(bytes[next], b' ' | b'\t' | b'\r' | b'\n') {
                next += 1;
            }
            if next < bytes.len() && matches!(bytes[next], b'}' | b']') {
                bytes[index] = b' ';
            }
        }
        index += 1;
    }
}

/// Parse a JSON or JSONC document.
pub(crate) fn parse_value(input: &str) -> Result<Value, serde_json::Error> {
    serde_json::from_str(&strip_jsonc(input))
}

fn splice_at(
    input: &str,
    cleaned: &str,
    from: usize,
    to: usize,
    path: &[&str],
    value: &Value,
) -> Option<String> {
    let (key, rest) = path.split_first()?;
    let object = scan_object(cleaned, from, to)?;
    match object.members.iter().find(|member| member.name == *key) {
        Some(member) if rest.is_empty() => {
            let indent = line_indent(input, member.value_start);
            let rendered = render_value(value, &indent);
            Some(format!(
                "{}{}{}",
                &input[..member.value_start],
                rendered,
                &input[member.value_end..]
            ))
        }
        Some(member) => {
            let inner = splice_at(
                &input[member.value_start..member.value_end],
                &cleaned[member.value_start..member.value_end],
                0,
                member.value_end - member.value_start,
                rest,
                value,
            )?;
            Some(format!(
                "{}{}{}",
                &input[..member.value_start],
                inner,
                &input[member.value_end..]
            ))
        }
        None if rest.is_empty() => insert_member(input, &object, key, value),
        None => {
            // Create the missing container as `{ rest[0]: { rest[1]: … value } }`.
            let mut wrapped = value.clone();
            for segment in rest.iter().rev() {
                let mut map = serde_json::Map::new();
                map.insert((*segment).to_string(), wrapped);
                wrapped = Value::Object(map);
            }
            insert_member(input, &object, key, &wrapped)
        }
    }
}

struct ObjectScan {
    members: Vec<Member>,
    open: usize,
    close: usize,
}

struct Member {
    name: String,
    key_start: usize,
    value_start: usize,
    value_end: usize,
}

/// Scan the object that starts at `from` (after whitespace) and ends before
/// `to`. Offsets refer to `cleaned`, which is byte-identical to the original.
fn scan_object(cleaned: &str, from: usize, to: usize) -> Option<ObjectScan> {
    let bytes = cleaned.as_bytes();
    let mut cursor = Cursor { bytes, pos: from };
    cursor.skip_whitespace();
    let open = cursor.pos;
    if open >= to || cursor.peek()? != b'{' {
        return None;
    }
    cursor.pos += 1;

    let mut members = Vec::new();
    loop {
        cursor.skip_whitespace();
        if cursor.pos >= to {
            return None;
        }
        if cursor.peek()? == b'}' {
            return Some(ObjectScan {
                members,
                open,
                close: cursor.pos,
            });
        }
        let key_start = cursor.pos;
        cursor.parse_string()?;
        let key_text = cleaned.get(key_start..cursor.pos)?;
        let key: String = serde_json::from_str(key_text).ok()?;
        cursor.skip_whitespace();
        if cursor.peek()? != b':' {
            return None;
        }
        cursor.pos += 1;
        cursor.skip_whitespace();
        let value_start = cursor.pos;
        cursor.skip_value()?;
        members.push(Member {
            name: key,
            key_start,
            value_start,
            value_end: cursor.pos,
        });
        cursor.skip_whitespace();
        match cursor.peek()? {
            b',' => cursor.pos += 1,
            b'}' => {
                return Some(ObjectScan {
                    members,
                    open,
                    close: cursor.pos,
                });
            }
            _ => return None,
        }
    }
}

/// Insert `key: value` into an already-scanned object, matching the
/// indentation of its first member.
fn insert_member(input: &str, object: &ObjectScan, key: &str, value: &Value) -> Option<String> {
    let indent = match object.members.first() {
        Some(member) => line_indent(input, member.key_start),
        None => format!("{}  ", line_indent(input, object.open)),
    };
    let rendered = render_value(value, &indent);
    let mut out = String::with_capacity(input.len() + rendered.len() + key.len() + 8);

    if object.members.is_empty() {
        let outer = line_indent(input, object.open);
        out.push_str(&input[..object.open + 1]);
        out.push('\n');
        out.push_str(&indent);
        out.push_str(&quote_key(key));
        out.push_str(": ");
        out.push_str(&rendered);
        out.push('\n');
        out.push_str(&outer);
        out.push_str(&input[object.close..]);
        return Some(out);
    }

    // Insert after the last member value, before any trailing comma or
    // whitespace that precedes the closing brace.
    let insert_at = object.members.last().map(|member| member.value_end)?;
    out.push_str(&input[..insert_at]);
    out.push(',');
    out.push('\n');
    out.push_str(&indent);
    out.push_str(&quote_key(key));
    out.push_str(": ");
    out.push_str(&rendered);
    out.push_str(&input[insert_at..]);
    Some(out)
}

/// Rewrite the object at `path` entry by entry, the way OpenCode's own writer
/// does: kept entries keep the text around them (including comments), changed
/// values are re-rendered, missing names are appended, and names absent from
/// `entries` are removed.
///
/// Returns `None` when the structure cannot be followed, so the caller can fall
/// back to a full rewrite.
pub(crate) fn splice_object_entries(
    input: &str,
    path: &[&str],
    entries: &std::collections::BTreeMap<String, Value>,
) -> Option<String> {
    let cleaned = strip_jsonc(input);
    let (key, parents) = path.split_last()?;
    let mut object = scan_object(&cleaned, 0, input.len())?;

    for segment in parents {
        let Some(member) = object.members.iter().find(|member| member.name == *segment) else {
            // The container is missing; let `splice_at` create it.
            let value = entries_object(entries);
            return splice_at(input, &cleaned, 0, input.len(), path, &value);
        };
        object = scan_object(&cleaned, member.value_start, member.value_end)?;
    }

    match object.members.iter().find(|member| member.name == *key) {
        Some(member) => {
            let target = scan_object(&cleaned, member.value_start, member.value_end)?;
            rewrite_entries(input, &target, entries)
        }
        None => {
            let value = entries_object(entries);
            insert_member(input, &object, key, &value)
        }
    }
}

fn entries_object(entries: &std::collections::BTreeMap<String, Value>) -> Value {
    Value::Object(
        entries
            .iter()
            .map(|(name, value)| (name.clone(), value.clone()))
            .collect(),
    )
}

fn rewrite_entries(
    input: &str,
    object: &ObjectScan,
    entries: &std::collections::BTreeMap<String, Value>,
) -> Option<String> {
    let indent = match object.members.first() {
        Some(member) => line_indent(input, member.key_start),
        None => format!("{}  ", line_indent(input, object.open)),
    };
    let mut out = String::with_capacity(input.len());
    out.push_str(&input[..object.open + 1]);

    let mut written = 0usize;
    let mut previous_end = object.open + 1;
    for member in &object.members {
        let gap = &input[previous_end..member.key_start];
        previous_end = member.value_end;
        let Some(value) = entries.get(&member.name) else {
            // Drop the entry together with the text that precedes it.
            continue;
        };
        if written > 0 {
            out.push(',');
        }
        out.push_str(&strip_separator_commas(gap));
        out.push_str(&input[member.key_start..member.value_start]);
        let raw = &input[member.value_start..member.value_end];
        if parse_value(raw).ok().as_ref() == Some(value) {
            // Unchanged entries keep their exact bytes (and any comments).
            out.push_str(raw);
        } else {
            out.push_str(&render_value(value, &indent));
        }
        written += 1;
    }

    for (name, value) in entries {
        if object.members.iter().any(|member| member.name == *name) {
            continue;
        }
        if written > 0 {
            out.push(',');
        }
        out.push('\n');
        out.push_str(&indent);
        out.push_str(&quote_key(name));
        out.push_str(": ");
        out.push_str(&render_value(value, &indent));
        written += 1;
    }

    match object.members.last() {
        Some(last) if entries.contains_key(&last.name) => {
            // The last entry survived: keep its trailing comma and the comments
            // between it and the closing brace.
            out.push_str(&input[last.value_end..object.close + 1]);
        }
        _ => {
            out.push('\n');
            out.push_str(&line_indent(input, object.open));
            out.push('}');
        }
    }
    // Everything after the rewritten object (the rest of the document) is
    // untouched.
    out.push_str(&input[object.close + 1..]);
    Some(out)
}

/// Remove the commas that separate entries from a gap, leaving comment text
/// (including commas inside comments) untouched.
fn strip_separator_commas(gap: &str) -> String {
    let mut out = String::with_capacity(gap.len());
    let mut rest = gap;
    while let Some(index) = rest.find(['/', ',']) {
        let (before, after) = rest.split_at(index);
        out.push_str(before);
        let bytes = after.as_bytes();
        if bytes[0] == b',' {
            rest = &after[1..];
        } else if bytes.get(1) == Some(&b'/') {
            let end = after.find(['\n', '\r']).unwrap_or(after.len());
            out.push_str(&after[..end]);
            rest = &after[end..];
        } else if bytes.get(1) == Some(&b'*') {
            let end = after
                .find("*/")
                .map(|offset| offset + 2)
                .unwrap_or(after.len());
            out.push_str(&after[..end]);
            rest = &after[end..];
        } else {
            out.push('/');
            rest = &after[1..];
        }
    }
    out.push_str(rest);
    out
}

struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl Cursor<'_> {
    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn skip_whitespace(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.pos += 1;
        }
    }

    fn parse_string(&mut self) -> Option<()> {
        if self.peek()? != b'"' {
            return None;
        }
        self.pos += 1;
        loop {
            let byte = self.peek()?;
            self.pos += 1;
            match byte {
                b'\\' => self.pos += 1,
                b'"' => return Some(()),
                _ => {}
            }
        }
    }

    fn skip_value(&mut self) -> Option<()> {
        self.skip_whitespace();
        match self.peek()? {
            b'"' => self.parse_string(),
            b'{' => {
                self.pos += 1;
                self.skip_whitespace();
                if self.peek()? == b'}' {
                    self.pos += 1;
                    return Some(());
                }
                loop {
                    self.skip_whitespace();
                    self.parse_string()?;
                    self.skip_whitespace();
                    if self.peek()? != b':' {
                        return None;
                    }
                    self.pos += 1;
                    self.skip_value()?;
                    self.skip_whitespace();
                    match self.peek()? {
                        b',' => self.pos += 1,
                        b'}' => {
                            self.pos += 1;
                            return Some(());
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                self.skip_whitespace();
                if self.peek()? == b']' {
                    self.pos += 1;
                    return Some(());
                }
                loop {
                    self.skip_value()?;
                    self.skip_whitespace();
                    match self.peek()? {
                        b',' => self.pos += 1,
                        b']' => {
                            self.pos += 1;
                            return Some(());
                        }
                        _ => return None,
                    }
                }
            }
            _ => {
                // A number or `true` / `false` / `null`.
                let start = self.pos;
                while let Some(byte) = self.peek() {
                    if matches!(byte, b',' | b'}' | b']' | b' ' | b'\t' | b'\r' | b'\n') {
                        break;
                    }
                    self.pos += 1;
                }
                if self.pos == start { None } else { Some(()) }
            }
        }
    }
}

/// Indentation of the line containing `at`.
fn line_indent(input: &str, at: usize) -> String {
    let bytes = input.as_bytes();
    let mut start = at.min(bytes.len());
    while start > 0 && !matches!(bytes[start - 1], b'\n' | b'\r') {
        start -= 1;
    }
    let mut end = start;
    while end < bytes.len() && matches!(bytes[end], b' ' | b'\t') {
        end += 1;
    }
    input.get(start..end).unwrap_or_default().to_string()
}

fn quote_key(key: &str) -> String {
    serde_json::to_string(key).unwrap_or_else(|_| "\"\"".to_string())
}

/// Pretty-print a value and align every line after the first with `indent`,
/// matching what OpenCode's own writer emits (multi-line arrays, 2-space
/// nesting).
fn render_value(value: &Value, indent: &str) -> String {
    let pretty = serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_string());
    let mut out = String::with_capacity(pretty.len());
    for (index, line) in pretty.split('\n').enumerate() {
        if index > 0 {
            out.push('\n');
            out.push_str(indent);
        }
        out.push_str(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_comments_trailing_commas_and_url_strings() {
        let raw = r#"{
  // a line comment
  "url": "http://localhost:3111/mcp", /* a block comment */
  "items": [1, 2,],
}"#;
        let value = parse_value(raw).unwrap();
        assert_eq!(value["url"], "http://localhost:3111/mcp");
        assert_eq!(value["items"], serde_json::json!([1, 2]));
    }

    fn entries(value: serde_json::Value) -> std::collections::BTreeMap<String, Value> {
        match value {
            Value::Object(map) => map.into_iter().collect(),
            _ => panic!("entries must be an object"),
        }
    }

    #[test]
    fn entry_splice_replaces_the_managed_object() {
        let raw = "{\n  // keep me\n  \"model\": \"x\",\n  \"mcp\": {\n    \"old\": {}\n  }\n}\n";
        let entries = entries(serde_json::json!({"new": {"type": "local"}}));
        let out = splice_object_entries(raw, &["mcp"], &entries).unwrap();
        assert!(out.contains("// keep me"), "{out}");
        assert!(out.contains("\"model\": \"x\""), "{out}");
        assert!(!out.contains("\"old\""), "{out}");
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["new"]["type"], "local");
        assert_eq!(parsed["model"], "x");
    }

    #[test]
    fn entry_splice_keeps_siblings_of_the_managed_object() {
        let raw = "{\n  // top\n  \"mcp\": {\n    \"timeout\": { \"startup\": 45000 },\n    \"servers\": {\n      \"old\": {}\n    }\n  },\n  \"model\": \"x\"\n}\n";
        let entries = entries(serde_json::json!({"new": {"type": "local"}}));
        let out = splice_object_entries(raw, &["mcp", "servers"], &entries).unwrap();
        assert!(out.contains("// top"), "{out}");
        assert!(out.contains("\"timeout\""), "{out}");
        assert!(out.contains("\"model\""), "{out}");
        assert!(!out.contains("\"old\""), "{out}");
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["servers"]["new"]["type"], "local");
        assert_eq!(parsed["mcp"]["timeout"]["startup"], 45000);
    }

    #[test]
    fn entry_splice_keeps_comments_between_servers() {
        let raw = "{\n  \"mcp\": {\n    \"servers\": {\n      // keep inside servers\n      \"a\": { \"type\": \"local\", \"command\": [\"a\"] },\n      \"b\": { \"type\": \"local\", \"command\": [\"b\"] }\n    }\n  }\n}\n";
        let mut entries = std::collections::BTreeMap::new();
        entries.insert(
            "a".to_string(),
            serde_json::json!({"type": "local", "command": ["a"]}),
        );
        entries.insert(
            "c".to_string(),
            serde_json::json!({"type": "local", "command": ["c"]}),
        );
        let out = splice_object_entries(raw, &["mcp", "servers"], &entries).unwrap();
        assert!(out.contains("// keep inside servers"), "{out}");
        assert!(!out.contains("\"b\""), "{out}");
        let parsed = parse_value(&out).unwrap();
        assert_eq!(
            parsed["mcp"]["servers"]["a"]["command"],
            serde_json::json!(["a"])
        );
        assert_eq!(
            parsed["mcp"]["servers"]["c"]["command"],
            serde_json::json!(["c"])
        );
        assert!(parsed["mcp"]["servers"].get("b").is_none());
    }

    #[test]
    fn entry_splice_keeps_comments_around_mcp() {
        let raw = "{\n  // top\n  \"mcp\": {\n    // inside mcp\n    \"timeout\": { \"startup\": 45000 },\n    \"servers\": {}\n  }\n}\n";
        let mut entries = std::collections::BTreeMap::new();
        entries.insert("s".to_string(), serde_json::json!({"type": "local"}));
        let out = splice_object_entries(raw, &["mcp", "servers"], &entries).unwrap();
        assert!(out.contains("// top"), "{out}");
        assert!(out.contains("// inside mcp"), "{out}");
        assert!(out.contains("45000"), "{out}");
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["servers"]["s"]["type"], "local");
    }

    #[test]
    fn entry_splice_creates_a_missing_container() {
        let raw = "{\n  \"model\": \"x\"\n}\n";
        let mut entries = std::collections::BTreeMap::new();
        entries.insert("s".to_string(), serde_json::json!({"type": "local"}));
        let out = splice_object_entries(raw, &["mcp", "servers"], &entries).unwrap();
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["servers"]["s"]["type"], "local");
        assert_eq!(parsed["model"], "x");
    }

    #[test]
    fn entry_splice_inserts_a_missing_top_level_key() {
        let raw = "{\n  \"model\": \"x\"\n}\n";
        let entries = entries(serde_json::json!({"s": {"type": "local"}}));
        let out = splice_object_entries(raw, &["mcp"], &entries).unwrap();
        assert!(out.contains("\"model\": \"x\""), "{out}");
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["s"]["type"], "local");
    }

    #[test]
    fn entry_splice_inserts_before_a_trailing_comma() {
        let raw = "{\n  \"model\": \"x\",\n}\n";
        let entries = entries(serde_json::json!({"s": {"type": "local"}}));
        let out = splice_object_entries(raw, &["mcp"], &entries).unwrap();
        assert!(!out.contains(",,"), "{out}");
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["s"]["type"], "local");
        assert_eq!(parsed["model"], "x");
    }

    #[test]
    fn entry_splice_fills_an_empty_object() {
        let raw = "{}\n";
        let entries = entries(serde_json::json!({"s": {"type": "local"}}));
        let out = splice_object_entries(raw, &["mcp"], &entries).unwrap();
        let parsed = parse_value(&out).unwrap();
        assert_eq!(parsed["mcp"]["s"]["type"], "local");
    }

    #[test]
    fn entry_splice_refuses_a_non_object_document() {
        let entries = entries(serde_json::json!({"s": {}}));
        assert!(splice_object_entries("[1, 2]", &["mcp"], &entries).is_none());
    }
}
