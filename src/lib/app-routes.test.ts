import { describe, expect, it, vi } from "vitest";
import i18next from "i18next";
import en from "@/i18n/locales/en.json";
import zh from "@/i18n/locales/zh.json";
import { appRoutes, getAppRouteByPath, localizeRoute } from "./app-routes";

vi.mock("./dev-flag", () => ({ DEV_BUILD: false }));

describe("built-in navigation defaults", () => {
  it("identifies an unavailable developer URL without listing it in the packaged sidebar", () => {
    expect(appRoutes.some((route) => route.id === "codegDev")).toBe(false);
    expect(getAppRouteByPath("/codeg-dev").id).toBe("codegDev");
    expect(getAppRouteByPath("/unknown").id).toBe("project");
  });

  it("localizes the plugin header and sidebar without changing shared route data", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({ resources: { en: { translation: en }, zh: { translation: zh } }, lng: "en" });
    const route = getAppRouteByPath("/plugins");
    const original = { ...route };
    const english = localizeRoute(route, i18n.getFixedT("en"));
    const chinese = localizeRoute(route, i18n.getFixedT("zh"));
    expect(english.navLabel).toBe(en.plugins.title);
    expect(english.description).toBe(en.pluginPanel.description);
    expect(chinese.title).toBe(zh.pluginPanel.title);
    expect(chinese.scope).toBe(zh.pluginPanel.scope);
    expect(route).toEqual(original);
    expect(english.path).toBe(route.path);
  });
});
