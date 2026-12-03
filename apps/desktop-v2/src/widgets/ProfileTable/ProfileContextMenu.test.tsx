import { beforeEach, expect, it, vi } from 'vitest'
import '../../features/commands/appCommands'
import type { ProfileMeta } from '../../entities/profile'
import { useProfile } from '../../entities/profile'
import type { ProxyEntry } from '../../entities/proxy'
import {
  canCopyProfileProxyUrl,
  formatLibraryProxyUrl,
  formatPoolRowProxyUrl,
} from '../../raccoon/copy-profile-proxy-url'
import type { ProxyRow } from '../../raccoon/plugins/proxy-pool/model'
import { poolProxyChoice } from '../../raccoon/profile-proxy'
import { loadLang, useLang } from '../../shared/i18n'
import { groupedProfileRowMenu, type CascadingSubmenuItem } from './ProfileContextMenu'

vi.mock('../../raccoon/runtime', () => ({ isNativeRaccoon: () => false }))

const sampleProfile: ProfileMeta = {
  id: 'p-1',
  name: '英国主力号',
  notes: '',
  proxy_id: 'proxy-1',
  folder: 'Shop A',
  created_at: '@1700000000',
  last_launched_at: null,
  pinned: false,
  color: null,
  total_runtime_ms: 0,
  extensions: [],
  mobile: false,
}

beforeEach(async () => {
  await loadLang('zh')
  useLang.getState().setLang('zh')
  useProfile.setState({
    profiles: [sampleProfile],
    running: {},
    startBusy: new Set(),
    cancelling: new Set(),
  })
})

it('formats library and proxy-pool URLs with encoded credentials and IPv6 brackets', () => {
  const libProxy: ProxyEntry = {
    id: 'proxy-1',
    name: '伦敦住宅',
    kind: 'socks5',
    host: 'proxy.example.com',
    port: 1080,
    username: 'alice',
    password: 'p@ss:word',
    country: 'GB',
    notes: '',
  }
  expect(formatLibraryProxyUrl(libProxy)).toBe(
    'socks5://alice:p%40ss%3Aword@proxy.example.com:1080',
  )

  const v6Proxy: ProxyEntry = {
    ...libProxy,
    kind: 'http',
    host: '2001:db8::1',
    port: 8080,
    username: '',
    password: '',
  }
  expect(formatLibraryProxyUrl(v6Proxy)).toBe('http://[2001:db8::1]:8080')

  const poolRow: ProxyRow = {
    id: '42',
    name: 'US ISP',
    groupId: null,
    schemes: ['http', 'socks5'],
    host: 'isp.example.net',
    port: 9000,
    username: 'user1',
    enabled: true,
    udp: false,
    hasPassword: true,
    password: 'secret',
    checkStatus: 'ok',
    checkedScheme: 'socks5',
    checkedAt: null,
    exitIp: null,
    previousExitIp: null,
    previousExitIpCheckedAt: null,
    exitIpChanged: false,
    geo: null,
    reputation: null,
    latencyMs: 60,
    checkError: null,
  }
  expect(formatPoolRowProxyUrl(poolRow)).toBe('socks5://user1:secret@isp.example.net:9000')
})

it('enables hover proxy URL copy for bound proxies and disables it for direct or locked profiles', () => {
  const libProxy: ProxyEntry = {
    id: 'proxy-1',
    name: '',
    kind: 'http',
    host: '127.0.0.1',
    port: 8080,
    username: '',
    password: '',
    country: '',
    notes: '',
  }
  expect(canCopyProfileProxyUrl(sampleProfile, libProxy)).toBe(true)
  expect(
    canCopyProfileProxyUrl({ ...sampleProfile, proxy_id: poolProxyChoice(99) }, null),
  ).toBe(true)
  expect(canCopyProfileProxyUrl({ ...sampleProfile, proxy_id: null }, null)).toBe(false)
  expect(
    canCopyProfileProxyUrl({ ...sampleProfile, protected: true }, libProxy),
  ).toBe(false)
})

it('keeps basic profile actions top-level and organizes secondary actions into submenus', () => {
  const items = groupedProfileRowMenu({ ids: ['p-1'] })
  const topLabels = items
    .filter((item) => item.type !== 'separator' && item.type !== 'submenu')
    .map((item) => item.label)

  expect(topLabels).toContain('启动')
  expect(topLabels).toContain('在预览中打开')
  expect(topLabels).toContain('编辑')
  expect(topLabels).toContain('重命名')
  expect(topLabels).toContain('移到回收站')

  const submenus = items.filter(
    (item): item is CascadingSubmenuItem => item.type === 'submenu',
  )
  const submenuIds = submenus.map((sub) => sub.id)
  expect(submenuIds).toContain('organize')
  expect(submenuIds).toContain('copy')
  expect(submenuIds).toContain('data')

  const organizeLabels = submenus
    .find((sub) => sub.id === 'organize')!
    .children.filter((c) => c.type !== 'separator' && c.type !== 'label')
    .map((c) => c.label)
  expect(organizeLabels.length).toBeGreaterThanOrEqual(3)
})
