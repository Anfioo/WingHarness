import { useEffect, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, ListTree } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";
import {
  entryChartColor,
  samePath,
  sortAnalysisEntries,
  type AnalysisDirectoryListing,
  type AnalysisRemainderSelection,
  type DirectoryEntryInfo,
} from "@/lib/systools/storage";
import { formatBytes, formatCount, formatShare } from "@/lib/systools/format";
import { cn } from "@/lib/utils";
import { FileEntryContextMenu } from "../components/file-entry-context-menu";
import { listingRemainderSelection } from "./layout";
import { AnalysisEntryIcon } from "./entry-icon";
import { EntryHoverCard } from "./entry-hover-card";

const ROW_HEIGHT = 30;
const DETAIL_CARD_ID = "analysis-entry-detail-card";

type DetailCard = {
  entry: DirectoryEntryInfo;
  x: number;
  y: number;
  source: "pointer" | "focus";
};

type FolderPaneProps = {
  listing: AnalysisDirectoryListing;
  /** Bytes of the folder above the listing; null when it is the scan root. */
  parentBytes: number | null;
  selectedPath: string | null;
  disabled: boolean;
  onActivate: (entry: DirectoryEntryInfo) => void;
  onShowRemainder: (selection: AnalysisRemainderSelection) => void;
  onOpen: (entry: DirectoryEntryInfo) => void;
  onReveal: (entry: DirectoryEntryInfo) => void;
  onDelete: (entry: DirectoryEntryInfo) => void;
};

/** Ranked direct children of the browsed folder with proportional size bars. */
export function FolderPane({
  listing,
  parentBytes,
  selectedPath,
  disabled,
  onActivate,
  onShowRemainder,
  onOpen,
  onReveal,
  onDelete,
}: FolderPaneProps) {
  const { t, language } = useAppTranslation();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [card, setCard] = useState<DetailCard | null>(null);

  const entries = useMemo(() => sortAnalysisEntries(listing.entries, "bytes", "desc"), [listing]);
  const remainder = useMemo(() => listingRemainderSelection(listing), [listing]);
  const totalBytes = Math.max(1, listing.bytes);

  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => entries[index].path,
    overscan: 8,
  });

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
    setCard(null);
  }, [listing.path]);

  const showFocusCard = (entry: DirectoryEntryInfo, event: FocusEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    setCard({ entry, x: rect.left, y: rect.bottom, source: "focus" });
  };

  const handleKeyDown = (entry: DirectoryEntryInfo, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape" && card?.entry.path === entry.path) {
      event.preventDefault();
      event.stopPropagation();
      setCard(null);
    }
  };

  return (
    <div className="@container flex h-full min-h-0 flex-col" data-slot="analysis-folder-pane">
      <div className="text-muted-foreground flex shrink-0 items-center gap-1.5 border-b px-3 py-1.5 text-[11px]">
        <ListTree className="size-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">
          {t("systools.analysis.folderSpaceSummary", {
            size: formatBytes(listing.bytes, language),
            count: listing.totalEntryCount,
          })}
        </span>
        {remainder ? (
          <Button
            variant="ghost"
            size="xs"
            className="h-6 shrink-0 px-1.5 text-[11px]"
            onClick={() => onShowRemainder(remainder)}
          >
            {t("systools.analysis.other")}
            <ChevronRight className="size-3" aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-1 py-0.5">
        <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map((item) => {
            const entry = entries[item.index];
            const selected = Boolean(selectedPath && samePath(entry.path, selectedPath));
            const share = Math.min(1, entry.bytes / totalBytes);
            const cardVisible = card?.entry.path === entry.path;
            return (
              <div
                key={item.key}
                className="absolute top-0 left-0 w-full"
                style={{ transform: `translateY(${item.start}px)` }}
              >
                <FileEntryContextMenu
                  entryKey={entry.path}
                  openDisabled={disabled}
                  revealDisabled={disabled}
                  deleteDisabled={disabled || Boolean(entry.deletionProtection)}
                  onOpen={() => onOpen(entry)}
                  onReveal={() => onReveal(entry)}
                  onDelete={() => onDelete(entry)}
                >
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    aria-describedby={cardVisible ? DETAIL_CARD_ID : undefined}
                    className={cn(
                      "hover:bg-muted/60 focus-visible:outline-foreground relative flex w-full items-center gap-1.5 overflow-hidden rounded-md px-2 text-left outline-none focus-visible:outline-2 focus-visible:-outline-offset-2",
                      selected && "bg-primary/10"
                    )}
                    style={{ height: ROW_HEIGHT }}
                    onClick={() => onActivate(entry)}
                    onFocus={(event) => showFocusCard(entry, event)}
                    onBlur={() => {
                      setCard((current) =>
                        current?.source === "focus" && current.entry.path === entry.path
                          ? null
                          : current
                      );
                    }}
                    onKeyDown={(event) => handleKeyDown(entry, event)}
                    onPointerEnter={(event) => {
                      if (disabled) return;
                      setCard({
                        entry,
                        x: event.clientX,
                        y: event.clientY,
                        source: "pointer",
                      });
                    }}
                    onPointerLeave={() => {
                      setCard((current) =>
                        current?.source === "pointer" && current.entry.path === entry.path
                          ? null
                          : current
                      );
                    }}
                    disabled={disabled}
                  >
                    {selected ? (
                      <span
                        aria-hidden="true"
                        className="bg-primary absolute top-1 bottom-1 left-0 w-0.5 rounded-full"
                      />
                    ) : null}
                    <span
                      aria-hidden="true"
                      className="absolute bottom-0 left-0 h-[2px] rounded-full"
                      style={{
                        width: `${share * 100}%`,
                        backgroundColor: entryChartColor(entry),
                        opacity: 0.55,
                      }}
                    />
                    <AnalysisEntryIcon entry={entry} className="size-4" />
                    <span className="min-w-0 flex-1 truncate text-xs">{entry.name}</span>
                    <span className="text-muted-foreground hidden text-[10px] tabular-nums @min-[260px]:inline">
                      {formatShare(entry.bytes, listing.bytes, language)}
                    </span>
                    <span className="w-16 shrink-0 text-right text-[11px] font-medium tabular-nums">
                      {formatBytes(entry.bytes, language)}
                    </span>
                    {entry.isDirectory ? (
                      <ChevronRight
                        className="text-muted-foreground size-3 shrink-0"
                        aria-hidden="true"
                      />
                    ) : (
                      <span className="w-3 shrink-0" />
                    )}
                  </button>
                </FileEntryContextMenu>
              </div>
            );
          })}
        </div>
      </div>

      {!disabled && card ? (
        <EntryHoverCard
          id={DETAIL_CARD_ID}
          entry={card.entry}
          folderBytes={listing.bytes}
          parentBytes={parentBytes}
          x={card.x}
          y={card.y}
        />
      ) : null}

      {listing.truncated ? (
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground focus-visible:outline-foreground shrink-0 border-t px-3 py-1.5 text-[11px] focus-visible:outline-2 focus-visible:-outline-offset-2"
          onClick={() => {
            if (remainder) onShowRemainder(remainder);
          }}
          disabled={!remainder || disabled}
        >
          {t("systools.analysis.folderTruncated", {
            visible: formatCount(listing.entries.length, language),
            total: formatCount(listing.totalEntryCount, language),
          })}
        </button>
      ) : null}
    </div>
  );
}
