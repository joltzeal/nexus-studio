import { BrowserProxyUsageSchema } from "@nexus/contracts/browser";
import { useProxy } from "../entities/proxy/lib/useProxy";
import { proxyDelete, proxySave } from "../entities/proxy/model/api";
import { t } from "../shared/i18n";
import { storeBus } from "../shared/lib/storeBus";
import { confirmModal } from "../shared/lib/confirm";
import { toast } from "../shared/model/toast";
import type { ProfileMeta } from "../entities/profile/model/types";
import { nativeApi } from "./api";
import { workspace } from "./store";

export type ProxyUsage = { id: string; name: string; connectionId: string; proxyId: string | null };
let usage: ProxyUsage[] = [];
let usageRead = 0;
let usageInflight: Promise<void> | null = null;

export function proxyUsage() { return usage; }

export function refreshProxyUsage(): Promise<void> {
  if (usageInflight) return usageInflight;
  const read = ++usageRead;
  usageInflight = (async () => {
    try {
      const value = await nativeApi.call("browser_proxy_usage");
      const parsed = BrowserProxyUsageSchema.array().parse(value);
      if (read !== usageRead) return;
      usage = parsed;
      useProxy.setState({
        profiles: usage.map((item): ProfileMeta => ({
          id: item.id,
          name: item.name,
          proxy_id: item.proxyId,
          notes: "",
          folder: "",
          last_launched_at: null,
          created_at: null,
          pinned: false,
          total_runtime_ms: 0,
          color: null,
          extensions: [],
          mobile: false,
        })),
      });
    } finally {
      usageInflight = null;
    }
  })();
  return usageInflight;
}

export function connectGlobalProxyLibrary(): () => void {
  const originalReload = useProxy.getState().reloadProxies;
  let reloadInflight: Promise<void> | null = null;
  const reload = () => {
    if (reloadInflight) return reloadInflight;
    reloadInflight = Promise.all([originalReload(), refreshProxyUsage()])
      .then(() => undefined)
      .finally(() => {
        reloadInflight = null;
      });
    return reloadInflight;
  };
  useProxy.setState({
    reload,
    saveProxy: async (entry) => {
      try {
        const saved = await proxySave(entry);
        const current = useProxy.getState();
        const previous = current.proxies.find((item) => item.id === saved.id);
        const changed =
          previous &&
          ["kind", "host", "port", "username", "password"].some(
            (key) => previous[key as keyof typeof previous] !== saved[key as keyof typeof saved],
          );
        const snapshots = { ...current.snapshots };
        if (changed) delete snapshots[saved.id];
        useProxy.setState({
          proxies: previous
            ? current.proxies.map((item) => (item.id === saved.id ? saved : item))
            : [...current.proxies, saved],
          snapshots,
        });
        storeBus.emit("proxies", "proxies");
        return true;
      } catch (error) {
        toast.fail({ title: t("raccoon.proxyAdapter.saveFailed"), detail: error });
        return false;
      }
    },
    removeProxy: async (id) => {
      await remove([id]);
    },
    bulkDelete: async (given) => {
      await remove(given ?? [...useProxy.getState().proxySel]);
    },
  });
  async function remove(ids: string[]) {
    if (ids.length === 0) return;
    if (
      !(await confirmModal({
        title: t("raccoon.proxyAdapter.deleteTitle"),
        message: t("raccoon.proxyAdapter.deleteMessage"),
        confirmLabel: t("raccoon.proxyAdapter.deleteTitle"),
        danger: true,
      }))
    )
      return;
    for (const id of ids) {
      try {
        await proxyDelete(id);
      } catch (error) {
        toast.fail({ title: t("raccoon.proxyAdapter.deleteFailed"), detail: error });
      }
    }
    await useProxy.getState().reload();
    storeBus.emit("proxies", "proxies");
  }
  const unsubscribeBus = storeBus.on("proxies", (from) => {
    if (from === "proxies") return;
    void reload().catch((error) => toast.fail({ title: t("raccoon.proxyAdapter.usageFailed"), detail: error }));
  });
  let lastProfiles = workspace.state.profiles;
  const unsubscribeWorkspace = workspace.subscribe(() => {
    if (workspace.state.loading) return;
    if (workspace.state.profiles === lastProfiles) return;
    lastProfiles = workspace.state.profiles;
    void refreshProxyUsage().catch(() => {});
  });
  void useProxy.getState().init().catch((error) => toast.fail({ title: t("raccoon.proxyAdapter.loadLibraryFailed"), detail: error }));
  void refreshProxyUsage().catch((error) => toast.fail({ title: t("raccoon.proxyAdapter.usageFailed"), detail: error }));
  return () => {
    unsubscribeBus();
    unsubscribeWorkspace();
    useProxy.setState({ reload: originalReload });
  };
}
