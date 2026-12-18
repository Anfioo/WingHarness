// Only signal that an action failed. Paths, exception details and the retry
// callback stay in the tray window, which is also the fallback if no main
// window is visible. Both webviews share the application origin.
const CHANNEL = "wingharness:tray-action-failed";

export function notifyTrayFailure() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(null);
  channel.close();
}

export function onTrayFailure(notify: () => void) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = () => {
    if (document.visibilityState === "visible") notify();
  };
  return () => channel.close();
}
