import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAppTranslation } from "@/hooks/use-app-translation";

type CopyButtonProps = {
  value: string;
  /** Screen-reader label; defaults to the generic copy label. */
  label?: string;
  className?: string;
};

/**
 * Copies one path or command. The icon flips to a check on success; a failure
 * toasts because the clipboard can be unavailable in a webview context.
 */
export function CopyButton({ value, label, className }: CopyButtonProps) {
  const { t } = useAppTranslation();
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch (error) {
      console.error("Failed to copy to the clipboard:", error);
      toast.error(t("windowMenu.copyFailed"));
    }
  };

  const description = label ?? t("windowMenu.copy");

  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className={className}
      aria-label={description}
      title={description}
      onClick={() => void copy()}
    >
      {copied ? <Check /> : <Copy />}
    </Button>
  );
}
