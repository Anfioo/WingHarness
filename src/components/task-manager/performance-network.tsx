// Ported from Argus (https://github.com/Ray-lea/Argus), AGPL-3.0-or-later.
// See docs/UPSTREAM_PROJECTS.md for the porting record.

// One network adapter: received and sent throughput, the connection's kind and
// speed, and its addresses. The device list chooses which adapter this shows.

import { useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { formatBitRate, formatLinkSpeed, formatRate } from "@/components/task-manager/format";
import {
  PerformanceDetailHeader,
  PerformanceEmpty,
  PerformanceSpec,
  PerformanceSpecs,
  PerformanceStat,
  PerformanceStats,
  PerformanceSummary,
  type PerformanceData,
} from "@/components/task-manager/performance-panel";
import { TraceChart } from "@/components/task-manager/trace-chart";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { historyPeak, historySpanSeconds, historyValues } from "@/lib/task-manager/chart-history";
import { rateCeiling } from "@/lib/task-manager/chart-scale";
import { CHART_COLORS } from "@/lib/task-manager/chart-colors";

const ADDRESSES_SHOWN = 3;

function Addresses({ list }: { list: readonly string[] }) {
  const { t } = useAppTranslation();
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, ADDRESSES_SHOWN);
  if (list.length === 0) return <span>—</span>;

  return (
    <span className="flex min-w-0 flex-col items-end gap-0.5">
      {shown.map((address) => (
        <span
          key={address}
          className="text-right font-mono [overflow-wrap:anywhere] break-all select-text"
        >
          {address}
        </span>
      ))}
      {list.length > ADDRESSES_SHOWN && (
        <button
          type="button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
          className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground inline-flex min-h-6 items-center gap-1 rounded px-1 text-xs underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {all
            ? t("taskManager.performance.network.showFewer")
            : t("taskManager.performance.network.showAll", { count: list.length })}
          {all ? (
            <ChevronUp className="size-3.5 shrink-0" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" />
          )}
        </button>
      )}
    </span>
  );
}

export function PerformanceNetwork({
  snapshot,
  history,
  intervalMs,
  id,
}: PerformanceData & { id: string }) {
  const { t } = useAppTranslation();
  const nic = snapshot.hardware.nics.find((entry) => entry.info.id === id);

  if (!nic) {
    return <PerformanceEmpty>{t("taskManager.performance.network.disconnected")}</PerformanceEmpty>;
  }

  const prefix = `nic.${nic.info.id}`;
  const peak = Math.max(
    historyPeak(history, `${prefix}.rx`) ?? 0,
    historyPeak(history, `${prefix}.tx`) ?? 0,
    64 * 1024
  );
  const spanSeconds = historySpanSeconds(intervalMs);

  return (
    <div className="flex min-h-full flex-col gap-4">
      <PerformanceDetailHeader title={nic.info.name} model={nic.info.description || undefined} />

      <TraceChart
        title={t("taskManager.performance.network.throughput")}
        series={[
          {
            label: t("taskManager.performance.network.received"),
            color: CHART_COLORS.netReceived,
            points: historyValues(history, `${prefix}.rx`),
            fill: true,
          },
          {
            label: t("taskManager.performance.network.sent"),
            color: CHART_COLORS.netSent,
            points: historyValues(history, `${prefix}.tx`),
            dashed: true,
          },
        ]}
        max={rateCeiling(peak)}
        unit="rate"
        spanSeconds={spanSeconds}
        fill
        label={t("taskManager.performance.chart.label", { seconds: spanSeconds })}
      />

      <PerformanceSummary>
        <PerformanceStats>
          <PerformanceStat
            label={t("taskManager.performance.network.received")}
            value={formatRate(nic.rx)}
            detail={formatBitRate(nic.rx)}
          />
          <PerformanceStat
            label={t("taskManager.performance.network.sent")}
            value={formatRate(nic.tx)}
            detail={formatBitRate(nic.tx)}
          />
        </PerformanceStats>
        <PerformanceSpecs>
          <PerformanceSpec label={t("taskManager.performance.network.connectionType")}>
            {t(`taskManager.performance.network.kind.${nic.info.kind}`)}
          </PerformanceSpec>
          <PerformanceSpec label={t("taskManager.performance.network.linkSpeed")}>
            {nic.info.linkSpeed > 0
              ? `${formatLinkSpeed(nic.info.linkSpeed)} · ${formatRate(nic.info.linkSpeed / 8, 0)}`
              : "—"}
          </PerformanceSpec>
          <PerformanceSpec label={t("taskManager.performance.network.ipv4")}>
            <Addresses list={nic.info.ipv4} />
          </PerformanceSpec>
          <PerformanceSpec label={t("taskManager.performance.network.ipv6")}>
            <Addresses list={nic.info.ipv6} />
          </PerformanceSpec>
          <PerformanceSpec label={t("taskManager.performance.network.mac")}>
            {nic.info.mac ?? "—"}
          </PerformanceSpec>
        </PerformanceSpecs>
      </PerformanceSummary>
    </div>
  );
}
