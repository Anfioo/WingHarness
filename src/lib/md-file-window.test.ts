import { describe, expect, it } from "vitest";
import { mdFilePathFromSearch } from "./md-file-window";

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
