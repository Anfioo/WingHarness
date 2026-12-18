import { useAppTranslation } from "@/hooks/use-app-translation";
import { useLayoutEffect, useRef } from "react";
import { create } from "zustand";
import { AlertTriangle } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Button } from "@/components/ui/button";

export interface ConfirmOptions {
  title: string;
  description: string;
  path?: string;
  confirmLabel?: string;
  destructive?: boolean;
}

interface ConfirmState {
  request: (ConfirmOptions & { resolve: (value: boolean) => void }) | null;
  ask: (options: ConfirmOptions) => Promise<boolean>;
  settle: (value: boolean) => void;
}

let confirmReturnFocus: HTMLElement | null = null;

/**
 * The control the confirmation should hand focus back to.
 *
 * When the confirmation is opened from a dropdown menu, the focused element is
 * the menu item, which disappears with the menu; its trigger is the stable
 * control to return to instead.
 */
function captureReturnFocus(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return null;
  if (active === document.body || active === document.documentElement) return null;
  const menu = active.closest('[role="menu"], [role="listbox"]');
  if (menu) {
    const trigger = menu.id
      ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(menu.id)}"]`)
      : null;
    if (trigger) return trigger;
  }
  return active;
}

const useConfirmStore = create<ConfirmState>((set, get) => ({
  request: null,
  ask: (options) =>
    new Promise<boolean>((resolve) => {
      if (!get().request) {
        confirmReturnFocus = captureReturnFocus();
      }
      get().request?.resolve(false);
      set({ request: { ...options, resolve } });
    }),
  settle: (value) => {
    get().request?.resolve(value);
    set({ request: null });
    const target = confirmReturnFocus;
    confirmReturnFocus = null;
    if (target && document.contains(target)) {
      requestAnimationFrame(() => target.focus());
    }
  },
}));

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return useConfirmStore.getState().ask(options);
}

function PathBlock({ path }: { path: string }) {
  const segments = path.split(/(?<=[/\\])/);
  const name = segments.pop() ?? path;
  return (
    <p className="border-border bg-muted text-foreground mt-1 max-h-32 overflow-y-auto rounded-md border px-2 py-1.5 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap select-text">
      {segments.map((segment, index) => (
        <span key={index}>
          {segment}
          <wbr />
        </span>
      ))}
      <span className="font-semibold">{name}</span>
    </p>
  );
}

export function ConfirmHost() {
  const { request, settle } = useConfirmStore();
  const { t } = useAppTranslation();
  const initialRef = useRef<HTMLButtonElement>(null);
  // A replacement request keeps the same open dialog and skips Radix autofocus.
  useLayoutEffect(() => {
    if (request) initialRef.current?.focus();
  }, [request]);
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && settle(false)}>
      <DialogContent
        className="max-w-sm"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          initialRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {request?.destructive && (
              <AlertTriangle className="size-4 shrink-0 text-red-600 dark:text-red-400" />
            )}
            {request?.title}
          </DialogTitle>
          <DialogDescription>{request?.description}</DialogDescription>
          {request?.path && <PathBlock path={request.path} />}
        </DialogHeader>
        <DialogFooter className="flex-wrap">
          <Button
            ref={request?.destructive ? initialRef : undefined}
            variant="ghost"
            className="focus-visible:outline-foreground focus-visible:outline-2 focus-visible:outline-offset-2"
            onClick={() => settle(false)}
          >
            {t("confirmDialog.cancel")}
          </Button>
          <Button
            ref={request?.destructive ? undefined : initialRef}
            variant={request?.destructive ? "destructive" : "default"}
            className="max-w-full min-w-0"
            onClick={() => settle(true)}
          >
            <span className="min-w-0 truncate">
              {request?.confirmLabel ?? t("confirmDialog.confirm")}
            </span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
