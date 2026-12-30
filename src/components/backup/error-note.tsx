import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { backupErrorKey, type BackupError } from "@/commands";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

type ErrorNoteProps = {
  id?: string;
  /** Announce the message when it appears instead of only on focus. */
  alert?: boolean;
  className?: string;
  children: ReactNode;
};

/** Validation errors are translation keys. Keep I/O diagnostics out of the
 * toast, but show the source and system message where they can be copied. */
export function BackupCreateError({ error }: { error: string | BackupError }) {
  const { t } = useAppTranslation();
  return (
    <ErrorNote alert>
      {t(typeof error === "string" ? error : backupErrorKey(error.code))}
      {typeof error !== "string" && error.code === "io" && (
        <span className="mt-1 block text-xs break-all select-text">
          {[error.detail, error.message].filter(Boolean).join(": ")}
        </span>
      )}
    </ErrorNote>
  );
}

/** A readable inline error: foreground text with a warning icon, never red-on-dark. */
export function ErrorNote({ id, alert = false, className, children }: ErrorNoteProps) {
  return (
    <p
      id={id}
      role={alert ? "alert" : undefined}
      className={cn("text-foreground flex items-start gap-1.5 text-sm", className)}
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}
