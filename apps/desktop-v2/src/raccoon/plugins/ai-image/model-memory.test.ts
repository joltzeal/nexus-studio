import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadRememberedModels, rememberModel } from './model-memory'

function memoryStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('recent AI image models', () => {
  it('keeps the image and vision pairs independently', () => {
    vi.stubGlobal('localStorage', memoryStorage())
    rememberModel('image', { providerId: 'image-provider', model: 'image-model' })
    rememberModel('vision', { providerId: 'vision-provider', model: 'vision-model' })
    expect(loadRememberedModels()).toEqual({
      image: { providerId: 'image-provider', model: 'image-model' },
      vision: { providerId: 'vision-provider', model: 'vision-model' },
    })
  })

  it('ignores malformed or incomplete preferences', () => {
    const storage = memoryStorage()
    storage.setItem('raccoon.ai-image.recent-models.v1', '{"image":{"providerId":""}}')
    vi.stubGlobal('localStorage', storage)
    expect(loadRememberedModels()).toEqual({ image: null, vision: null })
  })

  it('keeps working when storage is unavailable', () => {
    expect(() =>
      rememberModel('image', { providerId: 'provider', model: 'model' }),
    ).not.toThrow()
    expect(loadRememberedModels()).toEqual({ image: null, vision: null })
  })
})
