import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2, RefreshCw, Settings2 } from "lucide-react";
import { toast } from "sonner";
import {
  serverAgentPrefsGet,
  serverAgentPrefsSet,
  serverProfilesList,
} from "@/commands/services/servers";
import type {
  AgentPolicy,
  AgentTerminalPrefs,
  ServerProfile,
} from "@/commands/services/servers/types";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/overlays";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { isServerError } from "@/commands/services/servers/types";
import { errorText } from "@/lib/servers/format";

type AgentSettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

type PolicyValue = AgentPolicy | "inherit";

const policyValues: AgentPolicy[] = ["full", "readonly", "approval"];

function policyLabel(t: ReturnType<typeof useAppTranslation>["t"], policy: AgentPolicy) {
  return t(`servers.agent.overlay.policy${policy[0].toUpperCase()}${policy.slice(1)}`);
}

function policyHint(t: ReturnType<typeof useAppTranslation>["t"], policy: AgentPolicy) {
  return t(`servers.agent.overlay.policy${policy[0].toUpperCase()}${policy.slice(1)}Hint`);
}

function splitRules(value: string) {
  const entries: string[] = [];
  const lines: number[] = [];
  value.split(/\r?\n/).forEach((raw, index) => {
    const entry = raw.trim();
    if (!entry) return;
    // The backend indexes the submitted array before deduplication.
    entries.push(entry);
    lines.push(index + 1);
  });
  return { entries, lines };
}

function invalidPatternLine(error: unknown, whitelist: number[], blacklist: number[]) {
  if (!isServerError(error) || error.code !== "invalid-input") return null;
  const detail = error.detail;
  const index = detail?.index;
  if (typeof index !== "number" || !Number.isInteger(index)) return null;
  // Regex errors omit the list name and always refer to the blacklist.
  const lines =
    detail?.field === "whitelist" || detail?.list === "whitelist" ? whitelist : blacklist;
  return lines[index] ?? null;
}

export function AgentSettingsDialog({ open, onOpenChange }: AgentSettingsDialogProps) {
  const { t } = useAppTranslation();
  const [prefs, setPrefs] = useState<AgentTerminalPrefs | null>(null);
  const [profiles, setProfiles] = useState<ServerProfile[]>([]);
  const [defaultPolicy, setDefaultPolicy] = useState<AgentPolicy>("approval");
  const [profilePolicies, setProfilePolicies] = useState<Record<string, PolicyValue>>({});
  const [whitelist, setWhitelist] = useState("");
  const [blacklist, setBlacklist] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const generation = useRef<symbol | null>(null);
  const load = async () => {
    const request = Symbol();
    generation.current = request;
    setPrefs(null);
    setSaveError(null);
    setLoading(true);
    setLoadError(null);
    try {
      const [loadedPrefs, loadedProfiles] = await Promise.all([
        serverAgentPrefsGet(),
        serverProfilesList(),
      ]);
      if (request !== generation.current) return;
      setPrefs(loadedPrefs);
      setProfiles(loadedProfiles.profiles);
      setDefaultPolicy(loadedPrefs.defaultPolicy);
      setProfilePolicies(
        Object.fromEntries(
          loadedProfiles.profiles.map((profile) => [
            profile.id,
            loadedPrefs.profilePolicies?.[profile.id] ?? "inherit",
          ])
        )
      );
      setWhitelist(loadedPrefs.whitelist.join("\n"));
      setBlacklist(loadedPrefs.blacklist.join("\n"));
    } catch (error) {
      if (request === generation.current) setLoadError(errorText(error));
    } finally {
      if (request === generation.current) setLoading(false);
    }
  };

  useEffect(() => {
    if (open) void load();
    else setPrefs(null);
    return () => {
      generation.current = null;
    };
  }, [open]);

  const canEdit = open && !loading && !saving && loadError === null && prefs !== null;
  const profileRows = useMemo(
    () =>
      profiles.map((profile) => ({ profile, policy: profilePolicies[profile.id] ?? "inherit" })),
    [profiles, profilePolicies]
  );

  const save = async () => {
    if (!canEdit) return;
    const request = generation.current;
    const allow = splitRules(whitelist);
    const deny = splitRules(blacklist);
    setSaving(true);
    setSaveError(null);
    const nextPolicies = Object.fromEntries(
      Object.entries(profilePolicies).filter(([, policy]) => policy !== "inherit")
    ) as Record<string, AgentPolicy>;
    try {
      const saved = await serverAgentPrefsSet({
        defaultPolicy,
        profilePolicies: nextPolicies,
        whitelist: allow.entries,
        blacklist: deny.entries,
      });
      if (request !== generation.current) return;
      setPrefs(saved);
      toast.success(t("servers.agent.settings.saved"));
      onOpenChange(false);
    } catch (error) {
      if (request !== generation.current) return;
      const line = invalidPatternLine(error, allow.lines, deny.lines);
      const message = line
        ? t("servers.agent.settings.invalidPattern", { line })
        : errorText(error);
      setSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="max-h-[min(90vh,760px)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Settings2 className="size-4" aria-hidden="true" />
            {t("servers.agent.settings.title")}
          </DialogTitle>
          <DialogDescription>{t("servers.agent.settings.description")}</DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="text-muted-foreground flex items-center gap-2 py-8 text-sm">
            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            {t("servers.loading", { defaultValue: "Loading servers…" })}
          </div>
        ) : loadError ? (
          <div className="flex flex-col gap-3 py-3" role="alert">
            <p className="text-sm">{t("servers.agent.settings.loadFailed")}</p>
            <p className="text-muted-foreground text-xs break-words">{loadError}</p>
            <Button variant="outline" size="sm" className="self-start" onClick={() => void load()}>
              <RefreshCw className="size-4" aria-hidden="true" />
              {t("servers.action.retry", { defaultValue: "Retry" })}
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-5">
            <section className="flex flex-col gap-2">
              <label htmlFor="agent-default-policy" className="text-sm font-medium">
                {t("servers.agent.settings.defaultPolicy")}
              </label>
              <Select
                value={defaultPolicy}
                disabled={!canEdit}
                onValueChange={(value) => {
                  if (policyValues.includes(value as AgentPolicy))
                    setDefaultPolicy(value as AgentPolicy);
                }}
              >
                <SelectTrigger id="agent-default-policy" className="w-full sm:w-64">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {policyValues.map((policy) => (
                    <SelectItem key={policy} value={policy} textValue={policyLabel(t, policy)}>
                      <span className="flex flex-col gap-1">
                        {policyLabel(t, policy)}
                        <span className="text-muted-foreground text-xs">
                          {policyHint(t, policy)}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </section>

            {profiles.length > 0 && (
              <section className="flex flex-col gap-2">
                <div>
                  <h3 className="text-sm font-medium">
                    {t("servers.agent.settings.profilePolicies", {
                      defaultValue: "Server profile overrides",
                    })}
                  </h3>
                  <p className="text-muted-foreground text-xs">
                    {t("servers.agent.settings.profilePoliciesHint", {
                      defaultValue: "Profiles inherit the global default unless overridden.",
                    })}
                  </p>
                </div>
                <div className="border-border divide-border rounded-md border">
                  {profileRows.map(({ profile, policy }) => (
                    <div
                      key={profile.id}
                      className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 last:border-b-0"
                    >
                      <span className="min-w-0 flex-1 truncate text-sm" title={profile.name}>
                        {profile.name}
                      </span>
                      <Select
                        value={policy}
                        disabled={!canEdit}
                        onValueChange={(value) =>
                          setProfilePolicies((current) => ({
                            ...current,
                            [profile.id]: value as PolicyValue,
                          }))
                        }
                      >
                        <SelectTrigger className="w-44" aria-label={profile.name}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="inherit">
                            {t("servers.agent.settings.inherit", {
                              defaultValue: "Inherit global",
                            })}
                          </SelectItem>
                          {policyValues.map((value) => (
                            <SelectItem key={value} value={value}>
                              {policyLabel(t, value)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
              </section>
            )}

            <section className="flex flex-col gap-2">
              <label htmlFor="agent-whitelist" className="text-sm font-medium">
                {t("servers.agent.settings.whitelistLabel")}
              </label>
              <p className="text-muted-foreground text-xs">
                {t("servers.agent.settings.whitelistHint")}
              </p>
              <Textarea
                id="agent-whitelist"
                value={whitelist}
                onChange={(event) => setWhitelist(event.target.value)}
                disabled={!canEdit}
                rows={4}
                className="font-mono"
                aria-label={t("servers.agent.settings.whitelistLabel")}
              />
            </section>
            <section className="flex flex-col gap-2">
              <label htmlFor="agent-blacklist" className="text-sm font-medium">
                {t("servers.agent.settings.blacklistLabel")}
              </label>
              <p className="text-muted-foreground text-xs">
                {t("servers.agent.settings.blacklistHint")}
              </p>
              <Textarea
                id="agent-blacklist"
                value={blacklist}
                onChange={(event) => setBlacklist(event.target.value)}
                disabled={!canEdit}
                rows={4}
                className="font-mono"
                aria-label={t("servers.agent.settings.blacklistLabel")}
              />
            </section>
            {saveError && (
              <p role="alert" className="text-destructive text-sm">
                {saveError}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("servers.agent.settings.cancel")}
          </Button>
          <Button disabled={!canEdit} onClick={() => void save()}>
            {saving && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
            {t("servers.agent.settings.save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
