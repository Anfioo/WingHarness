import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Antigravity provider form (A0 placeholder; F4 fills the native fields).
export function AgyForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
