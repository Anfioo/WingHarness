import { describe, expect, it } from "vitest";
import {
  BROWSER_CREDENTIALS_WIDTH,
  buildCredentialsWindowQuery,
  computeCredentialsWindowPosition,
  parseCredentialsWindowQuery,
} from "./browser-credentials-window";

const anchor = { left: 400, top: 40, right: 424, bottom: 64, width: 24, height: 24 };

describe("computeCredentialsWindowPosition", () => {
  it("aligns the popup's right edge with the button and sits below it", () => {
    expect(
      computeCredentialsWindowPosition({
        anchor,
        windowPosition: { x: 100, y: 50 },
        scaleFactor: 1,
        width: BROWSER_CREDENTIALS_WIDTH,
        height: 288,
      })
    ).toEqual({ x: 172, y: 118 });
  });

  it("converts physical window coordinates with the scale factor", () => {
    expect(
      computeCredentialsWindowPosition({
        anchor,
        windowPosition: { x: 150, y: 75 },
        scaleFactor: 1.5,
        width: BROWSER_CREDENTIALS_WIDTH,
        height: 288,
      })
    ).toEqual({ x: 172, y: 118 });
  });

  it("clamps the popup inside the monitor", () => {
    const monitor = { x: 0, y: 0, width: 1920, height: 1080 };
    expect(
      computeCredentialsWindowPosition({
        anchor: { left: 0, top: 0, right: 10, bottom: 24, width: 10, height: 24 },
        windowPosition: { x: 0, y: 0 },
        scaleFactor: 1,
        width: BROWSER_CREDENTIALS_WIDTH,
        height: 288,
        monitor,
      })
    ).toEqual({ x: 0, y: 28 });

    expect(
      computeCredentialsWindowPosition({
        anchor: { left: 0, top: 2000, right: 24, bottom: 2024, width: 24, height: 24 },
        windowPosition: { x: 0, y: 0 },
        scaleFactor: 1,
        width: BROWSER_CREDENTIALS_WIDTH,
        height: 288,
        monitor,
      })
    ).toEqual({ x: 0, y: 1080 - 288 });
  });

  it("clamps with a fractional scale factor", () => {
    expect(
      computeCredentialsWindowPosition({
        anchor: { left: 0, top: 0, right: 10, bottom: 24, width: 10, height: 24 },
        windowPosition: { x: 0, y: 0 },
        scaleFactor: 1.25,
        width: BROWSER_CREDENTIALS_WIDTH,
        height: 288,
        monitor: { x: 0, y: 0, width: 1920, height: 1080 },
      })
    ).toEqual({ x: 0, y: 28 });
  });
});

describe("credentials window query", () => {
  it("carries only the tab id, origin and insecure flag", () => {
    const query = buildCredentialsWindowQuery({
      tabId: "abcd1234",
      origin: "https://example.com",
      insecure: false,
    });
    const params = new URLSearchParams(query);
    expect([...params.keys()].sort()).toEqual(["origin", "tab"]);
    expect(params.get("tab")).toBe("abcd1234");
    expect(params.get("origin")).toBe("https://example.com");

    const insecureQuery = buildCredentialsWindowQuery({
      tabId: "abcd1234",
      origin: "http://localhost:3000",
      insecure: true,
    });
    expect(new URLSearchParams(insecureQuery).get("insecure")).toBe("1");
  });

  it("round-trips a valid query and derives insecurity from http", () => {
    const query = buildCredentialsWindowQuery({
      tabId: "abcd1234",
      origin: "http://localhost:3000",
      insecure: true,
    });
    expect(parseCredentialsWindowQuery(`?${query}`)).toEqual({
      tabId: "abcd1234",
      origin: "http://localhost:3000",
      insecure: true,
    });
  });

  it("refuses an invalid tab id and a non-origin address", () => {
    expect(
      parseCredentialsWindowQuery(
        "?tab=bad%20id&origin=https%3A%2F%2Fexample.com%2Fpath&insecure=1"
      )
    ).toEqual({ tabId: "", origin: null, insecure: false });
    expect(parseCredentialsWindowQuery("?tab=abcd1234&origin=javascript%3Aalert(1)")).toEqual({
      tabId: "abcd1234",
      origin: null,
      insecure: false,
    });
    expect(parseCredentialsWindowQuery("?tab=abcd1234&origin=tauri%3A%2F%2Flocalhost")).toEqual({
      tabId: "abcd1234",
      origin: null,
      insecure: false,
    });
  });
});
