import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Oh My Pi provider form (A0 placeholder; F4 fills the native fields).
export function OmpForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
