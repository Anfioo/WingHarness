import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useUpdater } from "@/hooks/use-updater";
import type { UpdateInstallFailure } from "@/hooks/use-updater";
import { updateErrorMessage } from "@/lib/updater";
import { useAppTranslation } from "@/hooks/use-app-translation";

const AUTO_CHECK_SESSION_KEY = "wingharness-updater-auto-check-started";

/**
 * Runs the startup update check once per session (mounted by the main window's
 * shell). A found update opens the standalone update window; a failed check is
 * surfaced with the underlying reason so "update failed" is diagnosable. A
 * failed restart after an install has no update window left to show it, so it
 * is surfaced here as a toast while the update window keeps the error details.
 */
export function UpdaterAutoCheck() {
  const { checkUpdate, downloading, installFailure, clearInstallFailure } = useUpdater();
  const didAutoCheck = useRef(false);
  const initialFailureRef = useRef<UpdateInstallFailure | null>(installFailure);
  const shownFailureRef = useRef<UpdateInstallFailure | null>(installFailure);
  const { t } = useAppTranslation();

  // A failure stored before this app session is stale: either the restart
  // already happened or the user chose to close the app instead.
  useEffect(() => {
    if (initialFailureRef.current) {
      initialFailureRef.current = null;
      clearInstallFailure();
    }
  }, [clearInstallFailure]);

  useEffect(() => {
    const previous = shownFailureRef.current;
    shownFailureRef.current = installFailure;
    if (!installFailure || installFailure === previous || installFailure.phase !== "restart") {
      return;
    }
    toast.error(t("updater.restartFailed"), { description: installFailure.message });
  }, [installFailure, t]);

  useEffect(() => {
    if (
      didAutoCheck.current ||
      downloading ||
      sessionStorage.getItem(AUTO_CHECK_SESSION_KEY) === "true"
    ) {
      return;
    }

    didAutoCheck.current = true;
    sessionStorage.setItem(AUTO_CHECK_SESSION_KEY, "true");
    void checkUpdate().then((result) => {
      if (result.status === "error") {
        toast.error(t("updater.checkFailed"), { description: updateErrorMessage(result.error) });
      }
    });
  }, [checkUpdate, downloading, t]);

  return null;
}
