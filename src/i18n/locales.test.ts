import { describe, expect, it } from "vitest";
import { LANGUAGES } from "./languages";

const files = import.meta.glob("./locales/*/*.json", {
  eager: true,
  import: "default",
}) as Record<string, unknown>;

const PLURAL_SUFFIX = /_(zero|one|two|few|many|other)$/;

function load(language: string, stem: string): unknown {
  return files[`./locales/${language}/${stem}.json`];
}

const stems = [
  ...new Set(
    Object.keys(files)
      .map((path) => path.split("/")[3].replace(/\.json$/, ""))
      .sort()
  ),
];

function compare(english: unknown, translated: unknown, path: string, errors: string[]) {
  if (typeof english === "string") {
    // English itself carries a few empty strings meant to be filled in by an
    // interpolation placeholder; only non-empty source text must be translated.
    const blank = typeof translated !== "string" || translated.trim() === "";
    if (blank && english.trim() !== "") errors.push(`${path}: missing or blank text`);
    return;
  }
  if (Array.isArray(english)) {
    if (!Array.isArray(translated) || english.length !== translated.length) {
      errors.push(`${path}: array shape differs`);
      return;
    }
    english.forEach((item, index) => compare(item, translated[index], `${path}[${index}]`, errors));
    return;
  }
  if (english && typeof english === "object") {
    if (!translated || typeof translated !== "object" || Array.isArray(translated)) {
      errors.push(`${path}: expected an object`);
      return;
    }
    const en = english as Record<string, unknown>;
    const tr = translated as Record<string, unknown>;
    const groupKeys = (record: Record<string, unknown>) => {
      const groups = new Map<string, string>();
      for (const key of Object.keys(record)) {
        const base = key.replace(PLURAL_SUFFIX, "");
        if (!groups.has(base)) groups.set(base, key);
      }
      return groups;
    };
    const enGroups = groupKeys(en);
    const trGroups = groupKeys(tr);
    for (const [base, key] of enGroups) {
      const otherKey = trGroups.get(base);
      if (!otherKey) errors.push(`${path}.${base}: missing key`);
      else compare(en[key], tr[otherKey], `${path}.${base}`, errors);
    }
    for (const base of trGroups.keys()) {
      if (!enGroups.has(base)) errors.push(`${path}.${base}: extra key`);
    }
    return;
  }
  if (english !== translated) errors.push(`${path}: value differs`);
}

describe("locale files", () => {
  it("ships the same file set for every language", () => {
    const expected = stems.join(",");
    for (const { code } of LANGUAGES) {
      const present = Object.keys(files)
        .filter((path) => path.startsWith(`./locales/${code}/`))
        .map((path) => path.split("/")[3].replace(/\.json$/, ""))
        .sort();
      expect(present.join(","), `${code} is missing or has extra files`).toBe(expected);
    }
  });

  it("keeps every language structurally identical to English with no blank text", () => {
    const errors: string[] = [];
    for (const { code } of LANGUAGES) {
      if (code === "en") continue;
      for (const stem of stems) {
        compare(load("en", stem), load(code, stem), `${code}/${stem}`, errors);
      }
    }
    expect(errors.slice(0, 40)).toEqual([]);
  });
});
