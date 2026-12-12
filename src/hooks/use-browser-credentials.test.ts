import { describe, expect, it } from "vitest";
import type { BrowserCredentialView } from "@/commands";
import {
  browserErrorKeyOf,
  classifyLoadFailure,
  concernsOrigin,
  credentialsReducer,
  initialCredentialsLoad,
  isInsecureOrigin,
  originOf,
} from "./use-browser-credentials";

function view(id: string): BrowserCredentialView {
  return {
    id,
    origin: "https://example.com",
    username: id,
    label: id,
    updatedAt: 0,
  };
}

describe("originOf", () => {
  it("drops the default https port and lowercases the host", () => {
    expect(originOf("https://Example.com:443/login?next=/")).toBe("https://example.com");
  });

  it("keeps a non-default port", () => {
    expect(originOf("http://localhost:3000/a/b")).toBe("http://localhost:3000");
  });

  it("keeps a non-default https port", () => {
    expect(originOf("https://example.com:8443")).toBe("https://example.com:8443");
  });

  it("rejects a scheme that is not http or https", () => {
    expect(originOf("tauri://localhost/index.html")).toBeNull();
    expect(originOf("file:///C:/Users/example/page.html")).toBeNull();
  });

  it("rejects an address that does not parse", () => {
    expect(originOf("example.com")).toBeNull();
    expect(originOf("")).toBeNull();
  });
});

describe("isInsecureOrigin", () => {
  it("flags a plain http origin only", () => {
    expect(isInsecureOrigin("http://example.com")).toBe(true);
    expect(isInsecureOrigin("https://example.com")).toBe(false);
    expect(isInsecureOrigin(null)).toBe(false);
  });
});

describe("concernsOrigin", () => {
  it("matches only the exact origin", () => {
    expect(concernsOrigin(["https://a.example"], "https://a.example")).toBe(true);
    expect(concernsOrigin(["https://b.example"], "https://a.example")).toBe(false);
    expect(concernsOrigin([], "https://a.example")).toBe(false);
    expect(concernsOrigin(["https://a.example"], null)).toBe(false);
  });

  it("matches one origin in a multi-origin import", () => {
    const origins = ["https://a.example", "https://c.example"];
    expect(concernsOrigin(origins, "https://c.example")).toBe(true);
    expect(concernsOrigin(origins, "https://b.example")).toBe(false);
  });
});

describe("browserErrorKeyOf", () => {
  it("parses the JSON string a command rejects with", () => {
    const failure = JSON.stringify({ code: "origin-mismatch", message: "gone" });
    expect(browserErrorKeyOf(failure)).toBe("browser.error.originMismatch");
  });

  it("accepts an already-parsed error object", () => {
    expect(browserErrorKeyOf({ code: "vault-locked", message: "locked" })).toBe(
      "browser.error.vaultLocked"
    );
  });

  it("falls back to the internal copy for a plain message", () => {
    expect(browserErrorKeyOf("boom")).toBe("browser.error.internal");
    expect(browserErrorKeyOf(new Error("boom"))).toBe("browser.error.internal");
  });
});

describe("classifyLoadFailure", () => {
  it("treats a locked vault as a state instead of an error to show", () => {
    const failure = JSON.stringify({ code: "vault-locked", message: "locked" });
    expect(classifyLoadFailure(failure)).toEqual({ locked: true, errorKey: null });
  });

  it("maps any other browser failure to its i18n key", () => {
    const failure = JSON.stringify({ code: "not-found", message: "gone" });
    expect(classifyLoadFailure(failure)).toEqual({
      locked: false,
      errorKey: "browser.error.notFound",
    });
  });

  it("falls back to the internal copy for an unknown failure", () => {
    expect(classifyLoadFailure(new Error("boom"))).toEqual({
      locked: false,
      errorKey: "browser.error.internal",
    });
  });
});

describe("credentialsReducer", () => {
  it("keeps only the newest origin's answer", () => {
    const a = credentialsReducer(initialCredentialsLoad("https://a.example"), {
      type: "refresh",
      origin: "https://a.example",
      request: 1,
    });
    const b = credentialsReducer(a, {
      type: "origin",
      origin: "https://b.example",
      request: 2,
    });
    const loaded = credentialsReducer(b, {
      type: "refresh",
      origin: "https://b.example",
      request: 3,
    });
    const settled = credentialsReducer(loaded, {
      type: "loaded",
      request: 3,
      entries: [view("b")],
    });
    const stale = credentialsReducer(settled, {
      type: "loaded",
      request: 1,
      entries: [view("a")],
    });

    expect(stale.origin).toBe("https://b.example");
    expect(stale.entries.map((entry) => entry.id)).toEqual(["b"]);
    expect(stale.loading).toBe(false);
  });

  it("ignores a locked answer from a previous origin", () => {
    const state = credentialsReducer(initialCredentialsLoad("https://b.example"), {
      type: "origin",
      origin: "https://b.example",
      request: 2,
    });
    const stale = credentialsReducer(state, { type: "locked", request: 1 });
    expect(stale.locked).toBe(false);
  });

  it("clears the list when the vault locks", () => {
    const state = credentialsReducer(initialCredentialsLoad("https://a.example"), {
      type: "loaded",
      request: 0,
      entries: [view("a")],
    });
    const locked = credentialsReducer(state, { type: "vault-locked" });

    expect(locked.entries).toEqual([]);
    expect(locked.locked).toBe(true);
    expect(locked.loading).toBe(false);
  });

  it("starts loading only when there is an origin", () => {
    expect(initialCredentialsLoad(null).loading).toBe(false);
    expect(initialCredentialsLoad("https://a.example").loading).toBe(true);
  });

  it("ignores a refresh and a failure aimed at another origin", () => {
    const state = credentialsReducer(initialCredentialsLoad("https://a.example"), {
      type: "origin",
      origin: "https://a.example",
      request: 2,
    });
    const refreshed = credentialsReducer(state, {
      type: "refresh",
      origin: "https://b.example",
      request: 3,
    });
    const failed = credentialsReducer(refreshed, { type: "failed", request: 99 });

    expect(refreshed).toBe(state);
    expect(failed).toBe(state);
  });
});
