import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// OpenCode provider form (A0 placeholder; F3 fills the native fields).
export function OpenCodeForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
