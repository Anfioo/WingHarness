import { describe, expect, it } from "vitest";
import type { SidebarConfig, SidebarLeafItem } from "@/commands";
import { appRoutes, localizeRoute } from "./app-routes";
import {
  buildDefaultConfig,
  ensureLocalizedDefaults,
  localizedText,
  resolveSidebar,
  type ResolvedLeaf,
} from "./sidebar-config";

const routeItem = (label?: SidebarLeafItem["label"]): SidebarLeafItem => ({
  kind: "route",
  id: "route:notes",
  route: "notes",
  label,
});

function configWith(item: SidebarLeafItem): SidebarConfig {
  return {
    version: 2,
    groups: [{ id: "group:agents", name: { en: "Agent", "zh-CN": "Agent" }, items: [item] }],
  };
}

describe("sidebar localization", () => {
  it("returns the requested language, falling back to English and then any filled entry", () => {
    expect(localizedText({ "zh-CN": "中文", en: "English" }, "zh-CN")).toBe("中文");
    expect(localizedText({ "zh-CN": "中文", en: "English" }, "en")).toBe("English");
    expect(localizedText({ "zh-CN": "中文", en: "English" }, "ja")).toBe("English");
    expect(localizedText({ en: "English" }, "zh-CN")).toBe("English");
    expect(localizedText({ ja: "メモ" }, "fr")).toBe("メモ");
    expect(localizedText({ "zh-CN": "   " }, "zh-CN")).toBeNull();
  });

  it("shows built-in names and group names in the selected language", () => {
    const config = buildDefaultConfig(appRoutes);
    const resolve = (language: string) =>
      resolveSidebar(
        config,
        appRoutes.map((route) => localizeRoute(route, language)),
        [],
        undefined,
        [],
        language
      );
    const english = resolve("en");
    const chinese = resolve("zh-CN");
    const japanese = resolve("ja");

    expect(english[0].name).toBe("Workspace");
    expect(chinese[0].name).toBe("工作台");
    expect(japanese[0].name).toBeTruthy();
    const leaves = (groups: ReturnType<typeof resolveSidebar>): ResolvedLeaf[] =>
      groups
        .flatMap((group) => group.items)
        .flatMap((item) => (item.kind === "parent" ? item.children : [item]));
    const englishNotes = leaves(english).find((item) => item.ref === "notes");
    const chineseNotes = leaves(chinese).find((item) => item.ref === "notes");
    expect(englishNotes?.label).toBe("Notes");
    expect(chineseNotes?.label).toBe("笔记");
  });

  it("seeds built-in translations for every language, including second-level entries", () => {
    const config: SidebarConfig = {
      version: 2,
      groups: [
        {
          id: "group:workspace",
          name: {},
          items: [
            {
              kind: "parent",
              id: "parent:1",
              name: { "zh-CN": "父级" },
              defaultChild: "route:notes",
              children: [routeItem()],
            },
          ],
        },
      ],
    };

    const seeded = ensureLocalizedDefaults(config);
    expect(seeded.groups[0].name["zh-CN"]).toBe("工作台");
    expect(seeded.groups[0].name.en).toBe("Workspace");
    expect(seeded.groups[0].name.ja).toBeTruthy();
    const parent = seeded.groups[0].items[0];
    expect(parent.kind).toBe("parent");
    if (parent.kind !== "parent") return;
    expect(parent.name).toEqual({ "zh-CN": "父级" });
    const child = parent.children[0];
    expect(child.kind).toBe("route");
    if (child.kind !== "route") return;
    expect(child.label?.["zh-CN"]).toBe("笔记");
    expect(child.label?.en).toBe("Notes");
    expect(child.label?.ja).toBeTruthy();
    expect(child.scope?.en).toBeTruthy();
    expect(child.notes?.en).toBeTruthy();

    // A custom value wins; only the missing languages are filled.
    const custom = ensureLocalizedDefaults(configWith(routeItem({ "zh-CN": "我的笔记" })));
    const customItem = custom.groups[0].items[0];
    expect(customItem.kind === "route" && customItem.label?.["zh-CN"]).toBe("我的笔记");
    expect(customItem.kind === "route" && customItem.label?.en).toBe("Notes");
  });

  it("renders custom labels per language", () => {
    const localized = resolveSidebar(
      configWith(routeItem({ "zh-CN": "中文名", en: "English name" })),
      appRoutes.map((route) => localizeRoute(route, "en")),
      [],
      undefined,
      [],
      "en"
    );
    const chinese = resolveSidebar(
      configWith(routeItem({ "zh-CN": "中文名", en: "English name" })),
      appRoutes.map((route) => localizeRoute(route, "zh-CN")),
      [],
      undefined,
      [],
      "zh-CN"
    );
    const otherLanguage = resolveSidebar(
      configWith(routeItem({ en: "English only" })),
      appRoutes.map((route) => localizeRoute(route, "ja")),
      [],
      undefined,
      [],
      "ja"
    );

    expect(localized[0].items[0].kind === "route" && localized[0].items[0].label).toBe(
      "English name"
    );
    expect(chinese[0].items[0].kind === "route" && chinese[0].items[0].label).toBe("中文名");
    expect(otherLanguage[0].items[0].kind === "route" && otherLanguage[0].items[0].label).toBe(
      "English only"
    );
  });
});
