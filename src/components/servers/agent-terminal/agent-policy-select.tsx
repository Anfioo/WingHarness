import type { AgentPolicy } from "@/commands/services/servers/types";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAppTranslation } from "@/hooks/use-app-translation";

export function AgentPolicySelect({
  policy,
  disabled,
  onChange,
}: {
  policy: AgentPolicy;
  disabled: boolean;
  onChange: (policy: AgentPolicy) => void;
}) {
  const { t } = useAppTranslation();
  const options = [
    [
      "approval",
      t("servers.agent.overlay.policyApproval"),
      t("servers.agent.overlay.policyApprovalHint"),
    ],
    [
      "readonly",
      t("servers.agent.overlay.policyReadonly"),
      t("servers.agent.overlay.policyReadonlyHint"),
    ],
    ["full", t("servers.agent.overlay.policyFull"), t("servers.agent.overlay.policyFullHint")],
  ] as const;
  return (
    <Select
      value={policy}
      disabled={disabled}
      onValueChange={(value) => {
        if (value === "approval" || value === "readonly" || value === "full") onChange(value);
      }}
    >
      <SelectTrigger size="sm" aria-label={t("servers.agent.overlay.policyLabel")}>
        <SelectValue>{options.find(([value]) => value === policy)?.[1]}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper">
        <SelectGroup>
          {options.map(([value, label, hint]) => (
            <SelectItem key={value} value={value} textValue={label}>
              <span className="flex flex-col gap-1">
                {label}
                <span className="text-muted-foreground text-xs">{hint}</span>
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
