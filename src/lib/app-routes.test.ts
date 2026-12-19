import { describe, expect, it, vi } from "vitest";
import enNav from "@/i18n/locales/en/sidebar-nav.json";
import zhNav from "@/i18n/locales/zh-CN/sidebar-nav.json";
import jaNav from "@/i18n/locales/ja/sidebar-nav.json";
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
    const chinese = localizeRoute(route, "zh-CN");
    const japanese = localizeRoute(route, "ja");
    expect(english.navLabel).toBe(enNav.routes.plugins.navLabel);
    expect(english.description).toBe(enNav.routes.plugins.description);
    expect(chinese.title).toBe(zhNav.routes.plugins.title);
    expect(chinese.scope).toBe(zhNav.routes.plugins.scope);
    expect(japanese.navLabel).toBe(jaNav.routes.plugins.navLabel);
    expect(route).toEqual(original);
    expect(english.path).toBe(route.path);
  });

  it("maps legacy and regional language tags onto shipped languages", () => {
    expect(localizeRoute(getAppRouteByPath("/plugins"), "zh").title).toBe(
      zhNav.routes.plugins.title
    );
    expect(localizeRoute(getAppRouteByPath("/plugins"), "ja-JP").navLabel).toBe(
      jaNav.routes.plugins.navLabel
    );
  });
});
