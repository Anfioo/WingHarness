import { Fragment, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import {
  BookOpen,
  CircleArrowUp,
  ExternalLink,
  Github,
  Mail,
  RefreshCw,
  Scale,
} from "lucide-react";
import logo from "@/assets/app-icons/wingharness-logo.svg";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/overlays";
import { Separator } from "@/components/ui/separator.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs.tsx";
import { TitleBar } from "@/components/title-bar.tsx";
import { WindowFrame } from "@/components/window-frame.tsx";
import { useAppTranslation } from "@/hooks/use-app-translation.ts";
import { openUrl } from "@tauri-apps/plugin-opener";
import { cancelDestroyWindow, destroyWindow } from "@/lib/window.ts";
import { AUTHOR, REPO_URL } from "@/lib/app-meta";
import { useManualUpdateCheck, useUpdater } from "@/hooks/use-updater";
import noticesEn from "../../../THIRD_PARTY_NOTICES.md?raw";
import noticesZh from "../../../THIRD_PARTY_NOTICES.zh-CN.md?raw";
import moinLicenseText from "../../../licenses/moin-LICENSE.txt?raw";
import packageJson from "../../../package.json";

const techVersions = {
  tauri: packageJson.dependencies["@tauri-apps/api"].replace(/^\^/, "v"),
  react: packageJson.dependencies.react.replace(/^\^/, "v"),
  typescript: packageJson.devDependencies.typescript.replace(/^~/, "v"),
};

const TECH_CHIPS: { label: string; version?: string }[] = [
  { label: "Tauri", version: techVersions.tauri },
  { label: "React", version: techVersions.react },
  { label: "TypeScript", version: techVersions.typescript },
  { label: "Tailwind CSS", version: "v4" },
  { label: "shadcn/ui" },
];

/**
 * The upstream projects recorded in THIRD_PARTY_NOTICES.md. Keep this list in
 * step with that file: every ported subsystem gets a row, and the module path is
 * the crate or directory that carries the ported code.
 */
const UPSTREAMS: { name: string; license: string; url: string; module: string }[] = [
  {
    name: "angkorgit",
    license: "MIT",
    url: "https://github.com/cheat2001/angkorgit",
    module: "src-tauri/git-core",
  },
  {
    name: "cc-switch",
    license: "MIT",
    url: "https://github.com/farion1231/cc-switch",
    module: "src-tauri/src/ccs",
  },
  {
    name: "Frpilot",
    license: "MIT",
    url: "https://github.com/leapfu/frpilot",
    module: "src-tauri/frp-core",
  },
  {
    name: "jetbrains-cc-gui",
    license: "MIT",
    url: "https://github.com/zhukunpenglinyutong/jetbrains-cc-gui",
    module: "src/pages/claude-chat",
  },
  {
    name: "MangoDisk",
    license: "GPL-3.0-only",
    url: "https://github.com/harry0703/MangoDisk",
    module: "src-tauri/systools-core",
  },
  {
    name: "McpHub",
    license: "MIT",
    url: "https://github.com/Soflutionltd/McpHub",
    module: "src-tauri/src/mcphub",
  },
  {
    name: "Microsoft.Windows.Console.ConPTY",
    license: "MIT",
    url: "https://www.nuget.org/packages/Microsoft.Windows.Console.ConPTY/1.25.260930003",
    module: "src-tauri/resources/conpty",
  },
  {
    name: "moin",
    license: "MIT",
    url: "https://github.com/exxvius/moin",
    module: "src-tauri/moin-core, src/pages/moin, extension",
  },
  {
    name: "openidea",
    license: "Apache-2.0",
    url: "https://github.com/l0ng-ai/openidea",
    module: "src-tauri/db-core",
  },
  {
    name: "OrcaSVN",
    license: "MIT",
    url: "https://github.com/wustites/OrcaSVN",
    module: "src-tauri/svn-core",
  },
  {
    name: "shaic",
    license: "MIT",
    url: "https://github.com/dariocurr/shaic",
    module: "src-tauri/agent-sync-core",
  },
  {
    name: "SpacePreview",
    license: "MIT",
    url: "https://github.com/likehao19/SpacePreview",
    module: "src-tauri/space-preview-core",
  },
  {
    name: "TizuMark",
    license: "GPL-3.0-only",
    url: "https://github.com/tizuio/TizuMark-Markdown-Editor",
    module: "src-tauri/md-editor-core",
  },
  {
    name: "tweakcn",
    license: "Apache-2.0",
    url: "https://github.com/jnsahaj/tweakcn",
    module: "src/lib/theme",
  },
  {
    name: "use-claude",
    license: "MIT",
    url: "https://github.com/ekaone/use-claude",
    module: "src/lib/use-claude",
  },
  {
    name: "XTerm",
    license: "MIT",
    url: "https://github.com/Rockytkg/XTerm",
    module: "src-tauri/server-core",
  },
];

export default function AboutPage() {
  const [appVersion, setAppVersion] = useState("");
  const [licensesOpen, setLicensesOpen] = useState(false);
  const { t, language } = useAppTranslation();
  const { checkUpdate, checking, checkingEndpoint, downloading, showNoUpdate } =
    useManualUpdateCheck();
  const { availableVersion } = useUpdater();

  useEffect(() => {
    void getVersion().then(setAppVersion);
  }, []);

  useEffect(() => {
    const appWindow = getCurrentWebviewWindow();

    const unlistenClose = appWindow.onCloseRequested(async (event) => {
      event.preventDefault();
      console.log("About window close requested, will destroy in 5 seconds");
      await destroyWindow(appWindow.label, 5000);
    });

    const unlistenFocusChanged = appWindow.onFocusChanged(({ payload: focused }) => {
      if (focused) {
        cancelDestroyWindow(appWindow.label);
      }
    });

    return () => {
      unlistenClose.then((fn) => fn());
      unlistenFocusChanged.then((fn) => fn());
    };
  }, []);

  const links = [
    { icon: Github, label: t("about.github"), href: AUTHOR.github },
    { icon: BookOpen, label: t("about.blog"), href: AUTHOR.blog },
    { icon: Mail, label: t("about.email"), href: `mailto:${AUTHOR.email}` },
  ];

  return (
    <WindowFrame
      titleBar={
        <TitleBar title={t("about.title")} showPin showMinimize={false} showMaximize={false} />
      }
      contentClassName="flex flex-1 flex-col overflow-y-auto"
    >
      <div className="flex flex-col gap-5 px-6 py-5">
        <div className="flex flex-col items-center gap-3 text-center">
          <img src={logo} alt={t("about.appName")} className="size-16 rounded-2xl shadow-sm" />
          <div className="space-y-2">
            <h2 className="text-xl font-semibold tracking-tight">{t("about.appName")}</h2>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Badge variant="secondary" className="font-mono">
                {appVersion ? `v${appVersion}` : "—"}
              </Badge>
              {availableVersion && (
                <Badge variant="outline" className="max-w-full min-w-0 gap-1 whitespace-normal">
                  <CircleArrowUp />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {t("updater.versionAvailable", { version: availableVersion })}
                  </span>
                </Badge>
              )}
            </div>
          </div>
          <p className="text-muted-foreground max-w-sm text-sm text-balance">
            {t("about.description")}
          </p>
        </div>

        <Separator />

        <section className="space-y-2">
          <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            {t("about.techStack")}
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {TECH_CHIPS.map((chip) => (
              <Badge key={chip.label} variant="outline" className="gap-1.5">
                {chip.label}
                {chip.version && (
                  <span className="text-muted-foreground font-mono">{chip.version}</span>
                )}
              </Badge>
            ))}
          </div>
        </section>

        <Separator />

        <section className="space-y-2">
          <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            {t("about.developer")}
          </h3>
          <div className="bg-muted/40 border-border/60 rounded-xl border p-3">
            <div className="flex items-center gap-3">
              <Avatar className="size-11">
                <AvatarImage src={AUTHOR.avatar} alt={AUTHOR.name} />
                <AvatarFallback>AN</AvatarFallback>
              </Avatar>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold">{AUTHOR.name}</span>
                  <Badge variant="secondary" className="px-1.5">
                    {t("about.role")}
                  </Badge>
                </div>
                <p className="text-muted-foreground mt-0.5 text-xs italic">{t("about.bio")}</p>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2">
              {links.map(({ icon: Icon, label, href }) => (
                <Button
                  key={label}
                  variant="outline"
                  size="sm"
                  className="w-full"
                  onClick={() => void openUrl(href)}
                >
                  <Icon data-icon="inline-start" />
                  {label}
                </Button>
              ))}
            </div>
          </div>
        </section>

        <div className="flex flex-col gap-2">
          <Button variant="outline" className="w-full" onClick={() => void openUrl(REPO_URL)}>
            <Github data-icon="inline-start" />
            {t("about.viewRepo")}
          </Button>
          <Dialog open={licensesOpen} onOpenChange={setLicensesOpen}>
            <DialogTrigger asChild>
              <Button variant="outline" className="w-full">
                <Scale data-icon="inline-start" />
                {t("about.thirdParty")}
              </Button>
            </DialogTrigger>
            <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 grid-rows-[auto_minmax(0,1fr)] overflow-y-auto sm:max-w-[460px]">
              <DialogHeader className="min-w-0">
                <DialogTitle className="min-w-0 pr-6 break-words">
                  {t("about.licensesTitle")}
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-2">
                  {t("about.licensesDescription")}
                  <Badge variant="secondary" className="font-mono">
                    AGPL-3.0-only
                  </Badge>
                </DialogDescription>
              </DialogHeader>

              <Tabs defaultValue="sources" className="flex min-h-0 min-w-0 flex-col">
                <TabsList className="page-tabs h-auto min-h-9 w-full shrink-0 flex-wrap">
                  <TabsTrigger
                    value="sources"
                    className="min-w-0 flex-1 py-1 leading-tight whitespace-normal"
                  >
                    {t("about.licenseSources")}
                  </TabsTrigger>
                  <TabsTrigger
                    value="notices"
                    className="min-w-0 flex-1 py-1 leading-tight whitespace-normal"
                  >
                    {t("about.licenseNotices")}
                  </TabsTrigger>
                  <TabsTrigger
                    value="moinLicense"
                    className="min-w-0 flex-1 py-1 leading-tight whitespace-normal"
                  >
                    {t("about.licenseMoin")}
                  </TabsTrigger>
                </TabsList>

                <TabsContent
                  value="sources"
                  className="focus-visible:outline-foreground mt-2 min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
                >
                  <ul className="divide-border/60 border-border/60 divide-y rounded-lg border">
                    {UPSTREAMS.map((project) => (
                      <li key={project.name} className="flex items-start gap-2 px-2 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="min-w-0 text-sm font-medium break-words">
                              {project.name}
                            </span>
                            <Badge
                              variant="secondary"
                              className="shrink-0 px-1.5 font-mono text-[10px] whitespace-normal"
                            >
                              {project.license}
                            </Badge>
                          </div>
                          <p className="text-muted-foreground mt-0.5 min-w-0 font-mono text-xs [overflow-wrap:anywhere] break-words">
                            {project.module.split(", ").map((segment, index) => (
                              <Fragment key={`${segment}-${index}`}>
                                {index > 0 && (
                                  <>
                                    {", "}
                                    <wbr />
                                  </>
                                )}
                                {segment}
                              </Fragment>
                            ))}
                          </p>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="focus-visible:outline-foreground size-7 shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2"
                          aria-label={t("about.licenseOpen", { name: project.name })}
                          onClick={() => void openUrl(project.url)}
                        >
                          <ExternalLink />
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <p className="text-muted-foreground mt-3 text-xs">{t("about.licenseBundled")}</p>
                </TabsContent>

                <TabsContent
                  value="notices"
                  className="focus-visible:outline-foreground mt-2 min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
                >
                  <pre className="bg-muted/40 border-border/60 min-w-0 rounded-lg border p-3 font-mono text-[11px] leading-relaxed [overflow-wrap:anywhere] break-words whitespace-pre-wrap">
                    {language.startsWith("zh") ? noticesZh : noticesEn}
                  </pre>
                </TabsContent>

                <TabsContent
                  value="moinLicense"
                  className="focus-visible:outline-foreground mt-2 min-h-0 min-w-0 flex-1 overflow-y-auto pr-1 focus-visible:outline-2 focus-visible:-outline-offset-2"
                >
                  <pre className="bg-muted/40 border-border/60 min-w-0 rounded-lg border p-3 font-mono text-[11px] leading-relaxed [overflow-wrap:anywhere] break-words whitespace-pre-wrap">
                    {moinLicenseText}
                  </pre>
                </TabsContent>
              </Tabs>
            </DialogContent>
          </Dialog>
          <Button onClick={checkUpdate} className="w-full" variant="outline" disabled={checking}>
            <RefreshCw
              data-icon="inline-start"
              className={checking || downloading ? "animate-spin" : undefined}
            />
            {checking
              ? t("updater.checking")
              : downloading
                ? t("updater.viewDownloadProgress")
                : t("updater.checkForUpdates")}
          </Button>
          {checking && checkingEndpoint && (
            <p
              role="status"
              className="text-muted-foreground text-center text-xs [overflow-wrap:anywhere] break-words"
            >
              {t("updater.checkingEndpoint", { endpoint: checkingEndpoint })}
            </p>
          )}
          {showNoUpdate && (
            <p role="status" className="text-muted-foreground text-center text-sm break-words">
              {t("updater.upToDate")}
            </p>
          )}
        </div>
      </div>
    </WindowFrame>
  );
}
