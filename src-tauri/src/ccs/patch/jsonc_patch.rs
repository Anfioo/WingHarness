//! Comment-preserving JSONC editing.
//!
//! Adapted from cc-switch (MIT), src-tauri/src/jsonc_document.rs.
//!
//! The original delegates parsing and round-tripping to the `json5` / `json-five`
//! crates. This port keeps the same behaviour for the subset the configs use —
//! `//` and `/* */` comments, trailing commas, and ordinary JSON strings — with a
//! small syntax tree that stores every piece of trivia verbatim. Only edited
//! nodes are re-serialized, so comments, trailing commas, key order and the
//! original line ending style survive a round trip.
//!
//! `apply` and `floor_removals` mirror [`super::json_patch`]: the caller describes
//! the edit as key paths instead of a whole desired document.

use std::collections::HashSet;

use serde_json::{Map, Value};

use super::PatchOp;

/// Parses JSONC text into a plain [`Value`] (comments and trailing commas are
/// accepted). Used by the live readers of apps whose files may contain trivia.
pub fn parse_value(contents: &str) -> Result<Value, String> {
    if contents.trim().is_empty() {
        return Ok(Value::Object(Map::new()));
    }
    Ok(parse_document(contents)?.root.to_value())
}

/// Applies patch operations to JSONC text, preserving comments and formatting.
pub fn apply(contents: &str, ops: &[PatchOp]) -> Result<String, String> {
    // An empty file has no comments to preserve; fall back to the plain JSON
    // writer so a freshly created config is conventionally formatted.
    if contents.trim().is_empty() {
        return super::json_patch::apply(contents, ops);
    }

    let mut document = parse_document(contents)?;
    let line_ending = if contents.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };

    for op in ops {
        match op {
            PatchOp::Set { path, value } => {
                set_in_node(&mut document.root, path, value, "", line_ending)?;
            }
            PatchOp::Remove { path } => remove_in_node(&mut document.root, path)?,
        }
    }

    let mut output = String::new();
    output.push_str(&document.leading);
    document.root.render(&mut output);
    output.push_str(&document.trailing);
    Ok(output)
}

/// Enumerates existing key paths that belong to the floor and returns deletes.
pub fn floor_removals(contents: &str, is_floor: &dyn Fn(&[String]) -> bool) -> Vec<PatchOp> {
    let Ok(root) = parse_value(contents) else {
        return Vec::new();
    };
    let mut ops = Vec::new();
    collect_floor(&root, &[], is_floor, &mut ops);
    ops
}

fn collect_floor(
    value: &Value,
    prefix: &[String],
    is_floor: &dyn Fn(&[String]) -> bool,
    ops: &mut Vec<PatchOp>,
) {
    if let Value::Object(map) = value {
        for (key, child) in map {
            let mut path = prefix.to_vec();
            path.push(key.clone());
            if is_floor(&path) {
                let path_ref: Vec<&str> = path.iter().map(|s| s.as_str()).collect();
                ops.push(PatchOp::remove(&path_ref));
            } else if child.is_object() {
                collect_floor(child, &path, is_floor, ops);
            }
        }
    }
}

// ============================================================================
// Syntax tree
// ============================================================================

/// A parsed document plus the trivia around the root value.
struct Document {
    leading: String,
    root: Node,
    trailing: String,
}

enum Node {
    Object {
        members: Vec<Member>,
        /// Trivia between the last comma (or `{`) and `}`.
        closing: String,
    },
    Array {
        values: Vec<ArrayValue>,
        /// Trivia between the last comma (or `[`) and `]`.
        closing: String,
    },
    /// A raw JSON literal: string, number, boolean or null.
    Scalar(String),
}

struct Member {
    /// Trivia after `{` or the previous comma.
    leading: String,
    key_raw: String,
    key: String,
    /// Trivia between the key and `:`.
    before_colon: String,
    /// Trivia between `:` and the value.
    after_colon: String,
    value: Node,
    /// Trivia between the value and the comma (or `}`).
    trailing: String,
    comma: bool,
}

struct ArrayValue {
    /// Trivia after `[` or the previous comma.
    leading: String,
    value: Node,
    /// Trivia between the value and the comma (or `]`).
    trailing: String,
    comma: bool,
}

impl Node {
    fn to_value(&self) -> Value {
        match self {
            Node::Scalar(raw) => serde_json::from_str(raw).unwrap_or(Value::Null),
            Node::Object { members, .. } => {
                let mut map = Map::new();
                for member in members {
                    map.insert(member.key.clone(), member.value.to_value());
                }
                Value::Object(map)
            }
            Node::Array { values, .. } => {
                Value::Array(values.iter().map(|value| value.value.to_value()).collect())
            }
        }
    }

    fn render(&self, out: &mut String) {
        match self {
            Node::Scalar(raw) => out.push_str(raw),
            Node::Object { members, closing } => {
                out.push('{');
                for member in members {
                    out.push_str(&member.leading);
                    out.push_str(&member.key_raw);
                    out.push_str(&member.before_colon);
                    out.push(':');
                    out.push_str(&member.after_colon);
                    member.value.render(out);
                    out.push_str(&member.trailing);
                    if member.comma {
                        out.push(',');
                    }
                }
                out.push_str(closing);
                out.push('}');
            }
            Node::Array { values, closing } => {
                out.push('[');
                for value in values {
                    out.push_str(&value.leading);
                    value.value.render(out);
                    out.push_str(&value.trailing);
                    if value.comma {
                        out.push(',');
                    }
                }
                out.push_str(closing);
                out.push(']');
            }
        }
    }
}

// ============================================================================
// Parser
// ============================================================================

fn parse_document(contents: &str) -> Result<Document, String> {
    let mut parser = Parser::new(contents);
    let leading = parser.parse_trivia()?;
    let root = parser.parse_value()?;
    let trailing = parser.parse_trivia()?;
    if parser.pos != parser.src.len() {
        return Err(format!(
            "Invalid JSONC: unexpected trailing content at byte {}",
            parser.pos
        ));
    }
    Ok(Document {
        leading,
        root,
        trailing,
    })
}

struct Parser<'a> {
    src: &'a str,
    pos: usize,
}

impl<'a> Parser<'a> {
    fn new(src: &'a str) -> Self {
        // Skip a UTF-8 BOM; it is not part of the JSONC grammar.
        let pos = if src.as_bytes().starts_with(&[0xEF, 0xBB, 0xBF]) {
            3
        } else {
            0
        };
        Self { src, pos }
    }

    fn peek(&self) -> Option<u8> {
        self.src.as_bytes().get(self.pos).copied()
    }

    fn peek_at(&self, offset: usize) -> Option<u8> {
        self.src.as_bytes().get(self.pos + offset).copied()
    }

    fn expect(&mut self, byte: u8) -> Result<(), String> {
        if self.peek() == Some(byte) {
            self.pos += 1;
            Ok(())
        } else {
            Err(format!(
                "Invalid JSONC: expected '{}' at byte {}",
                byte as char, self.pos
            ))
        }
    }

    /// Consumes whitespace, `//` comments and `/* */` comments.
    fn parse_trivia(&mut self) -> Result<String, String> {
        let start = self.pos;
        loop {
            match self.peek() {
                Some(b' ' | b'\t' | b'\r' | b'\n') => self.pos += 1,
                Some(b'/') => match self.peek_at(1) {
                    Some(b'/') => {
                        self.pos += 2;
                        while let Some(byte) = self.peek() {
                            if byte == b'\n' || byte == b'\r' {
                                break;
                            }
                            self.pos += 1;
                        }
                    }
                    Some(b'*') => {
                        self.pos += 2;
                        loop {
                            match self.peek() {
                                Some(b'*') if self.peek_at(1) == Some(b'/') => {
                                    self.pos += 2;
                                    break;
                                }
                                Some(_) => self.pos += 1,
                                None => {
                                    return Err(
                                        "Invalid JSONC: unterminated block comment".to_string()
                                    )
                                }
                            }
                        }
                    }
                    _ => break,
                },
                _ => break,
            }
        }
        Ok(self.src[start..self.pos].to_string())
    }

    fn parse_value(&mut self) -> Result<Node, String> {
        match self.peek() {
            Some(b'{') => self.parse_object(),
            Some(b'[') => self.parse_array(),
            Some(b'"') => Ok(Node::Scalar(self.parse_string_raw()?)),
            Some(byte) if byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.') => {
                self.parse_literal()
            }
            Some(_) => Err(format!(
                "Invalid JSONC: unexpected character at byte {}",
                self.pos
            )),
            None => Err("Invalid JSONC: unexpected end of input".to_string()),
        }
    }

    fn parse_object(&mut self) -> Result<Node, String> {
        self.expect(b'{')?;
        let mut members = Vec::new();
        let mut pending = self.parse_trivia()?;
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(Node::Object {
                members,
                closing: pending,
            });
        }

        loop {
            if self.peek() != Some(b'"') {
                return Err(format!(
                    "Invalid JSONC: expected an object key at byte {}",
                    self.pos
                ));
            }
            let key_raw = self.parse_string_raw()?;
            let key: String = serde_json::from_str(&key_raw)
                .map_err(|e| format!("Invalid JSONC: invalid object key: {e}"))?;
            let before_colon = self.parse_trivia()?;
            self.expect(b':')?;
            let after_colon = self.parse_trivia()?;
            let value = self.parse_value()?;
            let trailing = self.parse_trivia()?;
            let mut comma = false;
            if self.peek() == Some(b',') {
                self.pos += 1;
                comma = true;
            }
            members.push(Member {
                leading: pending,
                key_raw,
                key,
                before_colon,
                after_colon,
                value,
                trailing,
                comma,
            });

            let next = self.parse_trivia()?;
            if self.peek() == Some(b'}') {
                self.pos += 1;
                return Ok(Node::Object {
                    members,
                    closing: next,
                });
            }
            if !comma {
                return Err(format!(
                    "Invalid JSONC: expected ',' or '}}' at byte {}",
                    self.pos
                ));
            }
            pending = next;
        }
    }

    fn parse_array(&mut self) -> Result<Node, String> {
        self.expect(b'[')?;
        let mut values = Vec::new();
        let mut pending = self.parse_trivia()?;
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(Node::Array {
                values,
                closing: pending,
            });
        }

        loop {
            let value = self.parse_value()?;
            let trailing = self.parse_trivia()?;
            let mut comma = false;
            if self.peek() == Some(b',') {
                self.pos += 1;
                comma = true;
            }
            values.push(ArrayValue {
                leading: pending,
                value,
                trailing,
                comma,
            });

            let next = self.parse_trivia()?;
            if self.peek() == Some(b']') {
                self.pos += 1;
                return Ok(Node::Array {
                    values,
                    closing: next,
                });
            }
            if !comma {
                return Err(format!(
                    "Invalid JSONC: expected ',' or ']' at byte {}",
                    self.pos
                ));
            }
            pending = next;
        }
    }

    fn parse_string_raw(&mut self) -> Result<String, String> {
        let start = self.pos;
        self.expect(b'"')?;
        loop {
            match self.peek() {
                Some(b'"') => {
                    self.pos += 1;
                    return Ok(self.src[start..self.pos].to_string());
                }
                Some(b'\\') => {
                    // The escaped byte is validated by serde_json below.
                    self.pos = (self.pos + 2).min(self.src.len());
                }
                Some(_) => self.pos += 1,
                None => return Err("Invalid JSONC: unterminated string".to_string()),
            }
        }
    }

    fn parse_literal(&mut self) -> Result<Node, String> {
        let start = self.pos;
        while let Some(byte) = self.peek() {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.') {
                self.pos += 1;
            } else {
                break;
            }
        }
        let raw = &self.src[start..self.pos];
        if raw.is_empty() {
            return Err(format!(
                "Invalid JSONC: unexpected character at byte {start}"
            ));
        }
        serde_json::from_str::<Value>(raw)
            .map_err(|e| format!("Invalid JSONC: invalid value at byte {start}: {e}"))?;
        Ok(Node::Scalar(raw.to_string()))
    }
}

// ============================================================================
// Editing
// ============================================================================

/// Indentation of the keys inside an object, and whether it spans lines.
fn object_layout(members: &[Member], closing: &str, parent_indent: &str) -> (bool, String) {
    let mut multiline = false;
    let mut child_indent = None;
    for member in members {
        for trivia in [&member.leading, &member.trailing] {
            if trivia.contains('\n') {
                multiline = true;
                if child_indent.is_none() {
                    child_indent = Some(extract_trailing_indent(trivia));
                }
            }
        }
    }
    if closing.contains('\n') {
        multiline = true;
        if child_indent.is_none() {
            child_indent = Some(extract_trailing_indent(closing));
        }
    }
    let child_indent = child_indent
        .filter(|indent| !indent.is_empty())
        .unwrap_or_else(|| format!("{parent_indent}  "));
    (multiline, child_indent)
}

fn array_layout(values: &[ArrayValue], closing: &str, parent_indent: &str) -> (bool, String) {
    let mut multiline = false;
    let mut child_indent = None;
    for value in values {
        for trivia in [&value.leading, &value.trailing] {
            if trivia.contains('\n') {
                multiline = true;
                if child_indent.is_none() {
                    child_indent = Some(extract_trailing_indent(trivia));
                }
            }
        }
    }
    if closing.contains('\n') {
        multiline = true;
        if child_indent.is_none() {
            child_indent = Some(extract_trailing_indent(closing));
        }
    }
    let child_indent = child_indent
        .filter(|indent| !indent.is_empty())
        .unwrap_or_else(|| format!("{parent_indent}  "));
    (multiline, child_indent)
}

fn extract_trailing_indent(trivia: &str) -> String {
    trivia
        .rsplit_once('\n')
        .map(|(_, tail)| {
            tail.chars()
                .take_while(|c| *c == ' ' || *c == '\t')
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Clone, Copy)]
enum Gap {
    Before,
    After,
}

/// Joins the trivia on both sides of a removed member. When both sides are pure
/// whitespace, keep only one so removing a member does not leave a blank line.
fn merge_gap(before: &str, after: &str, keep: Gap) -> String {
    let blank = |text: &str| text.chars().all(char::is_whitespace);
    match (blank(before), blank(after)) {
        (true, true) => match keep {
            Gap::Before => before.to_string(),
            Gap::After => after.to_string(),
        },
        (true, false) => after.to_string(),
        (false, true) => before.to_string(),
        (false, false) => format!("{before}{after}"),
    }
}

fn set_in_node(
    node: &mut Node,
    path: &[String],
    desired: &Value,
    indent: &str,
    line_ending: &str,
) -> Result<(), String> {
    if path.is_empty() {
        if &node.to_value() != desired {
            *node = node_from_value(desired, indent, line_ending);
        }
        return Ok(());
    }

    if !matches!(node, Node::Object { .. }) {
        *node = Node::Object {
            members: Vec::new(),
            closing: String::new(),
        };
    }
    let Node::Object { members, closing } = node else {
        unreachable!("just replaced with an object")
    };

    let key = &path[0];
    let found: Vec<usize> = members
        .iter()
        .enumerate()
        .filter(|(_, member)| member.key == *key)
        .map(|(index, _)| index)
        .collect();
    if found.len() > 1 {
        return Err(format!("Cannot edit duplicate JSONC key: {key}"));
    }

    let (_, child_indent) = object_layout(members, closing, indent);
    if let Some(&index) = found.first() {
        if path.len() == 1 {
            merge_value(
                &mut members[index].value,
                desired,
                &child_indent,
                line_ending,
            )?;
        } else {
            set_in_node(
                &mut members[index].value,
                &path[1..],
                desired,
                &child_indent,
                line_ending,
            )?;
        }
    } else if path.len() == 1 {
        append_member(members, closing, key, desired, indent, line_ending);
    } else {
        // Build the missing intermediate objects in one piece so their
        // formatting matches a conventionally indented document.
        let mut nested = desired.clone();
        for parent in path[1..].iter().rev() {
            let mut map = Map::new();
            map.insert(parent.clone(), nested);
            nested = Value::Object(map);
        }
        append_member(members, closing, key, &nested, indent, line_ending);
    }
    Ok(())
}

fn remove_in_node(node: &mut Node, path: &[String]) -> Result<(), String> {
    if path.is_empty() {
        return Ok(());
    }
    let Node::Object { members, closing } = node else {
        return Ok(());
    };
    let key = &path[0];
    let found: Vec<usize> = members
        .iter()
        .enumerate()
        .filter(|(_, member)| member.key == *key)
        .map(|(index, _)| index)
        .collect();
    if found.len() > 1 {
        return Err(format!("Cannot edit duplicate JSONC key: {key}"));
    }
    let Some(&index) = found.first() else {
        return Ok(());
    };
    if path.len() > 1 {
        remove_in_node(&mut members[index].value, &path[1..])?;
    } else {
        remove_member_at(members, closing, index);
    }
    Ok(())
}

fn merge_value(
    node: &mut Node,
    desired: &Value,
    indent: &str,
    line_ending: &str,
) -> Result<(), String> {
    if &node.to_value() == desired {
        return Ok(());
    }

    match (node, desired) {
        (Node::Object { members, closing }, Value::Object(map)) => {
            let (_, child_indent) = object_layout(members, closing, indent);
            let mut seen = HashSet::new();
            let mut index = 0;
            while index < members.len() {
                let key = members[index].key.clone();
                match map.get(&key) {
                    None => remove_member_at(members, closing, index),
                    Some(desired_value) => {
                        if !seen.insert(key.clone()) {
                            // Only an unchanged duplicate can be left alone.
                            if members[index].value.to_value() == *desired_value {
                                index += 1;
                                continue;
                            }
                            return Err(format!("Cannot edit duplicate JSONC key: {key}"));
                        }
                        merge_value(
                            &mut members[index].value,
                            desired_value,
                            &child_indent,
                            line_ending,
                        )?;
                        index += 1;
                    }
                }
            }
            for (key, value) in map {
                if seen.contains(key) {
                    continue;
                }
                append_member(members, closing, key, value, indent, line_ending);
            }
            Ok(())
        }
        (Node::Array { values, closing }, Value::Array(desired)) => {
            let (_, child_indent) = array_layout(values, closing, indent);
            let common = values.len().min(desired.len());
            for index in 0..common {
                merge_value(
                    &mut values[index].value,
                    &desired[index],
                    &child_indent,
                    line_ending,
                )?;
            }
            while values.len() > desired.len() {
                let index = values.len() - 1;
                remove_array_value_at(values, closing, index);
            }
            while values.len() < desired.len() {
                let index = values.len();
                append_array_value(values, closing, &desired[index], indent, line_ending);
            }
            Ok(())
        }
        (node, desired) => {
            *node = node_from_value(desired, indent, line_ending);
            Ok(())
        }
    }
}

fn remove_member_at(members: &mut Vec<Member>, closing: &mut String, index: usize) {
    let removed = members.remove(index);
    let after_comma = if removed.comma {
        if index < members.len() {
            std::mem::take(&mut members[index].leading)
        } else {
            std::mem::take(closing)
        }
    } else {
        String::new()
    };

    if index < members.len() {
        // Another member follows; its leading trivia absorbs the removed gap.
        members[index].leading = merge_gap(&removed.leading, &after_comma, Gap::Before);
    } else if index == 0 {
        // The object is now empty.
        let mut closing_trivia = merge_gap(&removed.leading, &removed.trailing, Gap::After);
        if removed.comma {
            closing_trivia = merge_gap(&closing_trivia, &after_comma, Gap::After);
        }
        *closing = closing_trivia;
    } else {
        let previous = &mut members[index - 1];
        if removed.comma {
            // Keep the file's trailing-comma style.
            previous.comma = true;
            *closing = merge_gap(&removed.leading, &after_comma, Gap::After);
        } else {
            previous.comma = false;
            previous.trailing = merge_gap(&removed.leading, &removed.trailing, Gap::After);
            *closing = String::new();
        }
    }
}

fn remove_array_value_at(values: &mut Vec<ArrayValue>, closing: &mut String, index: usize) {
    let removed = values.remove(index);
    let after_comma = if removed.comma {
        if index < values.len() {
            std::mem::take(&mut values[index].leading)
        } else {
            std::mem::take(closing)
        }
    } else {
        String::new()
    };

    if index < values.len() {
        values[index].leading = merge_gap(&removed.leading, &after_comma, Gap::Before);
    } else if index == 0 {
        let mut closing_trivia = merge_gap(&removed.leading, &removed.trailing, Gap::After);
        if removed.comma {
            closing_trivia = merge_gap(&closing_trivia, &after_comma, Gap::After);
        }
        *closing = closing_trivia;
    } else {
        let previous = &mut values[index - 1];
        if removed.comma {
            previous.comma = true;
            *closing = merge_gap(&removed.leading, &after_comma, Gap::After);
        } else {
            previous.comma = false;
            previous.trailing = merge_gap(&removed.leading, &removed.trailing, Gap::After);
            *closing = String::new();
        }
    }
}

fn append_member(
    members: &mut Vec<Member>,
    closing: &mut String,
    key: &str,
    value: &Value,
    indent: &str,
    line_ending: &str,
) {
    let (multiline, child_indent) = object_layout(members, closing, indent);
    let separator = if multiline {
        format!("{line_ending}{child_indent}")
    } else {
        String::new()
    };
    let key_raw = serde_json::to_string(key).unwrap_or_else(|_| "\"\"".to_string());
    let mut new_member = Member {
        leading: separator,
        key_raw,
        key: key.to_string(),
        before_colon: String::new(),
        after_colon: " ".to_string(),
        value: node_from_value(value, &child_indent, line_ending),
        trailing: String::new(),
        comma: false,
    };

    if let Some(previous) = members.last_mut() {
        if previous.comma {
            // Preserve the trailing-comma style used by the file.
            new_member.comma = true;
        } else {
            new_member.trailing = std::mem::take(&mut previous.trailing);
            previous.comma = true;
        }
        members.push(new_member);
    } else {
        new_member.trailing = std::mem::take(closing);
        members.push(new_member);
    }
}

fn append_array_value(
    values: &mut Vec<ArrayValue>,
    closing: &mut String,
    value: &Value,
    indent: &str,
    line_ending: &str,
) {
    let (multiline, child_indent) = array_layout(values, closing, indent);
    let separator = if multiline {
        format!("{line_ending}{child_indent}")
    } else {
        String::new()
    };
    let mut new_value = ArrayValue {
        leading: separator,
        value: node_from_value(value, &child_indent, line_ending),
        trailing: String::new(),
        comma: false,
    };

    if let Some(previous) = values.last_mut() {
        if previous.comma {
            new_value.comma = true;
        } else {
            new_value.trailing = std::mem::take(&mut previous.trailing);
            previous.comma = true;
        }
        values.push(new_value);
    } else {
        new_value.trailing = std::mem::take(closing);
        values.push(new_value);
    }
}

fn node_from_value(value: &Value, parent_indent: &str, line_ending: &str) -> Node {
    let pretty = serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".to_string());
    let adjusted = reindent(&pretty, parent_indent, line_ending);
    // Pretty-printed JSON is always valid JSONC.
    parse_document(&adjusted)
        .map(|document| document.root)
        .unwrap_or(Node::Scalar("null".to_string()))
}

fn reindent(source: &str, parent_indent: &str, line_ending: &str) -> String {
    if !source.contains('\n') {
        return source.to_string();
    }
    let mut lines = source.lines();
    let mut result = String::from(lines.next().unwrap_or(""));
    for line in lines {
        result.push_str(line_ending);
        result.push_str(parent_indent);
        result.push_str(line);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn set_preserves_comments_and_unchanged_nodes() {
        let input = r#"/* header */{
  // providers
  "provider": {
    "demo": { /* node */ "npm": "@ai-sdk/openai-compatible", "options": { "baseURL": "https://old" } },
  },
  "theme": "keep /* literal */ // text",
}/* footer */
"#;
        let ops = vec![PatchOp::set(
            &["provider", "demo", "options", "baseURL"],
            json!("https://new"),
        )];
        let output = apply(input, &ops).unwrap();
        assert_eq!(output, input.replace("https://old", "https://new"));
        assert!(output.contains("/* header */"));
        assert!(output.contains("// providers"));
        assert!(output.contains("/* node */"));
        assert!(output.contains("/* footer */"));
        let parsed = parse_value(&output).unwrap();
        assert_eq!(
            parsed["provider"]["demo"]["options"]["baseURL"],
            "https://new"
        );
        assert_eq!(parsed["theme"], "keep /* literal */ // text");
    }

    #[test]
    fn remove_keeps_neighbours_and_does_not_leave_blank_lines() {
        let input = "{\n  \"a\": 1,\n  // about b\n  \"b\": 2,\n  \"c\": 3\n}\n";
        let output = apply(input, &[PatchOp::remove(&["b"])]).unwrap();
        assert!(output.contains("// about b"));
        assert_eq!(parse_value(&output).unwrap(), json!({ "a": 1, "c": 3 }));
        assert!(!output.contains("\n\n"));
        assert_eq!(output, "{\n  \"a\": 1,\n  // about b\n  \"c\": 3\n}\n");
    }

    #[test]
    fn trailing_commas_are_preserved_on_set_and_remove() {
        let input = "{\n  \"providers\": {\n    \"a\": { \"name\": \"A\" },\n  },\n}\n";
        let output = apply(
            input,
            &[PatchOp::set(&["providers", "b"], json!({ "name": "B" }))],
        )
        .unwrap();
        assert_eq!(
            output,
            "{\n  \"providers\": {\n    \"a\": { \"name\": \"A\" },\n    \"b\": {\n      \"name\": \"B\"\n    },\n  },\n}\n"
        );
        let output = apply(&output, &[PatchOp::remove(&["providers", "a"])]).unwrap();
        let parsed = parse_value(&output).unwrap();
        assert_eq!(parsed["providers"]["a"], Value::Null);
        assert_eq!(parsed["providers"]["b"]["name"], "B");
        assert!(output.ends_with(",\n}\n"));
    }

    #[test]
    fn supports_crlf_input() {
        let input = "{\r\n  // note\r\n  \"a\": 1\r\n}\r\n";
        let output = apply(input, &[PatchOp::set(&["b"], json!(2))]).unwrap();
        assert!(output.contains("\r\n"));
        assert!(!output.replace("\r\n", "").contains('\n'));
        assert_eq!(parse_value(&output).unwrap(), json!({ "a": 1, "b": 2 }));
        assert!(output.contains("// note"));
    }

    #[test]
    fn empty_file_becomes_a_json_object() {
        let output = apply(
            "",
            &[PatchOp::set(&["provider", "demo"], json!({ "npm": "x" }))],
        )
        .unwrap();
        let parsed: Value = serde_json::from_str(&output).unwrap();
        assert_eq!(parsed["provider"]["demo"]["npm"], "x");
    }

    #[test]
    fn rejects_invalid_input() {
        assert!(apply("{broken", &[]).is_err());
        assert!(apply("{\"a\": }", &[]).is_err());
        assert!(apply("{ /* open", &[]).is_err());
        assert!(apply("[1, 2", &[]).is_err());
        assert!(apply("{} trailing", &[]).is_err());
        let error = apply("{broken", &[]).unwrap_err();
        assert!(error.is_ascii());
    }

    #[test]
    fn floor_removals_enumerate_leaf_paths() {
        let input = "{\n  // keep\n  \"env\": { \"A\": 1, \"B\": 2 },\n  \"other\": true\n}";
        let ops = floor_removals(input, &|path: &[String]| {
            path.len() == 2 && path[0] == "env"
        });
        let joined: Vec<String> = ops.iter().map(|op| op.path().join(".")).collect();
        assert_eq!(joined, vec!["env.A".to_string(), "env.B".to_string()]);
    }

    #[test]
    fn parses_pretty_json_without_losing_values() {
        let value = json!({
            "provider": { "demo": { "npm": "x", "models": { "m": { "name": "M" } } } },
            "list": [1, 2, { "a": true }],
        });
        let pretty = serde_json::to_string_pretty(&value).unwrap();
        assert_eq!(parse_value(&pretty).unwrap(), value);
    }
}
