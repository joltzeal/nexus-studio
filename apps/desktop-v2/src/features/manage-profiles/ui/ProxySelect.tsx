import { useMemo } from "react";
import { type ComboboxOption } from "@proxyshard/shardx-ui-kit";
import { duplicateLabels, proxyAddressHint, proxyLabel, type ProxyEntry } from "../../../entities/proxy";
import { bindRefusal, useAccess, useInTeam } from "../../../entities/space";
import { useT } from "../../../shared/i18n";
import { ProxyFlag } from "../../../shared/ui/ProxyFlag";
import { isPoolProxyChoice } from "../../../raccoon/profile-proxy";
import { ProxyUsageBadge, useProxyUsageMap } from "./useProxyUsage";

/// Library choices show each proxy by its name with host:port kept whole, its flag (a
/// globe in the same slot when it has none, so the names line up), explicit
/// profile usage when bound, and its host, country and type as words the search finds.
export function useProxyOptions(
  proxies: ProxyEntry[],
  value?: string | null,
  opts?: { currentProfileId?: string | null; excludeProfileIds?: ReadonlySet<string>; showUsageBadge?: boolean },
): ComboboxOption[] {
  const t = useT();
  const team = useInTeam();
  const read = useAccess((s) => s.read);
  const showUsage = opts?.showUsageBadge ?? true;
  const usageMap = useProxyUsageMap({
    currentProfileId: opts?.currentProfileId,
    excludeProfileIds: opts?.excludeProfileIds,
    enabled: showUsage,
  });
  return useMemo(() => {
    const shared = duplicateLabels(proxies);
    return [
      ...(value && !isPoolProxyChoice(value) && !proxies.some((p) => p.id === value)
        ? [{ value, label: team ? t("profileRow.proxyHidden") : t("profileRow.proxyMissing"), disabled: true }]
        : []),
      ...proxies.map((p) => {
        const address = `${p.host}:${p.port}`;
        const label = proxyLabel(p);
        const hasCustomName = label !== address;
        const isShared = shared.has(label);
        const refused = team && p.id !== value ? bindRefusal(p.id) : null;
        const usage = showUsage ? usageMap.get(p.id) : undefined;
        const addressHint = isShared || hasCustomName ? proxyAddressHint(p, isShared) : undefined;
        if (!showUsage) {
          return {
            value: p.id,
            label,
            hint: refused ?? addressHint,
            keywords: [p.host, String(p.port), p.country ?? "", p.kind],
            icon: <ProxyFlag cc={p.country} height={14} />,
            ...(refused ? { disabled: true } : {}),
          };
        }
        return {
          value: p.id,
          label,
          keywords: [p.host, String(p.port), p.country ?? "", p.kind, ...(usage?.otherNames ?? [])],
          content: (
            <span className="flex min-w-0 items-center gap-2">
              <ProxyFlag cc={p.country} height={14} />
              {hasCustomName ? (
                <span className="min-w-0 shrink truncate">{label}</span>
              ) : (
                <span className="flex min-w-0 shrink items-center text-mono">
                  <span className="truncate">{p.host}</span>
                  <span className="shrink-0">:{p.port}</span>
                </span>
              )}
              {refused ? (
                <span className="ml-auto shrink-0 truncate text-secondary text-text-soft-400">
                  {refused}
                </span>
              ) : (
                <>
                  {addressHint && (
                    <span className="min-w-0 flex-1 truncate text-mono text-text-soft-400 group-data-highlighted:text-text-sub-600">
                      {addressHint}
                    </span>
                  )}
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    <ProxyUsageBadge usage={usage} t={t} />
                  </span>
                </>
              )}
            </span>
          ),
          ...(refused ? { disabled: true } : {}),
        };
      }),
    ];
    // `read`: the access the refusals are judged by.
  }, [proxies, value, t, team, read, showUsage, usageMap]);
}
