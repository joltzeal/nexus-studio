import { useCallback, useEffect, useState } from 'react'
import { Button } from '@proxyshard/shardx-ui-kit'
import { useLang, useT } from '../../shared/i18n'
import { SettingsGroup } from '../../pages/settings/SettingRow'
import { teamSyncApi } from './api'
import type { SyncActivityEntry } from './types'

const SHOWN = 100

const DIRECTION: Record<SyncActivityEntry['direction'], string> = {
  push: 'raccoon.teamSync.activityPush',
  pull: 'raccoon.teamSync.activityPull',
  delete: 'raccoon.teamSync.activityDelete',
  publish: 'raccoon.teamSync.activityPublish',
  unpublish: 'raccoon.teamSync.activityUnpublish',
  remove_remote: 'raccoon.teamSync.activityRemoveRemote',
}

const REASON: Record<SyncActivityEntry['reason'], string> = {
  manual: 'raccoon.teamSync.activityReasonManual',
  auto_all: 'raccoon.teamSync.activityReasonAutoAll',
  adopted: 'raccoon.teamSync.activityReasonAdopted',
  dependency: 'raccoon.teamSync.activityReasonDependency',
  remote: 'raccoon.teamSync.activityReasonRemote',
  team: 'raccoon.teamSync.activityReasonTeam',
  plugin: 'raccoon.teamSync.activityReasonPlugin',
}

const COLLECTION: Record<string, string> = {
  profiles: 'raccoon.teamSync.activityProfiles',
  folders: 'raccoon.teamSync.activityFolders',
  tags: 'raccoon.teamSync.activityTags',
  proxies: 'raccoon.teamSync.activityProxies',
  workspaces: 'raccoon.teamSync.activityWorkspaces',
}

/// What this space uploaded, pulled, published or removed lately, and why: kept on
/// this computer only (newest first), so a surprise upload can be traced.
export function NativeSyncActivity() {
  const t = useT()
  const lang = useLang((s) => s.lang)
  const [entries, setEntries] = useState<SyncActivityEntry[] | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setEntries(await teamSyncApi.syncActivity(SHOWN))
    } catch {
      setEntries([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const when = (at: number) =>
    new Date(at * 1000).toLocaleString(lang, {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })

  return (
    <SettingsGroup
      title={t('raccoon.teamSync.activityTitle')}
      help={t('raccoon.teamSync.activityHelp')}
    >
      <div className="flex flex-col gap-2 py-3">
        <div className="flex items-center justify-end">
          <Button
            size="xsmall"
            variant="neutral"
            mode="stroke"
            isLoading={loading}
            onClick={() => void load()}
          >
            {t('raccoon.teamSync.activityRefresh')}
          </Button>
        </div>
        {entries && entries.length === 0 ? (
          <span className="text-help text-text-sub-600">
            {t('raccoon.teamSync.activityEmpty')}
          </span>
        ) : (
          <ul className="m-0 flex max-h-[320px] list-none flex-col overflow-y-auto p-0">
            {(entries ?? []).map((entry, index) => (
              <li
                key={`${entry.at}-${entry.recordId}-${index}`}
                className="flex items-baseline gap-3 border-b border-stroke-soft-200 py-1.5 last:border-b-0"
              >
                <span className="shrink-0 text-help text-text-sub-600 tabular-nums">
                  {when(entry.at)}
                </span>
                <span className="shrink-0 text-ui text-text-strong-950">
                  {DIRECTION[entry.direction] ? t(DIRECTION[entry.direction]) : entry.direction}
                </span>
                <span className="min-w-0 flex-1 truncate text-ui text-text-strong-950">
                  {entry.name || entry.recordId}
                </span>
                <span className="shrink-0 text-help text-text-sub-600">
                  {COLLECTION[entry.collection] ? t(COLLECTION[entry.collection]) : entry.collection}
                </span>
                {entry.target && (
                  <span className="shrink-0 truncate text-help text-text-sub-600">
                    {entry.target}
                  </span>
                )}
                <span className="shrink-0 text-help text-text-sub-600">
                  {REASON[entry.reason] ? t(REASON[entry.reason]) : entry.reason}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </SettingsGroup>
  )
}
