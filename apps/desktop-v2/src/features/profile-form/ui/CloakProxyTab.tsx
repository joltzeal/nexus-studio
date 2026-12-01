import { useT } from '../../../shared/i18n'
import { PropertySheet } from '../../../shared/ui/peek'
import { SelectField } from '../../../shared/ui/SelectField'
import {
  patchCloak,
  patchDraft,
  patchForm,
  problemsOf,
  useProfileForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'
import { ProxyRow } from './fields'

/// CloakBrowser's Proxy tab: proxy selection plus `--license-route` control.
export function CloakProxyTab({ draft }: { draft: ProfileFormDraft }) {
  const t = useT()
  const tried = useProfileForm((s) => s.tried)
  const problems = problemsOf(draft).cloak ?? {}
  const cloak = draft.cloak!
  const hasProxy = Boolean(draft.form.proxy_id || draft.newProxyLine.trim())
  const licenseRoutes = [
    { value: 'auto' as const, label: t('raccoon.cloakForm.licenseRouteAuto') },
    { value: 'direct' as const, label: t('raccoon.cloakForm.licenseRouteDirect') },
    { value: 'proxy' as const, label: t('raccoon.cloakForm.licenseRouteProxy') },
  ]

  return (
    <div className="flex flex-col gap-4">
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          <ProxyRow
            value={draft.form.proxy_id}
            currentProfileId={draft.form.id || null}
            onChange={(proxy_id) => {
              patchDraft({ newProxyLine: '' })
              patchForm({ proxy_id })
              if (!proxy_id && cloak.licenseRoute === 'proxy') {
                patchCloak({ licenseRoute: 'auto' })
              }
            }}
            newLine={draft.newProxyLine}
            onNewLine={(newProxyLine) => patchDraft({ newProxyLine })}
          />
        </div>
      </PropertySheet>
      <div className="flex flex-col gap-1.5">
        <SelectField
          label={t('raccoon.cloakForm.licenseRouteLabel')}
          value={cloak.licenseRoute}
          options={licenseRoutes}
          onChange={(licenseRoute) => patchCloak({ licenseRoute })}
        />
        <p className="m-0 text-help text-text-sub-600">
          {t('raccoon.cloakForm.licenseRouteHelp')}
        </p>
        {(tried || !hasProxy) && problems.licenseRoute && (
          <p className="m-0 text-help text-error-text">{problems.licenseRoute}</p>
        )}
      </div>
    </div>
  )
}
