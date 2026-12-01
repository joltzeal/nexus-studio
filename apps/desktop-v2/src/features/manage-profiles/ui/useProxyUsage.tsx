import { useEffect, useMemo, useState } from 'react'
import { Badge } from '@proxyshard/shardx-ui-kit'
import { BrowserWindowSchema } from '@nexus/contracts/browser'
import { useProfile } from '../../../entities/profile'
import { useProxy } from '../../../entities/proxy'
import { nativeApi } from '../../../raccoon/api'
import { profileProxyChoice } from '../../../raccoon/profile-proxy'
import { isNativeRaccoon } from '../../../raccoon/runtime'
import type { T } from '../../../shared/i18n'

export type ProxyUsageSummary = {
  otherNames: string[]
  usedByCurrent: boolean
}

type ProfileChoiceRef = {
  id: string
  name: string
  choice: string
}

export function useProxyUsageMap({
  currentProfileId = null,
  excludeProfileIds,
  enabled = true,
}: {
  currentProfileId?: string | null
  excludeProfileIds?: ReadonlySet<string>
  enabled?: boolean
} = {}): ReadonlyMap<string, ProxyUsageSummary> {
  const localProfiles = useProfile((s) => s.profiles)
  const proxyStoreProfiles = useProxy((s) => s.profiles)
  const [crossWorkspace, setCrossWorkspace] = useState<ProfileChoiceRef[] | null>(null)

  useEffect(() => {
    if (!enabled || !isNativeRaccoon()) return
    let active = true
    void Promise.resolve()
      .then(() => nativeApi.call('browser_window_list', { connectionId: null }))
      .then((raw) => {
        if (!active) return
        const parsed = BrowserWindowSchema.array().safeParse(raw)
        if (!parsed.success) return
        const items: ProfileChoiceRef[] = []
        for (const window of parsed.data) {
          const choice = profileProxyChoice(window)
          if (choice) {
            items.push({ id: window.id, name: window.name, choice })
          }
        }
        setCrossWorkspace(items)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [enabled])

  return useMemo(() => {
    const byProfileId = new Map<string, ProfileChoiceRef>()
    if (crossWorkspace) {
      for (const item of crossWorkspace) {
        byProfileId.set(item.id, item)
      }
    }
    const source = localProfiles.length > 0 ? localProfiles : proxyStoreProfiles
    for (const profile of source) {
      if (profile.proxy_id) {
        byProfileId.set(profile.id, {
          id: profile.id,
          name: profile.name,
          choice: profile.proxy_id,
        })
      } else {
        byProfileId.delete(profile.id)
      }
    }

    const result = new Map<string, ProxyUsageSummary>()
    for (const item of byProfileId.values()) {
      if (excludeProfileIds?.has(item.id)) continue
      let entry = result.get(item.choice)
      if (!entry) {
        entry = { otherNames: [], usedByCurrent: false }
        result.set(item.choice, entry)
      }
      if (currentProfileId && item.id === currentProfileId) {
        entry.usedByCurrent = true
      } else {
        entry.otherNames.push(item.name)
      }
    }
    return result
  }, [localProfiles, proxyStoreProfiles, crossWorkspace, currentProfileId, excludeProfileIds])
}

export function ProxyUsageBadge({
  usage,
  t,
}: {
  usage?: ProxyUsageSummary
  t: T
}) {
  if (!usage) return null
  if (usage.otherNames.length === 1) {
    const profileName = usage.otherNames[0]?.trim()
    return (
      <Badge
        size="small"
        color="warning"
        className="max-w-[132px] shrink-0 truncate group-data-highlighted:text-warning-text-on-highlight"
      >
        {profileName
          ? t('raccoon.proxyPool.usedByOneName', { name: profileName })
          : t('peek.proxyUsedByOne')}
      </Badge>
    )
  }
  if (usage.otherNames.length > 1) {
    return (
      <Badge
        size="small"
        color="warning"
        className="shrink-0 group-data-highlighted:text-warning-text-on-highlight"
      >
        {t('peek.proxyUsedBy', { n: usage.otherNames.length })}
      </Badge>
    )
  }
  if (usage.usedByCurrent) {
    return (
      <Badge
        size="small"
        color="gray"
        className="shrink-0 group-data-highlighted:text-text-strong-950"
      >
        {t('raccoon.proxyPool.currentHint')}
      </Badge>
    )
  }
  return null
}
