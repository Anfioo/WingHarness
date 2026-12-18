import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { MdTabState } from "./types";

function isCjkOrKana(code: number): boolean {
  return (
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0xac00 && code <= 0xd7af)
  );
}

/** Counts CJK characters individually and everything else as space-separated words. */
export function countWords(text: string): number {
  let cjk = 0;
  let latin = 0;
  let inLatin = false;

  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (isCjkOrKana(code)) {
      cjk += 1;
      inLatin = false;
    } else if (/\s/.test(char)) {
      inLatin = false;
    } else if (!inLatin) {
      latin += 1;
      inLatin = true;
    }
  }

  return cjk + latin;
}

export interface StatusBarProps {
  tab: MdTabState | null;
  saving: boolean;
}

/** The bottom strip: caret, word count and the document's storage facts. */
export function StatusBar({ tab, saving }: StatusBarProps) {
  const { t } = useAppTranslation();

  if (!tab) {
    return <div className="h-7 shrink-0 border-t" />;
  }

  const dirty = tab.content !== tab.savedContent;
  const saveState = saving
    ? t("mdEditor.status.saving")
    : dirty
      ? t("mdEditor.status.unsaved")
      : t("mdEditor.status.saved");
  const encoding = tab.encoding === "utf-8" ? "UTF-8" : "GB18030";
  const eol = tab.eol === "\n" ? "LF" : "CRLF";

  return (
    <div className="text-muted-foreground @container flex h-7 shrink-0 items-center gap-3 border-t px-3 text-xs whitespace-nowrap">
      <div className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
        <span className="shrink-0 tabular-nums">
          {t("mdEditor.status.line", { line: tab.cursor.line })}
        </span>
        <span className="shrink-0 tabular-nums">
          {t("mdEditor.status.column", { column: tab.cursor.column })}
        </span>
        <span className="bg-border h-3 w-px shrink-0" />
        <span className="shrink-0 tabular-nums">
          {t("mdEditor.status.words", { count: countWords(tab.content) })}
        </span>
        <span className="bg-border h-3 w-px shrink-0 @max-[520px]:hidden" />
        <span className="shrink-0 @max-[520px]:hidden">{encoding}</span>
        <span className="shrink-0 @max-[520px]:hidden">{eol}</span>
        <Popover>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("mdEditor.status.details")}
              title={t("mdEditor.status.details")}
              className="text-muted-foreground hover:text-foreground hidden size-6 shrink-0 @max-[520px]:inline-flex"
            >
              <Info className="size-3.5" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-52 p-3 text-xs">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5">
              <dt className="text-muted-foreground">{t("mdEditor.status.encoding")}</dt>
              <dd className="text-foreground text-right font-mono tabular-nums">{encoding}</dd>
              <dt className="text-muted-foreground">{t("mdEditor.status.eol")}</dt>
              <dd className="text-foreground text-right font-mono tabular-nums">{eol}</dd>
            </dl>
          </PopoverContent>
        </Popover>
      </div>
      <span
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className="text-foreground shrink-0"
      >
        {saveState}
      </span>
    </div>
  );
}
