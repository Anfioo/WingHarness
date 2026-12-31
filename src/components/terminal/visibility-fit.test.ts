import { afterEach, describe, expect, it, vi } from "vitest";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { installVisibilityAwareFit } from "./visibility-fit";

function fakeParent(width: number, height: number) {
  return {
    clientWidth: width,
    clientHeight: height,
    appendChild() {},
  };
}

function stubDom(visible: boolean, width: number, height: number) {
  const parent = fakeParent(width, height);
  const doc = Object.assign(new EventTarget(), { visibilityState: visible ? "visible" : "hidden" });
  const win = new EventTarget();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
  vi.stubGlobal("getComputedStyle", () => ({
    getPropertyValue: (name: string) =>
      name === "width" ? `${parent.clientWidth}px` : `${parent.clientHeight}px`,
  }));
  return {
    parent,
    doc,
    win,
    element: { parentElement: parent },
  };
}

afterEach(() => vi.unstubAllGlobals());

function writePrompts(term: Terminal): Promise<void> {
  const prompt = "C:\\Users\\Anfioo>";
  return new Promise<void>((resolve) =>
    term.write([prompt, prompt, prompt, prompt].join("\r\n"), resolve)
  );
}

describe("visibility-aware terminal fit", () => {
  it("ignores the transient placeholder WebView2 reports while minimizing", async () => {
    const dom = stubDom(true, 1070, 637);
    const term = new Terminal({ cols: 125, rows: 35, allowProposedApi: true });
    const fit = new FitAddon();
    installVisibilityAwareFit(term, fit);
    Object.defineProperty(term, "element", { configurable: true, value: dom.element });

    await writePrompts(term);
    expect(term.cols).toBe(125);

    // WebView2 keeps visibilityState "visible" and briefly reports ~100x16px.
    dom.parent.clientWidth = 100;
    dom.parent.clientHeight = 16;
    fit.fit();
    expect(term.cols).toBe(125);
    expect(term.buffer.active.getLine(3)?.translateToString(true).trimEnd()).toBe(
      "C:\\Users\\Anfioo>"
    );

    dom.parent.clientWidth = 1070;
    dom.parent.clientHeight = 637;
    fit.fit();
    expect(term.cols).toBeGreaterThan(10);
    expect(term.buffer.active.getLine(3)?.translateToString(true).trimEnd()).toBe(
      "C:\\Users\\Anfioo>"
    );

    term.dispose();
  });

  it("keeps the prompt intact across a hidden/zero-size transition and restore", async () => {
    const dom = stubDom(true, 900, 500);
    const term = new Terminal({ cols: 100, rows: 30, allowProposedApi: true });
    const fit = new FitAddon();
    installVisibilityAwareFit(term, fit);
    Object.defineProperty(term, "element", { configurable: true, value: dom.element });

    const prompt = "C:\\Users\\Anfioo>";
    const written = await new Promise<void>((resolve) =>
      term.write([prompt, prompt, prompt, prompt].join("\r\n"), resolve)
    );
    expect(written).toBeUndefined();
    expect(term.cols).toBe(100);
    expect(term.buffer.active.getLine(3)?.translateToString(true).trimEnd()).toBe(prompt);

    // A fit with a zero-sized, hidden container must not reflow the active prompt line.
    dom.parent.clientWidth = 0;
    dom.parent.clientHeight = 0;
    dom.doc.visibilityState = "hidden";
    dom.doc.dispatchEvent(new Event("visibilitychange"));
    fit.fit();
    expect(term.cols).toBe(100);
    expect(term.buffer.active.getLine(3)?.translateToString(true).trimEnd()).toBe(prompt);

    // Restoring the container re-fits the terminal while keeping the prompt intact.
    dom.parent.clientWidth = 900;
    dom.parent.clientHeight = 500;
    dom.doc.visibilityState = "visible";
    dom.doc.dispatchEvent(new Event("visibilitychange"));
    expect(term.cols).toBeGreaterThan(10);
    expect(term.buffer.active.getLine(3)?.translateToString(true).trimEnd()).toBe(prompt);

    term.dispose();
  });
});
