// The install-tool dialog: a tool name and version, optionally picked from the
// selected tool's remote versions or searched live against the registry. It
// only builds the script and hands it to the shared action preview; nothing
// runs here.

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

import { miseRemoteVersions, type MiseRemoteVersion } from "@/commands";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAppTranslation } from "@/hooks/use-app-translation";
import type { MiseActionRequest } from "@/hooks/use-mise-tools";
import { affectedFilesForScript, installAndUseScript, parseToolVersion } from "@/lib/mise/commands";

export type InstallToolDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Remote versions of the selected tool, offered as quick picks. */
  suggestions?: { tool: string; versions: MiseRemoteVersion[] } | null;
  onPreview: (request: MiseActionRequest) => void;
};

/** A registry can list thousands of versions; render this many at most. */
const MAX_VISIBLE_VERSIONS = 200;

/**
 * Fetch the whole registry list, not a newest-first slice: Java alone lists
 * over four thousand versions, and filtering for an old major such as `8`
 * only works when the list still contains them.
 */
const REMOTE_LIST_LIMIT = 10_000;

type RemoteResult = {
  tool: string;
  status: "loading" | "ready" | "failed";
  versions: MiseRemoteVersion[];
};

export function InstallToolDialog({
  open,
  onOpenChange,
  suggestions,
  onPreview,
}: InstallToolDialogProps) {
  const { t } = useAppTranslation();
  const [tool, setTool] = useState("");
  const [version, setVersion] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [remoteResult, setRemoteResult] = useState<RemoteResult | null>(null);
  const [remoteFilter, setRemoteFilter] = useState("");
  const searchSeqRef = useRef(0);

  useEffect(() => {
    if (!open) setInvalid(false);
  }, [open]);

  const parsed = useMemo(() => {
    if (!tool.trim() || !version.trim()) return null;
    return parseToolVersion(`${tool.trim()}@${version.trim()}`);
  }, [tool, version]);

  const script = useMemo(
    () => (parsed ? installAndUseScript(parsed.tool, parsed.version, "global") : null),
    [parsed]
  );

  const quickPicks = useMemo(() => {
    if (!suggestions || suggestions.versions.length === 0) return [];
    const stable = suggestions.versions.filter((item) => !item.rolling);
    return (stable.length > 0 ? stable : suggestions.versions).slice(0, 6);
  }, [suggestions]);

  // Results belong to the tool they were loaded for; a different tool name
  // invalidates an in-flight request and clears the old tool's result.
  useEffect(() => {
    if (remoteResult && remoteResult.tool !== tool.trim()) {
      searchSeqRef.current += 1;
      setRemoteResult(null);
      setRemoteFilter("");
    }
  }, [tool, remoteResult]);

  const remote = remoteResult && remoteResult.tool === tool.trim() ? remoteResult : null;
  const remoteLoading = remote?.status === "loading";

  const visibleVersions = useMemo(() => {
    const list = remote?.status === "ready" ? remote.versions : [];
    const needle = remoteFilter.trim().toLowerCase();
    const matching = needle
      ? list.filter((item) => item.version.toLowerCase().includes(needle))
      : list;
    return matching.slice(0, MAX_VISIBLE_VERSIONS);
  }, [remote, remoteFilter]);

  const searchVersions = async () => {
    const name = tool.trim();
    if (!name) {
      setInvalid(true);
      return;
    }

    const seq = searchSeqRef.current + 1;
    searchSeqRef.current = seq;
    setInvalid(false);
    setRemoteFilter("");
    setRemoteResult({ tool: name, status: "loading", versions: [] });

    try {
      const found = await miseRemoteVersions(name, undefined, REMOTE_LIST_LIMIT);
      if (seq !== searchSeqRef.current) return;
      setRemoteResult({ tool: name, status: "ready", versions: found });
    } catch {
      if (seq !== searchSeqRef.current) return;
      setRemoteResult({ tool: name, status: "failed", versions: [] });
    }
  };

  const pickVersion = (remoteVersion: MiseRemoteVersion) => {
    if (!suggestions) return;
    setTool(suggestions.tool);
    setVersion(remoteVersion.version);
    setInvalid(false);
  };

  const preview = () => {
    if (!parsed) {
      setInvalid(true);
      return;
    }

    const command = installAndUseScript(parsed.tool, parsed.version, "global");
    setInvalid(false);
    onPreview({
      title: `${t("mise.tools.install.title")} ${parsed.tool}@${parsed.version}`,
      summary: t("mise.tools.install.description"),
      command,
      level: "info",
      affectedFiles: affectedFilesForScript(command),
      confirmLabel: t("mise.tools.install.confirm"),
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("mise.tools.install.title")}</DialogTitle>
          <DialogDescription>{t("mise.tools.install.description")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mise-install-tool">{t("mise.tools.install.tool")}</Label>
              <Input
                id="mise-install-tool"
                value={tool}
                aria-invalid={invalid}
                aria-describedby={invalid ? "mise-install-invalid" : undefined}
                onChange={(event) => {
                  setTool(event.target.value);
                  setInvalid(false);
                  searchSeqRef.current += 1;
                }}
                placeholder={t("mise.tools.install.toolPlaceholder")}
                autoComplete="off"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="mise-install-version">{t("mise.tools.install.version")}</Label>
              <Input
                id="mise-install-version"
                value={version}
                aria-invalid={invalid}
                aria-describedby={invalid ? "mise-install-invalid" : undefined}
                onChange={(event) => {
                  setVersion(event.target.value);
                  setInvalid(false);
                }}
                placeholder={t("mise.tools.install.versionPlaceholder")}
                autoComplete="off"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={!tool.trim() || remoteLoading}
              onClick={() => void searchVersions()}
            >
              {remoteLoading && <Loader2 className="animate-spin" />}
              {remoteLoading ? t("mise.tools.install.searching") : t("mise.tools.install.search")}
            </Button>
            <span className="text-muted-foreground text-xs">
              {t("mise.tools.install.searchHint")}
            </span>
          </div>

          {remote?.status === "loading" && (
            <p role="status" className="text-muted-foreground flex items-center gap-2 text-xs">
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
              {t("mise.tools.install.searching")}
            </p>
          )}

          {remote?.status === "failed" && (
            <div role="alert" className="text-foreground flex flex-wrap items-center gap-2 text-xs">
              <AlertTriangle className="size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              <span className="min-w-0 flex-1 break-words">
                {t("mise.tools.install.searchFailed")}
              </span>
              <Button
                variant="outline"
                size="xs"
                disabled={remoteLoading}
                onClick={() => void searchVersions()}
              >
                {t("mise.actions.retry")}
              </Button>
            </div>
          )}

          {remote?.status === "ready" && remote.versions.length === 0 && (
            <p className="text-muted-foreground text-xs">
              {t("mise.tools.install.noVersions", { tool: remote.tool })}
            </p>
          )}

          {remote?.status === "ready" && remote.versions.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-foreground text-xs">
                {t("mise.tools.install.searchResult", {
                  shown: visibleVersions.length,
                  total: remote.versions.length,
                })}
              </span>
              <Input
                value={remoteFilter}
                onChange={(event) => setRemoteFilter(event.target.value)}
                placeholder={t("mise.tools.install.filterPlaceholder")}
                aria-label={t("mise.tools.install.filterLabel")}
                autoComplete="off"
              />
              {visibleVersions.length > 0 ? (
                <div className="max-h-48 overflow-y-auto rounded-md border">
                  <div className="divide-y">
                    {visibleVersions.map((item) => (
                      <button
                        key={item.version}
                        type="button"
                        className="hover:bg-muted focus-visible:outline-foreground block w-full px-2.5 py-1.5 text-left font-mono text-xs focus-visible:outline-2 focus-visible:-outline-offset-2"
                        onClick={() => {
                          setVersion(item.version);
                          setInvalid(false);
                        }}
                      >
                        {item.version}
                        {item.rolling && (
                          <span className="text-muted-foreground ml-2 font-sans">
                            {t("mise.tools.channel.rolling")}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-muted-foreground text-xs">
                    {t("mise.tools.install.noMatches")}
                  </p>
                  <Button variant="outline" size="xs" onClick={() => setRemoteFilter("")}>
                    {t("mise.tools.install.clearFilter")}
                  </Button>
                </div>
              )}
            </div>
          )}

          {quickPicks.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-foreground text-xs">
                {t("mise.tools.fields.remoteVersions")}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {quickPicks.map((item) => (
                  <Button
                    key={item.version}
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => pickVersion(item)}
                  >
                    {item.version}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {script && (
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-foreground text-xs">
                {t("mise.tools.install.command")}
              </span>
              <pre className="bg-muted overflow-x-auto rounded-md p-2.5 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text">
                {script}
              </pre>
            </div>
          )}

          {invalid && (
            <p
              id="mise-install-invalid"
              className="text-foreground flex items-start gap-1.5 text-xs"
              role="alert"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-red-600 dark:text-red-400" />
              {t("mise.tools.install.invalid")}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("mise.actions.cancel")}
          </Button>
          <Button onClick={preview}>{t("mise.tools.action.preview")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
