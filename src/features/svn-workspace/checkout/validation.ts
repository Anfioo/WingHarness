import { pathsExist } from "@/commands";
import { confirmDialog } from "@/components/confirm";
import i18n from "@/i18n";

/** A permissive SVN URL check: an absolute path or one of the known schemes. */
export function isLikelyRepositoryUrl(url: string): boolean {
  const value = url.trim();
  if (!value) return false;
  if (/^(https?|svn|svn\+ssh|file):\/\//i.test(value)) return true;
  // A local repository path (e.g. C:\repo or /srv/repo) is also valid for svn.
  if (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith("/") || value.startsWith("\\\\"))
    return true;
  return false;
}

export interface CheckoutFieldErrors {
  url: string | null;
  target: string | null;
  revision: string | null;
}

export interface CheckoutDraftValues {
  url: string;
  target: string;
  revision?: number;
}

/**
 * Validate the checkout form without rewriting what the user typed. A blank
 * revision means "latest"; any non-blank value must be a positive safe integer,
 * so "12x" is rejected instead of being truncated to 12.
 */
export function validateCheckoutDraft(
  urlInput: string,
  targetInput: string,
  revisionInput: string
): { valid: boolean; errors: CheckoutFieldErrors; values: CheckoutDraftValues } {
  const url = urlInput.trim();
  const target = targetInput.trim();
  const revisionRaw = revisionInput.trim();

  const urlError = !url
    ? i18n.t("svnWorkspace.checkout.url.required")
    : !isLikelyRepositoryUrl(url)
      ? i18n.t("svnWorkspace.checkout.url.invalid")
      : null;
  const targetError = !target ? i18n.t("svnWorkspace.checkout.target.required") : null;

  let revisionError: string | null = null;
  let revision: number | undefined;
  if (revisionRaw) {
    const parsed = /^[0-9]+$/.test(revisionRaw) ? Number(revisionRaw) : Number.NaN;
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      revisionError = i18n.t("svnWorkspace.checkout.invalidRevision");
    } else {
      revision = parsed;
    }
  }

  return {
    valid: !urlError && !targetError && !revisionError,
    errors: { url: urlError, target: targetError, revision: revisionError },
    values: { url, target, revision },
  };
}

/**
 * Probe whether the target already exists. Failures are thrown rather than
 * folded into `false`: an unreadable path is not proof that the directory is
 * absent, and the checkout must not proceed on a failed probe.
 */
export async function probeCheckoutTarget(target: string): Promise<boolean> {
  const [exists] = await pathsExist([target]);
  return Boolean(exists);
}

/** The shared end-of-form confirmation for both checkout entry points. */
export function confirmCheckout({
  target,
  revision,
  exists,
}: {
  target: string;
  revision?: number;
  exists: boolean;
}): Promise<boolean> {
  return confirmDialog(
    exists
      ? {
          title: i18n.t("svnWorkspace.checkout.confirmExisting.title"),
          description: i18n.t("svnWorkspace.checkout.confirmExisting.description"),
          path: target,
          confirmLabel: i18n.t("svnWorkspace.checkout.start"),
          destructive: true,
        }
      : {
          title: i18n.t("svnWorkspace.checkout.confirm.title"),
          description:
            revision !== undefined
              ? i18n.t("svnWorkspace.checkout.confirm.descriptionRevision", { revision })
              : i18n.t("svnWorkspace.checkout.confirm.description"),
          confirmLabel: i18n.t("svnWorkspace.checkout.start"),
        }
  );
}
