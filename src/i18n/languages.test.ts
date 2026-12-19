import { describe, expect, it } from "vitest";
import { LANGUAGES, languageDirection, normalizeLanguage } from "./languages";

describe("languages", () => {
  it("maps legacy and regional tags onto a shipped language", () => {
    expect(normalizeLanguage("zh")).toBe("zh-CN");
    expect(normalizeLanguage("zh-Hans")).toBe("zh-CN");
    expect(normalizeLanguage("zh-CN")).toBe("zh-CN");
    expect(normalizeLanguage("zh-TW")).toBe("zh-TW");
    expect(normalizeLanguage("zh-Hant")).toBe("zh-TW");
    expect(normalizeLanguage("zh-HK")).toBe("zh-TW");
    expect(normalizeLanguage("pt-BR")).toBe("pt");
    expect(normalizeLanguage("ja-JP")).toBe("ja");
    expect(normalizeLanguage("fr")).toBe("fr");
    expect(normalizeLanguage(undefined)).toBe("en");
    expect(normalizeLanguage("xx")).toBe("en");
  });

  it("marks Arabic as right-to-left", () => {
    expect(languageDirection("ar")).toBe("rtl");
    expect(languageDirection("en")).toBe("ltr");
  });

  it("ships twelve languages", () => {
    expect(LANGUAGES).toHaveLength(12);
    expect(new Set(LANGUAGES.map((language) => language.code)).size).toBe(12);
  });
});
