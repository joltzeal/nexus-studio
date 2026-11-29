import { nativeApi } from './api'
import { isNativeRaccoon } from './runtime'
import { invoke } from '../shared/api/invoke'

export async function openExternalUrl(url: string): Promise<void> {
  if (isNativeRaccoon()) {
    await nativeApi.call('external_url_open', { url })
    return
  }
  try {
    await invoke<void>('external_url_open', { url })
  } catch {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(url, '_blank', 'noopener,noreferrer')
    }
  }
}
