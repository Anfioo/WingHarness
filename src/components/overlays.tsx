import type { ComponentProps } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DialogClose, DialogContent as BaseDialogContent } from "@/components/ui/dialog";
import { SheetClose, SheetContent as BaseSheetContent } from "@/components/ui/sheet";
import { useAppTranslation } from "@/hooks/use-app-translation";

export * from "@/components/ui/dialog";
export * from "@/components/ui/sheet";

// Keep the Radix close behavior, but give the generated icon a localized name.
function OverlayClose({ control: Close }: { control: typeof DialogClose }) {
  const { t } = useAppTranslation();
  return (
    <Close asChild>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={t("shell.close")}
        title={t("shell.close")}
        className="text-muted-foreground focus-visible:outline-foreground absolute top-3 right-3 focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
    </Close>
  );
}

export function DialogContent({
  children,
  showCloseButton = true,
  ...props
}: ComponentProps<typeof BaseDialogContent>) {
  return (
    <BaseDialogContent {...props} showCloseButton={false}>
      {children}
      {showCloseButton && <OverlayClose control={DialogClose} />}
    </BaseDialogContent>
  );
}

export function SheetContent({
  children,
  showCloseButton = true,
  ...props
}: ComponentProps<typeof BaseSheetContent>) {
  return (
    <BaseSheetContent {...props} showCloseButton={false}>
      {children}
      {showCloseButton && <OverlayClose control={SheetClose} />}
    </BaseSheetContent>
  );
}
