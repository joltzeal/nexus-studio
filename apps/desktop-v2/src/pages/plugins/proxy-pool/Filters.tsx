import { useRef, useState } from 'react'
import { Button, Input, Popover } from '@proxyshard/shardx-ui-kit'
import { FilterIcon } from '../../../shared/icons'
import { SelectField } from '../../../shared/ui/SelectField'
import { FilterMenu, type FilterChip, type FilterField } from '../../../shared/ui/filters'
import {
  EMPTY_FACET_FILTER,
  facetFilterCount,
  SCHEMES,
  type FacetFilter,
  type ProxyFacet,
  type ProxyFacets,
  type ProxyGroup,
  type ProxyQuery,
  type Scheme,
} from '../../../raccoon/plugins/proxy-pool/model'

function basicFilterCount(query: ProxyQuery) {
  return [query.scheme !== null, query.enabled !== null, query.groupId !== null || query.ungrouped]
    .filter(Boolean).length
}

export function proxyPoolFilters(query: ProxyQuery, groups: ProxyGroup[], facets: ProxyFacets, patch: (value: Partial<ProxyQuery>) => void) {
  const fields: FilterField[] = [
    {
      id: 'scheme',
      label: '协议',
      values: SCHEMES.map((scheme) => ({ value: scheme, label: scheme.toUpperCase() })),
      current: query.scheme,
      set: (value) => patch({ scheme: value as Scheme | null }),
    },
    {
      id: 'enabled',
      label: '状态',
      values: [{ value: 'true', label: '启用' }, { value: 'false', label: '停用' }],
      current: query.enabled?.toString() ?? null,
      set: (value) => patch({ enabled: value === null ? null : value === 'true' }),
    },
    {
      id: 'group',
      label: '分组',
      values: [{ value: 'none', label: '未分组' }, ...groups.map((group) => ({ value: String(group.id), label: group.name }))],
      current: query.ungrouped ? 'none' : query.groupId?.toString() ?? null,
      set: (value) => patch({ groupId: value && value !== 'none' ? Number(value) : null, ungrouped: value === 'none' }),
    },
  ]
  const labelOf = (list: ProxyFacet[], value: string) =>
    list.find((item) => item.value === value)?.label ?? value
  const chips: FilterChip[] = fields.flatMap((field) => field.current === null ? [] : [{
    id: field.id,
    label: `${field.label} / ${field.values.find((value) => value.value === field.current)?.label ?? field.current}`,
    onRemove: () => field.set(null),
  }])
  const facetChips: [keyof FacetFilter, string, string][] = [
    ['countryCode', '国家/地区', labelOf(facets.countries, query.countryCode ?? '')],
    ['city', '城市', query.city ?? ''],
    ['postalCode', '邮编', query.postalCode ?? ''],
    ['isp', '运营商 / ISP', query.isp ?? ''],
    ['asn', 'ASN', query.asn ?? ''],
    ['networkType', '网络类型', query.networkType ?? ''],
  ]
  for (const [id, label, value] of facetChips) {
    if (query[id] === null) continue
    chips.push({
      id,
      label: `${label} / ${value || query[id]}`,
      onRemove: () => patch({ [id]: null }),
    })
  }
  const flagChips: [keyof FacetFilter, string][] = [
    ['isProxy', '代理识别'],
    ['isVpn', 'VPN'],
    ['isTor', 'Tor'],
    ['isHosting', '数据中心'],
  ]
  for (const [id, label] of flagChips) {
    const value = query[id]
    if (value === null) continue
    chips.push({
      id,
      label: `${label} / ${value ? '是' : '否'}`,
      onRemove: () => patch({ [id]: null }),
    })
  }
  if (query.scoreMin !== null || query.scoreMax !== null) {
    chips.push({
      id: 'score',
      label: `出口评分 / ${query.scoreMin ?? 0}–${query.scoreMax ?? 100}`,
      onRemove: () => patch({ scoreMin: null, scoreMax: null }),
    })
  }
  return {
    fields,
    chips,
    basicCount: basicFilterCount(query),
    advancedCount: facetFilterCount(query),
  }
}

export function ProxyPoolFilterMenu({ fields, count, disabled }: {
  fields: FilterField[]
  count: number
  disabled: boolean
}) {
  const [open, setOpen] = useState(false)
  return (
    <FilterMenu
      open={open}
      onOpenChange={setOpen}
      fields={fields}
      activeCount={count}
      label="代理筛选"
      disabled={disabled}
    />
  )
}

function draftOf(query: ProxyQuery): FacetFilter {
  return {
    countryCode: query.countryCode,
    city: query.city,
    postalCode: query.postalCode,
    isp: query.isp,
    asn: query.asn,
    networkType: query.networkType,
    isProxy: query.isProxy,
    isVpn: query.isVpn,
    isHosting: query.isHosting,
    isTor: query.isTor,
    scoreMin: query.scoreMin,
    scoreMax: query.scoreMax,
  }
}

const ANY = '__any__'

function facetOptions(list: ProxyFacet[], all: string) {
  return [
    { value: ANY, label: all },
    ...list.map((item) => ({
      value: item.value,
      label: `${item.label} / ${item.count}`,
      hint: item.hint ?? undefined,
    })),
  ]
}

const triState = [
  { value: ANY, label: '全部' },
  { value: 'true', label: '已识别' },
  { value: 'false', label: '未检出' },
]

function scoreText(value: number | null) {
  return value === null ? '' : String(value)
}

export function ProxyAdvancedFilterMenu({ query, facets, disabled, onChange }: {
  query: ProxyQuery
  facets: ProxyFacets
  disabled: boolean
  onChange: (value: Partial<ProxyQuery>) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState<FacetFilter>(() => draftOf(query))
  const [scoreMin, setScoreMin] = useState(scoreText(query.scoreMin))
  const [scoreMax, setScoreMax] = useState(scoreText(query.scoreMax))
  const [error, setError] = useState<string | null>(null)
  const active = facetFilterCount(query)

  function setMenuOpen(next: boolean) {
    if (next) {
      setDraft(draftOf(query))
      setScoreMin(scoreText(query.scoreMin))
      setScoreMax(scoreText(query.scoreMax))
      setError(null)
    }
    setOpen(next)
  }

  const set = <K extends keyof FacetFilter>(key: K, value: FacetFilter[K]) => {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  function apply() {
    const lower = scoreMin.trim() === '' ? null : Number(scoreMin)
    const upper = scoreMax.trim() === '' ? null : Number(scoreMax)
    if ([lower, upper].some((value) => value !== null && (!Number.isInteger(value) || value < 0 || value > 100))
      || (lower !== null && upper !== null && lower > upper)) {
      setError('请输入 0–100 的整数，最低评分须小于或等于最高评分')
      return
    }
    onChange({ ...draft, scoreMin: lower, scoreMax: upper })
    setOpen(false)
  }

  function reset() {
    onChange(EMPTY_FACET_FILTER)
    setOpen(false)
  }

  return (
    <>
      <Button
        ref={trigger}
        size="xsmall"
        mode="stroke"
        variant={active > 0 ? 'primary' : 'neutral'}
        leftIcon={<FilterIcon className="size-3.5" />}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setMenuOpen(!open)}
      >
        {active > 0 ? `高级筛选 / ${active}` : '高级筛选'}
      </Button>
      <Popover
        open={open}
        onOpenChange={setMenuOpen}
        anchorRef={trigger}
        align="end"
        aria-label="代理高级筛选"
        className="max-h-[min(78vh,640px)] w-[360px] overflow-y-auto"
      >
        <div className="flex flex-col gap-4 p-3">
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-section-title text-text-strong-950">位置</h3>
            <SelectField
              label="国家/地区"
              size="xsmall"
              isSearchable
              value={draft.countryCode ?? ANY}
              options={facetOptions(facets.countries, '全部国家/地区')}
              onChange={(value) => set('countryCode', value === ANY ? null : value)}
            />
            <SelectField
              label="城市"
              size="xsmall"
              isSearchable
              value={draft.city ?? ANY}
              options={facetOptions(facets.cities, '全部城市')}
              onChange={(value) => set('city', value === ANY ? null : value)}
            />
            <SelectField
              label="邮编"
              size="xsmall"
              isSearchable
              value={draft.postalCode ?? ANY}
              options={facetOptions(facets.postalCodes, '全部邮编')}
              onChange={(value) => set('postalCode', value === ANY ? null : value)}
            />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-section-title text-text-strong-950">网络</h3>
            <SelectField
              label="运营商 / ISP"
              size="xsmall"
              isSearchable
              value={draft.isp ?? ANY}
              options={facetOptions(facets.isps, '全部运营商')}
              onChange={(value) => set('isp', value === ANY ? null : value)}
            />
            <SelectField
              label="ASN"
              size="xsmall"
              isSearchable
              value={draft.asn ?? ANY}
              options={facetOptions(facets.asns, '全部 ASN')}
              onChange={(value) => set('asn', value === ANY ? null : value)}
            />
            <SelectField
              label="网络类型"
              size="xsmall"
              isSearchable
              value={draft.networkType ?? ANY}
              options={facetOptions(facets.networkTypes, '全部网络类型')}
              onChange={(value) => set('networkType', value === ANY ? null : value)}
            />
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-section-title text-text-strong-950">出口评分</h3>
            <div className="grid grid-cols-2 gap-2">
              <Input label="最低评分" inputSize="xsmall" inputMode="numeric" value={scoreMin} onChange={(event) => setScoreMin(event.target.value)} />
              <Input label="最高评分" inputSize="xsmall" inputMode="numeric" value={scoreMax} onChange={(event) => setScoreMax(event.target.value)} />
            </div>
            {error && <p role="alert" className="m-0 text-secondary text-error-text">{error}</p>}
            <p className="m-0 text-help text-text-soft-400">100 分表示未发现风险特征；未检测的代理不会进入评分结果。</p>
          </section>
          <section className="flex flex-col gap-2">
            <h3 className="m-0 text-section-title text-text-strong-950">网络属性</h3>
            <div className="grid grid-cols-2 gap-2">
              <SelectField label="代理识别" size="xsmall" value={draft.isProxy === null ? ANY : String(draft.isProxy)} options={triState} onChange={(value) => set('isProxy', value === ANY ? null : value === 'true')} />
              <SelectField label="VPN" size="xsmall" value={draft.isVpn === null ? ANY : String(draft.isVpn)} options={triState} onChange={(value) => set('isVpn', value === ANY ? null : value === 'true')} />
              <SelectField label="Tor" size="xsmall" value={draft.isTor === null ? ANY : String(draft.isTor)} options={triState} onChange={(value) => set('isTor', value === ANY ? null : value === 'true')} />
              <SelectField label="数据中心" size="xsmall" value={draft.isHosting === null ? ANY : String(draft.isHosting)} options={triState} onChange={(value) => set('isHosting', value === ANY ? null : value === 'true')} />
            </div>
          </section>
          <div className="flex items-center justify-between gap-2 border-t border-stroke-soft-200 pt-3">
            <Button size="xsmall" mode="ghost" variant="neutral" onClick={reset}>清除</Button>
            <Button size="xsmall" mode="filled" variant="primary" onClick={apply}>应用筛选</Button>
          </div>
        </div>
      </Popover>
    </>
  )
}
