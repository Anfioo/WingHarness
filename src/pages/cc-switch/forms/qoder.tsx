import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Qoder CLI provider form (A0 placeholder; F5 fills the native fields).
export function QoderForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
