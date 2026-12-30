import { ChevronDown, Settings } from "lucide-react";
import type { TerminalSettings } from "@/commands";
import { ProfileIcon } from "@/components/terminal/profile-icon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { visibleProfiles } from "@/lib/terminal/profiles";
import { openSettingsSection } from "@/lib/window";

type Props = {
  settings: TerminalSettings | null;
  onSelect: (profileId: string | null) => void;
};

/** Dropdown next to the new-tab button: default shell, visible profiles, settings. */
export function ProfileMenu({ settings, onSelect }: Props) {
  const { t } = useAppTranslation();
  const label = t("localTerminal.profileMenu");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground size-7 shrink-0"
          aria-label={label}
          title={label}
        >
          <ChevronDown />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => onSelect(null)}>
            <ProfileIcon />
            {t("localTerminal.defaultShell")}
          </DropdownMenuItem>
          {visibleProfiles(settings).map((profile) => (
            <DropdownMenuItem key={profile.id} onSelect={() => onSelect(profile.id)}>
              <ProfileIcon profile={profile} />
              <span>{profile.name.trim() || profile.tabTitle.trim() || profile.id}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => void openSettingsSection("terminal")}>
            <Settings />
            {t("localTerminal.manageProfiles")}
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
