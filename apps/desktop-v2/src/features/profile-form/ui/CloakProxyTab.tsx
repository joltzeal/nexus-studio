import { PropertySheet } from '../../../shared/ui/peek'
import {
  patchDraft,
  patchForm,
  type ProfileFormDraft,
} from '../model/useProfileForm'
import { ProxyRow } from './fields'

/// CloakBrowser's Proxy tab, on the same proxy picker and sheet as ShardBrowser.
export function CloakProxyTab({ draft }: { draft: ProfileFormDraft }) {
  return (
    <div className="flex flex-col gap-2">
      <PropertySheet>
        <div className="flex flex-col gap-[2px]">
          <ProxyRow
            value={draft.form.proxy_id}
            onChange={(proxy_id) => {
              patchDraft({ newProxyLine: '' })
              patchForm({ proxy_id })
            }}
            newLine={draft.newProxyLine}
            onNewLine={(newProxyLine) => patchDraft({ newProxyLine })}
          />
        </div>
      </PropertySheet>
    </div>
  )
}
