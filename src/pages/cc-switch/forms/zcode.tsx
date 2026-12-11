import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// ZCode provider form (A0 placeholder; F5 fills the native fields).
export function ZCodeForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
