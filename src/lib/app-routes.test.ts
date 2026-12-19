import { describe, expect, it, vi } from "vitest";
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

  it("localizes the plugin header and sidebar without changing shared route data", () => {
    const route = getAppRouteByPath("/plugins");
    const original = { ...route };
    const english = localizeRoute(route, "en");
    const chinese = localizeRoute(route, "zh");
    expect(english.navLabel).toBe(en.sidebarNav.routes.plugins.navLabel);
    expect(english.description).toBe(en.sidebarNav.routes.plugins.description);
    expect(chinese.title).toBe(zh.sidebarNav.routes.plugins.title);
    expect(chinese.scope).toBe(zh.sidebarNav.routes.plugins.scope);
    expect(route).toEqual(original);
    expect(english.path).toBe(route.path);
  });
});
