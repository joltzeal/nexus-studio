import {
  BrowserProfileTemplateSchema,
  SaveBrowserProfileTemplateInputSchema,
  type BrowserProfileTemplate,
  type SaveBrowserProfileTemplateInput,
} from '@nexus/contracts/browser'
import { nativeApi } from './api'

function template(value: unknown): BrowserProfileTemplate {
  return BrowserProfileTemplateSchema.parse(value)
}

function templates(value: unknown): BrowserProfileTemplate[] {
  if (!Array.isArray(value)) throw new Error('Profile 模板列表返回格式无效')
  return value.map(template)
}

export const nativeProfileTemplateApi = {
  async list(connectionId: string): Promise<BrowserProfileTemplate[]> {
    return templates(
      await nativeApi.call('browser_profile_template_list', { connectionId }),
    )
  },
  async save(
    connectionId: string,
    input: SaveBrowserProfileTemplateInput,
  ): Promise<BrowserProfileTemplate> {
    const parsed = SaveBrowserProfileTemplateInputSchema.parse(input)
    return template(
      await nativeApi.call('browser_profile_template_save', {
        connectionId,
        template: parsed,
      }),
    )
  },
  async remove(connectionId: string, id: string): Promise<void> {
    await nativeApi.call('browser_profile_template_delete', { connectionId, id })
  },
}
