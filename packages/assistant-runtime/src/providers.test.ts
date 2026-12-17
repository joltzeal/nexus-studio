import { describe, expect, it } from 'vitest'
import {
  createScopedProviderFetch,
  fetchProviderModels,
  testProviderConnection,
} from './providers.js'

describe('assistant-runtime providers', () => {
  it('parses OpenAI-compatible and Google model catalogs via injected scoped fetch', async () => {
    const openaiFetch = (async () =>
      new Response(
        JSON.stringify({
          data: [{ id: 'gpt-4.1', display_name: 'GPT-4.1' }, { id: 'o4-mini' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )) as typeof globalThis.fetch

    const openaiModels = await fetchProviderModels(
      {
        id: 'p1',
        name: 'OpenAI',
        driver: 'openai',
        apiKey: 'sk-test',
      },
      openaiFetch,
    )
    expect(openaiModels).toHaveLength(2)
    expect(openaiModels[0]).toMatchObject({ id: 'gpt-4.1', vision: true })
    expect(openaiModels[1]).toMatchObject({ id: 'o4-mini', reasoning: true })

    let seenGoogleUrl = ''
    let seenGoogleHeaders: Record<string, string> = {}
    const googleFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenGoogleUrl = String(input)
      seenGoogleHeaders = (init?.headers as Record<string, string>) ?? {}
      return new Response(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              displayName: 'Gemini 2.5 Pro',
              inputTokenLimit: 1_000_000,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )
    }) as typeof globalThis.fetch

    const googleRes = await testProviderConnection(
      {
        id: 'p2',
        name: 'Google',
        driver: 'google',
        apiKey: 'ai-test-secret',
      },
      googleFetch,
    )
    expect(googleRes.ok).toBe(true)
    expect(googleRes.modelsCount).toBe(1)
    expect(seenGoogleUrl).not.toContain('ai-test-secret')
    expect(seenGoogleHeaders['x-goog-api-key']).toBe('ai-test-secret')
  })

  it('rejects unsupported proxy protocols and invalid SOCKS5 URLs explicitly', () => {
    expect(createScopedProviderFetch(null)).toBe(globalThis.fetch)
    expect(() => createScopedProviderFetch('ftp://127.0.0.1:21')).toThrow(/代理协议/)
    expect(() => createScopedProviderFetch('socks5://127.0.0.1')).toThrow(
      /有效主机或端口/,
    )
  })

  it('returns structured failure without throwing on HTTP errors during testProviderConnection', async () => {
    const failingFetch = (async () =>
      new Response('Unauthorized', {
        status: 401,
        statusText: 'Unauthorized',
      })) as typeof globalThis.fetch

    const res = await testProviderConnection(
      {
        id: 'p3',
        name: 'Anthropic',
        driver: 'anthropic',
        apiKey: 'bad-key',
      },
      failingFetch,
    )
    expect(res.ok).toBe(false)
    expect(res.message).toContain('401')
  })
})
