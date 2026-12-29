// Shared tab strip for session-style tabs (server tabs, shell tabs, local
// terminals). Selection and closing are sibling controls (never nested), so
// both are reachable by keyboard and can carry their own accessible names.

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type SessionTabItem = {
  id: string;
  label: string;
  /** Accessible name of the close button, naming the object it closes. */
  closeLabel: string;
  /** Optional readable state shown in the accessible name of the tab. */
  description?: string;
  /** Short status text rendered next to the label. */
  status?: string;
  statusTone?: "muted" | "strong";
  controlsId?: string;
  leading?: ReactNode;
  /** Color for the active tab underline; falls back to the primary color. */
  accentColor?: string;
};

export type SessionTabStripProps = {
  items: SessionTabItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onAdd?: () => void;
  addLabel?: string;
  hideAdd?: boolean;
  /** Extra control rendered after the add button (e.g. the profile menu). */
  addMenu?: ReactNode;
  className?: string;
  heightClass?: string;
  tabHeightClass?: string;
};

export function SessionTabStrip({
  items,
  activeId,
  onSelect,
  onClose,
  onAdd,
  addLabel,
  hideAdd = false,
  addMenu,
  className,
  heightClass = "h-9",
  tabHeightClass = "h-7",
}: SessionTabStripProps) {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const addRef = useRef<HTMLButtonElement | null>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const [pendingFocusAdd, setPendingFocusAdd] = useState(false);

  // Keep the active tab visible when switching through many tabs.
  useEffect(() => {
    if (!activeId) return;
    const element = tabRefs.current.get(activeId);
    element?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, items.length]);

  // After a close commits, put focus on a neighbouring tab or the add button.
  useEffect(() => {
    if (pendingFocusAdd) {
      addRef.current?.focus();
      setPendingFocusAdd(false);
      return;
    }
    if (!pendingFocusId) return;
    const element = tabRefs.current.get(pendingFocusId);
    setPendingFocusId(null);
    if (element) element.focus();
    else addRef.current?.focus();
  }, [items, pendingFocusId, pendingFocusAdd]);

  const handleClose = (id: string) => {
    const index = items.findIndex((item) => item.id === id);
    const neighbour = items[index - 1] ?? items[index + 1] ?? null;
    if (neighbour) setPendingFocusId(neighbour.id);
    else setPendingFocusAdd(true);
    onClose(id);
  };

  return (
    <div
      className={cn(
        "border-border bg-card flex shrink-0 items-center gap-1 border-b px-2",
        heightClass,
        className
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {items.map((item) => {
          const active = item.id === activeId;
          return (
            <div
              key={item.id}
              style={
                item.accentColor
                  ? ({ "--session-tab-accent": item.accentColor } as CSSProperties)
                  : undefined
              }
              className={cn(
                "group relative flex shrink-0 items-center rounded text-xs",
                tabHeightClass,
                active
                  ? cn(
                      "bg-accent text-accent-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full",
                      item.accentColor ? "after:bg-(--session-tab-accent)" : "after:bg-primary"
                    )
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              )}
            >
              <button
                type="button"
                ref={(element) => {
                  if (element) tabRefs.current.set(item.id, element);
                  else tabRefs.current.delete(item.id);
                }}
                aria-pressed={active}
                aria-controls={item.controlsId}
                title={item.label}
                data-tab-id={item.id}
                className="focus-visible:outline-foreground flex h-full min-w-0 items-center gap-1.5 rounded pr-1 pl-2.5 focus-visible:outline-2 focus-visible:-outline-offset-2"
                onClick={() => onSelect(item.id)}
                onKeyDown={(event) => {
                  const index = items.findIndex((entry) => entry.id === item.id);
                  let nextIndex = -1;
                  if (event.key === "ArrowRight") nextIndex = (index + 1) % items.length;
                  else if (event.key === "ArrowLeft")
                    nextIndex = (index - 1 + items.length) % items.length;
                  else if (event.key === "Home") nextIndex = 0;
                  else if (event.key === "End") nextIndex = items.length - 1;
                  if (nextIndex < 0) return;
                  event.preventDefault();
                  const next = items[nextIndex];
                  if (!next) return;
                  onSelect(next.id);
                  tabRefs.current.get(next.id)?.focus();
                }}
              >
                {item.leading}
                <span className="max-w-40 truncate">{item.label}</span>
                {item.status ? (
                  <span
                    className={cn(
                      "shrink-0 text-xs",
                      item.statusTone === "strong" ? "text-foreground" : "text-muted-foreground"
                    )}
                  >
                    {item.status}
                  </span>
                ) : null}
                {item.description ? <span className="sr-only"> {item.description}</span> : null}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className={cn(
                  "hover:text-foreground mr-0.5 shrink-0",
                  active
                    ? "opacity-100"
                    : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
                )}
                aria-label={item.closeLabel}
                title={item.closeLabel}
                onClick={() => handleClose(item.id)}
              >
                <X />
              </Button>
            </div>
          );
        })}
      </div>

      {hideAdd ? null : (
        <Button
          ref={addRef}
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground size-7 shrink-0"
          aria-label={addLabel}
          title={addLabel}
          onClick={onAdd}
        >
          <Plus />
        </Button>
      )}
      {addMenu}
    </div>
  );
}
