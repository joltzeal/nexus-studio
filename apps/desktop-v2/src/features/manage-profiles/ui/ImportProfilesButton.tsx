import { Button, Tooltip } from "@proxyshard/shardx-ui-kit";
import { useT } from "../../../shared/i18n";
import { DownloadIcon } from "../../../shared/icons";
import { useProfile } from "../../../entities/profile";
import { useRightsChange } from "../../../entities/space";
import { applies } from "../../../shared/commands";
import { command, labelOf, reasonOf, runCommand } from "../../commands";
import { isNativeRaccoon } from "../../../raccoon/runtime";
import { useWorkspace } from "../../../raccoon/store";

export function ImportProfilesButton() {
  const t = useT();
  const importFromClipboard = useProfile((s) => s.importFromClipboard);
  // The registry's Import: a team without Create anywhere says why, as the … menu does.
  useRightsChange();
  useProfile((s) => s.folderRegistry);
  const state = useWorkspace();
  if (isNativeRaccoon()) {
    const conn = state.connections.find((row) => row.id === state.connectionId);
    const attachCmd = command("profile.attachExisting");
    if (applies(attachCmd, { ids: [] })) {
      const label = labelOf("profile.attachExisting");
      const why = reasonOf(attachCmd, { ids: [] });
      return (
        <Tooltip content={why ?? label}>
          <Button
            variant="neutral"
            mode="stroke"
            size="xsmall"
            leftIcon={<DownloadIcon className="size-3.5" />}
            disabled={!!why}
            aria-description={why ?? undefined}
            onClick={() => {
              if (!why) void runCommand(attachCmd, { ids: [] }, { from: "pageMenu" });
            }}
          >
            {label}
          </Button>
        </Tooltip>
      );
    }
    if (conn?.providerId !== "shardbrowser") return null;
  }
  const why = reasonOf(command("profile.import"), { ids: [] });
  return (
    <Tooltip content={why ?? t("importProfilesButton.tooltip")}>
      <Button
        variant="neutral"
        mode="stroke"
        size="xsmall"
        leftIcon={<DownloadIcon className="size-3.5" />}
        disabled={!!why}
        aria-description={why ?? undefined}
        onClick={() => { if (!why) void importFromClipboard(); }}
      >
        {t("importProfilesButton.label")}
      </Button>
    </Tooltip>
  );
}
