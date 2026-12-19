import { describe, expect, it } from "vitest";
import i18n, { applyLanguage } from "./index";

describe("i18n runtime", () => {
  it("loads a non-English language on demand and switches the active language", async () => {
    await applyLanguage("ja");
    expect(i18n.language).toBe("ja");
    expect(i18n.t("settings.appearance.language")).toBe("言語");

    await applyLanguage("en");
    expect(i18n.t("settings.appearance.language")).toBe("Language");
  });

  it("normalizes legacy and regional language tags when switching", async () => {
    await applyLanguage("zh");
    expect(i18n.language).toBe("zh-CN");
    expect(i18n.t("settings.appearance.language")).toBe("语言");

    await applyLanguage("fr-CA");
    expect(i18n.language).toBe("fr");

    await applyLanguage("en");
  });
});
