import { useEffect, useRef, useState } from "react";
import { Button, cn, Menu, Tooltip, type ButtonSize, type MenuItem } from "@proxyshard/shardx-ui-kit";
import { AddIcon, ArchiveIcon } from "../../../shared/icons";
import { keyWorksOn } from "../../../shared/commands";
import { useT } from "../../../shared/i18n";
import { useNav } from "../../../shared/model/navigation";
import { capOf, command, labelOf, reasonOf } from "../../commands";
import { useRightsChange } from "../../../entities/space";
import { useProfile } from "../../../entities/profile";
import { useWorkspace } from "../../../raccoon/store";
import { openProfileForm } from "../../profile-form/model/useProfileForm";

const DIVIDER_HEIGHT: Record<ButtonSize, string> = {
  medium: "h-[40px]",
  small: "h-[34px]",
  xsmall: "h-[30px]",
  "2xsmall": "h-[24px]",
  "3xsmall": "h-[24px]",
};

/// Opens the profile form on a new profile (a library fingerprint for this
/// machine's OS, the current Folder, no proxy unless `proxyId` names one):
/// nothing exists until Create profile. Its words and its key (C) are the registry's
/// New profile, as the palette and the sheet print them (UI-29); the key
/// shows only on a page where C works (Profiles). `size` and `mode` are for
/// the setup checklist, where only the current step's button is the filled
/// one (CRAFT-20); every other place passes neither.
/// When `split` is enabled (the Profiles page header), pairs the primary button
/// with a dropdown menu trigger for batch creation and future batch actions.
export function NewProfileButton({ proxyId = null, size = "xsmall", mode = "filled", split = false }: {
  proxyId?: string | null;
  size?: ButtonSize;
  mode?: "filled" | "stroke";
  split?: boolean;
} = {}) {
  const t = useT();
  const section = useNav((s) => s.section);
  const label = labelOf("profile.new");
  const cmd = command("profile.new");
  const batchCmd = command("profile.batchNew");
  const batchLabel = labelOf("profile.batchNew");
  const moreLabel = t("newProfileGroup.moreActions");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLButtonElement>(null);
  // A team without Create anywhere for this person: the button says why and does nothing.
  useRightsChange();
  useProfile((s) => s.folderRegistry);
  useWorkspace();
  const why = reasonOf(cmd, { ids: [] });
  const batchWhy = reasonOf(batchCmd, { ids: [] });

  useEffect(() => {
    if (why && menuOpen) setMenuOpen(false);
  }, [why, menuOpen]);

  const primaryButton = (
    <Tooltip content={why ?? label} shortcut={!why && keyWorksOn(cmd, section) ? capOf(cmd) : undefined}>
      <Button
        variant={mode === "filled" ? "primary" : "neutral"}
        mode={mode}
        size={size}
        data-mode={mode}
        data-tour={split ? undefined : "new-profile"}
        className={split ? "rounded-r-none" : undefined}
        leftIcon={<AddIcon className="size-3.5" />}
        disabled={!!why}
        aria-description={why ?? undefined}
        onClick={() => { if (!why) openProfileForm({ mode: "create", proxyId }); }}
      >
        {label}
      </Button>
    </Tooltip>
  );

  if (!split) return primaryButton;

  const menuItems: MenuItem[] = [
    {
      label: batchLabel,
      icon: <AddIcon className="size-3.5" />,
      disabled: !!batchWhy,
      hint: batchWhy ?? undefined,
      onSelect: () => {
        if (!batchWhy) openProfileForm({ mode: "create", batch: true, proxyId });
      },
    },
    // TODO(batch-import): Add batch import profiles action here once batch import is implemented.
  ];

  return (
    <div role="group" aria-label={label} data-tour="new-profile" className="inline-flex items-center">
      {primaryButton}
      <span
        aria-hidden="true"
        className={cn(
          DIVIDER_HEIGHT[size],
          "w-px shrink-0",
          mode === "filled" && !why ? "bg-primary-darker" : "bg-stroke-soft-200",
        )}
      />
      <Tooltip content={why ?? moreLabel}>
        <Button
          ref={menuAnchor}
          variant={mode === "filled" ? "primary" : "neutral"}
          mode={mode}
          size={size}
          onlyIcon
          data-mode={mode}
          data-new-profile-menu-trigger=""
          className={cn(
            "rounded-l-none",
            mode === "filled" && !why && "aria-expanded:bg-primary-darker",
          )}
          leftIcon={<ArchiveIcon className="size-3.5" />}
          disabled={!!why}
          aria-label={moreLabel}
          aria-description={why ?? undefined}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onKeyDown={(e) => {
            if (!why && e.key === "ArrowDown") {
              e.preventDefault();
              setMenuOpen(true);
            }
          }}
          onClick={() => { if (!why) setMenuOpen((v) => !v); }}
        />
      </Tooltip>
      <Menu
        open={menuOpen}
        onOpenChange={setMenuOpen}
        anchor={menuAnchor}
        align="end"
        aria-label={moreLabel}
        items={menuItems}
      />
    </div>
  );
}
