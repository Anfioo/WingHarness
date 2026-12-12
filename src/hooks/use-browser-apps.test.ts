import { describe, expect, it } from "vitest";
import type { AppView } from "@/commands";
import { countMissing } from "./use-browser-apps";

function view(id: string, available: boolean): AppView {
  return {
    app: {
      id,
      label: id,
      path: `C:\\Apps\\${id}.exe`,
      args: null,
      workdir: null,
      icon: null,
    },
    available,
  };
}

describe("countMissing", () => {
  it("counts only the entries whose path is gone", () => {
    expect(countMissing([view("a", true), view("b", false), view("c", false)])).toBe(2);
  });

  it("reports zero when every path still exists", () => {
    expect(countMissing([view("a", true), view("b", true)])).toBe(0);
  });

  it("reports zero for an empty list", () => {
    expect(countMissing([])).toBe(0);
  });
});
