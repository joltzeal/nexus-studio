import { describe, expect, it } from 'vitest'
import {
  ASSISTANT_DEFAULT_COMPACTION_RATIO,
  ASSISTANT_DEFAULT_MAX_STEPS,
  ASSISTANT_DEFAULT_SHORTCUT,
  AssistantEventSchema,
  AssistantMcpServerSaveInputSchema,
  AssistantMessagePartSchema,
  AssistantProviderSaveInputSchema,
  AssistantRelativePathSchema,
  AssistantRunStartInputSchema,
  AssistantSettingsSchema,
  buildMcpNamespacedToolName,
  maskSecretValue,
  parseMcpNamespacedToolName,
} from './assistant.js'

describe('@nexus/contracts/assistant', () => {
  it('validates provider save input with optional independent proxyUrl and rejects unsupported protocols', () => {
    const valid = AssistantProviderSaveInputSchema.parse({
      name: 'OpenAI Main',
      driver: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-test-1234567890',
      proxyUrl: 'socks5://127.0.0.1:7890',
      models: [
        {
          id: 'gpt-4.1',
          label: 'GPT-4.1',
          vision: true,
          reasoning: false,
          contextWindow: 128_000,
        },
      ],
      enabled: true,
    })
    expect(valid.proxyUrl).toBe('socks5://127.0.0.1:7890')

    expect(() =>
      AssistantProviderSaveInputSchema.parse({
        name: 'Bad Proxy',
        driver: 'openai_compatible',
        proxyUrl: 'ftp://127.0.0.1:21',
        models: [],
        enabled: true,
      }),
    ).toThrow()

    expect(() =>
      AssistantProviderSaveInputSchema.parse({
        name: 'Unknown field',
        driver: 'openai',
        models: [],
        enabled: true,
        unexpected: true,
      }),
    ).toThrow()
  })

  it('enforces MCP transport-specific required fields and namespace helpers', () => {
    expect(
      AssistantMcpServerSaveInputSchema.parse({
        slug: 'local_fs',
        name: 'Local Files',
        transport: 'stdio',
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-filesystem'],
        enabled: true,
      }).timeoutMs,
    ).toBe(30_000)

    expect(() =>
      AssistantMcpServerSaveInputSchema.parse({
        slug: 'bad-http',
        name: 'Missing URL',
        transport: 'http',
        enabled: true,
      }),
    ).toThrow(/URL/)

    expect(() =>
      AssistantMcpServerSaveInputSchema.parse({
        slug: 'Bad Slug!',
        name: 'Invalid slug',
        transport: 'stdio',
        command: 'node',
        enabled: false,
      }),
    ).toThrow()

    const namespaced = buildMcpNamespacedToolName('github_tools', 'create_issue')
    expect(namespaced).toBe('mcp__github_tools__create_issue')
    expect(parseMcpNamespacedToolName(namespaced)).toEqual({
      slug: 'github_tools',
      toolName: 'create_issue',
    })
    expect(parseMcpNamespacedToolName('profile_create')).toBeNull()
  })

  it('rejects path traversal in attachment paths and empty run inputs', () => {
    expect(AssistantRelativePathSchema.safeParse('session-1/img.png').success).toBe(true)
    expect(AssistantRelativePathSchema.safeParse('../secret.sqlite').success).toBe(false)
    expect(AssistantRelativePathSchema.safeParse('/etc/passwd').success).toBe(false)
    expect(AssistantRelativePathSchema.safeParse('a\\b.png').success).toBe(false)

    expect(
      AssistantRunStartInputSchema.safeParse({
        sessionId: 'sess-1',
        text: '   ',
      }).success,
    ).toBe(false)
    expect(
      AssistantRunStartInputSchema.safeParse({
        sessionId: 'sess-1',
        text: '',
        attachmentIds: ['att-1'],
      }).success,
    ).toBe(true)
  })

  it('validates AG-UI streaming events, defaults, and secret masking', () => {
    const settings = AssistantSettingsSchema.parse({
      primaryProviderId: null,
      primaryModelId: null,
      auxProviderId: null,
      auxModelId: null,
      approvalMode: 'strict',
      showFloatingButton: true,
      shortcut: ASSISTANT_DEFAULT_SHORTCUT,
      maxStepsPerRun: ASSISTANT_DEFAULT_MAX_STEPS,
      compactionThresholdRatio: ASSISTANT_DEFAULT_COMPACTION_RATIO,
      reasoningEffort: 'medium',
      customPrompts: [],
      updatedAt: 1_700_000_000_000,
    })
    expect(settings.approvalMode).toBe('strict')

    const event = AssistantEventSchema.parse({
      type: 'text_delta',
      runId: 'run-1',
      partId: 'part-1',
      delta: 'Hello Raccoon',
    })
    expect(event.type).toBe('text_delta')

    expect(maskSecretValue('sk-1234567890abcdef')).toBe('sk-••••cdef')
    expect(maskSecretValue('short')).toBe('••••••••')
    expect(maskSecretValue('')).toBe('')
  })

  it('accepts null optional dimensions on image_ref and explicit credential clear flags', () => {
    const imgPart = AssistantMessagePartSchema.parse({
      type: 'image_ref',
      id: 'img-1',
      attachmentId: 'att-1',
      mimeType: 'image/png',
      width: null,
      height: null,
      name: null,
    })
    expect(imgPart.type).toBe('image_ref')

    const providerSave = AssistantProviderSaveInputSchema.parse({
      name: 'OpenAI',
      driver: 'openai',
      proxyUrl: 'socks5://127.0.0.1:7890',
      clearProxyAuth: true,
      models: [],
      enabled: true,
    })
    expect(providerSave.clearProxyAuth).toBe(true)

    const mcpSave = AssistantMcpServerSaveInputSchema.parse({
      slug: 'docs',
      name: 'Docs',
      transport: 'http',
      url: 'https://mcp.example.com',
      clearHeaders: true,
      clearEnv: true,
      enabled: true,
    })
    expect(mcpSave.clearHeaders).toBe(true)
    expect(mcpSave.clearEnv).toBe(true)
  })
})
