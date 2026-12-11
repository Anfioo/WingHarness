import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Grok Build provider form (A0 placeholder; F2 fills the native fields).
export function GrokForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
