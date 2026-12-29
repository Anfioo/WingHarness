import { describe, expect, it } from "vitest";
import { quoteFontFamily, terminalFontStack } from "./stack";

describe("quoteFontFamily", () => {
  it("wraps a plain family name in double quotes", () => {
    expect(quoteFontFamily("JetBrains Mono")).toBe('"JetBrains Mono"');
  });

  it("escapes quotes and backslashes", () => {
    expect(quoteFontFamily('Fo"o')).toBe('"Fo\\"o"');
    expect(quoteFontFamily("Fo\\o")).toBe('"Fo\\\\o"');
    expect(quoteFontFamily('A\\"B')).toBe('"A\\\\\\"B"');
  });

  it("escapes control characters as hex escapes", () => {
    expect(quoteFontFamily("A\nB")).toBe('"A\\a B"');
    expect(quoteFontFamily("A\tB")).toBe('"A\\9 B"');
    expect(quoteFontFamily("A\u007fB")).toBe('"A\\7f B"');
  });
});

describe("terminalFontStack", () => {
  it("orders primary, fallback, Nerd, Latin, CJK and monospace", () => {
    const stack = terminalFontStack("Cascadia Mono", "MesloLGS NF");
    const parts = stack.split(", ");
    expect(parts[0]).toBe('"Cascadia Mono"');
    expect(parts[1]).toBe('"MesloLGS NF"');
    // The fallback is not repeated among the Nerd defaults.
    expect(parts.filter((part) => part === '"MesloLGS NF"')).toHaveLength(1);
    // Nerd families come before Latin ones, which come before CJK faces.
    expect(parts.indexOf('"Hack Nerd Font"')).toBeLessThan(parts.indexOf('"DejaVu Sans Mono"'));
    expect(parts.indexOf('"Consolas"')).toBeLessThan(parts.indexOf('"Microsoft YaHei"'));
    expect(parts[parts.length - 1]).toBe("monospace");
  });

  it("skips empty inputs and dedupes ignoring case", () => {
    const stack = terminalFontStack("  ", "consolas");
    const parts = stack.split(", ");
    expect(parts[0]).toBe('"consolas"');
    expect(parts.filter((part) => part.toLowerCase() === '"consolas"')).toHaveLength(1);
    expect(parts).not.toContain('""');
  });

  it("strips surrounding quotes from stored family names", () => {
    const parts = terminalFontStack('"JetBrains Mono"', "").split(", ");
    expect(parts[0]).toBe('"JetBrains Mono"');
  });

  it("always ends with the generic monospace keyword", () => {
    expect(terminalFontStack(null, null).endsWith(", monospace")).toBe(true);
    expect(terminalFontStack("monospace", null).split(", ")).not.toContain('"monospace"');
  });

  it("skips a case-insensitive monospace keyword and dedupes built-in fallbacks", () => {
    const parts = terminalFontStack("Hack Nerd Font", "MONOSPACE").split(", ");
    expect(parts[0]).toBe('"Hack Nerd Font"');
    expect(parts.filter((part) => part.toLowerCase() === '"hack nerd font"')).toHaveLength(1);
    expect(parts.filter((part) => part.toLowerCase() === "monospace")).toHaveLength(1);
    expect(parts[parts.length - 1]).toBe("monospace");
  });
});
