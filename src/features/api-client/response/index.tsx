import { useState, type ReactNode } from "react";
import { AlertTriangle, ArrowDownToLine, Ban, Loader2, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EmptyPane } from "@/components/api-client/empty-pane";
import { CodeletView } from "@/components/codelet-view";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  findRequestInTree,
  isSendOriginCurrent,
  pickEnvironment,
  useApiClient,
} from "@/features/api-client/store";
import {
  formatExampleBody,
  responseForStatus,
  validateResponse,
} from "@/lib/api-core/response-definition";
import { BodyView, RawView, bodyClipboardText } from "./body-view";
import { CopyButton } from "./copy-button";
import { HeadersView } from "./headers-view";
import { SnippetView } from "./snippet-view";
import { ResponseDefinitionBar } from "./status-examples-view";
import { StatusLine } from "./status-line";
import { ValidationView } from "./validation-view";

/**
 * The response viewer: the right column of the workspace. It reads the store's
 * `sendState` and its `sendOrigin` provenance and renders the matching slice —
 * an idle/sending/cancelled/error notice, or, once a response arrives, the
 * status line, the read-only documented response bar and the
 * Body/Headers/Raw/Examples/cURL/Code tabs. Documented examples live in their
 * own tab and never replace the live response body. Retry is only offered
 * while the origin still matches the visible draft and environment; otherwise
 * the origin is named and the user can return to it or send the current draft
 * explicitly.
 */
export function ResponsePane(): ReactNode {
  const { t } = useTranslation("translation", {
    keyPrefix: "apiClient.response",
  });
  const { t: tCommon } = useTranslation("translation", {
    keyPrefix: "apiClient.common",
  });
  const { t: tResponses } = useTranslation("translation", {
    keyPrefix: "apiClient.responses",
  });
  const { t: tValidation } = useTranslation("translation", {
    keyPrefix: "apiClient.validation",
  });
  const sendState = useApiClient((state) => state.sendState);
  const sendOrigin = useApiClient((state) => state.sendOrigin);
  const sentRequest = useApiClient((state) => state.sentRequest);
  const draft = useApiClient((state) => state.draft);
  const tree = useApiClient((state) => state.tree);
  const activeEnvironmentId = useApiClient((state) => state.activeEnvironmentId);
  const draftVersions = useApiClient((state) => state.draftVersions);
  const environmentVersion = useApiClient((state) => state.environmentVersion);
  const send = useApiClient((state) => state.send);
  const cancel = useApiClient((state) => state.cancel);
  const selectRequest = useApiClient((state) => state.selectRequest);

  const [tab, setTab] = useState("body");
  const [codeLanguage, setCodeLanguage] = useState("shell");
  const [exampleStatus, setExampleStatus] = useState<string | null>(null);
  const [exampleIndex, setExampleIndex] = useState(0);
  const [validateEnabled, setValidateEnabled] = useState(false);

  const { status, response, errorMessage } = sendState;
  const activeEnvironment = pickEnvironment(tree, activeEnvironmentId);
  const originCurrent = isSendOriginCurrent(
    sendOrigin,
    draft,
    draftVersions,
    activeEnvironment,
    environmentVersion
  );
  const originMethod = sendOrigin ? sendOrigin.method.trim().toUpperCase() || "—" : "";
  const originName = sendOrigin?.requestName ?? "";
  const originExists =
    sendOrigin !== null && tree !== null && findRequestInTree(tree, sendOrigin.requestId) !== null;
  const showReturn = sendOrigin !== null && originExists && draft?.id !== sendOrigin.requestId;

  const retry = originCurrent ? (
    <Button type="button" variant="secondary" size="sm" onClick={() => void send()}>
      <RotateCcw />
      {tCommon("actions.retry")}
    </Button>
  ) : null;

  const originNotice =
    sendOrigin && !originCurrent ? (
      <div className="border-border bg-muted/40 flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-1.5 text-[11px]">
        <span
          className="text-foreground min-w-0 flex-1 break-words"
          title={
            sendOrigin.environmentName
              ? t("origin.environment", { name: sendOrigin.environmentName })
              : undefined
          }
        >
          {t("origin.from", { method: originMethod, name: originName })}
        </span>
        {showReturn ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => selectRequest(sendOrigin.requestId)}
          >
            {t("origin.returnTo", { name: sendOrigin.requestName })}
          </Button>
        ) : null}
        {draft ? (
          <Button type="button" variant="secondary" size="xs" onClick={() => void send()}>
            {t("origin.sendCurrent")}
          </Button>
        ) : null}
      </div>
    ) : null;

  if (status === "sending") {
    const cancelLabel = sendOrigin
      ? t("sending.cancelTarget", { method: originMethod, name: originName })
      : tCommon("actions.cancel");
    return (
      <EmptyPane
        icon={<Loader2 className="size-5 animate-spin" />}
        title={
          sendOrigin
            ? t("sending.originTitle", {
                method: originMethod,
                name: originName,
              })
            : t("sending.title")
        }
        description={t("sending.description")}
        action={
          <Button
            type="button"
            variant="outline"
            size="sm"
            title={cancelLabel}
            onClick={() => void cancel()}
          >
            <X />
            <span className="max-w-40 truncate">{cancelLabel}</span>
          </Button>
        }
        className="flex-1"
      />
    );
  }

  if (status === "cancelled") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {originNotice}
        <EmptyPane
          icon={<Ban className="size-5" />}
          title={t("cancelled.title")}
          description={t("cancelled.description")}
          action={retry}
          className="flex-1"
        />
      </div>
    );
  }

  if (status === "error") {
    return (
      <div className="flex h-full min-h-0 flex-col">
        {originNotice}
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <span
            aria-hidden
            className="flex size-10 shrink-0 items-center justify-center rounded-full bg-amber-500/10 text-amber-700 dark:text-amber-400"
          >
            <AlertTriangle className="size-5" />
          </span>
          <div className="max-w-xs">
            <p className="text-sm font-medium">{t("error.title")}</p>
            <p className="text-muted-foreground mt-1 text-xs break-words">
              {errorMessage ?? t("error.description")}
            </p>
          </div>
          {retry}
        </div>
      </div>
    );
  }

  if (status !== "done" || response === null) {
    return (
      <EmptyPane
        icon={<ArrowDownToLine className="size-5" />}
        title={t("empty.title")}
        description={t("empty.description")}
        className="flex-1"
      />
    );
  }

  const isSnippet = tab === "curl" || tab === "code";
  const draftRequest = draft && tree ? findRequestInTree(tree, draft.id) : null;
  const responses = draftRequest?.responses ?? draft?.responses ?? [];
  const models = tree?.schemas ?? [];

  const definition = responseForStatus(responses, String(response.status));
  const schema = definition?.schema ?? {};
  const hasSchema = Object.keys(schema).length > 0;
  const validationResult =
    validateEnabled && hasSchema ? validateResponse(schema, response.bodyText, models) : null;

  const exampleResponse =
    responses.find((item) => item.status === exampleStatus) ??
    responseForStatus(responses, String(response.status)) ??
    responses[0] ??
    null;
  const exampleList = exampleResponse?.examples ?? [];
  const activeExampleIndex = exampleIndex < exampleList.length ? exampleIndex : 0;
  const activeExample = exampleList[activeExampleIndex] ?? null;
  const exampleBody = activeExample ? formatExampleBody(activeExample.body) : "";
  const exampleLanguage = activeExample?.contentType.includes("json") ? "json" : "plain";

  const copyText = tab === "examples" ? exampleBody : bodyClipboardText(response);
  const copyLabel =
    tab === "examples"
      ? t("copy.example")
      : response.truncated
        ? t("copy.bodyTruncated")
        : t("copy.body");

  return (
    <div className="flex h-full min-h-0 flex-col">
      {originNotice}
      <StatusLine response={response} />
      <ResponseDefinitionBar responses={responses} status={response.status} />
      {validateEnabled ? <ValidationView result={validationResult} hasSchema={hasSchema} /> : null}

      <Tabs value={tab} onValueChange={setTab} className="min-h-0 flex-1 gap-0">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 pt-2">
          <div className="min-w-0 overflow-x-auto p-0.5">
            <TabsList className="page-tabs h-8 w-max">
              <TabsTrigger value="body">{t("tabs.body")}</TabsTrigger>
              <TabsTrigger value="headers">{t("tabs.headers")}</TabsTrigger>
              <TabsTrigger value="raw">{t("tabs.raw")}</TabsTrigger>
              <TabsTrigger value="examples">{t("tabs.examples")}</TabsTrigger>
              <TabsTrigger value="curl">{t("tabs.curl")}</TabsTrigger>
              <TabsTrigger value="code">{t("tabs.code")}</TabsTrigger>
            </TabsList>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div className="flex items-center gap-1.5">
              <Label
                htmlFor="validate-response"
                className="text-muted-foreground text-[11px] font-normal"
              >
                {tValidation("enable")}
              </Label>
              <Switch
                id="validate-response"
                checked={validateEnabled}
                onCheckedChange={setValidateEnabled}
              />
            </div>
            {tab === "headers" || isSnippet ? null : (
              <CopyButton
                text={copyText}
                label={copyLabel}
                className="text-muted-foreground shrink-0"
              />
            )}
          </div>
        </div>

        <TabsContent value="body" className="mt-2 min-h-0 flex-1 overflow-hidden px-3 pb-3">
          <BodyView response={response} />
        </TabsContent>
        <TabsContent value="headers" className="mt-2 min-h-0 flex-1 overflow-auto px-3 pb-3">
          <HeadersView headers={response.headers} />
        </TabsContent>
        <TabsContent value="raw" className="mt-2 min-h-0 flex-1 overflow-hidden px-3 pb-3">
          <RawView response={response} />
        </TabsContent>
        <TabsContent value="examples" className="mt-2 min-h-0 flex-1 overflow-hidden px-3 pb-3">
          {responses.length === 0 ? (
            <EmptyPane
              title={tResponses("empty")}
              description={tResponses("addHint")}
              className="h-full"
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={exampleResponse?.status ?? ""}
                  onValueChange={(value) => {
                    setExampleStatus(value);
                    setExampleIndex(0);
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-36"
                    aria-label={tResponses("selectStatus")}
                    title={tResponses("status")}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {responses.map((item) => (
                      <SelectItem key={item.status} value={item.status}>
                        <span className="font-mono">{item.status}</span>
                        {item.name ? (
                          <span className="text-muted-foreground">{item.name}</span>
                        ) : null}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {exampleList.length > 0 ? (
                  <Select
                    value={String(activeExampleIndex)}
                    onValueChange={(value) => setExampleIndex(Number(value))}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-40"
                      aria-label={tResponses("exampleName")}
                      title={tResponses("exampleName")}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {exampleList.map((example, index) => (
                        <SelectItem key={index} value={String(index)}>
                          {example.name || `#${index + 1}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : null}
              </div>
              {activeExample?.description ? (
                <p className="text-muted-foreground shrink-0 text-[11px]">
                  {activeExample.description}
                </p>
              ) : null}
              <div className="min-h-0 flex-1">
                {activeExample === null || exampleBody === "" ? (
                  <p className="text-muted-foreground px-1 py-2 text-[11px]">
                    {t("examples.empty")}
                  </p>
                ) : (
                  <CodeletView
                    value={exampleBody}
                    language={exampleLanguage}
                    ariaLabel={t("copy.example")}
                  />
                )}
              </div>
            </div>
          )}
        </TabsContent>
        <TabsContent value="curl" className="mt-2 min-h-0 flex-1 overflow-hidden">
          <SnippetView
            request={sentRequest ?? draft}
            kind="curl"
            language={codeLanguage}
            onLanguageChange={setCodeLanguage}
          />
        </TabsContent>
        <TabsContent value="code" className="mt-2 min-h-0 flex-1 overflow-hidden">
          <SnippetView
            request={sentRequest ?? draft}
            kind="code"
            language={codeLanguage}
            onLanguageChange={setCodeLanguage}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

export default ResponsePane;
