import { describe, expect, it } from "vitest";
import { mdFilePathFromSearch, mdLaunchHandler } from "./md-file-window";

it("finishes the initial batch before draining a launch received during a read", async () => {
  const batches = [
    ["a.md", "b.markdown"],
    ["a.md", "c.md"],
  ];
  const log: string[] = [];
  const launch = mdLaunchHandler(
    async () => {
      log.push("drain");
      return batches.shift() ?? [];
    },
    async (path) => {
      await Promise.resolve();
      log.push(path);
    }
  );
  await Promise.all([launch(), launch()]);
  expect(log).toEqual(["drain", "a.md", "b.markdown", "drain", "a.md", "c.md"]);
});

describe("mdFilePathFromSearch", () => {
  it("reads and decodes the path query parameter", () => {
    expect(mdFilePathFromSearch("?path=C%3A%5CNotes%5Ca.md")).toBe("C:\\Notes\\a.md");
    expect(mdFilePathFromSearch("?x=1&path=%E6%96%87%E6%A1%A3%20b.md")).toBe("文档 b.md");
  });

  it("returns an empty string when the path is absent", () => {
    expect(mdFilePathFromSearch("")).toBe("");
    expect(mdFilePathFromSearch("?x=1")).toBe("");
  });
});
