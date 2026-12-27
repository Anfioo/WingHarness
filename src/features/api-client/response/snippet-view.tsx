import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CodeletView, type CodeletLanguage } from "@/components/codelet-view";
import { CopyButton } from "./copy-button";
import { buildResponseCode, buildResponseCurl, RESPONSE_CODE_LANGUAGES } from "./exchange-code";
import type { RequestDef, SendRequest } from "@/lib/api-core/types";

/** Which of the two snippet tabs is visible. */
export type SnippetKind = "curl" | "code";

const CURL_GRAMMAR: CodeletLanguage = "bash";

/**
 * The Curl / Code tabs: one editor surface with a language selector on Code,
 * built from the resolved request behind the response, and a copy button in the
 * tab bar.
 */
export function SnippetView({
  request,
  kind,
  language,
  onLanguageChange,
}: {
  request: RequestDef | SendRequest | null;
  kind: SnippetKind;
  language: string;
  onLanguageChange: (language: string) => void;
}): ReactNode {
  const { t } = useTranslation("translation", { keyPrefix: "apiClient.response" });

  const curl = useMemo(() => (request ? buildResponseCurl(request) : ""), [request]);
  const code = useMemo(
    () => (request ? buildResponseCode(request, language) : ""),
    [request, language]
  );
  const text = kind === "curl" ? curl : code;
  const grammar: CodeletLanguage =
    kind === "curl"
      ? CURL_GRAMMAR
      : (RESPONSE_CODE_LANGUAGES.find((item) => item.value === language)?.grammar ?? "plain");
  const copyLabel = kind === "curl" ? t("copy.curl") : t("copy.code");

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2">
        {kind === "code" ? (
          <select
            aria-label={t("tabs.code")}
            value={language}
            onChange={(event) => onLanguageChange(event.target.value)}
            className="border-input bg-background h-7 rounded-md border px-2 text-xs"
          >
            {RESPONSE_CODE_LANGUAGES.map((option) => (
              <option key={option.value} value={option.value}>
                {t(`snippet.languages.${option.value}`)}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-muted-foreground text-[11px]">{t("tabs.curl")}</span>
        )}
        <CopyButton text={text} label={copyLabel} className="text-muted-foreground shrink-0" />
      </div>
      <div className="mt-2 min-h-0 flex-1 px-3 pb-3">
        {text === "" ? (
          <p className="text-muted-foreground px-1 py-2 text-[11px]">{t("snippet.empty")}</p>
        ) : (
          <CodeletView value={text} language={grammar} ariaLabel={copyLabel} />
        )}
      </div>
    </div>
  );
}
