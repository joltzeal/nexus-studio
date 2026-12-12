import { useEffect, useState } from "react";
import { EmptyState } from "@proxyshard/shardx-ui-kit";
import type { NativeWorkspace } from "../controller";
import { setAutomationConnection, automationScope } from "./context";
import { resetAutomation } from "../../entities/automation/lib/useAutomation";
import { FloatingPanel } from "../../shared/ui/FloatingPanel";
import { FleetMonitor } from "../../widgets/FleetMonitor";
import { ToastHost } from "../../widgets/ToastHost/ToastHost";
import { nativeApi } from "../api";
import type { BrowserConnection } from "@nexus/contracts/browser";
import { setNativePreferenceConnection } from "../runtime";
import { releaseNativeAutomationPreviews } from "../../entities/automation/lib/nativePreview";
import "./api";

export function connectAutomation(workspace: NativeWorkspace) {
  let connectionId: string | null | undefined;
  const sync = () => {
    const next = workspace.state.connectionId;
    if (connectionId === next) return;
    // Start cleanup using captured clients before changing the active context.
    releaseNativeAutomationPreviews(connectionId);
    connectionId = next;
    setAutomationConnection(next);
    resetAutomation();
  };
  sync();
  return workspace.subscribe(sync);
}

/** Panels have an immutable connection from the native window URL. They do
 * not initialize the full workbench or select a localStorage Workspace. */
export function NativeAutomationPanel({ connectionId }: { connectionId: string | null }) {
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void (async () => {
      if (!connectionId) throw new Error("辅助窗口缺少 connectionId，请从当前 Workspace 重新打开");
      const rows = (await nativeApi.call("browser_connection_list")) as BrowserConnection[];
      if (!rows.some((row) => row.id === connectionId && row.enabled))
        throw new Error("此辅助窗口所属的浏览器接入不可用");
      if (!active) return;
      setAutomationConnection(connectionId);
      setNativePreferenceConnection(connectionId);
      setState("ready");
    })().catch((cause) => {
      if (!active) return;
      setError(String(cause instanceof Error ? cause.message : cause));
      setState("error");
    });
    return () => {
      active = false;
    };
  }, [connectionId]);
  if (state === "loading") return null;
  if (state === "error")
    return (
      <FloatingPanel title="Raccoon">
        <EmptyState title={error} />
      </FloatingPanel>
    );
  return (
    <>
      <FleetMonitor key={`${connectionId}:${automationScope()}`} />
      <ToastHost />
    </>
  );
}
