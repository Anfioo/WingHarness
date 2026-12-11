import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Hermes provider form (A0 placeholder; F3 fills the native fields).
export function HermesForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
