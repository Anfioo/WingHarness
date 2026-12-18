import { confirmDialog } from "@/components/confirm";

/**
 * Compare the values a draft would write; row order, blank aliases and
 * untouched defaults do not make a draft dirty.
 */
export function sameConfigValues(
  left: Record<string, string | null>,
  right: Record<string, string | null>
): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  for (const key of keys) {
    if ((left[key] ?? null) !== (right[key] ?? null)) return false;
  }
  return true;
}

/** The one discard confirmation shared by the configuration forms. */
export function confirmDiscardDraft(labels: {
  title: string;
  description: string;
  confirmLabel: string;
}): Promise<boolean> {
  return confirmDialog({ ...labels, destructive: true });
}
