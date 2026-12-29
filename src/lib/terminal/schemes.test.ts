import { describe, expect, it } from "vitest";
import { schemeTheme, TERMINAL_SCHEMES } from "./schemes";

const REQUIRED_COLORS = [
  "background",
  "foreground",
  "cursor",
  "cursorAccent",
  "selectionBackground",
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

const HEX = /^#[0-9a-f]{6}$/i;

describe("TERMINAL_SCHEMES", () => {
  it("ships the seven built-in schemes with unique ids", () => {
    expect(TERMINAL_SCHEMES.map((scheme) => scheme.id)).toEqual([
      "campbell",
      "one-half-dark",
      "one-half-light",
      "solarized-dark",
      "solarized-light",
      "tango-dark",
      "tango-light",
    ]);
  });

  it("defines every required colour as #rrggbb", () => {
    for (const scheme of TERMINAL_SCHEMES) {
      const theme = scheme.theme as Record<string, unknown>;
      for (const key of REQUIRED_COLORS) {
        const value = theme[key];
        expect(typeof value, `${scheme.id}.${key}`).toBe("string");
        expect(value, `${scheme.id}.${key}`).toMatch(HEX);
      }
    }
  });
});

describe("schemeTheme", () => {
  it("looks up ids case-insensitively", () => {
    expect(schemeTheme("Campbell")).toBe(TERMINAL_SCHEMES[0].theme);
    expect(schemeTheme("SOLARIZED-DARK")).toBe(
      TERMINAL_SCHEMES.find((scheme) => scheme.id === "solarized-dark")?.theme
    );
  });

  it("returns null for unknown or blank ids", () => {
    expect(schemeTheme("")).toBeNull();
    expect(schemeTheme("   ")).toBeNull();
    expect(schemeTheme("dracula")).toBeNull();
  });
});
