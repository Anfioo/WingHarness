import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CodeletView, type CodeletLanguage } from "@/components/codelet-view";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CopyButton } from "./copy-button";
import { buildResponseCode, RESPONSE_CODE_LANGUAGES } from "./exchange-code";
import type { RequestDef, SendRequest } from "@/lib/api-core/types";

/**
 * The response's Code tab: a nested tab strip of languages over one shared
 * editor surface, built from the resolved request behind the response, with a
 * copy button in the tab bar.
 */
export function SnippetView({
  request,
  language,
  onLanguageChange,
}: {
  request: RequestDef | SendRequest | null;
  language: string;
  onLanguageChange: (language: string) => void;
}): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.response" });

  const code = useMemo(
    () => (request ? buildResponseCode(request, language) : ""),
    [request, language]
  );
  const grammar: CodeletLanguage =
    RESPONSE_CODE_LANGUAGES.find((item) => item.value === language)?.grammar ?? "plain";
  const copyLabel = t("copy.code");

  return (
    <Tabs
      value={language}
      onValueChange={onLanguageChange}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2">
        <div className="min-w-0 overflow-x-auto p-0.5">
          <TabsList className="page-tabs h-8 w-max">
            {RESPONSE_CODE_LANGUAGES.map((option) => (
              <TabsTrigger key={option.value} value={option.value}>
                {t(`snippet.languages.${option.value}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        <CopyButton text={code} label={copyLabel} className="text-muted-foreground shrink-0" />
      </div>
      <div className="mt-2 min-h-0 flex-1 px-3 pb-3">
        {code === "" ? (
          <p className="text-muted-foreground px-1 py-2 text-[11px]">{t("snippet.empty")}</p>
        ) : (
          <CodeletView value={code} language={grammar} ariaLabel={copyLabel} />
        )}
      </div>
    </Tabs>
  );
}
