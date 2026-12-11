/// Minimal TOML line editor: it only handles the top-level keys and the keys
/// inside `[section]` that this form uses. It does not aim for full TOML
/// semantics, but tolerates a normal config.toml (comments, blank lines) and
/// escapes written values so a remote model name cannot break or inject config.

const SECTION_RE = /^\s*\[([^\]]+)\]\s*$/;

function splitLines(text: string): string[] {
  return text.length === 0 ? [] : text.split(/\r?\n/);
}

/// Returns the line region `[start, end)` of a section: `null` means the
/// top-level area (before the first section header). Returns `null` when the
/// section is not present.
function region(lines: string[], section: string | null): { start: number; end: number } | null {
  if (section === null) {
    let end = lines.length;
    for (let i = 0; i < lines.length; i++) {
      if (SECTION_RE.test(lines[i])) {
        end = i;
        break;
      }
    }
    return { start: 0, end };
  }
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(SECTION_RE);
    if (m && m[1].trim() === section) {
      let end = lines.length;
      for (let j = i + 1; j < lines.length; j++) {
        if (SECTION_RE.test(lines[j])) {
          end = j;
          break;
        }
      }
      return { start: i + 1, end };
    }
  }
  return null;
}

function escapeBasic(s: string): string {
  // Strip control characters by code point (avoids a no-control-regex rule),
  // then escape quotes and backslashes.
  const cleaned = Array.from(s)
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join("");
  return cleaned.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function keyPattern(key: string): RegExp {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^\\s*${esc}\\s*=`);
}

function unquote(raw: string): string {
  const t = raw.trim();
  if (t.startsWith('"') && t.endsWith('"')) {
    return t.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
  return t;
}

/// Reads the value of `key` in `section` (null means top level); returns "" when
/// it is absent.
export function getTomlValue(text: string, section: string | null, key: string): string {
  const lines = splitLines(text);
  const r = region(lines, section);
  if (!r) return "";
  const re = keyPattern(key);
  for (let i = r.start; i < r.end; i++) {
    if (re.test(lines[i])) {
      const eq = lines[i].indexOf("=");
      return unquote(lines[i].slice(eq + 1));
    }
  }
  return "";
}

/// Writes/removes `key` in `section`: a non-empty value is written, an empty
/// one removes the key; a missing section is created on demand.
export function setTomlValue(
  text: string,
  section: string | null,
  key: string,
  value: string
): string {
  const lines = splitLines(text);
  const r = region(lines, section);
  const re = keyPattern(key);
  const v = value.trim();

  if (r) {
    for (let i = r.start; i < r.end; i++) {
      if (re.test(lines[i])) {
        if (!v) lines.splice(i, 1);
        else lines[i] = `${key} = "${escapeBasic(v)}"`;
        return lines.join("\n");
      }
    }
    if (v) {
      // Top level inserts before the first section; a section inserts after
      // its header line.
      const insertAt = section === null ? r.end : r.start;
      lines.splice(insertAt, 0, `${key} = "${escapeBasic(v)}"`);
    }
    return lines.join("\n");
  }

  // Missing section: create it only for a non-empty value.
  if (!v) return lines.join("\n");
  if (lines.length && lines[lines.length - 1].trim() !== "") lines.push("");
  lines.push(`[${section}]`, `${key} = "${escapeBasic(v)}"`);
  return lines.join("\n");
}
