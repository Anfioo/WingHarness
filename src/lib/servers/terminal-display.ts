/** Acknowledge this request only after a visible terminal had a frame to paint. */
export function confirmTerminalDisplay(
  isTarget: () => boolean,
  respond: (visible: boolean) => void
) {
  let cancelled = false;
  let frame = requestAnimationFrame(() => {
    if (cancelled) return;
    frame = requestAnimationFrame(() => {
      if (!cancelled) respond(document.visibilityState === "visible" && isTarget());
    });
  });
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    cancelAnimationFrame(frame);
    respond(false);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState !== "visible") cancel();
  };
  document.addEventListener("visibilitychange", onVisibilityChange);
  return () => {
    document.removeEventListener("visibilitychange", onVisibilityChange);
    cancel();
  };
}
