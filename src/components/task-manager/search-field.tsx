// The shared search field of the task manager tables: icon, clear button and
// Escape handling live in one place so every tab behaves the same way.

import { useRef, type KeyboardEvent, type RefObject } from "react";
import { Search, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** True while an overlay owns the keyboard, so Escape belongs to it first. */
function overlayOpen(): boolean {
  return (
    document.querySelector(
      '[role="menu"][data-state="open"], [role="listbox"][data-state="open"], [role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
    ) !== null
  );
}

export function SearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  clearLabel,
  inputRef,
  shortcutHint = false,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  clearLabel: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  shortcutHint?: boolean;
  className?: string;
}) {
  const fallbackRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? fallbackRef;

  const clear = () => {
    onChange("");
    ref.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    // Never clear while an IME candidate list is composing.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    // An open menu or dialog consumes Escape before the search box.
    if (overlayOpen()) return;
    if (value === "") return;
    event.preventDefault();
    event.stopPropagation();
    onChange("");
  };

  return (
    <div className={cn("group relative min-w-[12rem] flex-1", className)}>
      <Search
        aria-hidden="true"
        className="text-muted-foreground group-focus-within:text-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 transition-colors"
      />
      <Input
        ref={ref}
        type="text"
        autoComplete="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="pr-10 pl-8"
      />
      {value ? (
        <button
          type="button"
          onClick={clear}
          aria-label={clearLabel}
          className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-foreground absolute top-1/2 right-1.5 flex size-6 -translate-y-1/2 items-center justify-center rounded focus-visible:outline-2 focus-visible:-outline-offset-2"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : shortcutHint ? (
        <kbd className="text-muted-foreground border-border pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 rounded border px-1.5 font-mono text-[10px] leading-4 transition-opacity group-focus-within:opacity-0">
          /
        </kbd>
      ) : null}
    </div>
  );
}
