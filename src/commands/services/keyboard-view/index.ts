// Keyboard statistics command service.
//
// Thin, one-to-one wrappers over the `keyboard_view_*` Rust commands. Rejected
// calls throw the engine's `{ code, message, detail }` object; callers branch
// on `code` with `isKeyboardViewError` / `keyboardViewErrorKey`.

import { invokeCommand } from "../../base";
import type { KeyboardLockStates, StatsRange, StatsSettings, StatsSnapshot } from "./types";

export async function keyboardViewSnapshot(range: StatsRange): Promise<StatsSnapshot> {
  return await invokeCommand<{ range: StatsRange }, StatsSnapshot>("keyboard_view_snapshot", {
    range,
  });
}

export async function keyboardViewSettingsUpdate(settings: StatsSettings): Promise<StatsSettings> {
  return await invokeCommand<{ settings: StatsSettings }, StatsSettings>(
    "keyboard_view_settings_update",
    { settings }
  );
}

export async function keyboardViewClearToday(): Promise<void> {
  return await invokeCommand<Record<string, never>, void>("keyboard_view_clear_today", {});
}

export async function keyboardViewClearAll(): Promise<void> {
  return await invokeCommand<Record<string, never>, void>("keyboard_view_clear_all", {});
}

export async function keyboardViewLockStates(): Promise<KeyboardLockStates> {
  return await invokeCommand<Record<string, never>, KeyboardLockStates>(
    "keyboard_view_lock_states",
    {}
  );
}

export async function keyboardViewPressedKeys(): Promise<number[]> {
  return await invokeCommand<Record<string, never>, number[]>("keyboard_view_pressed_keys", {});
}
