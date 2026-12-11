import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

interface ConfigTextEditorProps {
  /// The single source of truth (config.toml text).
  value: string;
  onChange: (value: string) => void;
  label?: string;
  hint?: string;
  placeholder?: string;
  /// Extra content rendered above the textarea.
  children?: ReactNode;
}

/// Raw text editor (TOML and friends). Local state keeps an external update
/// from interrupting the user mid-keystroke.
export function ConfigTextEditor({
  value,
  onChange,
  label = "Configuration",
  hint,
  placeholder,
  children,
}: ConfigTextEditorProps) {
  const [text, setText] = useState(value);
  const lastRef = useRef(value);
  useEffect(() => {
    if (lastRef.current !== value) {
      lastRef.current = value;
      setText(value);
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
        placeholder={placeholder}
        onChange={(ev) => {
          const next = ev.target.value;
          setText(next);
          lastRef.current = next;
          onChange(next);
        }}
      />
    </div>
  );
}
