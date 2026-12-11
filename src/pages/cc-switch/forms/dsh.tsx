import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// DeepSeek Harness provider form (A0 placeholder; F4 fills the native fields).
export function DshForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
