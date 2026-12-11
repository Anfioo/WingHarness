import { describe, expect, it } from "vitest";
import type { Link } from "@/commands";
import { mergeLink } from "./use-browser-links";

const links: Link[] = [
  { id: "l_000001", url: "https://a.example/", label: "A", createdAt: 1 },
  { id: "l_000002", url: "https://b.example/", label: "B", createdAt: 2 },
  { id: "l_000003", url: "https://c.example/", label: "C", createdAt: 3 },
];

describe("mergeLink", () => {
  it("appends a bookmark that is not in the list yet", () => {
    const added: Link = {
      id: "l_000004",
      url: "https://d.example/",
      label: "D",
      createdAt: 4,
    };

    expect(mergeLink(links, added)).toEqual([...links, added]);
  });

  it("replaces a bookmark in place without moving the others", () => {
    const edited: Link = { ...links[1], label: "B renamed" };

    const merged = mergeLink(links, edited);

    expect(merged).toEqual([links[0], edited, links[2]]);
  });

  it("leaves the original list untouched", () => {
    const edited: Link = { ...links[1], label: "B renamed" };

    mergeLink(links, edited);

    expect(links[1].label).toBe("B");
  });
});
