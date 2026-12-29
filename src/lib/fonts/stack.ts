export const INTERFACE_FONT_DEFAULT = "Inter";
export const CODE_FONT_DEFAULT = "JetBrains Mono";

export function cleanFontFamily(family: string): string {
  return family.replace(/^["']|["']$/g, "").trim();
}

export function interfaceFontStack(family?: string | null): string {
  const name = family ? cleanFontFamily(family) : INTERFACE_FONT_DEFAULT;
  return `"${name}", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif`;
}

export function monoFontStack(family?: string | null): string {
  const name = family ? cleanFontFamily(family) : CODE_FONT_DEFAULT;
  return `"${name}", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
}

/** Nerd Font Mono families that carry the glyphs prompt themes and TUIs use. */
const NERD_FONT_FALLBACKS = [
  "JetBrainsMono Nerd Font Mono",
  "Symbols Nerd Font Mono",
  "MesloLGS NF",
  "Hack Nerd Font",
  "FiraCode Nerd Font",
];

/** Latin monospace faces every desktop ships in some form. */
const LATIN_MONO_FALLBACKS = [
  "DejaVu Sans Mono",
  "Liberation Mono",
  "Noto Sans Mono",
  "Cascadia Mono",
  "Consolas",
];

/** CJK faces so East Asian text does not fall back to a proportional face. */
const CJK_FALLBACKS = [
  "Microsoft YaHei",
  "PingFang SC",
  "Noto Sans CJK SC",
  "Noto Sans SC",
  "Source Han Sans SC",
];

/**
 * CSS-quote one family name, escaping quotes, backslashes and controls.
 */
export function quoteFontFamily(family: string): string {
  let escaped = "";
  for (const char of family) {
    const code = char.codePointAt(0) ?? 0;
    if (char === "\\") escaped += "\\\\";
    else if (char === '"') escaped += '\\"';
    else if (code < 0x20 || code === 0x7f) escaped += `\\${code.toString(16)} `;
    else escaped += char;
  }
  return `"${escaped}"`;
}

/**
 * Font stack for xterm: primary, fallback, common Nerd Font Mono families,
 * Latin monospace fallbacks, CJK faces, then `monospace`. Empty/unquoted
 * inputs are skipped and duplicates removed.
 */
export function terminalFontStack(primary?: string | null, fallback?: string | null): string {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string | null | undefined) => {
    if (!raw) return;
    const cleaned = cleanFontFamily(raw);
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    // The generic keyword is appended unquoted at the end; skip user copies.
    if (key === "monospace" || seen.has(key)) return;
    seen.add(key);
    candidates.push(quoteFontFamily(cleaned));
  };

  add(primary);
  add(fallback);
  for (const name of [...NERD_FONT_FALLBACKS, ...LATIN_MONO_FALLBACKS, ...CJK_FALLBACKS]) {
    add(name);
  }
  candidates.push("monospace");
  return candidates.join(", ");
}

export function applyFonts(input: {
  interfaceFontFamily: string | null;
  codeFontFamily: string | null;
}): void {
  const root = document.documentElement;
  root.style.setProperty("--font-sans", interfaceFontStack(input.interfaceFontFamily));
  root.style.setProperty("--font-mono", monoFontStack(input.codeFontFamily));
}
