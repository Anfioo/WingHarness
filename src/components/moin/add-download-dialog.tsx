// Adapted from moin (MIT), https://github.com/exxvius/moin at 79e7587.
// See `src-tauri/moin-core/UPSTREAM.md` for the porting record.

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown, LoaderCircle, Plus, Sparkles, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import {
  isMoinError,
  moinAddDownload,
  moinErrorKey,
  moinSuggestCategory,
  type MoinCategory,
} from "@/commands";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";

/**
 * "Add a download" dialog.
 *
 * The category is suggested by the engine: once the URL stops changing for
 * 400 ms, `moinSuggestCategory` fills the field in — unless the user already
 * picked a category by hand, which must never be overwritten.
 */
export interface AddDownloadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  categories: MoinCategory[];
  onAdded: () => Promise<void> | void;
}

interface HeaderRow {
  id: number;
  name: string;
  value: string;
}

interface HeaderError {
  field: "name" | "value";
  key: string;
}

const AUTO_CATEGORY = "__auto__";

const SUGGEST_DEBOUNCE_MS = 400;

export function AddDownloadDialog({
  open,
  onOpenChange,
  categories,
  onAdded,
}: AddDownloadDialogProps) {
  const { t } = useAppTranslation();
  const [url, setUrl] = useState("");
  const [filename, setFilename] = useState("");
  const [categoryId, setCategoryId] = useState(AUTO_CATEGORY);
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [headerErrors, setHeaderErrors] = useState<Record<number, HeaderError>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [focusRowId, setFocusRowId] = useState<number | null>(null);
  const addHeaderRef = useRef<HTMLButtonElement>(null);

  // Set as soon as the user picks a category, so the debounced suggestion
  // stops writing over a deliberate choice.
  const categoryPicked = useRef(false);
  const nextHeaderId = useRef(1);

  useEffect(() => {
    if (!open) return;
    setUrl("");
    setFilename("");
    setCategoryId(AUTO_CATEGORY);
    setHeaders([]);
    setAdvancedOpen(false);
    setSubmitting(false);
    setUrlError(null);
    setHeaderErrors({});
    setFormError(null);
    setFocusRowId(null);
    categoryPicked.current = false;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = url.trim();
    if (!trimmed) return;
    const handle = window.setTimeout(() => {
      void moinSuggestCategory(trimmed)
        .then((suggestion) => {
          if (suggestion && !categoryPicked.current) setCategoryId(suggestion);
        })
        .catch(() => undefined);
    }, SUGGEST_DEBOUNCE_MS);
    return () => window.clearTimeout(handle);
  }, [url, open]);

  // Focus the newly added row, the neighbour of a removed row, or the add
  // button when the last row was removed.
  useEffect(() => {
    if (focusRowId === null) return;
    if (focusRowId < 0) {
      addHeaderRef.current?.focus();
      setFocusRowId(null);
      return;
    }
    const input = document.getElementById(`moin-header-${focusRowId}-name`);
    if (input instanceof HTMLInputElement) input.focus();
    setFocusRowId(null);
  }, [focusRowId, headers]);

  const suggest = async () => {
    const trimmed = url.trim();
    if (!trimmed) return;
    try {
      const suggestion = await moinSuggestCategory(trimmed);
      if (suggestion) setCategoryId(suggestion);
    } catch (failure) {
      setFormError(isMoinError(failure) ? t(moinErrorKey(failure.code)) : String(failure));
    }
  };

  const addHeader = () => {
    const id = nextHeaderId.current++;
    setHeaders((current) => [...current, { id, name: "", value: "" }]);
    setFocusRowId(id);
  };

  const updateHeader = (id: number, field: "name" | "value", next: string) => {
    setHeaders((current) =>
      current.map((row) => (row.id === id ? { ...row, [field]: next } : row))
    );
    setHeaderErrors((current) => {
      if (!(id in current)) return current;
      const nextErrors = { ...current };
      delete nextErrors[id];
      return nextErrors;
    });
  };

  const removeHeader = (id: number) => {
    const index = headers.findIndex((row) => row.id === id);
    const neighbor = headers[index + 1]?.id ?? headers[index - 1]?.id ?? null;
    setHeaders((current) => current.filter((row) => row.id !== id));
    setHeaderErrors((current) => {
      if (!(id in current)) return current;
      const nextErrors = { ...current };
      delete nextErrors[id];
      return nextErrors;
    });
    setFocusRowId(neighbor ?? -1);
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    setFormError(null);
    setUrlError(null);
    setHeaderErrors({});

    let parsed: URL | null = null;
    try {
      parsed = new URL(url.trim());
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      setUrlError("moin.add.invalidUrl");
      setFocusRowId(null);
      document.getElementById("moin-add-url")?.focus();
      return;
    }

    const nextErrors: Record<number, HeaderError> = {};
    const headerMap: Record<string, string> = {};
    const seenNames = new Set<string>();
    for (const row of headers) {
      const name = row.name.trim();
      const value = row.value.trim();
      if (!name && !value) continue;
      if (!name) {
        nextErrors[row.id] = { field: "name", key: "moin.add.headerErrorName" };
        continue;
      }
      if (!value) {
        nextErrors[row.id] = { field: "value", key: "moin.add.headerErrorValue" };
        continue;
      }
      const lowerName = name.toLowerCase();
      if (seenNames.has(lowerName)) {
        nextErrors[row.id] = { field: "name", key: "moin.add.headerErrorDuplicate" };
        continue;
      }
      seenNames.add(lowerName);
      headerMap[name] = value;
    }
    if (Object.keys(nextErrors).length > 0) {
      setHeaderErrors(nextErrors);
      const firstId = headers.find((row) => row.id in nextErrors)?.id;
      const firstError = firstId === undefined ? undefined : nextErrors[firstId];
      if (firstId !== undefined && firstError) {
        const input = document.getElementById(`moin-header-${firstId}-${firstError.field}`);
        if (input instanceof HTMLInputElement) input.focus();
      }
      return;
    }

    setSubmitting(true);
    try {
      await moinAddDownload({
        url: parsed.toString(),
        category: categoryId === AUTO_CATEGORY ? null : categoryId,
        filename: filename.trim() || null,
        ...(Object.keys(headerMap).length > 0 ? { headers: headerMap } : {}),
      });
      toast.success(t("moin.add.success"));
      onOpenChange(false);
      await onAdded();
    } catch (failure) {
      setFormError(isMoinError(failure) ? t(moinErrorKey(failure.code)) : String(failure));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col gap-0 p-0 sm:max-w-lg">
        <DialogHeader className="border-b px-5 py-4 pr-10">
          <DialogTitle>{t("moin.add.title")}</DialogTitle>
        </DialogHeader>

        <form
          noValidate
          onSubmit={(event) => void submit(event)}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="@container grid min-h-0 flex-1 gap-4 overflow-y-auto px-5 py-4">
            <div className="grid gap-2">
              <Label htmlFor="moin-add-url">{t("moin.add.url")}</Label>
              <Input
                id="moin-add-url"
                value={url}
                onChange={(event) => {
                  setUrl(event.target.value);
                  if (urlError) setUrlError(null);
                }}
                placeholder={t("moin.add.urlPlaceholder")}
                autoComplete="url"
                autoFocus
                aria-required="true"
                aria-invalid={urlError ? true : undefined}
                aria-describedby={urlError ? "moin-add-url-error" : undefined}
                disabled={submitting}
              />
              {urlError && (
                <p
                  id="moin-add-url-error"
                  role="alert"
                  className="text-foreground flex items-start gap-1.5 text-xs"
                >
                  <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                  <span className="min-w-0 break-words">{t(urlError)}</span>
                </p>
              )}
            </div>

            <div className="grid gap-2">
              <Label htmlFor="moin-add-category">{t("moin.add.category")}</Label>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <Select
                  value={categoryId}
                  onValueChange={(value) => {
                    categoryPicked.current = true;
                    setCategoryId(value);
                  }}
                  disabled={submitting}
                >
                  <SelectTrigger id="moin-add-category" className="min-w-0 flex-1 basis-40">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={AUTO_CATEGORY}>{t("moin.add.autoCategory")}</SelectItem>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={submitting || url.trim().length === 0}
                  onClick={() => void suggest()}
                >
                  <Sparkles />
                  {t("moin.add.suggest")}
                </Button>
              </div>
            </div>

            <div className="grid gap-2">
              <Label htmlFor="moin-add-filename">{t("moin.add.filename")}</Label>
              <Input
                id="moin-add-filename"
                value={filename}
                onChange={(event) => setFilename(event.target.value)}
                placeholder={t("moin.add.filenamePlaceholder")}
                disabled={submitting}
              />
            </div>

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" size="sm" className="w-full justify-between">
                  {t("moin.add.advanced")}
                  <ChevronDown
                    aria-hidden
                    className={
                      advancedOpen ? "rotate-180 transition-transform" : "transition-transform"
                    }
                  />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="grid gap-2 pt-2">
                <fieldset className="grid gap-2">
                  <legend className="text-sm font-medium">{t("moin.add.headers")}</legend>
                  {headers.length === 0 && (
                    <p className="text-muted-foreground text-xs">
                      {t("moin.add.headersPlaceholder")}
                    </p>
                  )}
                  {headers.length > 0 && (
                    <div
                      aria-hidden
                      className="text-muted-foreground hidden grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)_2rem] gap-2 text-xs @min-[26rem]:grid"
                    >
                      <span>#</span>
                      <span>{t("moin.add.headerName")}</span>
                      <span>{t("moin.add.headerValue")}</span>
                      <span />
                    </div>
                  )}
                  {headers.map((row, index) => {
                    const error = headerErrors[row.id];
                    const nameId = `moin-header-${row.id}-name`;
                    const valueId = `moin-header-${row.id}-value`;
                    const errorId = `moin-header-${row.id}-error`;
                    return (
                      <div
                        key={row.id}
                        className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-start gap-1.5 @min-[26rem]:grid-cols-[1.5rem_minmax(0,1fr)_minmax(0,1fr)_2rem] @min-[26rem]:items-center"
                      >
                        <span className="text-muted-foreground pt-2 text-xs tabular-nums @min-[26rem]:pt-0">
                          {index + 1}
                        </span>
                        <div className="grid min-w-0 gap-1 @min-[26rem]:contents">
                          <Label
                            htmlFor={nameId}
                            className="text-muted-foreground text-xs font-normal @min-[26rem]:sr-only"
                          >
                            {t("moin.add.headerName")} {index + 1}
                          </Label>
                          <Input
                            id={nameId}
                            value={row.name}
                            onChange={(event) => updateHeader(row.id, "name", event.target.value)}
                            placeholder={t("moin.add.headerName")}
                            aria-label={t("moin.add.headerNameIndex", { index: index + 1 })}
                            aria-invalid={error?.field === "name" ? true : undefined}
                            aria-describedby={error ? errorId : undefined}
                            disabled={submitting}
                            className="min-w-0"
                          />
                        </div>
                        <div className="col-start-2 row-start-2 grid min-w-0 gap-1 @min-[26rem]:contents">
                          <Label
                            htmlFor={valueId}
                            className="text-muted-foreground text-xs font-normal @min-[26rem]:sr-only"
                          >
                            {t("moin.add.headerValue")} {index + 1}
                          </Label>
                          <Input
                            id={valueId}
                            value={row.value}
                            onChange={(event) => updateHeader(row.id, "value", event.target.value)}
                            placeholder={t("moin.add.headerValue")}
                            aria-label={t("moin.add.headerValueIndex", { index: index + 1 })}
                            aria-invalid={error?.field === "value" ? true : undefined}
                            aria-describedby={error ? errorId : undefined}
                            disabled={submitting}
                            className="min-w-0"
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={t("moin.add.removeHeader", { index: index + 1 })}
                          disabled={submitting}
                          onClick={() => removeHeader(row.id)}
                          className="col-start-3 row-start-1 self-start @min-[26rem]:col-start-4 @min-[26rem]:justify-self-end"
                        >
                          <X />
                        </Button>
                        {error && (
                          <p
                            id={errorId}
                            role="alert"
                            className="text-foreground col-span-2 col-start-2 row-start-3 flex items-start gap-1.5 text-xs @min-[26rem]:col-span-3 @min-[26rem]:col-start-2 @min-[26rem]:row-start-2"
                          >
                            <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                            <span className="min-w-0 break-words">{t(error.key)}</span>
                          </p>
                        )}
                      </div>
                    );
                  })}
                  <div>
                    <Button
                      ref={addHeaderRef}
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={submitting}
                      onClick={addHeader}
                    >
                      <Plus />
                      {t("moin.common.add")}
                    </Button>
                  </div>
                </fieldset>
              </CollapsibleContent>
            </Collapsible>
          </div>

          {formError && (
            <p
              role="alert"
              className="text-foreground flex items-start gap-1.5 border-t px-5 py-2 text-sm"
            >
              <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 break-words">{formError}</span>
            </p>
          )}

          <DialogFooter className="border-t px-5 py-3">
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => onOpenChange(false)}
            >
              {t("moin.common.cancel")}
            </Button>
            <Button type="submit" disabled={submitting} aria-busy={submitting}>
              {submitting ? <LoaderCircle aria-hidden className="animate-spin" /> : <Plus />}
              {submitting ? t("moin.add.adding") : t("moin.add.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
