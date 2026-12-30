import { useAppTranslation } from "@/hooks/use-app-translation";
import { useEffect, useState, ReactNode } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Minus, Maximize2, Minimize2, Pin, X } from "lucide-react";
import { useMaximized } from "@/hooks/use-maximized";
import { cn } from "@/lib/utils";

interface TitleBarProps {
  title?: string;
  /** Small mark drawn before the title, e.g. a project icon. */
  titleIcon?: ReactNode;
  showMinimize?: boolean;
  showMaximize?: boolean;
  showPin?: boolean;
  showClose?: boolean;
  /**
   * Whether Escape closes the window. On by default, and off for windows that
   * use Escape for their own content (the repository window steps out of a
   * selection, a diff or a dialog first), where closing outright would race
   * that handling.
   */
  closeOnEscape?: boolean;
  leftActions?: ReactNode;
  rightActions?: ReactNode;
  /** Override the minimize button (for example, hide to the tray instead). */
  onMinimize?: () => void;
  onDoubleClick?: () => void;
}

export function TitleBar({
  title,
  titleIcon,
  showMinimize = true,
  showMaximize = true,
  showPin = false,
  showClose = true,
  closeOnEscape = true,
  leftActions,
  rightActions,
  onMinimize,
  onDoubleClick,
}: TitleBarProps) {
  const { t } = useAppTranslation();
  const isMaximized = useMaximized(showMaximize);
  const [isPinned, setIsPinned] = useState(false);

  useEffect(() => {
    if (!showPin) return;

    getCurrentWebviewWindow().isAlwaysOnTop().then(setIsPinned);
  }, [showPin]);

  const handleMinimize = async () => {
    if (onMinimize) {
      onMinimize();
      return;
    }
    const appWindow = getCurrentWebviewWindow();
    await appWindow.minimize();
  };

  const handleToggleMaximize = async () => {
    const appWindow = getCurrentWebviewWindow();
    await appWindow.toggleMaximize();
  };

  const handleClose = async () => {
    const appWindow = getCurrentWebviewWindow();
    await appWindow.close();
  };

  const handleTogglePin = async () => {
    const appWindow = getCurrentWebviewWindow();
    const pinned = !(await appWindow.isAlwaysOnTop());
    await appWindow.setAlwaysOnTop(pinned);
    setIsPinned(pinned);
  };

  useEffect(() => {
    if (!showClose || !closeOnEscape) {
      return;
    }

    const appWindow = getCurrentWebviewWindow();
    if (appWindow.label === "main") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.repeat ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        document.querySelector(
          '[role="dialog"]:not([hidden]),[role="alertdialog"],[role="menu"],[role="listbox"],[data-sidebar-dragging]'
        )
      ) {
        return;
      }

      void handleClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [showClose, closeOnEscape]);

  const handleDragRegionDoubleClick = () => {
    if (onDoubleClick) {
      onDoubleClick();
    } else if (showMaximize) {
      handleToggleMaximize();
    }
  };

  return (
    <div
      className={cn(
        "bg-background border-border/40 flex h-8 shrink-0 items-center justify-between border-b select-none",
        showMaximize && isMaximized ? "" : "rounded-t-lg"
      )}
    >
      {/* Left: Title + Drag region */}
      <div
        data-tauri-drag-region
        onDoubleClick={handleDragRegionDoubleClick}
        className="flex min-w-0 grow items-center gap-2 pl-2"
      >
        {title && (
          <span className="flex min-w-0 items-center gap-1.5">
            {titleIcon}
            <span title={title} className="text-foreground truncate text-sm font-medium">
              {title}
            </span>
          </span>
        )}
        {leftActions}
      </div>

      {/* Right: Control buttons */}
      <div className="flex shrink-0 items-center">
        {rightActions}

        {rightActions && (showPin || showMinimize || showMaximize || showClose) && (
          <div className="bg-border/40 mx-1 h-4 w-px" />
        )}

        {showPin && (
          <button
            onClick={handleTogglePin}
            className="title-bar-control text-muted-foreground! focus-visible:outline-foreground focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={t(isPinned ? "shell.unpin" : "shell.pin")}
            title={t(isPinned ? "shell.unpin" : "shell.pin")}
            aria-pressed={isPinned}
          >
            {/* Pinned fills the icon in rather than tinting the button: the
                control keeps its hover/background behaviour either way, so the
                state reads from the glyph alone. Lucide defaults `fill` to
                none, and takes a passed prop over it. */}
            <Pin className="h-4 w-4" fill={isPinned ? "currentColor" : "none"} />
          </button>
        )}

        {showMinimize && (
          <button
            onClick={handleMinimize}
            className="title-bar-control text-muted-foreground! focus-visible:outline-foreground focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={t("shell.minimize")}
            title={t("shell.minimize")}
          >
            <Minus className="h-4 w-4" />
          </button>
        )}

        {showMaximize && (
          <button
            onClick={handleToggleMaximize}
            className="title-bar-control text-muted-foreground! focus-visible:outline-foreground focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={t(isMaximized ? "shell.restore" : "shell.maximize")}
            title={t(isMaximized ? "shell.restore" : "shell.maximize")}
          >
            {isMaximized ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        )}

        {showClose && (
          <button
            onClick={handleClose}
            className="title-bar-control text-muted-foreground! focus-visible:outline-foreground hover:bg-destructive hover:text-destructive-foreground hover:focus-visible:outline-destructive-foreground focus-visible:outline-2 focus-visible:-outline-offset-2"
            aria-label={t("shell.close")}
            title={t("shell.close")}
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>
    </div>
  );
}
