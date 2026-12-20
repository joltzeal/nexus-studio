import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { IconButton, Input, NavItem, SegmentControl } from '@proxyshard/shardx-ui-kit'
import type { Folder } from '../raccoon-preview/sidebar'
import { useT } from '../shared/i18n'
import { CloseIcon, MoreIcon, SearchIcon } from '../shared/icons'
import { PROFILES_DRAG } from '../shared/lib/profileDrag'
import { PinnedGroup, SidebarGroup } from '../widgets/Sidebar/PinnedGroup'
import type { PluginView } from './plugins/types'

// Keep both lists within reach in the overview, even with a large plugin catalog.
const OVERVIEW_LIMIT = 5
type DirectoryScope = 'all' | 'folders' | 'plugins'

function overviewRows<T extends { id: string }>(rows: T[], active: string | null) {
  if (rows.length <= OVERVIEW_LIMIT) return rows
  const first = rows.slice(0, OVERVIEW_LIMIT)
  if (!active || first.some((row) => row.id === active)) return first
  const selected = rows.find((row) => row.id === active)
  return selected ? [...first.slice(0, -1), selected] : first
}

export function SidebarDirectory({
  native,
  rail,
  expandRail,
  folders,
  plugins,
  currentFolder,
  currentPlugin,
  folderAction,
  renderFolder,
  renderPlugin,
  children,
}: {
  native: boolean
  rail: boolean
  expandRail: () => void
  folders: Folder[]
  plugins: PluginView[]
  currentFolder: string | null
  currentPlugin: string | null
  folderAction: ReactNode
  renderFolder: (folder: Folder) => ReactNode
  renderPlugin: (plugin: PluginView) => ReactNode
  children: ReactNode
}) {
  const t = useT()
  const [scope, setScope] = useState<DirectoryScope>('all')
  const [query, setQuery] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const focusAfterExpand = useRef(false)
  const overview = rail || scope === 'all'
  const offsets = useRef({ all: 0, folders: 0, plugins: 0, rail: 0 })
  const listKey = rail ? 'rail' : scope
  const term = rail ? '' : query.trim().toLowerCase()
  const shownFolders = overview
    ? overviewRows(folders, currentFolder)
    : scope === 'folders'
      ? folders.filter((row) => row.name.toLowerCase().includes(term))
      : []
  const shownPlugins = overview
    ? overviewRows(plugins, currentPlugin)
    : scope === 'plugins'
      ? plugins.filter(
          (row) =>
            row.name.toLowerCase().includes(term) || row.id.toLowerCase().includes(term),
        )
      : []

  const select = (next: DirectoryScope) => {
    if (rail) expandRail()
    setScope(next)
    setQuery('')
  }

  useLayoutEffect(() => {
    const container = list.current
    if (!container) return
    if (focusAfterExpand.current && search.current) {
      focusAfterExpand.current = false
      search.current.focus()
    }
    container.scrollTop = term ? 0 : offsets.current[listKey]
  }, [listKey, term])

  useLayoutEffect(() => {
    if (term) return
    list.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [listKey, term, currentFolder, currentPlugin])

  const more = (group: 'folders' | 'plugins', hidden: number) =>
    hidden > 0 && (
      <NavItem
        size="small"
        data-show-more={group}
        icon={<MoreIcon className="size-3.5" />}
        label={
          rail
            ? group === 'folders'
              ? t('sidebar.groupFolders')
              : t('sidebar.groupPlugins')
            : t('sidebar.showMore', { n: hidden })
        }
        collapsed={rail}
        onClick={() => {
          focusAfterExpand.current = true
          select(group)
        }}
      />
    )

  const placeholder =
    scope === 'folders' ? t('sidebar.filterFolders') : t('sidebar.filterPlugins')
  const results = shownFolders.length + shownPlugins.length
  const emptyMessage =
    scope === 'folders' ? t('sidebar.noFolders') : t('sidebar.noPlugins')
  return (
    <>
      {!rail && (
        <div
          className="flex shrink-0 flex-col gap-2 px-2 pb-2"
          onDragEnter={(event) => {
            if (
              native &&
              scope !== 'folders' &&
              event.dataTransfer.types.includes(PROFILES_DRAG) &&
              (event.target as Element).closest('[data-value="folders"]')
            )
              select('folders')
          }}
        >
          <SegmentControl
            size="xsmall"
            aria-label={t('sidebar.directory')}
            value={scope}
            items={[
              { value: 'all', label: t('sidebar.directoryAll') },
              { value: 'folders', label: t('sidebar.groupFolders') },
              { value: 'plugins', label: t('sidebar.groupPlugins') },
            ]}
            onChange={(value) => {
              if (value === 'all' || value === 'folders' || value === 'plugins')
                select(value)
            }}
          />
          {!overview && (
            <div className="flex items-center gap-1">
              <Input
                ref={search}
                role="searchbox"
                inputSize="xsmall"
                wrapperClassName="min-w-0 flex-1"
                aria-label={placeholder}
                placeholder={placeholder}
                leftIcon={<SearchIcon />}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    setQuery('')
                  }
                  if (event.key === 'ArrowDown' || event.key === 'Enter') {
                    event.preventDefault()
                    const first = list.current?.querySelector<HTMLButtonElement>('button')
                    if (event.key === 'ArrowDown') first?.focus()
                    else first?.click()
                  }
                }}
                rightAddon={
                  query ? (
                    <IconButton
                      label={t('listStates.clearSearch')}
                      size="3xsmall"
                      icon={<CloseIcon />}
                      onClick={() => {
                        setQuery('')
                        search.current?.focus()
                      }}
                    />
                  ) : (
                    <span className="text-micro tabular-nums text-text-soft-400">
                      {results}
                    </span>
                  )
                }
              />
              {scope === 'folders' && folderAction}
            </div>
          )}
        </div>
      )}
      <div
        ref={list}
        data-sidebar-scroll
        onScroll={(event) => {
          if (!term) offsets.current[listKey] = event.currentTarget.scrollTop
        }}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-1"
      >
        {overview ? (
          <div className="flex flex-col gap-3">
            {native && <PinnedGroup compact={rail} />}
            <div data-tour="views-folders" className="flex flex-col gap-3">
              <SidebarGroup
                id="folders"
                label={t('sidebar.groupFolders')}
                compact={rail}
                persist={native}
                count={folders.length}
                action={folderAction}
              >
                {shownFolders.map(renderFolder)}
                {more('folders', folders.length - shownFolders.length)}
                {rail && folderAction}
              </SidebarGroup>
              {children}
            </div>
            {plugins.length > 0 && (
              <SidebarGroup
                id="plugins"
                label={t('sidebar.groupPlugins')}
                compact={rail}
                persist={native}
                count={plugins.length}
              >
                {shownPlugins.map(renderPlugin)}
                {more('plugins', plugins.length - shownPlugins.length)}
              </SidebarGroup>
            )}
          </div>
        ) : (
          <div data-group={scope} className="flex flex-col gap-0.5">
            {shownFolders.map(renderFolder)}
            {shownPlugins.map(renderPlugin)}
            {results === 0 && (
              <span
                role="status"
                className="px-2 py-3 text-center text-secondary text-text-soft-400"
              >
                {term ? t('common.noResults') : emptyMessage}
              </span>
            )}
          </div>
        )}
      </div>
    </>
  )
}
