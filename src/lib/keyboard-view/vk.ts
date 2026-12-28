// Maps a DOM keyboard event to the statistics VK the global hook records for
// the same physical key. Mirrors `vk::normalize_stats_vk`: the extended Numpad
// Enter becomes 0x10D, and left/right modifiers use their side-specific VKs.

export type KeyboardEventLike = {
  keyCode?: number;
  code?: string;
  location?: number;
};

const VK_NUMPAD_ENTER = 0x10d;

/** Statistics VK for a DOM key event, or null when the key has no VK. */
export function statsVkFromKeyEvent(event: KeyboardEventLike): number | null {
  switch (event.code) {
    case "ShiftLeft":
      return 0xa0;
    case "ShiftRight":
      return 0xa1;
    case "ControlLeft":
      return 0xa2;
    case "ControlRight":
      return 0xa3;
    case "AltLeft":
      return 0xa4;
    case "AltRight":
      return 0xa5;
    case "MetaLeft":
      return 0x5b;
    case "MetaRight":
      return 0x5c;
    case "NumpadEnter":
      return VK_NUMPAD_ENTER;
  }

  const keyCode = event.keyCode ?? 0;
  if (keyCode === 13 && event.location === 3) return VK_NUMPAD_ENTER;
  switch (keyCode) {
    case 16:
      return event.location === 2 ? 0xa1 : 0xa0;
    case 17:
      return event.location === 2 ? 0xa3 : 0xa2;
    case 18:
      return event.location === 2 ? 0xa5 : 0xa4;
    case 91:
      return event.location === 2 ? 0x5c : 0x5b;
  }
  // 229 is Chromium's IME process key.
  if (keyCode <= 0 || keyCode > 0xff || keyCode === 229) return null;
  return keyCode;
}
