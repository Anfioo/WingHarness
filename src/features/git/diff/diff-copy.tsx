import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import type { FileDiff } from "@/lib/git-core";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { modKey } from "@/features/git/utils";
import { useUi } from "@/features/git/ui-store";

interface CaretState {
  layer: HTMLElement;
  left: number;
  top: number;
  height: number;
}

export type DiffSide = "old" | "new";

export function diffText(diff: FileDiff, side: DiffSide): string {
  const skip = side === "new" ? "deletion" : "addition";
  const out: string[] = [];
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.kind !== skip) out.push(line.content);
    }
  }
  return out.join("\n");
}

async function copySide(diff: FileDiff, side: DiffSide): Promise<void> {
  const text = diffText(diff, side);
  await navigator.clipboard.writeText(text);
}

const isEditableTarget = (): boolean => {
  const el = document.activeElement as HTMLElement | null;
  return (
    !!el &&
    (el.tagName === "INPUT" ||
      el.tagName === "TEXTAREA" ||
      el.tagName === "SELECT" ||
      el.isContentEditable)
  );
};

function diffScopeActive(scrollRef: React.RefObject<HTMLElement | null>): boolean {
  const ui = useUi.getState();
  if (ui.paletteOpen || ui.dialog || ui.conflictFile) return false;
  const active = document.activeElement as HTMLElement | null;
  if (
    active?.closest(".xterm, [role='dialog'], [role='menu'], [role='listbox'], [role='scrollbar']")
  ) {
    return false;
  }
  if (!active || active === document.body) return true;
  if (isEditableTarget()) return false;
  const section = scrollRef.current?.closest("section");
  return section ? section.contains(active) : false;
}

export function useDiffSelectAll(
  diff: FileDiff | null,
  scrollRef: React.RefObject<HTMLElement | null>
) {
  const { t } = useAppTranslation();
  const diffView = useUi((s) => s.diffView);
  const wrapLines = useUi((s) => s.wrapLines);
  const [selectedSide, setSelectedSide] = useState<DiffSide | null>(null);
  const [activeSide, setActiveSide] = useState<DiffSide>("new");
  const [caretPos, setCaretPos] = useState<CaretState | null>(null);

  useEffect(() => {
    setSelectedSide(null);
    setActiveSide("new");
    setCaretPos(null);
  }, [diff, diffView, wrapLines]);

  useEffect(() => {
    if (!diff) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "a" && !isEditableTarget()) {
        if (!diffScopeActive(scrollRef)) return;
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        setSelectedSide(activeSide);
      } else if (mod && e.key.toLowerCase() === "c" && selectedSide) {
        if (!diffScopeActive(scrollRef) || isEditableTarget()) return;
        e.preventDefault();
        const side = selectedSide;
        void copySide(diff, side)
          .then(() => {
            const text = diffText(diff, side);
            const lines = text.length === 0 ? 0 : text.split("\n").length;
            toast.success(
              t("gitRepo.diff.copy.copied", {
                count: lines,
                side: t(`gitRepo.diff.copy.side.${side}`),
              })
            );
          })
          .catch(() => {
            toast.error(t("gitRepo.diff.copy.failed"));
          });
      } else if (e.key === "Escape" && selectedSide) {
        if (!diffScopeActive(scrollRef)) return;
        e.stopPropagation();
        setSelectedSide(null);
      }
    };
    const onMouseDown = (e: MouseEvent) => {
      setSelectedSide(null);
      const target = e.target as HTMLElement | null;
      const pane = target?.closest?.("[data-diff-pane]") as HTMLElement | null;
      const side = pane?.dataset.diffPane;
      if (side === "old" || side === "new") setActiveSide(side);
      if (!pane || target?.closest("button")) {
        setCaretPos(null);
        return;
      }
      const layer = pane.querySelector<HTMLElement>("[data-diff-layer]");
      const range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
      if (!layer || !range) {
        setCaretPos(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      const base = layer.getBoundingClientRect();
      if (rect.height > 0) {
        setCaretPos({
          layer,
          left: rect.left - base.left,
          top: rect.top - base.top,
          height: rect.height,
        });
      } else {
        setCaretPos({
          layer,
          left: e.clientX - base.left,
          top: e.clientY - base.top - 8,
          height: 16,
        });
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("mousedown", onMouseDown);
    return () => {
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("mousedown", onMouseDown);
    };
  }, [diff, activeSide, selectedSide, t, scrollRef]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const panes = root.querySelectorAll<HTMLElement>("[data-diff-pane]");
    panes.forEach((pane) => {
      pane.classList.toggle(
        "diff-pane-selected",
        selectedSide !== null && pane.dataset.diffPane === selectedSide
      );
    });
    return () => panes.forEach((pane) => pane.classList.remove("diff-pane-selected"));
  }, [selectedSide, scrollRef, diff]);

  const selectSide = (side: DiffSide) => {
    window.getSelection()?.removeAllRanges();
    setActiveSide(side);
    setSelectedSide(side);
  };

  const selectAllOverlay = (
    <>
      {selectedSide && (
        <div className="border-border bg-popover text-muted-foreground shadow-soft pointer-events-none absolute top-2 left-1/2 z-20 -translate-x-1/2 rounded-md border px-2.5 py-1 text-[11px] whitespace-nowrap">
          {t("gitRepo.diff.copy.selected", {
            side: t(`gitRepo.diff.copy.sideLabel.${selectedSide}`),
            copy: `${modKey()}C`,
          })}
        </div>
      )}
      {caretPos &&
        createPortal(
          <span
            className="diff-caret"
            style={{ left: caretPos.left, top: caretPos.top, height: caretPos.height }}
          />,
          caretPos.layer
        )}
    </>
  );

  return { selectAllOverlay, selectSide };
}
