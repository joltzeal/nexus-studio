import { useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, Input, Popover, Tooltip } from '@proxyshard/shardx-ui-kit'
import { AddIcon, AlertIcon } from '../../../../shared/icons'
import { CountryFlag } from '../../../../shared/ui/CountryFlag'
import { ProtocolPill } from '../../../../shared/ui/ProtocolPill'
import { ProxyAddress } from '../../../../shared/ui/ProxyAddress'
import { PropertyButton, PropertyRow } from '../../../../shared/ui/peek'
import { useT } from '../../../../shared/i18n'
import { proxyMissing, useProfile } from '../../../../entities/profile'
import { teamRefusal, useInTeam, useRightsChange } from '../../../../entities/space'
import {
  pendingProxyIds,
  proxyBulkParse,
  useProxy,
  type ProxyEntry,
} from '../../../../entities/proxy'
import {
  PoolProxyTooltipContent,
  useResolvedPoolProxy,
} from '../../../manage-profiles/ui/PoolProxyCell'
import {
  ProxyChoiceList,
  usePoolProxyLabel,
  useWorkspaceProxyPool,
} from '../../../manage-profiles/ui/ProxyChoiceList'
import { useProxyOptions } from '../../../manage-profiles/ui/ProxySelect'
import { isNativeRaccoon } from '../../../../raccoon/runtime'

/** The choice that stands for the form's proxy still to be added. */
const NEW = 'new:'

/// The proxy one pasted line describes, read by the same code bulk import
/// uses (a read, never a write), as it is typed: null while there is
/// nothing to read or it reads as no proxy.
export function useParsedLine(line: string): ProxyEntry | null {
  const [parsed, setParsed] = useState<{ line: string; entry: ProxyEntry | null } | null>(
    null,
  )
  useEffect(() => {
    const text = line.trim()
    if (!text) return
    let alive = true
    // Each try is a round trip to the backend: not on every key.
    const timer = setTimeout(() => {
      proxyBulkParse(text, 'socks5')
        .then((rows) => {
          if (alive) setParsed({ line, entry: rows[0] ?? null })
        })
        .catch(() => {
          if (alive) setParsed({ line, entry: null })
        })
    }, 180)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [line])
  return line.trim() && parsed?.line === line ? parsed.entry : null
}

/// A profile's proxy as a property row, with a searchable picker and a step
/// that adds a library proxy from a
/// pasted line. The profile form keeps the line (`newLine`) and adds it when
/// the form is saved, the pick showing it marked New until then.
export function ProxyRow({
  value,
  onChange,
  newLine = '',
  onNewLine,
  keep = null,
  currentProfileId = null,
}: {
  value: string | null
  onChange: (id: string | null) => void
  newLine?: string
  onNewLine: (line: string) => void
  /** The profile's current unresolved or plugin proxy, addressed by profile id. */
  keep?: { id: string; label: string } | null
  currentProfileId?: string | null
}) {
  const t = useT()
  const projectedProxies = useProfile((s) => s.proxies)
  const libraryProxies = useProxy((s) => s.proxies)
  const rawProxies = isNativeRaccoon() ? libraryProxies : projectedProxies
  const proxies = useMemo(
    () => rawProxies.filter((item) => !pendingProxyIds.has(item.id)),
    [rawProxies],
  )
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const pending = useParsedLine(newLine)
  const poolLabel = usePoolProxyLabel(value)
  const poolInfo = useResolvedPoolProxy(value)
  const allowPool = useWorkspaceProxyPool()
  const proxy = value ? proxies.find((p) => p.id === value) : undefined
  // In a team a proxy off this member's list is one they may not see: it comes with the profile.
  const team = useInTeam()
  useRightsChange()
  const kept = !!keep && value === keep.id
  const missing = !newLine && !kept && !team && proxyMissing({ proxy_id: value }, proxies)
  const hidden = !newLine && team && !!value && !proxy
  // A team's new proxy needs Create on it (doors.rs InlineProxy).
  const noCreate = !!teamRefusal('create')
  const addLabel = t('profileForm.addNewProxy')
  const baseOptions = useProxyOptions(open ? proxies : [], kept ? null : value, {
    currentProfileId,
  })
  // Built only while the picker is open: 1,000 proxies are 1,000 rows (PERF-15).
  const options = useMemo(() => {
    if (!open) return []
    return [
      ...(newLine
        ? [
            {
              value: NEW,
              label: pending?.name || newLine.split(':')[0],
              hint: t('profileForm.newProxy'),
            },
          ]
        : []),
      ...(keep
        ? [{ value: keep.id, label: keep.label, hint: t('raccoon.proxyPool.currentHint') }]
        : []),
      ...baseOptions,
    ]
  }, [open, baseOptions, newLine, pending, t, keep])
  const close = () => {
    setOpen(false)
    anchor.current?.focus()
  }
  return (
    <PropertyRow id="proxy" label={t('peek.proxy')}>
      {(labelId) => (
        <>
          <PropertyButton
            ref={anchor}
            labelledBy={labelId}
            empty={!value && !newLine}
            expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {newLine ? (
              <>
                {pending?.country && <CountryFlag cc={pending.country} height={14} />}
                <span className="min-w-0 truncate">
                  {pending
                    ? pending.name || `${pending.host}:${pending.port}`
                    : newLine.split(':')[0]}
                </span>
                {pending && <ProtocolPill kind={pending.kind} />}
                <Badge size="small" color="primary" className="shrink-0">
                  {t('profileForm.newProxy')}
                </Badge>
              </>
            ) : poolInfo?.row ? (
              <Tooltip
                warm={false}
                delay={250}
                content={<PoolProxyTooltipContent info={poolInfo} t={t} />}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {poolInfo.countryCode && (
                    <CountryFlag cc={poolInfo.countryCode} height={14} />
                  )}
                  <span className="min-w-0 truncate">
                    {poolInfo.hasCustomName
                      ? poolInfo.customName
                      : `${poolInfo.row.host}:${poolInfo.row.port}`}
                  </span>
                  <ProtocolPill
                    kind={
                      poolInfo.row.schemes[0] === 'socks5' ||
                      poolInfo.row.schemes[0] === 'socks5h'
                        ? 'socks5'
                        : poolInfo.row.schemes[0] === 'https'
                          ? 'https'
                          : 'http'
                    }
                  />
                </span>
              </Tooltip>
            ) : poolLabel ? (
              <span className="truncate">{poolLabel}</span>
            ) : kept ? (
              <span className="truncate">{keep.label}</span>
            ) : missing ? (
              <>
                <AlertIcon className="size-3.5 shrink-0 text-warning-base" />
                <span className="truncate text-warning-text">
                  {t('profileRow.proxyMissing')}
                </span>
              </>
            ) : hidden ? (
              <span data-proxy-hidden className="truncate">
                {t('profileRow.proxyHidden')}
              </span>
            ) : proxy ? (
              <>
                {proxy.country && <CountryFlag cc={proxy.country} height={14} />}
                <span className="min-w-0 truncate">
                  {proxy.name || `${proxy.host}:${proxy.port}`}
                </span>
                <ProtocolPill kind={proxy.kind} />
              </>
            ) : (
              <span className="truncate">{t('raccoon.batchDialog.chooseProxy')}</span>
            )}
          </PropertyButton>
          {/* The list, with the way to add a proxy under it: the one picker
              with a second step, so it holds both. */}
          <Popover
            open={open}
            onOpenChange={(o) => {
              setOpen(o)
              if (!o) setAdding(false)
            }}
            anchorRef={anchor}
            align="start"
            aria-label={adding ? addLabel : t('peek.proxy')}
          >
            <div className="w-[360px]">
              {adding ? (
                <NewLinePanel
                  initial={newLine}
                  onCancel={() => setAdding(false)}
                  onAdd={(line) => {
                    onNewLine(line)
                    setAdding(false)
                    close()
                  }}
                />
              ) : (
                <>
                  <ProxyChoiceList
                    label={t('peek.proxy')}
                    options={options}
                    value={newLine ? NEW : (value ?? '')}
                    allowPool={allowPool}
                    currentProfileId={currentProfileId}
                    autoFocus
                    onChange={(v: string) => {
                      if (v !== NEW && ((v || null) !== value || newLine))
                        onChange(v || null)
                      close()
                    }}
                    footer={
                      !noCreate && (
                        <div className="border-t border-stroke-soft-200 p-1">
                          <Button
                            variant="neutral"
                            mode="ghost"
                            size="3xsmall"
                            contentAlign="start"
                            className="w-full"
                            leftIcon={<AddIcon className="size-3.5" />}
                            onClick={() => setAdding(true)}
                          >
                            {addLabel}
                          </Button>
                        </div>
                      )
                    }
                  />
                </>
              )}
            </div>
          </Popover>
        </>
      )}
    </PropertyRow>
  )
}

/** One pasted line, kept for the form's Save: what was understood shows
 *  under it before it is added; nothing is written here. */
function NewLinePanel({
  initial,
  onCancel,
  onAdd,
}: {
  initial: string
  onCancel: () => void
  onAdd: (line: string) => void
}) {
  const t = useT()
  const [line, setLine] = useState(initial)
  const parsed = useParsedLine(line)
  const add = () => {
    if (parsed) onAdd(line.trim())
  }
  return (
    <div className="flex flex-col gap-2 p-2">
      {/* 4 px in from the popover's 12 px corner: the embedded field's 8 px stays concentric. */}
      <div className="-mx-[4px] -mt-[4px]">
        <Input
          autoFocus
          inputSize="xsmall"
          embedded
          className="mono"
          aria-label={t('profileForm.proxyLineLabel')}
          value={line}
          onChange={(e) => setLine(e.target.value)}
          onKeyDown={(e) => {
            // Never the dialog's Save: Enter here adds the line.
            if (e.key === 'Enter') {
              e.preventDefault()
              add()
            }
          }}
          placeholder={t('proxySelect.linePlaceholder')}
        />
      </div>
      <div className="min-h-[34px] rounded-control bg-bg-weak-50 px-2.5 py-1.5 text-secondary">
        {parsed ? (
          <span className="text-text-sub-600">
            <strong className="text-text-strong-950">{parsed.name}</strong>
            {', '}
            <ProxyAddress
              kind={parsed.kind}
              host={parsed.host}
              port={parsed.port}
              country={parsed.country}
            />
            {parsed.username && `, ${parsed.username}`}
          </span>
        ) : (
          <span className="text-text-soft-400">
            {line.trim() ? t('proxySelect.parseFailed') : t('proxySelect.pasteHint')}
          </span>
        )}
      </div>
      <div className="flex justify-end gap-2 [&>button]:rounded-chip-sm">
        <Button variant="neutral" mode="ghost" size="3xsmall" onClick={onCancel}>
          {t('proxySelect.cancel')}
        </Button>
        <Button
          variant="primary"
          mode="filled"
          size="3xsmall"
          disabled={!parsed}
          onClick={add}
        >
          {t('profileForm.addProxyLine')}
        </Button>
      </div>
    </div>
  )
}
