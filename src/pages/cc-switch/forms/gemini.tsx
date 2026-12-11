import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Gemini CLI provider form (A0 placeholder; F2 fills the native fields).
export function GeminiForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
