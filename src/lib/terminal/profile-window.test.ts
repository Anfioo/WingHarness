import { describe, expect, it } from "vitest";
import { profileIdFromSearch } from "./profile-window";

describe("profileIdFromSearch", () => {
  it("reads and decodes the id query parameter", () => {
    expect(profileIdFromSearch("?id=profile-1")).toBe("profile-1");
    expect(profileIdFromSearch("?id=a%20b&x=1")).toBe("a b");
  });

  it("returns an empty string when the id is absent", () => {
    expect(profileIdFromSearch("")).toBe("");
    expect(profileIdFromSearch("?x=1")).toBe("");
  });
});
