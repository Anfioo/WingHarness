// The check report: blocked findings, warnings, ignored paths and the
// per-file scan result. It is presentational; the publish dialog and the check
// tab both render it.

import { Copy } from "lucide-react";
import { toast } from "sonner";
import type { CheckFinding, CheckReport as CheckReportData } from "@/commands";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

type CheckReportProps = {
  report: CheckReportData;
  className?: string;
};

type FindingRowProps = {
  finding: CheckFinding;
  tone: "blocked" | "warning";
  copyLabel: string;
  onCopy: (path: string) => void;
};

function FindingRow({ finding, tone, copyLabel, onCopy }: FindingRowProps) {
  return (
    <li
      className={cn(
        "rounded-md border px-3 py-2",
        tone === "blocked"
          ? "border-destructive/40 bg-destructive/5"
          : "border-amber-500/40 bg-amber-500/5"
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "font-mono text-xs break-all",
                tone === "blocked" ? "text-destructive" : "text-amber-700 dark:text-amber-400"
              )}
            >
              {finding.path}
            </span>
            <Badge variant="outline" className="font-mono">
              {finding.rule}
            </Badge>
          </div>
          <p className="text-muted-foreground text-xs break-words">{finding.message}</p>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={copyLabel}
          title={copyLabel}
          onClick={() => onCopy(finding.path)}
        >
          <Copy />
        </Button>
      </div>
    </li>
  );
}

type PathListProps = {
  paths: string[];
  copyLabel: string;
  onCopy: (path: string) => void;
};

function PathList({ paths, copyLabel, onCopy }: PathListProps) {
  return (
    <ul className="space-y-1">
      {paths.map((path, index) => (
        <li
          key={`${path}:${index}`}
          className="border-border flex items-center justify-between gap-2 rounded-md border px-3 py-1.5"
        >
          <span className="text-muted-foreground min-w-0 font-mono text-xs break-all">{path}</span>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={copyLabel}
            title={copyLabel}
            onClick={() => onCopy(path)}
          >
            <Copy />
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** Renders one check report with copyable paths. */
export function CheckReport({ report, className }: CheckReportProps) {
  const { t } = useAppTranslation();
  const copyLabel = t("agent-sync.common.copy");

  const copyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      toast.success(t("agent-sync.check.copied"));
    } catch {
      // Clipboard access can be refused; the path stays selectable by hand.
    }
  };

  return (
    <div className={cn("space-y-5", className)}>
      <section className="space-y-2">
        <h3 className="text-destructive text-sm font-medium">
          {t("agent-sync.check.blocked")}
          <span className="text-muted-foreground ml-1.5 font-normal tabular-nums">
            {report.blocked.length}
          </span>
        </h3>
        {report.blocked.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noBlocked")}</p>
        ) : (
          <ul className="space-y-2">
            {report.blocked.map((finding, index) => (
              <FindingRow
                key={`${finding.rule}:${finding.path}:${index}`}
                finding={finding}
                tone="blocked"
                copyLabel={copyLabel}
                onCopy={(path) => void copyPath(path)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium text-amber-700 dark:text-amber-400">
          {t("agent-sync.check.warnings")}
          <span className="text-muted-foreground ml-1.5 font-normal tabular-nums">
            {report.warnings.length}
          </span>
        </h3>
        {report.warnings.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noWarnings")}</p>
        ) : (
          <ul className="space-y-2">
            {report.warnings.map((finding, index) => (
              <FindingRow
                key={`${finding.rule}:${finding.path}:${index}`}
                finding={finding}
                tone="warning"
                copyLabel={copyLabel}
                onCopy={(path) => void copyPath(path)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">
          {t("agent-sync.check.ignored")}
          <span className="text-muted-foreground ml-1.5 font-normal tabular-nums">
            {report.ignored.length}
          </span>
        </h3>
        {report.ignored.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noIgnored")}</p>
        ) : (
          <PathList
            paths={report.ignored}
            copyLabel={copyLabel}
            onCopy={(path) => void copyPath(path)}
          />
        )}
      </section>

      <section>
        {report.scanned.length === 0 ? (
          <>
            <h3 className="text-sm font-medium">
              {t("agent-sync.check.scanned")}
              <span className="text-muted-foreground ml-1.5 font-normal tabular-nums">0</span>
            </h3>
            <p className="text-muted-foreground mt-2 text-xs">{t("agent-sync.check.noScanned")}</p>
          </>
        ) : (
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium">
              {t("agent-sync.check.scanned")}
              <span className="text-muted-foreground ml-1.5 font-normal tabular-nums">
                {report.scanned.length}
              </span>
            </summary>
            <div className="mt-2">
              <PathList
                paths={report.scanned}
                copyLabel={copyLabel}
                onCopy={(path) => void copyPath(path)}
              />
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
