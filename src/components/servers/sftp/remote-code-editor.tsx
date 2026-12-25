// Codelet's standalone CodeMirror editor for the remote text dialog: the same
// editor view the Notes and Project pages mount, without the workbench shell.
// Imported lazily so the server window does not pull the editor bundle up front.

import { useEffect, useRef, useState } from "react";
import type { Editor as CodeletEditor, Theme } from "codelet";
import { languageOf } from "@/lib/git-core/highlight";
import { EDITOR_SURFACE_CLASS } from "@/lib/editor/typography";
import { cn } from "@/lib/utils";

/** rangi grammar aliases for the languages hljs names differently. */
const RANGI_LANGUAGE: Record<string, string> = {
  typescript: "ts",
  javascript: "js",
  rust: "rs",
  python: "py",
  ruby: "rb",
  kotlin: "kt",
  markdown: "md",
};

/** The rangi grammar name for a path; an unknown name renders as plain text. */
function rangiLanguageFor(path: string): string | undefined {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  if (extension === "toml") return "toml";
  if (extension === "html" || extension === "htm") return "html";
  if (extension === "svg") return "svg";
  if (extension === "vue") return "vue";
  if (extension === "svelte") return "svelte";
  const language = languageOf(path);
  if (language === null) return undefined;
  return RANGI_LANGUAGE[language] ?? language;
}

export function RemoteCodeEditor({
  value,
  path,
  readOnly,
  theme,
  ariaLabel,
  onChange,
  onSave,
}: {
  value: string;
  path: string;
  readOnly: boolean;
  theme: Theme;
  ariaLabel?: string;
  onChange?: (value: string) => void;
  onSave?: () => void;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<CodeletEditor | null>(null);
  const [ready, setReady] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const latest = useRef({ path, theme, readOnly, ariaLabel, onChange, onSave });
  latest.current = { path, theme, readOnly, ariaLabel, onChange, onSave };

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;

    const applyAriaLabel = () => {
      const content = hostRef.current?.querySelector(".cm-content");
      const label = latest.current.ariaLabel;
      if (!content) return;
      if (label) content.setAttribute("aria-label", label);
      else content.removeAttribute("aria-label");
    };

    void import("codelet")
      .then(({ Editor }) => {
        if (cancelled || !hostRef.current) return;
        const editor = new Editor({
          parent: hostRef.current,
          doc: valueRef.current,
          lang: rangiLanguageFor(latest.current.path),
          theme: latest.current.theme,
          readOnly: latest.current.readOnly,
          onChange: (next) => {
            if (next === valueRef.current) return;
            latest.current.onChange?.(next);
          },
        });
        editorRef.current = editor;
        applyAriaLabel();
        setReady(true);
      })
      .catch((error: unknown) => {
        console.error("remote editor load:", error);
      });

    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        latest.current.onSave?.();
      }
    };
    host.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelled = true;
      host.removeEventListener("keydown", handleKeyDown);
      editorRef.current?.destroy();
      editorRef.current = null;
    };
  }, []);

  // Push host-owned changes (tab switch, reload, save) into the view. The ref
  // is updated first so the synchronous change callback ignores the echo.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (editor.value === value) return;
    valueRef.current = value;
    editor.setValue(value);
  }, [value, ready]);

  useEffect(() => {
    editorRef.current?.setLang(rangiLanguageFor(path));
  }, [path, ready]);

  useEffect(() => {
    editorRef.current?.setTheme(theme);
  }, [theme, ready]);

  useEffect(() => {
    editorRef.current?.setReadOnly(readOnly);
  }, [readOnly, ready]);

  useEffect(() => {
    const content = hostRef.current?.querySelector(".cm-content");
    if (!content) return;
    if (ariaLabel) content.setAttribute("aria-label", ariaLabel);
    else content.removeAttribute("aria-label");
  }, [ariaLabel, ready]);

  return (
    <div
      ref={hostRef}
      className={cn(EDITOR_SURFACE_CLASS, "h-full min-h-0 w-full overflow-hidden")}
    />
  );
}
