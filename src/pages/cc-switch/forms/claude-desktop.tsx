import { PlaceholderForm } from "./kit";
import type { AppFormProps } from "./types";

/// Claude Desktop provider form (A0 placeholder; F5 fills the direct profile fields).
export function ClaudeDesktopForm(props: AppFormProps) {
  return <PlaceholderForm {...props} />;
}
