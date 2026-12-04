// The check report: four summary counts, then the blocked findings, the
// warnings and the ignored/scanned paths. It is presentational; the publish
// dialog and the check tab both render it.

import type { CheckFinding, CheckReport as CheckReportData } from "@/commands";
import { PathText, SectionLabel, ToneBadge, type Tone } from "@/components/agent-sync/display";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";

type CheckReportProps = {
  report: CheckReportData;
  className?: string;
};

function SummaryTile({ label, count, tone }: { label: string; count: number; tone: Tone }) {
  return (
    <div
      className={cn(
        "rounded-md border px-3 py-2",
        tone === "destructive" && "border-destructive/30 bg-destructive/5",
        tone === "amber" && "border-amber-500/30 bg-amber-500/5",
        tone === "muted" && "border-border bg-muted/30",
        tone === "emerald" && "border-emerald-500/30 bg-emerald-500/5"
      )}
    >
      <div
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone === "destructive" && "text-destructive",
          tone === "amber" && "text-amber-700 dark:text-amber-400"
        )}
      >
        {count}
      </div>
      <div className="text-muted-foreground text-xs">{label}</div>
    </div>
  );
}

function FindingRow({ finding, tone }: { finding: CheckFinding; tone: "blocked" | "warning" }) {
  return (
    <li
      className={cn(
        "space-y-1 rounded-md border px-3 py-2",
        tone === "blocked"
          ? "border-destructive/30 bg-destructive/5"
          : "border-amber-500/30 bg-amber-500/5"
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <PathText path={finding.path} maxLength={80} copyable />
        <ToneBadge tone={tone === "blocked" ? "destructive" : "amber"}>{finding.rule}</ToneBadge>
      </div>
      <p className="text-muted-foreground text-xs break-words">{finding.message}</p>
    </li>
  );
}

function PathList({ paths }: { paths: string[] }) {
  return (
    <ul className="border-border divide-border divide-y rounded-md border">
      {paths.map((path, index) => (
        <li key={`${path}:${index}`} className="px-3 py-1.5">
          <PathText path={path} maxLength={88} copyable />
        </li>
      ))}
    </ul>
  );
}

/** Renders one check report with copyable paths. */
export function CheckReport({ report, className }: CheckReportProps) {
  const { t } = useAppTranslation();

  return (
    <div className={cn("space-y-5", className)}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <SummaryTile
          label={t("agent-sync.check.blocked")}
          count={report.blocked.length}
          tone="destructive"
        />
        <SummaryTile
          label={t("agent-sync.check.warnings")}
          count={report.warnings.length}
          tone="amber"
        />
        <SummaryTile
          label={t("agent-sync.check.ignored")}
          count={report.ignored.length}
          tone="muted"
        />
        <SummaryTile
          label={t("agent-sync.check.scanned")}
          count={report.scanned.length}
          tone="emerald"
        />
      </div>

      <section className="space-y-2">
        <SectionLabel>{t("agent-sync.check.blocked")}</SectionLabel>
        {report.blocked.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noBlocked")}</p>
        ) : (
          <ul className="space-y-2">
            {report.blocked.map((finding, index) => (
              <FindingRow
                key={`${finding.rule}:${finding.path}:${index}`}
                finding={finding}
                tone="blocked"
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel>{t("agent-sync.check.warnings")}</SectionLabel>
        {report.warnings.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noWarnings")}</p>
        ) : (
          <ul className="space-y-2">
            {report.warnings.map((finding, index) => (
              <FindingRow
                key={`${finding.rule}:${finding.path}:${index}`}
                finding={finding}
                tone="warning"
              />
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel>{t("agent-sync.check.ignored")}</SectionLabel>
        {report.ignored.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noIgnored")}</p>
        ) : (
          <details className="group text-xs">
            <summary className="text-muted-foreground cursor-pointer">
              {t("agent-sync.check.showIgnored", { count: report.ignored.length })}
            </summary>
            <div className="mt-2">
              <PathList paths={report.ignored} />
            </div>
          </details>
        )}
      </section>

      <section className="space-y-2">
        <SectionLabel>{t("agent-sync.check.scanned")}</SectionLabel>
        {report.scanned.length === 0 ? (
          <p className="text-muted-foreground text-xs">{t("agent-sync.check.noScanned")}</p>
        ) : (
          <details className="group text-xs">
            <summary className="text-muted-foreground cursor-pointer">
              {t("agent-sync.check.showScanned", { count: report.scanned.length })}
            </summary>
            <div className="mt-2">
              <PathList paths={report.scanned} />
            </div>
          </details>
        )}
      </section>
    </div>
  );
}
