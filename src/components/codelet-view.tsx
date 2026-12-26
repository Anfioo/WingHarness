// Codelet's standalone CodeMirror editor for read-only viewers and dialogs.
// Lazily imported so the API client window does not pull the editor bundle up
// front, and shared with the server manager's SFTP text preview.

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Editor as CodeletEditor } from "codelet";
import { EDITOR_SURFACE_CLASS } from "@/lib/editor/typography";
import { useEditorAppearance } from "@/lib/editor/use-editor-appearance";
import { cn } from "@/lib/utils";

/** Codelet's rangi grammar id, or `undefined` for plain text. */
export type CodeletLanguage =
  | "bash"
  | "c"
  | "cpp"
  | "cs"
  | "go"
  | "java"
  | "javascript"
  | "json"
  | "php"
  | "plain"
  | "powershell"
  | "python"
  | "ruby"
  | "sh"
  | "shell"
  | "swift"
  | "xml";

export function CodeletView({
  value,
  language = "plain",
  ariaLabel,
  className,
}: {
  value: string;
  language?: CodeletLanguage;
  ariaLabel?: string;
  className?: string;
}): ReactNode {
  const { theme } = useEditorAppearance();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<CodeletEditor | null>(null);
  const [ready, setReady] = useState(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const latest = useRef({ language, ariaLabel, theme });
  latest.current = { language, ariaLabel, theme };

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
          lang: latest.current.language,
          theme: latest.current.theme,
          readOnly: true,
        });
        editorRef.current = editor;
        applyAriaLabel();
        setReady(true);
      })
      .catch((error: unknown) => {
        console.error("codelet view load:", error);
      });

    return () => {
      cancelled = true;
      editorRef.current?.destroy();
      editorRef.current = null;
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || editor.value === value) return;
    valueRef.current = value;
    editor.setValue(value);
  }, [value, ready]);

  useEffect(() => {
    editorRef.current?.setLang(language);
  }, [language, ready]);

  useEffect(() => {
    editorRef.current?.setTheme(theme);
  }, [theme, ready]);

  useEffect(() => {
    const content = hostRef.current?.querySelector(".cm-content");
    if (!content) return;
    if (ariaLabel) content.setAttribute("aria-label", ariaLabel);
    else content.removeAttribute("aria-label");
  }, [ariaLabel, ready]);

  return (
    <div
      ref={hostRef}
      className={cn(EDITOR_SURFACE_CLASS, "h-full min-h-0 w-full overflow-hidden", className)}
    />
  );
}
