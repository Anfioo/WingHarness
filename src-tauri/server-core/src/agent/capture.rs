use std::collections::VecDeque;
use std::sync::OnceLock;

const CAPACITY: usize = 512 * 1024;
const LIMIT: usize = 256 * 1024;
const SUFFIX: &str = "\n[output truncated]";

pub(super) fn marker_command(token: &str) -> String {
    let (a, b) = token.split_at(token.len() / 2);
    format!(r#"printf '\036WH%s%s:%s\037\n' '{a}' '{b}' "$?""#)
}

// One capture per run. The enclosing session lock also serializes takeover
// with append, and its Notify wakes the waiter on both data and state changes.
pub(super) struct SessionCapture {
    bytes: VecDeque<u8>,
    prefix: Vec<u8>,
    scanned: usize,
    dropped: bool,
    pub code: Option<Option<i32>>,
}

impl SessionCapture {
    pub fn new(token: &str) -> Self {
        Self {
            bytes: VecDeque::new(),
            prefix: format!("\x1eWH{token}:").into_bytes(),
            scanned: 0,
            dropped: false,
            code: None,
        }
    }

    pub fn append(&mut self, data: &[u8]) {
        for chunk in data.chunks(16384) {
            if self.code.is_some() {
                break;
            }
            let discard = (self.bytes.len() + chunk.len()).saturating_sub(CAPACITY);
            if discard > 0 {
                self.dropped = true;
                self.bytes.drain(..discard);
                self.scanned = self.scanned.saturating_sub(discard);
            }
            self.bytes.extend(chunk);
            let bytes = self.bytes.make_contiguous();
            while self.scanned + self.prefix.len() <= bytes.len() {
                let rest = &bytes[self.scanned..];
                if let Some(status) = rest.strip_prefix(self.prefix.as_slice()) {
                    let Some(end) = status.iter().position(|b| *b == 0x1f) else {
                        break;
                    };
                    self.code = Some(
                        std::str::from_utf8(&status[..end])
                            .ok()
                            .and_then(|v| v.parse().ok()),
                    );
                    self.bytes.truncate(self.scanned);
                    break;
                }
                self.scanned += 1;
            }
        }
    }

    pub fn output(mut self) -> String {
        static CSI: OnceLock<regex::Regex> = OnceLock::new();
        let csi = CSI.get_or_init(|| regex::Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]").unwrap());
        let text = String::from_utf8_lossy(self.bytes.make_contiguous());
        let mut output = csi
            .replace_all(&text, "")
            .replace("\r\n", "\n")
            .replace('\0', "");
        if self.dropped || output.len() > LIMIT {
            let mut end = (LIMIT - SUFFIX.len()).min(output.len());
            while !output.is_char_boundary(end) {
                end -= 1;
            }
            output.truncate(end);
            output.push_str(SUFFIX);
        }
        output
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn split_marker_and_echo() {
        let mut c = SessionCapture::new("abcd");
        let echo = marker_command("abcd");
        assert!(!echo.contains("abcd"));
        c.append(echo.as_bytes());
        c.append(b"\x1eother\x1b[31mred\x1b[K\r\n\0\x1eWHab");
        c.append(b"cd:42");
        assert_eq!(c.code, None);
        c.append(b"\x1fprompt");
        assert_eq!(c.code, Some(Some(42)));
        assert_eq!(c.output(), format!("{echo}\x1eotherred\n"));
    }
    #[test]
    fn bounded_and_invalid_status() {
        let mut c = SessionCapture::new("ab");
        c.append(&vec![b'x'; CAPACITY + 1]);
        assert_eq!(c.bytes.len(), CAPACITY);
        c.append(b"\x1eWHab:9999999999999\x1f");
        assert_eq!(c.code, Some(None));
        let text = c.output();
        assert_eq!(text.len(), LIMIT);
        assert!(text.ends_with(SUFFIX));
    }
    #[test]
    fn utf8_truncation_and_marker_after_wrap() {
        let mut c = SessionCapture::new("abcd");
        let mut data = vec![b'a'];
        data.extend("é".repeat(LIMIT).as_bytes());
        c.append(&data);
        let text = c.output();
        assert!(text.len() <= LIMIT);
        assert!(text.ends_with(SUFFIX));

        let mut c = SessionCapture::new("abcd");
        c.append(&vec![b'x'; CAPACITY]);
        c.append(b"\x1eWHabcd:\x1f");
        assert_eq!(c.code, Some(None));
    }
}
