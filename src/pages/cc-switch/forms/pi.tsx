import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Pi provider form (A0 placeholder; F3 fills the native fields).
export function PiForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
