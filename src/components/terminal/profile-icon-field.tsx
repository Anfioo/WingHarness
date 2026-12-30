import { useEffect, useRef, useState } from "react";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { ChevronDown, FolderOpen, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import type { TerminalProfile } from "@/commands";
import { ProfileIcon } from "@/components/terminal/profile-icon";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useAppTranslation } from "@/hooks/use-app-translation";
import { TERMINAL_ICONS } from "@/lib/terminal/profiles";

const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico"];

export function ProfileIconField({
  id,
  profile,
  onUpdate,
}: {
  id: string;
  profile: TerminalProfile;
  onUpdate: (patch: Partial<TerminalProfile>, debounced?: boolean) => void;
}) {
  const { t } = useAppTranslation();
  const [failed, setFailed] = useState(false);
  const showError = failed && !!profile.icon.trim();
  const active = useRef(true);

  // The editor window can switch profiles while a native dialog is open.
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const chooseFile = async () => {
    try {
      const path = await pickFile({
        title: t("settings.terminal.profileIconBrowse"),
        filters: [{ name: t("settings.terminal.profileIcon"), extensions: IMAGE_EXTENSIONS }],
      });
      if (path && active.current) onUpdate({ icon: path }, false);
    } catch {
      if (active.current) toast.error(t("settings.terminal.profileIconDialogFailed"));
    }
  };

  return (
    <div className="flex items-start gap-2.5">
      <div className="bg-muted/40 flex size-11 shrink-0 items-center justify-center rounded-lg border p-1">
        <ProfileIcon profile={profile} large onUnavailable={setFailed} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Input
          id={id}
          dir="auto"
          spellCheck={false}
          value={profile.icon}
          placeholder={t("settings.terminal.profileIconAuto")}
          aria-invalid={showError || undefined}
          aria-describedby={showError ? `${id}-hint ${id}-error` : `${id}-hint`}
          onChange={(event) => onUpdate({ icon: event.target.value })}
        />
        {showError && (
          <p role="status" id={`${id}-error`} className="text-destructive text-xs">
            {t("settings.terminal.profileIconUnavailable")}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" onClick={() => void chooseFile()}>
            <FolderOpen data-icon="inline-start" aria-hidden />
            {t("settings.terminal.profileIconBrowse")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="sm">
                {t("settings.terminal.profileIconPresets")}
                <ChevronDown data-icon="inline-end" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuGroup>
                {Object.entries(TERMINAL_ICONS).map(([key, icon]) => (
                  <DropdownMenuItem key={key} onSelect={() => onUpdate({ icon }, false)}>
                    <ProfileIcon icon={icon} />
                    {t(`settings.terminal.profileIconNames.${key}`)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!profile.icon}
            onClick={() => onUpdate({ icon: "" }, false)}
          >
            <RotateCcw data-icon="inline-start" aria-hidden />
            {t("settings.terminal.profileIconAuto")}
          </Button>
        </div>
      </div>
    </div>
  );
}
