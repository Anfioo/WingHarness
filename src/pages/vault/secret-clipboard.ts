const CLEAR_DELAY_MS = 30_000;

/**
 * Copies a secret, then tries to clear the clipboard once the usual window for
 * pasting has passed.
 *
 * The cleanup reads the clipboard back before writing, so a value the user
 * copied afterwards is left alone; a refused read or write (no permission, no
 * focus) is ignored — the copy itself already succeeded.
 */
export async function copySecret(value: string): Promise<void> {
  await navigator.clipboard.writeText(value);
  window.setTimeout(() => {
    void navigator.clipboard
      .readText()
      .then((current) => (current === value ? navigator.clipboard.writeText("") : undefined))
      .catch(() => undefined);
  }, CLEAR_DELAY_MS);
}
