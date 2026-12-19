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

const routeItem = (label: SidebarLeafItem["label"], labelI18n?: SidebarLeafItem["labelI18n"]) => ({
  kind: "route" as const,
  id: "route:notes",
  route: "notes",
  label,
  labelI18n,
});

function configWith(item: SidebarLeafItem): SidebarConfig {
  return {
    version: 1,
    groups: [{ id: "group:agents", name: "Agent", items: [item] }],
  };
}

describe("sidebar localization", () => {
  it("returns the requested language and falls back to the other one", () => {
    expect(localizedText({ zh: "中文", en: "English" }, "zh")).toBe("中文");
    expect(localizedText({ zh: "中文", en: "English" }, "en")).toBe("English");
    expect(localizedText({ zh: "中文" }, "en")).toBe("中文");
    expect(localizedText({ en: "English" }, "zh")).toBe("English");
    expect(localizedText("旧名称", "en")).toBe("旧名称");
    expect(localizedText({ zh: "   " }, "zh")).toBeNull();
  });

  it("shows built-in names and group names in the selected language", () => {
    const config = buildDefaultConfig(appRoutes);
    const english = resolveSidebar(
      config,
      appRoutes.map((route) => localizeRoute(route, "en")),
      [],
      undefined,
      [],
      "en"
    );
    const chinese = resolveSidebar(
      config,
      appRoutes.map((route) => localizeRoute(route, "zh")),
      [],
      undefined,
      [],
      "zh"
    );

    expect(english[0].name).toBe("Workspace");
    expect(chinese[0].name).toBe("工作台");
    const leaves = (groups: ReturnType<typeof resolveSidebar>): ResolvedLeaf[] =>
      groups
        .flatMap((group) => group.items)
        .flatMap((item) => (item.kind === "parent" ? item.children : [item]));
    const englishNotes = leaves(english).find((item) => item.ref === "notes");
    const chineseNotes = leaves(chinese).find((item) => item.ref === "notes");
    expect(englishNotes?.label).toBe("Notes");
    expect(chineseNotes?.label).toBe("笔记");
  });

  it("seeds built-in translations into the layout, including second-level entries", () => {
    const config: SidebarConfig = {
      version: 1,
      groups: [
        {
          id: "group:workspace",
          name: "工作台",
          items: [
            {
              kind: "parent",
              id: "parent:1",
              name: "父级",
              defaultChild: "route:notes",
              children: [routeItem(null)],
            },
          ],
        },
      ],
    };

    const seeded = ensureLocalizedDefaults(config);
    expect(seeded.groups[0].nameI18n).toEqual({ zh: "工作台", en: "Workspace" });
    const parent = seeded.groups[0].items[0];
    expect(parent.kind).toBe("parent");
    if (parent.kind !== "parent") return;
    const child = parent.children[0];
    expect(child.labelI18n).toEqual({ zh: "笔记", en: "Notes" });
    expect(child.kind === "route" && child.scopeI18n?.en).toBeTruthy();
    expect(child.kind === "route" && child.notesI18n?.en).toBeTruthy();

    // A custom label is never overwritten by a built-in one.
    const custom = configWith(routeItem(null, { zh: "我的笔记" }));
    expect(ensureLocalizedDefaults(custom).groups[0].items[0].kind === "route").toBe(true);
    const customItem = ensureLocalizedDefaults(custom).groups[0].items[0];
    expect(customItem.kind === "route" && customItem.labelI18n).toEqual({ zh: "我的笔记" });
  });

  it("renders custom labels per language and keeps legacy labels", () => {
    const localized = resolveSidebar(
      configWith(routeItem(null, { zh: "中文名", en: "English name" })),
      appRoutes.map((route) => localizeRoute(route, "en")),
      [],
      undefined,
      [],
      "en"
    );
    const fallback = resolveSidebar(
      configWith(routeItem("旧名称")),
      appRoutes.map((route) => localizeRoute(route, "en")),
      [],
      undefined,
      [],
      "en"
    );
    const empty = configWith(routeItem(null, { en: "English only" }));
    const otherLanguage = resolveSidebar(
      empty,
      appRoutes.map((route) => localizeRoute(route, "zh")),
      [],
      undefined,
      [],
      "zh"
    );

    expect(localized[0].items[0].kind === "route" && localized[0].items[0].label).toBe(
      "English name"
    );
    expect(fallback[0].items[0].kind === "route" && fallback[0].items[0].label).toBe("旧名称");
    expect(otherLanguage[0].items[0].kind === "route" && otherLanguage[0].items[0].label).toBe(
      "English only"
    );
  });
});
