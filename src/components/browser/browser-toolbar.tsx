import { ArrowLeft, ArrowRight, Code2, ExternalLink, KeyRound, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { DEV_BUILD } from "@/lib/dev-flag";
import { cn } from "@/lib/utils";

export type BrowserToolbarProps = {
  /** The address bar's content (controlled). */
  address: string;
  onAddressChange: (next: string) => void;
  /** Submitted with Enter. */
  onSubmit: () => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onDevtools: () => void;
  /** Opens the address in the system browser. */
  onOpenExternal: () => void;
  /** Restores the active address when Escape is pressed in the address box. */
  onEscape: () => void;
  /** A blank tab has no webview: history, reload and devtools are unavailable. */
  disabled: boolean;
  /** The site has no address yet, so its saved accounts cannot be listed. */
  credentialsDisabled?: boolean;
  /** The credentials popover is showing. */
  credentialsActive?: boolean;
  /** Toggles the saved-accounts popover; the web view owns its placement. */
  onCredentials: () => void;
  /** The address input, for Ctrl+L and for focusing after a new tab. */
  addressRef: React.RefObject<HTMLInputElement | null>;
  /** Reports focus changes so the caller can keep the poll out of a draft. */
  onEditingChange: (editing: boolean) => void;
};

/**
 * The browser's address toolbar.
 *
 * It holds no state of its own: the address is whatever the caller passes, so
 * a tab switch or a poll result has one source of truth.
 */
export function BrowserToolbar({
  address,
  onAddressChange,
  onSubmit,
  onBack,
  onForward,
  onReload,
  onDevtools,
  onOpenExternal,
  onEscape,
  disabled,
  credentialsDisabled = false,
  credentialsActive = false,
  onCredentials,
  addressRef,
  onEditingChange,
}: BrowserToolbarProps) {
  const { t } = useAppTranslation();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="bg-muted/20 flex h-8 shrink-0 items-center gap-1 border-b px-2"
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={disabled}
        title={t("browser.address.back")}
        aria-label={t("browser.address.back")}
        onClick={onBack}
      >
        <ArrowLeft className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={disabled}
        title={t("browser.address.forward")}
        aria-label={t("browser.address.forward")}
        onClick={onForward}
      >
        <ArrowRight className="size-3.5" aria-hidden />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={disabled}
        title={t("browser.address.reload")}
        aria-label={t("browser.address.reload")}
        onClick={onReload}
      >
        <RotateCw className="size-3.5" aria-hidden />
      </Button>

      {/* The inspector only exists in a development build; the caller supplies
          the callback either way, so this component owns the visibility. */}
      {DEV_BUILD && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          title={t("browser.address.devtools")}
          aria-label={t("browser.address.devtools")}
          onClick={onDevtools}
        >
          <Code2 className="size-3.5" aria-hidden />
        </Button>
      )}

      {/* The address field and the open-external button are one edit region:
          moving focus from the field to the button keeps the visible draft. */}
      <div
        className="flex min-w-0 flex-1 items-center gap-1"
        onFocusCapture={() => onEditingChange(true)}
        onBlur={(event) => {
          const next = event.relatedTarget as Node | null;
          if (next && event.currentTarget.contains(next)) return;
          onEditingChange(false);
        }}
      >
        <Input
          ref={addressRef}
          value={address}
          onChange={(event) => onAddressChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            onEscape();
          }}
          placeholder={t("browser.address.placeholder")}
          aria-label={t("browser.address.label")}
          spellCheck={false}
          autoComplete="off"
          className="h-6 min-w-0 flex-1 px-2 font-mono text-xs md:text-xs"
        />

        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={!address.trim()}
          title={t("browser.address.openExternal")}
          aria-label={t("browser.address.openExternal")}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onOpenExternal}
        >
          <ExternalLink className="size-3.5" aria-hidden />
        </Button>
      </div>

      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        // The panel treats a press on this button as its own toggle rather
        // than as a dismissal, so it must be able to find it in the DOM.
        data-browser-credentials-trigger=""
        className={cn(credentialsActive && "bg-muted text-foreground")}
        disabled={credentialsDisabled}
        title={t("browser.credentials.title")}
        aria-label={t("browser.credentials.title")}
        aria-pressed={credentialsActive}
        onClick={onCredentials}
      >
        <KeyRound className="size-3.5" aria-hidden />
      </Button>
    </form>
  );
}
