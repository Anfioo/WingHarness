import { useState } from "react";
import type { ReactNode } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { writeClipboardText } from "@/lib/svn-core/clipboard";
import { cn } from "@/lib/utils";

/**
 * An inline error bar shared by the SVN panels: warning icon plus readable
 * foreground text (not destructive-coloured prose), with expand/collapse,
 * selection, and copy for long messages, plus an optional action such as the
 * cleanup button. Only one such bar is shown per failure; the shell owns
 * cross-panel failures and the panels own their local ones.
 */
export function SvnErrorBar({
  message,
  prefix,
  action,
  className,
}: {
  message: string;
  prefix?: string;
  action?: ReactNode;
  className?: string;
}) {
  const { t } = useAppTranslation();
  const [expanded, setExpanded] = useState(false);
  const full = prefix ? `${prefix} ${message}`.trim() : message.trim();
  const long = full.length > 120 || full.includes("\n");

  const copy = async () => {
    try {
      await writeClipboardText(full);
      toast.success(t("svnWorkspace.common.errorCopied"));
    } catch {
      toast.error(t("svnWorkspace.common.errorCopyFailed"));
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        "border-destructive/30 bg-destructive/10 text-foreground flex items-start gap-2 border-b px-3 py-1.5 text-xs",
        className
      )}
    >
      <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
      <div
        className={cn(
          "min-w-0 flex-1 [overflow-wrap:anywhere] break-words select-text",
          !expanded && long ? "line-clamp-2" : "whitespace-pre-wrap"
        )}
      >
        {prefix ? <span className="font-medium">{prefix} </span> : null}
        <span>{message}</span>
      </div>
      {long ? (
        <Button
          variant="ghost"
          size="icon-xs"
          className="shrink-0"
          aria-expanded={expanded}
          aria-label={
            expanded ? t("svnWorkspace.common.collapseError") : t("svnWorkspace.common.expandError")
          }
          title={
            expanded ? t("svnWorkspace.common.collapseError") : t("svnWorkspace.common.expandError")
          }
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="icon-xs"
        className="shrink-0"
        aria-label={t("svnWorkspace.common.copyError")}
        title={t("svnWorkspace.common.copyError")}
        onClick={() => void copy()}
      >
        <Copy className="size-3.5" />
      </Button>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
