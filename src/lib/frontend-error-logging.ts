/**
 * Frontend error reporting into the same log files the Rust side writes.
 *
 * Every window loads this module once before rendering. Uncaught exceptions,
 * rejected promises and `console.error` calls are forwarded through
 * `tauri-plugin-log` under the `webview` target so a crashed or broken page
 * leaves a trace in `<data dir>/logs` even after the window is closed.
 */

import { error as logError } from "@tauri-apps/plugin-log";

let installed = false;

/** Format an arbitrary thrown value without losing its message or stack. */
function describe(value: unknown): string {
  if (value instanceof Error) {
    return value.stack ?? `${value.name}: ${value.message}`;
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Forward one error to Rust; never let logging break the page that called it. */
export function reportFrontendError(message: string): void {
  void logError(message).catch(() => {});
}

/** Install the global listeners and console bridge once per window. */
export function installFrontendErrorLogging(): void {
  if (installed) return;
  installed = true;

  window.addEventListener("error", (event) => {
    const location = event.filename ? ` (${event.filename}:${event.lineno}:${event.colno})` : "";
    reportFrontendError(`window.onerror${location}: ${describe(event.error ?? event.message)}`);
  });

  window.addEventListener("unhandledrejection", (event) => {
    reportFrontendError(`unhandledrejection: ${describe(event.reason)}`);
  });

  const nativeError = console.error;
  console.error = (...args: unknown[]) => {
    nativeError(...args);
    reportFrontendError(`console.error: ${args.map(describe).join(" ")}`);
  };
}
