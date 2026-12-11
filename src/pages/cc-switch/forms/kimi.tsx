import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Kimi Code provider form (A0 placeholder; F4 fills the native fields).
export function KimiForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
