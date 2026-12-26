import { isKeyboardViewError } from "@/commands";

const ERROR_KEY_MAP: Record<string, string> = {
  "unsupported-platform": "keyboardView.errors.unsupportedPlatform",
  "invalid-input": "keyboardView.errors.invalidInput",
  "not-found": "keyboardView.errors.notFound",
  io: "keyboardView.errors.io",
  "hook-failed": "keyboardView.errors.hookFailed",
  internal: "keyboardView.errors.internal",
};

export { isKeyboardViewError };

/** The i18n key (`keyboardView.errors.*`) for a rejected command. */
export function keyboardViewErrorKey(error: unknown): string {
  const code = isKeyboardViewError(error) ? error.code : "internal";
  return ERROR_KEY_MAP[code] ?? "keyboardView.errors.internal";
}
