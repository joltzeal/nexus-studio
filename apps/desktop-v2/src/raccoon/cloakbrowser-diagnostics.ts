import { t } from "../shared/i18n";
import { confirmModal } from "../shared/lib/confirm";
import { toast } from "../shared/model/toast";
import { cloakLicenseApi } from "./cloakbrowser-api";

let current: Promise<void> | undefined;

export function showCloakSessionDiagnostics(): Promise<void> {
  if (current) return current;
  toast.info(t("raccoon.cloakDiag.checking"));
  current = show().finally(() => { current = undefined; });
  return current;
}

async function show() {
  const api = cloakLicenseApi();
  const [remote, local] = await Promise.allSettled([api.seats(), api.localSessions()]);
  const seats = remote.status === "fulfilled" ? remote.value : null;
  const occupancy = seats?.active == null
    ? t("raccoon.cloakDiag.seatsUnknown")
    : seats.limit === null
      ? t("raccoon.cloakDiag.seatsOccupiedCount", { active: seats.active })
      : t("raccoon.cloakDiag.seatsOccupiedOfLimit", { active: seats.active, limit: seats.limit });
  const sessions = local.status === "fulfilled" ? local.value : null;
  const localSummary = !sessions ? t("raccoon.cloakDiag.cannotReadSessions") : sessions.length === 0
    ? t("raccoon.cloakDiag.noLocalSessions")
    : t("raccoon.cloakDiag.hasLocalSessions");
  const status = {
    running: t("raccoon.profileDetails.stateRunning"),
    starting: t("raccoon.profileDetails.stateStarting"),
    stopping: t("raccoon.profileDetails.stateStopping"),
    unknown: t("raccoon.profileDetails.stateUnknown"),
  };
  await confirmModal({
    title: t("raccoon.cloakDiag.title"),
    message: `${occupancy} ${localSummary}`,
    items: sessions?.map((session) => ({ label: session.name, note: session.residual ? t("raccoon.cloakDiag.residualSession") : status[session.state] })),
    buttons: [{ label: t("dataRootCard.phaseDone"), value: true, primary: true }],
  });
}
