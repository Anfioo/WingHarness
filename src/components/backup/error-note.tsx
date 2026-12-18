import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { cn } from "@/lib/utils";

type ErrorNoteProps = {
  id?: string;
  /** Announce the message when it appears instead of only on focus. */
  alert?: boolean;
  className?: string;
  children: ReactNode;
};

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
