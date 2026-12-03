import { describe, expect, it } from "vitest";
import {
  DEFAULT_PINNED_PORTS,
  MAX_PINNED_PORTS,
  isPinnedPort,
  normalizePinnedPorts,
  togglePinnedPort,
} from "./pinned-ports";

describe("normalizePinnedPorts", () => {
  it("drops invalid ports, sorts and deduplicates", () => {
    expect(normalizePinnedPorts([8080, 0, 3000, 8080, 65_536, 1.5, -1, 51])).toEqual([
      51, 3000, 8080,
    ]);
  });

  it("caps the list at 50 ports", () => {
    const ports = Array.from({ length: 60 }, (_, index) => 60 - index);
    const normalized = normalizePinnedPorts(ports);
    expect(normalized).toHaveLength(MAX_PINNED_PORTS);
    expect(normalized[0]).toBe(1);
  });

  it("keeps the five defaults in ascending order", () => {
    expect(normalizePinnedPorts(DEFAULT_PINNED_PORTS)).toEqual([3000, 5173, 5432, 8080, 27017]);
  });
});

describe("togglePinnedPort", () => {
  it("adds an absent port and removes a present one", () => {
    expect(togglePinnedPort([3000, 8080], 5173)).toEqual([3000, 5173, 8080]);
    expect(togglePinnedPort([3000, 5173, 8080], 5173)).toEqual([3000, 8080]);
  });

  it("ignores an out-of-range port", () => {
    expect(togglePinnedPort([3000], 0)).toEqual([3000]);
    expect(togglePinnedPort([3000], 65_536)).toEqual([3000]);
  });
});

describe("isPinnedPort", () => {
  it("matches exactly", () => {
    expect(isPinnedPort([3000, 8080], 8080)).toBe(true);
    expect(isPinnedPort([3000, 8080], 80)).toBe(false);
  });
});
