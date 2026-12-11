import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface ConfigJsonEditorProps {
  /// settingsConfig, the single source of truth; fields and switches read and
  /// write it.
  value: Record<string, unknown>;
  onChange: (value: Record<string, unknown>) => void;
  label?: string;
  hint?: string;
  /// Extra content rendered above the textarea (e.g. quick switches).
  children?: ReactNode;
}

/// Raw JSON editor for a provider configuration.
///
/// The textarea keeps local state so typing is not re-formatted; the text is
/// replaced only when an external change (a field or switch) alters the config,
/// which keeps the cursor from jumping on every keystroke.
export function ConfigJsonEditor({
  value,
  onChange,
  label = "Configuration JSON",
  hint,
  children,
}: ConfigJsonEditorProps) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const lastRef = useRef(value);
  useEffect(() => {
    if (lastRef.current !== value) {
      lastRef.current = value;
      setText(JSON.stringify(value, null, 2));
    }
  }, [value]);

  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
      {children}
      <Textarea
        className={cn("min-h-56 font-mono text-xs")}
        value={text}
        onChange={(ev) => {
          const next = ev.target.value;
          setText(next);
          try {
            const parsed = JSON.parse(next);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              lastRef.current = parsed;
              onChange(parsed as Record<string, unknown>);
            }
          } catch {
            // The user is still typing; ignore invalid JSON.
          }
        }}
      />
    </div>
  );
}
