import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmTerminalDisplay } from "./terminal-display";

function screen() {
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", doc);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: number) => frames.delete(frame));
  return {
    hide() {
      doc.visibilityState = "hidden";
      doc.dispatchEvent(new Event("visibilitychange"));
    },
    paint() {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((frame) => frame(0));
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("AI terminal display confirmation", () => {
  it("waits for paint, invalidates the old view and never reuses its acknowledgement", () => {
    const { paint } = screen();
    const first = vi.fn();
    const next = vi.fn();
    const release = confirmTerminalDisplay(() => true, first);
    paint();
    expect(first).not.toHaveBeenCalled();
    paint();
    expect(first).toHaveBeenCalledWith(true);
    release();
    expect(first).toHaveBeenLastCalledWith(false);
    const cancel = confirmTerminalDisplay(() => true, next);
    paint();
    cancel();
    paint();
    expect(next.mock.calls).toEqual([[false]]);
  });

  it("checks the actual target after layout rather than when focus was requested", () => {
    const { paint } = screen();
    const answer = vi.fn();
    let active = true;
    const release = confirmTerminalDisplay(() => active, answer);
    paint();
    active = false;
    paint();
    expect(answer.mock.calls).toEqual([[false]]);
    release();
  });

  it("revokes visibility when minimized even if a frame is still pending", () => {
    const { paint, hide } = screen();
    const answer = vi.fn();
    const release = confirmTerminalDisplay(() => true, answer);
    paint();
    hide();
    paint();
    release();
    expect(answer.mock.calls).toEqual([[false]]);
  });
});
