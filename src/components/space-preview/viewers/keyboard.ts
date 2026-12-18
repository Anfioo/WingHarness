// Sandboxed document frames cannot bubble keyboard events into the app window.
// Let the app decide which keys it handles so custom shortcuts and modifiers work too.

// Fields, selectors and rich-text editors own every key they receive.
const EDITABLE_TARGET =
  "input, textarea, select, [contenteditable='true'], [role='combobox'], [role='listbox'], [role='option'], [role='textbox'], [role='spinbutton']";

// A focused control with its own Space action must activate, not close the window.
const SPACE_CONTROL_TARGET =
  "button, a[href], summary, audio, video, [role='button'], [role='tab'], [role='treeitem'], [role='slider'], [role='checkbox'], [role='switch'], [role='radio'], [role='menu'], [role='menuitem'], [role='gridcell'], [contenteditable='true']";

// Widgets that consume arrow keys themselves.
const ARROW_LOCAL_TARGET =
  "[role='tree'], [role='treeitem'], [role='slider'], [role='grid'], [role='gridcell'], [role='listbox'], [role='menu'], [role='tablist'], input[type='range'], audio, video";

// An open popover, dialog, menu or select is the top layer; it owns Esc and the
// keys that move inside it.
const OVERLAY_TARGET =
  "[data-radix-popper-content-wrapper], [data-slot='popover-content'], [data-slot='dialog-content'], [data-slot='alert-dialog-content'], [data-slot='select-content'], [data-slot='dropdown-menu-content'], [data-slot='context-menu-content'], [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']";

// Events forwarded from a sandboxed frame have a target from the frame's own
// realm, so `instanceof Element` is not reliable across documents.
function targetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  const candidate = target as Element;
  return typeof candidate.closest === "function" ? candidate : null;
}

function hasOpenOverlay(target: EventTarget | null): boolean {
  if (targetElement(target)?.closest(OVERLAY_TARGET)) return true;
  return document.querySelector(OVERLAY_TARGET) !== null;
}

/**
 * Whether the preview window should act on this key at all. Widgets that own a
 * key, open layers and editable fields filter it out first.
 */
export function previewKeyAllowed(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  const target = targetElement(event.target);
  if (target?.closest(EDITABLE_TARGET)) return false;
  if (hasOpenOverlay(event.target)) return false;
  if (event.key === " " || event.key === "Spacebar") {
    return !target?.closest(SPACE_CONTROL_TARGET);
  }
  if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
    return !target?.closest(ARROW_LOCAL_TARGET);
  }
  return true;
}

export function forwardPreviewKey(event: KeyboardEvent): void {
  const find =
    (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "f";
  if (!find && !previewKeyAllowed(event)) return;
  const forwarded = new KeyboardEvent(event.type, {
    key: event.key,
    code: event.code,
    repeat: event.repeat,
    shiftKey: event.shiftKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    isComposing: event.isComposing,
    cancelable: true,
  });
  if (!window.dispatchEvent(forwarded)) event.preventDefault();
}
