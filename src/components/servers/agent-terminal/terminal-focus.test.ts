import { describe, expect, it } from "vitest";
import { TerminalFocus } from "./terminal-focus";

describe("AI terminal focus", () => {
  const first = { sessionId: "shell-a", displayId: "run" };

  it("waits for the requested cold-start session regardless of snapshot order", () => {
    const focus = new TerminalFocus();
    focus.request(first);
    expect(focus.select("shell-b", true)).toBe(false);
    expect(focus.select(first.sessionId, false)).toBe(true);
    expect(focus.select("shell-b", false)).toBe(false);
    expect(focus.matches(first)).toBe(true);
  });

  it("does not steal focus back after switching away before the snapshot", () => {
    const focus = new TerminalFocus();
    focus.request(first);
    expect(focus.cancel()).toEqual(first);
    expect(focus.cancel()).toBeUndefined();
    expect(focus.select(first.sessionId, false)).toBe(false);
    expect(focus.select(first.sessionId, true)).toBe(false);
    expect(focus.matches(first)).toBe(false);
  });

  it("requires a new display request after switching back to the same pane", () => {
    const focus = new TerminalFocus();
    focus.request(first);
    expect(focus.select(first.sessionId, true)).toBe(true);
    expect(focus.cancel()).toBe(first);
    expect(focus.matches(first)).toBe(false);
    const next = { ...first, displayId: "after-approval" };
    focus.request(next);
    expect(focus.select(first.sessionId, false)).toBe(true);
    expect(focus.matches(first)).toBe(false);
    expect(focus.matches(next)).toBe(true);
    expect(focus.cancel()).toBe(next);
  });

  it("never acknowledges a URL hint or a normal shell", () => {
    const focus = new TerminalFocus();
    focus.request({ sessionId: first.sessionId });
    expect(focus.select(first.sessionId, false)).toBe(true);
    expect(focus.cancel()).toBeUndefined();
    focus.request(undefined);
    expect(focus.cancel()).toBeUndefined();
    expect(focus.select("new-shell", true)).toBe(true);
  });
});
