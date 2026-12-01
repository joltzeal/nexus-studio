import { Button, cn, IconButton, Tooltip } from '@proxyshard/shardx-ui-kit'
import { useRef } from 'react'
import { usePluginCatalog } from '../../raccoon/plugins/catalog'
import { pluginUi, usePluginUi } from '../../raccoon/plugins/ui-store'
import { pluginUiIdentity } from '../../raccoon/plugins/ui-session'
import { useWorkspace, workspace } from '../../raccoon/store'
import { isNativeRaccoon } from '../../raccoon/runtime'
import { useProfile, useProfileUi } from '../../entities/profile'
import { confirmLeave } from '../../shared/model/unsaved'
import { AccountPoolPluginIcon, VirtualCardPluginIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import type { PluginView } from '../../raccoon/plugins/types'
import { usePluginProfileStatus } from '../../raccoon/plugins/ui-profile-store'

const TONE = {
  neutral: 'text-text-sub-600',
  success: 'text-success-text',
  warning: 'text-warning-text',
  danger: 'text-error-text',
  info: 'text-information-text',
}

export function ProfilePluginButtons({
  profileId,
  tabbable = true,
  variant = 'icon',
  className,
}: {
  profileId: string
  tabbable?: boolean
  variant?: 'icon' | 'labeled'
  className?: string
}) {
  const t = useT()
  const plugins = usePluginCatalog((state) => state.plugins)
  const { connectionId } = useWorkspace()
  if (!isNativeRaccoon()) return null
  const entries = plugins.flatMap((plugin) => {
    const entry = plugin.ui?.profileTable
    return plugin.enabled && plugin.state !== 'available' && entry
      ? [{ plugin, entry }]
      : []
  })
  if (!entries.length) return null
  return (
    <div
      role="group"
      aria-label={t('profileTable.colPlugins')}
      className={cn(
        variant === 'labeled'
          ? 'flex flex-wrap items-center gap-1.5'
          : 'flex shrink-0 items-center justify-center gap-1',
        className,
      )}
      data-plugin-icons
    >
      {entries.map(({ plugin, entry }) => (
        <ProfilePluginButton
          key={plugin.id}
          plugin={plugin}
          entry={entry}
          profileId={profileId}
          connectionId={connectionId}
          tabbable={tabbable}
          variant={variant}
        />
      ))}
    </div>
  )
}

function renderPluginGlyph(
  pluginId: string,
  icon: NonNullable<NonNullable<PluginView['ui']>['profileTable']>['icon'],
  toneClass?: string,
) {
  const cls = cn('size-3.5 shrink-0', toneClass)
  if (pluginId === 'studio.account-pool') {
    return <AccountPoolPluginIcon className={cls} />
  }
  if (pluginId === 'studio.virtual-cards') {
    return <VirtualCardPluginIcon className={cls} />
  }
  return (
    <svg viewBox={icon.viewBox} className={cls} fill="currentColor" aria-hidden="true">
      {icon.paths.map((path, index) => (
        <path key={index} d={path} />
      ))}
    </svg>
  )
}

function ProfilePluginButton({
  plugin,
  entry,
  profileId,
  connectionId,
  tabbable,
  variant,
}: {
  plugin: PluginView
  entry: NonNullable<NonNullable<PluginView['ui']>['profileTable']>
  profileId: string
  connectionId: string | null
  tabbable: boolean
  variant: 'icon' | 'labeled'
}) {
  const t = useT()
  const panel = usePluginUi()
  const ref = useRef<HTMLButtonElement>(null)
  const ready =
    plugin.state === 'running' &&
    plugin.granted.includes(entry.capability) &&
    ['ui.view.open', 'ui.view.dispatch', 'ui.view.close'].every((method) =>
      plugin.methods.includes(method),
    )
  const status = usePluginProfileStatus(
    {
      pluginId: plugin.id,
      viewId: entry.viewId,
      connectionId: connectionId ?? '',
      identity: pluginUiIdentity(plugin),
    },
    profileId,
    ready && !!connectionId && plugin.methods.includes('ui.profile.status'),
    ref,
  )
  const label = ready
    ? status
      ? `${entry.title} / ${status.label}`
      : entry.title
    : t('raccoon.pluginPanel.buttonUnavailable', { title: entry.title })
  const pressed =
    panel.target?.pluginId === plugin.id && panel.target.profileId === profileId
  const glyph = renderPluginGlyph(
    plugin.id,
    entry.icon,
    status ? TONE[status.tone] : undefined,
  )
  const handleOpen = (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    const scope = connectionId
    void confirmLeave().then((ok) => {
      if (!ok || !scope || workspace.state.connectionId !== scope) return
      const latest = usePluginCatalog
        .getState()
        .plugins.find((item) => item.id === plugin.id)
      if (
        !latest?.enabled ||
        latest.state !== 'running' ||
        pluginUiIdentity(latest) !== pluginUiIdentity(plugin) ||
        !useProfile.getState().profiles.some((profile) => profile.id === profileId)
      )
        return
      useProfileUi.getState().openPeek(profileId)
      void pluginUi.open({
        pluginId: plugin.id,
        viewId: entry.viewId,
        profileId,
        connectionId: scope,
        identity: pluginUiIdentity(plugin),
      })
    })
  }
  if (variant === 'labeled') {
    return (
      <Tooltip content={label} warm={false}>
        <Button
          ref={ref}
          size="3xsmall"
          variant="neutral"
          mode="stroke"
          aria-label={label}
          aria-pressed={pressed}
          tabIndex={tabbable ? 0 : -1}
          disabled={!ready || !connectionId}
          data-plugin-id={plugin.id}
          leftIcon={glyph}
          onClick={handleOpen}
        >
          {entry.title}
        </Button>
      </Tooltip>
    )
  }
  return (
    <IconButton
      ref={ref}
      size="3xsmall"
      label={label}
      aria-pressed={pressed}
      tabIndex={tabbable ? 0 : -1}
      disabled={!ready || !connectionId}
      data-plugin-id={plugin.id}
      tooltipWarm={false}
      icon={glyph}
      onClick={handleOpen}
    />
  )
}
