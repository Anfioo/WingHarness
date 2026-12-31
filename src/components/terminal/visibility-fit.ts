import type { Terminal, ITerminalAddon } from "@xterm/xterm";

/**
 * A shared helper for a terminal grid that can become temporarily unmeasurable
 * (a hidden tab, cached page, or minimized WebView2 window).
 *
 * `FitAddon.fit()` trusts whatever container size it sees and clamps to a tiny
 * 2x1 grid when the container is zero-sized; on ConPTY that truncates the
 * current prompt line, which Windows cannot restore when the grid grows again.
 * Suppressing those degenerate fits preserves the real grid and the PTY size.
 */
export function installVisibilityAwareFit(
  term: Terminal,
  fit: ITerminalAddon & { fit: () => void }
): void {
  const originalFit = fit.fit.bind(fit);
  let lastGood: { cols: number; rows: number } | null = null;

  const isMeasurable = () => {
    const element = term.element;
    const parent = element?.parentElement;
    if (!element || !parent) return false;
    const style = typeof getComputedStyle === "function" ? getComputedStyle(parent) : null;
    const width = style ? parseInt(style.getPropertyValue("width"), 10) : parent.clientWidth;
    const height = style ? parseInt(style.getPropertyValue("height"), 10) : parent.clientHeight;
    return (
      document.visibilityState === "visible" &&
      parent.clientWidth > 0 &&
      parent.clientHeight > 0 &&
      (!Number.isNaN(width) ? width : parent.clientWidth) > 0 &&
      (!Number.isNaN(height) ? height : parent.clientHeight) > 0
    );
  };

  fit.fit = () => {
    if (!isMeasurable()) return;
    const parent = term.element?.parentElement;
    // WebView2 reports a transient ~100x16px placeholder while minimizing.
    // Fitting that clamps the grid to 2x1 and ConPTY truncates the active line.
    if (parent && parent.clientWidth < 160 && parent.clientHeight < 48) return;
    originalFit();
    if (term.cols >= 10 && term.rows >= 4) {
      lastGood = { cols: term.cols, rows: term.rows };
    }
  };

  const sync = () => {
    if (document.visibilityState !== "visible") return;
    if (isMeasurable()) {
      fit.fit();
    } else if (lastGood && (term.cols < 10 || term.rows < 4)) {
      term.resize(lastGood.cols, lastGood.rows);
    }
  };

  document.addEventListener("visibilitychange", sync);
  window.addEventListener("focus", sync);
}
