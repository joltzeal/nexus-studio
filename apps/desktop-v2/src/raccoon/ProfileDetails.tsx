import { Button, usePresence } from '@proxyshard/shardx-ui-kit'
import { useProfileUi } from '../entities/profile/lib/useProfileUi'
import { useT } from '../shared/i18n'
import { PeekBody, PeekHeader, PeekPanel, PeekSection } from '../shared/ui/peek'
import { openNativeEditor, useWorkspace } from './store'
import { useProxy } from '../entities/proxy/lib/useProxy'
import { usePoolProxyLabel } from '../features/manage-profiles/ui/ProxyChoiceList'
import { profileProxyChoice } from './profile-proxy'

export function NativeProfileDetails() {
  const t = useT()
  const state = useWorkspace()
  const id = useProfileUi((s) => s.peekId)
  const close = useProfileUi((s) => s.closePeek)
  const profile = state.profiles.find((row) => row.id === id)
  const proxies = useProxy((store) => store.proxies)
  const poolLabel = usePoolProxyLabel(profile ? profileProxyChoice(profile) : null)
  const presence = usePresence(profile?.id ?? null, { maxExitMs: 250 })
  if (!presence.mounted || !profile) return null
  const folder = state.folders.find((row) => row.id === profile.groupId)
  const fingerprint = profile.settings.shardbrowser
  const bit = profile.settings.bitbrowser
  const camoufox = profile.settings.camoufox
  const alias = profile.settings.aliasmode
  const aliasEngine = profile.settings.aliasEngine === 'firefox' ? 'firefox' : 'chromium'
  const navigator = fingerprint?.navigator
  const text = (value: unknown, fallback = t('raccoon.bitForm.auto')) =>
    typeof value === 'string' && value && value !== 'auto' ? value : fallback
  const language =
    navigator && typeof navigator === 'object' && !Array.isArray(navigator)
      ? navigator.language
      : undefined
  const properties = [
    ['Profile ID', profile.id],
    [
      'Workspace',
      state.connections.find((row) => row.id === profile.connectionId)?.name ??
        profile.connectionId,
    ],
    [t('raccoon.profileDetails.saveStatus'), t('raccoon.profileDetails.persisted')],
    [
      t('raccoon.profileDetails.runStatus'),
      {
        stopped: t('raccoon.profileDetails.stateStopped'),
        running: t('raccoon.profileDetails.stateRunning'),
        starting: t('raccoon.profileDetails.stateStarting'),
        stopping: t('raccoon.profileDetails.stateStopping'),
        unknown: t('raccoon.profileDetails.stateUnknown'),
        missing: t('raccoon.profileDetails.stateMissing'),
      }[profile.state],
    ],
    ['Folder', folder?.name ?? t('proxyPeek.none')],
    [t('raccoon.profileDetails.engineVersion'), profile.kernelVersion ?? '—'],
    [t('raccoon.form.fingerprintSeed'), String(profile.settings.fingerprintSeed ?? '—')],
    [
      t('raccoon.profileDetails.proxySource'),
      {
        direct: t('raccoon.profileDetails.proxyDirect'),
        manual: t('raccoon.profileDetails.proxyManual'),
        plugin: t('raccoon.profileDetails.proxyPlugin'),
        provider: t('raccoon.profileDetails.proxyProvider'),
      }[profile.proxyMode],
    ],
    ...(profile.proxyId
      ? [
          [
            t('raccoon.profileDetails.globalProxy'),
            proxies.find((entry) => entry.id === profile.proxyId)?.name ||
              t('raccoon.profileDetails.proxyUnavailable'),
          ],
        ]
      : []),
    ...(poolLabel ? [[t('raccoon.profileDetails.poolEndpoint'), poolLabel]] : []),
    [
      t('inlineEditor.timezoneLabel'),
      text(fingerprint?.timezone ?? profile.settings.timezone),
    ],
    [t('inlineEditor.languageLabel'), text(language ?? profile.settings.locale)],
    ...(bit
      ? [
          [
            t('raccoon.profileDetails.platformIdentity'),
            text(bit.os, t('raccoon.bitForm.auto')),
          ],
          [
            'GPU',
            text(bit.webglRender ?? bit.webglManufacturer, t('raccoon.bitForm.auto')),
          ],
        ]
      : []),
    ...(profile.providerId === 'camoufox'
      ? [
          [
            t('raccoon.profileDetails.platformIdentity'),
            profile.settings.operatingSystem === 'host'
              ? t('raccoon.otherForm.followHostOs')
              : profile.settings.operatingSystem,
          ],
          [
            'GPU',
            text(
              camoufox?.webglRenderer ?? camoufox?.webglVendor,
              t('raccoon.bitForm.auto'),
            ),
          ],
          [
            'WebRTC',
            camoufox?.webrtc === 'block'
              ? t('raccoon.camoufoxForm.webrtcBlock')
              : t('raccoon.camoufoxForm.webrtcAuto'),
          ],
        ]
      : []),
    ...(profile.providerId === 'aliasmode'
      ? [
          [
            t('raccoon.profileDetails.browserEngine'),
            aliasEngine === 'firefox'
              ? 'Firefox'
              : t('raccoon.aliasForm.engineChromiumTitle'),
          ],
          [
            t('raccoon.profileDetails.platformIdentity'),
            profile.settings.operatingSystem === 'host'
              ? t('raccoon.otherForm.followHostOs')
              : profile.settings.operatingSystem,
          ],
          [
            'GPU',
            aliasEngine === 'firefox'
              ? text(
                  alias?.webglRenderer ?? alias?.webglVendor,
                  t('raccoon.bitForm.auto'),
                )
              : alias?.nativeFingerprint
                ? t('raccoon.aliasForm.nativeFingerprintLabel')
                : text(
                    alias?.gpuAnchor ?? alias?.gpuRenderer ?? alias?.gpuVendor,
                    t('raccoon.bitForm.auto'),
                  ),
          ],
          [
            'WebRTC',
            aliasEngine === 'firefox'
              ? alias?.webrtc === 'block'
                ? t('raccoon.camoufoxForm.webrtcBlock')
                : t('raccoon.camoufoxForm.webrtcAuto')
              : alias?.webrtcUdp === 'block'
                ? t('raccoon.aliasForm.webrtcUdpBlock')
                : alias?.webrtcUdp === 'direct'
                  ? t('raccoon.aliasForm.webrtcUdpDirect')
                  : alias?.webrtcIp
                    ? alias.webrtcIp
                    : t('raccoon.aliasForm.webrtcUdpAuto'),
          ],
          ...(alias?.windowLabel
            ? [[t('raccoon.aliasForm.windowLabel'), alias.windowLabel]]
            : []),
        ]
      : []),
    [
      t('raccoon.form.startUrl'),
      profile.settings.startUrl || t('raccoon.bitForm.default'),
    ],
    [t('peek.notes'), profile.settings.note || '—'],
  ]
  return (
    <PeekPanel kind="profile" label={profile.name} presence={presence}>
      <PeekHeader
        subject={profile.id}
        title={
          <h2 className="m-0 truncate text-panel-title text-text-strong-950">
            {profile.name}
          </h2>
        }
        extra={
          <Button
            size="3xsmall"
            mode="stroke"
            variant="neutral"
            disabled={profile.state !== 'stopped' || state.busy.has(profile.id)}
            onClick={() => openNativeEditor(profile.id)}
          >
            {t('peek.edit')}
          </Button>
        }
        onClose={close}
        closeLabel={t('peek.close')}
        menuLabel={t('pageHeader.more')}
      />
      <PeekBody>
        <PeekSection id="native-profile" title={t('raccoon.profileDetails.sectionTitle')}>
          <dl className="m-0 flex flex-col gap-3">
            {properties.map(([label, value]) => (
              <div
                key={label}
                className="grid grid-cols-[90px_minmax(0,1fr)] gap-3 text-secondary"
              >
                <dt className="text-text-sub-600">{label}</dt>
                <dd className="m-0 break-all text-text-strong-950">{value}</dd>
              </div>
            ))}
          </dl>
        </PeekSection>
      </PeekBody>
    </PeekPanel>
  )
}
