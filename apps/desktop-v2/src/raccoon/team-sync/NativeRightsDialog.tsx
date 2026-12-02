import { useState } from 'react'
import {
  Badge,
  Button,
  Checkbox,
  DialogModal,
  Input,
  SegmentControl,
} from '@proxyshard/shardx-ui-kit'
import { useT } from '../../shared/i18n'
import { toast } from '../../shared/model/toast'
import { SelectField } from '../../shared/ui/SelectField'
import { usePluginCatalog } from '../plugins/catalog'
import { teamSyncApi } from './api'
import { rolePresetLabel } from './labels'
import {
  CORE_COLLECTIONS,
  ROLE_PRESET_ACTIONS,
  expandGroupedRules,
  grantScopeKey,
  groupGrantsByScope,
  type GroupedScopeRules,
  type RolePreset,
} from './rbac'
import {
  ALL_SYNC_ACTIONS,
  type SyncAction,
  type SyncScope,
  type TeamMemberWire,
  type WorkspaceFolderRef,
  type WorkspaceSimpleRef,
} from './types'

export function NativeRightsDialog({
  open,
  member,
  workspaces,
  folders,
  onClose,
  onSaved,
}: {
  open: boolean
  member: TeamMemberWire
  workspaces: WorkspaceSimpleRef[]
  folders: WorkspaceFolderRef[]
  onClose: () => void
  onSaved: () => void
}) {
  const t = useT()
  const plugins = usePluginCatalog((s) => s.plugins)
  const [groups, setGroups] = useState<GroupedScopeRules[]>(() =>
    groupGrantsByScope(member.grants),
  )
  const [scopeKind, setScopeKind] = useState<SyncScope['kind']>('team')
  const [namespaceVal, setNamespaceVal] = useState('core')
  const [collectionVal, setCollectionVal] = useState<string>('profiles')
  const [workspaceVal, setWorkspaceVal] = useState(workspaces[0]?.id ?? '')
  const [folderVal, setFolderVal] = useState(
    folders[0] ? `${folders[0].workspaceId}::${folders[0].folderId}` : '',
  )
  const [recordIdVal, setRecordIdVal] = useState('')
  const [effect, setEffect] = useState<'allow' | 'deny'>('allow')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const namespaceOptions = [
    { value: 'core', label: t('raccoon.teamSync.nsBuiltIn') },
    ...plugins.map((p) => ({
      value: `plugin:${p.id}`,
      label: `${p.name} (${p.id})`,
    })),
  ]

  const actionLabel = (action: SyncAction): string => {
    switch (action) {
      case 'see':
        return t('raccoon.teamSync.actSee')
      case 'read':
        return t('raccoon.teamSync.actRead')
      case 'start':
        return t('raccoon.teamSync.actStart')
      case 'edit':
        return t('raccoon.teamSync.actEdit')
      case 'create':
        return t('raccoon.teamSync.actCreate')
      case 'delete':
        return t('raccoon.teamSync.actDelete')
      case 'session':
        return t('raccoon.teamSync.actSession')
      case 'take_out':
        return t('raccoon.teamSync.actTakeOut')
    }
  }

  const scopeLabel = (scope: SyncScope): string => {
    switch (scope.kind) {
      case 'team':
        return t('raccoon.teamSync.scopeWholeTeam')
      case 'namespace':
        return `${t('raccoon.teamSync.scopeNamespace')}: ${scope.namespace}`
      case 'collection':
        return `${t('raccoon.teamSync.scopeCollection')}: ${scope.namespace}/${scope.collection}`
      case 'workspace': {
        const ws = workspaces.find((w) => w.id === scope.workspace_id)
        return `${t('raccoon.teamSync.scopeWorkspace')}: ${ws?.name ?? scope.workspace_id}`
      }
      case 'folder': {
        const f = folders.find(
          (item) =>
            item.workspaceId === scope.workspace_id &&
            item.folderId === scope.folder_id,
        )
        return `${t('raccoon.teamSync.scopeFolder')}: ${f ? `${f.workspaceName} / ${f.folderName}` : scope.folder_id}`
      }
      case 'record':
        return `${t('raccoon.teamSync.scopeRecord')}: ${scope.namespace}/${scope.collection}/${scope.id}`
    }
  }

  const applyTeamPreset = (preset: RolePreset) => {
    const actions = [...ROLE_PRESET_ACTIONS[preset]]
    setGroups((prev) => {
      const rest = prev.filter((g) => g.key !== 'team:allow')
      return [
        {
          key: 'team:allow',
          scope: { kind: 'team' },
          allow: true,
          actions,
        },
        ...rest,
      ]
    })
  }

  const buildNewScope = (): SyncScope | null => {
    switch (scopeKind) {
      case 'team':
        return { kind: 'team' }
      case 'namespace':
        return namespaceVal ? { kind: 'namespace', namespace: namespaceVal } : null
      case 'collection':
        return namespaceVal && collectionVal.trim()
          ? {
              kind: 'collection',
              namespace: namespaceVal,
              collection: collectionVal.trim(),
            }
          : null
      case 'workspace':
        return workspaceVal.trim()
          ? { kind: 'workspace', workspace_id: workspaceVal.trim() }
          : null
      case 'folder': {
        const [wsId, fId] = folderVal.split('::')
        return wsId && fId
          ? { kind: 'folder', workspace_id: wsId, folder_id: fId }
          : null
      }
      case 'record':
        return namespaceVal && collectionVal.trim() && recordIdVal.trim()
          ? {
              kind: 'record',
              namespace: namespaceVal,
              collection: collectionVal.trim(),
              id: recordIdVal.trim(),
            }
          : null
    }
  }

  const addScopeRule = () => {
    const scope = buildNewScope()
    if (!scope) return
    const allow = effect === 'allow'
    const key = `${grantScopeKey(scope)}:${effect}`
    setGroups((prev) => {
      if (prev.some((g) => g.key === key)) return prev
      return [
        ...prev,
        {
          key,
          scope,
          allow,
          actions: allow ? ['see', 'read'] : ['delete'],
        },
      ]
    })
    setRecordIdVal('')
  }

  const toggleGroupAction = (key: string, action: SyncAction, checked: boolean) => {
    setGroups((prev) =>
      prev
        .map((group) => {
          if (group.key !== key) return group
          const actions = checked
            ? [...group.actions, action]
            : group.actions.filter((a) => a !== action)
          return { ...group, actions }
        })
        .filter((group) => group.actions.length > 0),
    )
  }

  const removeGroup = (key: string) => {
    setGroups((prev) => prev.filter((group) => group.key !== key))
  }

  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      const grants = expandGroupedRules(groups)
      await teamSyncApi.teamMemberSetGrants(member.id, grants)
      toast.ok(t('raccoon.teamSync.rightsSavedToast', { name: member.name }))
      onSaved()
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      toast.fail({ title: t('raccoon.teamSync.rightsSaveFailed'), detail: err })
    } finally {
      setBusy(false)
    }
  }

  return (
    <DialogModal
      open={open}
      onClose={busy ? () => {} : onClose}
      onCancel={busy ? () => {} : onClose}
      size="lg"
      title={t('raccoon.teamSync.rightsDialogTitle', { name: member.name })}
      subtitle={t('raccoon.teamSync.rightsDialogSubtitle')}
      confirmLabel={t('profileForm.save')}
      cancelLabel={t('confirm.cancel')}
      isLoading={busy}
      onConfirm={() => void save()}
      footerNote={
        error ? (
          <span role="alert" className="text-error-text">
            {error}
          </span>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3.5 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-tile border border-stroke-soft-200 bg-bg-weak-50 px-3 py-2">
          <span className="text-help text-text-sub-600">
            {t('raccoon.teamSync.quickPresetsLabel')}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {(['view', 'run', 'edit', 'full'] as const).map((preset) => (
              <Button
                key={preset}
                size="3xsmall"
                variant="neutral"
                mode="stroke"
                onClick={() => applyTeamPreset(preset)}
              >
                {rolePresetLabel(t, preset)}
              </Button>
            ))}
            <Button
              size="3xsmall"
              variant="error"
              mode="ghost"
              onClick={() => setGroups([])}
            >
              {t('raccoon.teamSync.clearAllRules')}
            </Button>
          </div>
        </div>

        <div className="flex flex-col gap-2 rounded-tile border border-stroke-soft-200 p-3">
          <span className="text-ui font-medium text-text-strong-950">
            {t('raccoon.teamSync.addScopedRuleTitle')}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[150px]">
              <SelectField
                aria-label={t('raccoon.teamSync.scopeKindLabel')}
                value={scopeKind}
                options={[
                  { value: 'team', label: t('raccoon.teamSync.scopeWholeTeam') },
                  {
                    value: 'namespace',
                    label: t('raccoon.teamSync.scopeNamespace'),
                  },
                  {
                    value: 'collection',
                    label: t('raccoon.teamSync.scopeCollection'),
                  },
                  {
                    value: 'workspace',
                    label: t('raccoon.teamSync.scopeWorkspace'),
                  },
                  { value: 'folder', label: t('raccoon.teamSync.scopeFolder') },
                  { value: 'record', label: t('raccoon.teamSync.scopeRecord') },
                ]}
                onChange={setScopeKind}
              />
            </div>

            {(scopeKind === 'namespace' ||
              scopeKind === 'collection' ||
              scopeKind === 'record') && (
              <div className="w-[190px]">
                <SelectField
                  aria-label={t('raccoon.teamSync.scopeNamespace')}
                  value={namespaceVal}
                  options={namespaceOptions}
                  onChange={setNamespaceVal}
                />
              </div>
            )}

            {(scopeKind === 'collection' || scopeKind === 'record') &&
              (namespaceVal === 'core' ? (
                <div className="w-[150px]">
                  <SelectField
                    aria-label={t('raccoon.teamSync.scopeCollection')}
                    value={collectionVal}
                    options={CORE_COLLECTIONS.map((col) => ({
                      value: col,
                      label: col,
                    }))}
                    onChange={setCollectionVal}
                  />
                </div>
              ) : (
                <div className="w-[150px]">
                  <Input
                    aria-label={t('raccoon.teamSync.scopeCollection')}
                    value={collectionVal}
                    placeholder={t('raccoon.teamSync.collectionPlaceholder')}
                    onChange={(event) => setCollectionVal(event.target.value)}
                  />
                </div>
              ))}

            {scopeKind === 'workspace' &&
              (workspaces.length > 0 ? (
                <div className="w-[200px]">
                  <SelectField
                    aria-label={t('raccoon.teamSync.scopeWorkspace')}
                    value={workspaceVal}
                    options={workspaces.map((ws) => ({
                      value: ws.id,
                      label: ws.name,
                    }))}
                    onChange={setWorkspaceVal}
                  />
                </div>
              ) : (
                <div className="w-[200px]">
                  <Input
                    aria-label={t('raccoon.teamSync.scopeWorkspace')}
                    value={workspaceVal}
                    placeholder={t('raccoon.teamSync.workspaceIdPlaceholder')}
                    onChange={(event) => setWorkspaceVal(event.target.value)}
                  />
                </div>
              ))}

            {scopeKind === 'folder' && (
              <div className="w-[220px]">
                <SelectField
                  aria-label={t('raccoon.teamSync.scopeFolder')}
                  value={folderVal}
                  options={folders.map((f) => ({
                    value: `${f.workspaceId}::${f.folderId}`,
                    label: `${f.workspaceName} / ${f.folderName}`,
                  }))}
                  onChange={setFolderVal}
                />
              </div>
            )}

            {scopeKind === 'record' && (
              <div className="w-[190px]">
                <Input
                  aria-label={t('raccoon.teamSync.scopeRecord')}
                  value={recordIdVal}
                  placeholder={t('raccoon.teamSync.recordIdPlaceholder')}
                  onChange={(event) => setRecordIdVal(event.target.value)}
                />
              </div>
            )}

            <SegmentControl
              fit
              size="xsmall"
              value={effect}
              onChange={(val) => setEffect(val as 'allow' | 'deny')}
              items={[
                { value: 'allow', label: t('raccoon.teamSync.effectAllow') },
                { value: 'deny', label: t('raccoon.teamSync.effectDeny') },
              ]}
            />

            <Button
              size="xsmall"
              variant="neutral"
              mode="stroke"
              disabled={buildNewScope() === null}
              onClick={addScopeRule}
            >
              {t('raccoon.teamSync.addRuleButton')}
            </Button>
          </div>
        </div>

        <div className="flex max-h-[260px] flex-col gap-2 overflow-y-auto">
          {groups.length === 0 ? (
            <div className="rounded-tile border border-stroke-soft-200 px-3 py-4 text-center text-help text-text-sub-600">
              {t('raccoon.teamSync.noGrantsHint')}
            </div>
          ) : (
            groups.map((group) => (
              <div
                key={group.key}
                className="flex flex-col gap-2 rounded-tile border border-stroke-soft-200 p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <Badge
                      size="small"
                      shape="pill"
                      color={group.allow ? 'success' : 'error'}
                    >
                      {group.allow
                        ? t('raccoon.teamSync.effectAllow')
                        : t('raccoon.teamSync.effectDeny')}
                    </Badge>
                    <span className="truncate text-ui font-medium text-text-strong-950">
                      {scopeLabel(group.scope)}
                    </span>
                  </div>
                  <Button
                    size="3xsmall"
                    variant="error"
                    mode="ghost"
                    onClick={() => removeGroup(group.key)}
                  >
                    {t('commands.delete')}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  {ALL_SYNC_ACTIONS.map((action) => (
                    <Checkbox
                      key={action}
                      hitArea={false}
                      checked={group.actions.includes(action)}
                      onCheckedChange={(checked) =>
                        toggleGroupAction(group.key, action, checked)
                      }
                      label={
                        <span className="text-help text-text-strong-950">
                          {actionLabel(action)}
                        </span>
                      }
                    />
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </DialogModal>
  )
}
