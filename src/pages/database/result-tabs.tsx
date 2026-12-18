// The result area of one query tab: the output console and one tab per
// statement that produced a result or a plan.
//
// `ResultTabsView` takes every piece of state as a prop, so the database
// windows and the project page's dock can each hand it their own store;
// `ResultTabs` is the window's thin wrapper that reads the window store and
// binds the result actions.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, Code2, Info, Table2, X } from "lucide-react";
import { toast } from "sonner";
import { databaseErrorCode, dbExplain } from "@/commands";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { cn } from "@/lib/utils";
import { PlanView } from "./plan-view";
import { bindResultActions, rerunResult } from "./result-actions";
import { ResultView } from "./result-view.tsx";
import { useDatabaseStore, type OutputLine, type ResultTab } from "./store";

export type ResultTabsProps = {
  /** The query tab's key. Not `key`: React would consume that name. */
  tabKey: string;
  sourceId: string;
  target: string;
};

export type ResultTabsViewProps = ResultTabsProps & {
  results: ResultTab[];
  outputs: OutputLine[];
  active: number | "output" | undefined;
  onSelect(id: number | "output"): void;
  onClose(id: number): void;
  onPatch(id: number, patch: Partial<ResultTab>): void;
  onRerun(result: ResultTab): void;
};

const NO_RESULTS: ResultTab[] = [];
const NO_OUTPUT: OutputLine[] = [];

export function ResultTabs(props: ResultTabsProps): ReactNode {
  const { tabKey, sourceId, target } = props;

  const results = useDatabaseStore((state) => state.results[tabKey]) ?? NO_RESULTS;
  const outputs = useDatabaseStore((state) => state.outputs[tabKey]) ?? NO_OUTPUT;
  const active = useDatabaseStore((state) => state.activeResult[tabKey]);
  const setActiveResult = useDatabaseStore((state) => state.setActiveResult);
  const removeResult = useDatabaseStore((state) => state.removeResult);
  const patchResult = useDatabaseStore((state) => state.patchResult);

  // The rerun / paging actions live outside React and read the current list
  // through this ref; the store itself is only reachable from a component.
  const resultsRef = useRef(results);
  useEffect(() => {
    resultsRef.current = results;
  });
  useEffect(() => {
    bindResultActions({
      sourceId,
      result: (key, id) =>
        key === tabKey ? resultsRef.current.find((result) => result.id === id) : undefined,
      patch: (key, id, patch) => {
        if (key === tabKey) patchResult(key, id, patch);
      },
    });
    return () => bindResultActions(null);
  }, [sourceId, tabKey, patchResult]);

  return (
    <ResultTabsView
      tabKey={tabKey}
      sourceId={sourceId}
      target={target}
      results={results}
      outputs={outputs}
      active={active}
      onSelect={(id) => setActiveResult(tabKey, id)}
      onClose={(id) => removeResult(tabKey, id)}
      onPatch={(id, patch) => patchResult(tabKey, id, patch)}
      onRerun={(tab) => void rerunResult(tabKey, tab.id)}
    />
  );
}

export function ResultTabsView(props: ResultTabsViewProps): ReactNode {
  const {
    tabKey,
    sourceId,
    target,
    results,
    outputs,
    active,
    onSelect,
    onClose,
    onPatch,
    onRerun,
  } = props;
  const { t } = useAppTranslation();
  const outputRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef(new Map<number, HTMLButtonElement>());
  const [focusTarget, setFocusTarget] = useState<number | "output" | null>(null);

  useEffect(() => {
    if (focusTarget === null) return;
    if (focusTarget === "output") outputRef.current?.focus();
    else tabRefs.current.get(focusTarget)?.focus();
    setFocusTarget(null);
  }, [focusTarget, results]);

  // A statement without a result set only reaches the output console.
  const shown: Array<{ tab: ResultTab; label: string }> = [];
  let resultNo = 0;
  let planNo = 0;
  for (const tab of results) {
    if (tab.plan !== null) {
      planNo += 1;
      shown.push({ tab, label: `${t("database.result.plan")} ${planNo}` });
    } else if (tab.outcome?.result) {
      resultNo += 1;
      shown.push({ tab, label: `${t("database.result.result")} ${resultNo}` });
    }
  }

  const current =
    typeof active === "number"
      ? (shown.find((entry) => entry.tab.id === active)?.tab ?? null)
      : null;

  /** Focus the tab that takes over, or the output tab when the last result closes. */
  const closeResult = (id: number) => {
    const index = shown.findIndex((entry) => entry.tab.id === id);
    const neighbor = shown[index + 1]?.tab.id ?? shown[index - 1]?.tab.id;
    const target =
      current?.id === id
        ? (shown.find((entry) => entry.tab.id !== id)?.tab.id ?? "output")
        : (neighbor ?? "output");
    setFocusTarget(target);
    onClose(id);
  };

  const explainAgain = async (tab: ResultTab) => {
    if (tab.busy) return;
    onPatch(tab.id, { busy: true });
    try {
      const plan = await dbExplain(sourceId, tab.statement.text);
      onPatch(tab.id, { plan, busy: false });
    } catch (error) {
      const code = databaseErrorCode(error);
      if (code !== "cancelled") {
        toast.error(
          code
            ? t(`database.error.${code}`, {
                defaultValue: (error as { message: string }).message,
              })
            : error instanceof Error
              ? error.message
              : String(error)
        );
      }
      onPatch(tab.id, { busy: false });
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="bg-muted/40 flex shrink-0 items-stretch gap-1 overflow-x-auto border-b px-1 py-1">
        <div
          className={cn(
            "relative flex shrink-0 items-center rounded-md text-xs",
            current === null ? "bg-background shadow-sm" : "hover:bg-accent/60"
          )}
        >
          <button
            ref={outputRef}
            type="button"
            className="focus-visible:outline-foreground rounded-md px-2 py-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
            aria-current={current === null ? "true" : undefined}
            onClick={() => onSelect("output")}
          >
            {t("database.result.output")}
          </button>
          {current === null && (
            <span
              aria-hidden="true"
              className="bg-primary absolute inset-x-1.5 bottom-0 h-0.5 rounded-full"
            />
          )}
        </div>
        {shown.map(({ tab, label }) => {
          const selected = current?.id === tab.id;
          const closeLabel = t("database.tab.closeNamed", { name: label });
          return (
            <div
              key={tab.id}
              className={cn(
                "relative flex shrink-0 items-center rounded-md text-xs",
                selected ? "bg-background shadow-sm" : "hover:bg-accent/60"
              )}
            >
              <button
                ref={(element) => {
                  if (element) tabRefs.current.set(tab.id, element);
                  else tabRefs.current.delete(tab.id);
                }}
                type="button"
                className="focus-visible:outline-foreground max-w-56 truncate rounded-md px-2 py-1 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
                title={tab.statement.text}
                aria-current={selected ? "true" : undefined}
                onClick={() => onSelect(tab.id)}
              >
                {label}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="focus-visible:outline-foreground mr-1 focus-visible:ring-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
                aria-label={closeLabel}
                title={closeLabel}
                onClick={() => closeResult(tab.id)}
              >
                <X />
              </Button>
              {selected && (
                <span
                  aria-hidden="true"
                  className="bg-primary absolute inset-x-1.5 bottom-0 h-0.5 rounded-full"
                />
              )}
            </div>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-hidden">
        {current === null ? (
          outputs.length > 0 ? (
            <OutputList lines={outputs} />
          ) : (
            <p className="text-muted-foreground p-3 text-xs">{t("database.result.noResults")}</p>
          )
        ) : current.plan !== null ? (
          <PlanView
            nodes={current.plan}
            busy={current.busy}
            onExplainAgain={() => void explainAgain(current)}
          />
        ) : (
          <ResultView
            tabKey={tabKey}
            tab={current}
            sourceId={sourceId}
            target={target}
            onRerun={() => onRerun(current)}
          />
        )}
      </div>
    </div>
  );
}

const KIND_ICON = {
  info: Info,
  statement: Code2,
  result: Table2,
  error: AlertTriangle,
} as const;

/** What the statements of the last run printed, newest last. */
function OutputList({ lines }: { lines: OutputLine[] }): ReactNode {
  const { t } = useAppTranslation();
  return (
    <ul
      tabIndex={0}
      aria-label={t("database.result.output")}
      className="divide-border focus-visible:outline-foreground h-full min-h-0 divide-y overflow-auto text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid"
    >
      {lines.map((line) => {
        const Icon = KIND_ICON[line.kind];
        const failed = line.kind === "error";
        return (
          <li key={line.id} className="flex items-start gap-2 px-3 py-1">
            <span className="text-muted-foreground w-16 shrink-0 tabular-nums">
              {new Date(line.time).toLocaleTimeString()}
            </span>
            <Icon
              className={cn(
                "mt-0.5 size-3 shrink-0",
                failed ? "text-foreground" : "text-muted-foreground"
              )}
              aria-hidden="true"
            />
            <span
              className={cn(
                "min-w-0 flex-1 font-mono break-words whitespace-pre-wrap select-text",
                failed && "text-foreground"
              )}
            >
              {line.text}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
