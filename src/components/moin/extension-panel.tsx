import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import {
  extensionBrowsers,
  extensionCheck,
  extensionDownload,
  extensionLaunch,
  extensionPickBrowser,
  extensionRemove,
  extensionStatus,
  type ExtensionBrowser as Browser,
  type ExtensionSource as Source,
  type ExtensionStatus as Status,
} from "@/commands";
import { Field, Section, SelectField } from "@/components/moin/settings-sections";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { formatBytes } from "@/lib/moin/format";
import type { DownloadStats } from "@/lib/runtime/install";

type Action = "scan" | "pick" | "check" | "download" | "remove" | "launch";

export function ExtensionPanel() {
  const { t } = useAppTranslation();
  const [source, setSource] = useState<Source>("cloudflare");
  const [status, setStatus] = useState<Status | null>(null);
  const [checked, setChecked] = useState(false);
  const [browsers, setBrowsers] = useState<Browser[]>([]);
  const [action, setAction] = useState<Action | null>("scan");
  const [progress, setProgress] = useState<DownloadStats | null>(null);
  const busy = action !== null;
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.allSettled([extensionBrowsers(), extensionStatus()]).then(([scan, local]) => {
      if (!active) return;
      if (scan.status === "fulfilled") setBrowsers(scan.value);
      if (local.status === "fulfilled") setStatus(local.value);
      if (scan.status === "rejected" || local.status === "rejected") {
        setLoadFailed(true);
      }
      setAction(null);
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (loadFailed) toast.error(t("moin.common.operationFailed"));
  }, [loadFailed, t]);

  async function run(next: Action, operation: () => Promise<void>) {
    if (busy) return;
    setAction(next);
    try {
      await operation();
    } catch (error) {
      toast.error(t("moin.common.operationFailed"), { description: String(error) });
    } finally {
      setAction(null);
      setProgress(null);
    }
  }

  const pick = async () => {
    if (await extensionPickBrowser()) setBrowsers(await extensionBrowsers());
  };
  const { storeId, edgeStoreId, firefoxVersion, localVersion } = status ?? {};
  const needsCheck = !checked && !edgeStoreId && !storeId && !firefoxVersion;
  const downloadLabel = !localVersion
    ? t("moin.extension.download")
    : localVersion === firefoxVersion
      ? t("moin.extension.redownload")
      : t("moin.extension.update");

  return (
    <Section title={t("moin.extension.title")} description={t("moin.extension.confirm")}>
      <SelectField
        label={t("moin.extension.source")}
        options={[
          { value: "cloudflare", label: t("moin.extension.cloudflare") },
          { value: "github", label: t("moin.extension.github") },
        ]}
        value={source}
        disabled={busy}
        onChange={(value) => setSource(value as Source)}
      />
      <p className="text-muted-foreground py-2.5 text-xs">{t("moin.extension.pairHint")}</p>
      <Field
        label={t("moin.extension.edgeStore")}
        hint={
          !edgeStoreId
            ? t(needsCheck ? "moin.extension.checkFirst" : "moin.extension.noStore")
            : undefined
        }
        note={edgeStoreId ?? undefined}
      >
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() =>
            void run("check", async () => {
              setStatus(await extensionCheck(source));
              setChecked(true);
            })
          }
        >
          {action === "check" && <LoaderCircle data-icon="inline-start" className="animate-spin" />}
          {t("moin.extension.check")}
        </Button>
      </Field>
      {storeId && (
        <Field label={t("moin.extension.store")}>
          <code className="text-xs">{storeId}</code>
        </Field>
      )}
      <Field
        label={t("moin.extension.xpi")}
        hint={
          firefoxVersion
            ? t("moin.extension.available", { version: firefoxVersion })
            : t(needsCheck ? "moin.extension.checkFirst" : "moin.extension.noSigned")
        }
        note={localVersion ? t("moin.extension.local", { version: localVersion }) : undefined}
      >
        <div className="flex flex-wrap items-center gap-2">
          {localVersion && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void run("remove", async () => setStatus(await extensionRemove()))}
            >
              {t("moin.extension.remove")}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || !firefoxVersion}
            onClick={() =>
              void run("download", async () =>
                setStatus(await extensionDownload(source, setProgress))
              )
            }
          >
            {action === "download" && (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            )}
            {action === "download" ? t("runtime.progress.download") : downloadLabel}
          </Button>
        </div>
      </Field>
      {progress && (
        <div className="text-muted-foreground flex items-center gap-2 py-2 text-xs tabular-nums">
          {typeof progress.value === "number" && (
            <Progress
              aria-label={t("moin.extension.download")}
              value={progress.value * 100}
              className="min-w-0 flex-1"
            />
          )}
          {progress.total
            ? t("runtime.progress.bytes", {
                received: formatBytes(progress.received),
                total: formatBytes(progress.total),
              })
            : t("runtime.progress.bytesUnknown", { received: formatBytes(progress.received) })}
        </div>
      )}
      <Field
        label={t("moin.extension.browsers")}
        hint={!browsers.length && action !== "scan" ? t("moin.extension.none") : undefined}
      >
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void run("scan", async () => setBrowsers(await extensionBrowsers()))}
          >
            {action === "scan" && (
              <LoaderCircle data-icon="inline-start" className="animate-spin" />
            )}
            {t("moin.extension.scan")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void run("pick", pick)}
          >
            {t("moin.extension.pick")}
          </Button>
        </div>
      </Field>
      {browsers.map((browser) => {
        const firefox = browser.family === "firefox";
        const listing = browser.family === "edge" ? edgeStoreId : storeId;
        return (
          <Field
            key={browser.path}
            label={browser.name}
            note={browser.path}
            hint={
              firefox
                ? !localVersion
                  ? t("moin.extension.downloadFirst")
                  : undefined
                : !listing
                  ? t(needsCheck ? "moin.extension.checkFirst" : "moin.extension.noStore")
                  : undefined
            }
          >
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !(firefox ? localVersion : listing)}
              onClick={() =>
                void run("launch", async () => {
                  await extensionLaunch(browser.path);
                  toast.info(t("moin.extension.confirm"));
                })
              }
            >
              {firefox ? t("moin.extension.install") : t("moin.extension.openStore")}
            </Button>
          </Field>
        );
      })}
    </Section>
  );
}
