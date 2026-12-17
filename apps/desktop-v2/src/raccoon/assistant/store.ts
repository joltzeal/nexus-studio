import { create } from 'zustand'
import {
  ASSISTANT_DEFAULT_COMPACTION_RATIO,
  ASSISTANT_DEFAULT_MAX_STEPS,
  ASSISTANT_DEFAULT_SHORTCUT,
  ASSISTANT_MAX_SELECTED_PROFILES_IN_CONTEXT,
  type AssistantApprovalDecisionInput,
  type AssistantApprovalRecord,
  type AssistantAttachmentMeta,
  type AssistantEntityMention,
  type AssistantEvent,
  type AssistantMcpProbeResult,
  type AssistantMcpServerSaveInput,
  type AssistantMcpServerView,
  type AssistantMcpToolDescriptor,
  type AssistantMessagePart,
  type AssistantMessageRecord,
  type AssistantProviderSaveInput,
  type AssistantProviderView,
  type AssistantReasoningEffort,
  type AssistantSessionSummary,
  type AssistantSettings,
  type AssistantSettingsSaveInput,
  type AssistantTakeoverResumeInput,
  type AssistantUiIntent,
  type AssistantWorkspaceContextSnapshot,
} from '@nexus/contracts/assistant'
import { useNav, type SettingsTab } from '../../shared/model/navigation'
import { useProfileUi } from '../../entities/profile/lib/useProfileUi'
import { useProxy } from '../../entities/proxy'
import { navigateDetail } from '../plugins/detail-navigation'
import { workspace } from '../store'
import { assistantApi, formatAssistantError, type AssistantApi } from './api'

const PANEL_PREFS_KEY = 'raccoon.assistant.panelPrefs'
export const PANEL_MIN_WIDTH = 360
export const PANEL_DEFAULT_WIDTH = 420
export const PANEL_MAX_WIDTH = 720

interface PanelPrefs {
  wideMode: boolean
  panelWidth: number
}

function loadPanelPrefs(): PanelPrefs {
  if (typeof window === 'undefined') {
    return { wideMode: false, panelWidth: PANEL_DEFAULT_WIDTH }
  }
  try {
    const raw = window.localStorage.getItem(PANEL_PREFS_KEY)
    if (!raw) return { wideMode: false, panelWidth: PANEL_DEFAULT_WIDTH }
    const parsed = JSON.parse(raw) as Partial<PanelPrefs>
    const width =
      typeof parsed.panelWidth === 'number'
        ? Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(parsed.panelWidth)))
        : PANEL_DEFAULT_WIDTH
    return {
      wideMode: Boolean(parsed.wideMode),
      panelWidth: width,
    }
  } catch {
    return { wideMode: false, panelWidth: PANEL_DEFAULT_WIDTH }
  }
}

function savePanelPrefs(prefs: PanelPrefs): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(PANEL_PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // Ignore storage quota errors for purely visual preferences.
  }
}

export function defaultAssistantSettings(): AssistantSettings {
  return {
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
    updatedAt: 0,
  }
}

export function resolveActiveBranchMessages(
  messages: readonly AssistantMessageRecord[],
  activeLeafId: string | null | undefined,
): AssistantMessageRecord[] {
  if (messages.length === 0) return []
  const byId = new Map(messages.map((m) => [m.id, m]))
  const targetLeaf =
    activeLeafId && byId.has(activeLeafId)
      ? activeLeafId
      : messages[messages.length - 1]!.id
  const chain: AssistantMessageRecord[] = []
  let cursor: string | null = targetLeaf
  let guard = 0
  while (cursor && guard <= messages.length) {
    guard += 1
    const msg = byId.get(cursor)
    if (!msg) break
    chain.push(msg)
    cursor = msg.parentId
  }
  chain.reverse()
  return chain
}

export function captureWorkbenchContext(): AssistantWorkspaceContextSnapshot {
  const wsState = workspace.state
  const connection = wsState.connections.find((c) => c.id === wsState.connectionId)
  const navSection = useNav.getState().section
  const profileUi = useProfileUi.getState()
  const selectedIds = [...profileUi.selected]
  const peekId = profileUi.peekId
  return {
    connectionId: wsState.connectionId ?? null,
    providerId: connection?.providerId ?? null,
    workspaceName: connection?.name ?? null,
    activeSection: navSection,
    selectedProfileIds: selectedIds.slice(0, ASSISTANT_MAX_SELECTED_PROFILES_IN_CONTEXT),
    selectedProfileTotal: selectedIds.length,
    activePeek: peekId ? { kind: 'profile', id: peekId } : null,
  }
}

function appendDeltaPart(
  parts: readonly AssistantMessagePart[],
  kind: 'text' | 'thinking',
  partId: string,
  delta: string,
): AssistantMessagePart[] {
  const next = parts.map((part) => {
    if (kind === 'text' && part.type === 'thinking' && !part.done) {
      return { ...part, done: true }
    }
    return part
  })
  const idx = next.findIndex((p) => p.type === kind && p.id === partId)
  if (idx >= 0) {
    const existing = next[idx]!
    if (existing.type === 'text' || existing.type === 'thinking') {
      next[idx] = { ...existing, text: existing.text + delta }
      return next
    }
  }
  if (kind === 'thinking') {
    next.push({ type: 'thinking', id: partId, text: delta, done: false })
  } else {
    next.push({ type: 'text', id: partId, text: delta })
  }
  return next
}

export function executeUiIntent(intent: AssistantUiIntent): void {
  switch (intent.intent) {
    case 'open_profile_peek': {
      const openPeek = () => {
        void useNav.getState().setSection('profiles').then((ok) => {
          if (ok) useProfileUi.getState().openPeek(intent.profileId)
        })
      }
      if (intent.connectionId && workspace.state.connectionId !== intent.connectionId) {
        void workspace.select(intent.connectionId).then(openPeek)
      } else {
        openPeek()
      }
      return
    }
    case 'open_sales_agent':
      if (intent.batchId) {
        try {
          navigateDetail({ kind: 'agent', id: intent.batchId })
          return
        } catch {
          // Fall through to opening the Sales Agent section directly.
        }
      }
      void useNav.getState().setSection('plugin:studio.sales-agent' as never)
      return
    case 'open_proxy_peek':
      void useNav.getState().setSection('proxies').then((ok) => {
        if (ok) useProxy.getState().openPeek(intent.proxyId)
      })
      return
    case 'open_settings_tab':
      void useNav.getState().openSettings(intent.tab as SettingsTab)
      return
    case 'navigate_section':
      if (intent.connectionId && workspace.state.connectionId !== intent.connectionId) {
        void workspace.select(intent.connectionId).then(() => {
          void useNav.getState().setSection(intent.section as never)
        })
      } else {
        void useNav.getState().setSection(intent.section as never)
      }
      return
  }
}

export interface StagedAssistantImage {
  attachmentId: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  previewUrl: string
  name?: string
  byteSize: number
}

export interface AssistantStoreState {
  open: boolean
  wideMode: boolean
  panelWidth: number
  initialized: boolean
  loading: boolean
  error: string | null
  nativeAvailable: boolean
  settings: AssistantSettings
  providers: AssistantProviderView[]
  mcpServers: AssistantMcpServerView[]
  mcpToolsByServer: Record<string, AssistantMcpToolDescriptor[]>
  sessions: AssistantSessionSummary[]
  activeSessionId: string | null
  messagesBySession: Record<string, AssistantMessageRecord[]>
  activeLeafBySession: Record<string, string | null>
  pendingApprovalsBySession: Record<string, AssistantApprovalRecord[]>
  activeRunId: string | null
  startingRun: boolean
  streamingSessionId: string | null
  streamingMessageId: string | null
  pendingPromptText: string | null
  selectedProviderOverride: string | null
  selectedModelOverride: string | null
  reasoningEffortOverride: AssistantReasoningEffort | null
  stagedMentions: AssistantEntityMention[]
  stagedImages: StagedAssistantImage[]
  contextAttached: boolean
  decidingApprovalIds: Record<string, boolean>
  resumingTakeoverIds: Record<string, boolean>

  setOpen(open: boolean): void
  toggleOpen(): void
  setWideMode(wide: boolean): void
  setPanelWidth(width: number): void
  openWithPrompt(prompt: string): void
  consumePendingPrompt(): string | null
  setModelOverride(providerId: string | null, modelId: string | null): void
  setReasoningOverride(effort: AssistantReasoningEffort | null): void
  setContextAttached(attached: boolean): void
  addStagedMention(mention: AssistantEntityMention): void
  removeStagedMention(kind: string, id: string): void
  clearStagedAttachments(): void
  attachImageFile(
    input: {
      mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
      dataBase64: string
      name?: string
      width?: number
      height?: number
    },
    api?: AssistantApi,
  ): Promise<AssistantAttachmentMeta | null>
  removeStagedImage(attachmentId: string): void
  decideApproval(
    input: AssistantApprovalDecisionInput,
    api?: AssistantApi,
  ): Promise<void>
  resumeTakeover(
    input: AssistantTakeoverResumeInput,
    api?: AssistantApi,
  ): Promise<void>
  clearError(): void

  bootstrap(api?: AssistantApi): Promise<void>
  refreshProvidersAndSettings(api?: AssistantApi): Promise<void>
  saveProvider(input: AssistantProviderSaveInput, api?: AssistantApi): Promise<AssistantProviderView>
  deleteProvider(providerId: string, api?: AssistantApi): Promise<void>
  saveMcpServer(
    input: AssistantMcpServerSaveInput,
    api?: AssistantApi,
  ): Promise<AssistantMcpServerView>
  deleteMcpServer(serverId: string, api?: AssistantApi): Promise<void>
  toggleMcpServer(
    serverId: string,
    enabled: boolean,
    api?: AssistantApi,
  ): Promise<AssistantMcpServerView>
  probeMcpServer(
    serverId: string,
    api?: AssistantApi,
  ): Promise<AssistantMcpProbeResult>
  saveSettings(input: AssistantSettingsSaveInput, api?: AssistantApi): Promise<AssistantSettings>
  clearHistory(api?: AssistantApi): Promise<void>

  createSession(
    opts?: { title?: string; scopeConnectionId?: string | null },
    api?: AssistantApi,
  ): Promise<AssistantSessionSummary | null>
  selectSession(sessionId: string, api?: AssistantApi): Promise<void>
  renameSession(sessionId: string, title: string, api?: AssistantApi): Promise<void>
  pinSession(sessionId: string, pinned: boolean, api?: AssistantApi): Promise<void>
  deleteSession(sessionId: string, api?: AssistantApi): Promise<void>

  sendMessage(
    text: string,
    opts?: { parentMessageId?: string | null },
    api?: AssistantApi,
  ): Promise<void>
  regenerateMessage(targetMessageId: string, api?: AssistantApi): Promise<void>
  cancelActiveRun(api?: AssistantApi): Promise<void>
  applyStreamEvent(event: AssistantEvent): void
}

const initialPrefs = loadPanelPrefs()

export const useAssistant = create<AssistantStoreState>((set, get) => ({
  open: false,
  wideMode: initialPrefs.wideMode,
  panelWidth: initialPrefs.panelWidth,
  initialized: false,
  loading: false,
  error: null,
  nativeAvailable: assistantApi.native,
  settings: defaultAssistantSettings(),
  providers: [],
  mcpServers: [],
  mcpToolsByServer: {},
  sessions: [],
  activeSessionId: null,
  messagesBySession: {},
  activeLeafBySession: {},
  pendingApprovalsBySession: {},
  activeRunId: null,
  startingRun: false,
  streamingSessionId: null,
  streamingMessageId: null,
  pendingPromptText: null,
  selectedProviderOverride: null,
  selectedModelOverride: null,
  reasoningEffortOverride: null,
  stagedMentions: [],
  stagedImages: [],
  contextAttached: true,
  decidingApprovalIds: {},
  resumingTakeoverIds: {},

  setOpen(open) {
    set({ open })
    if (open && !get().initialized) {
      void get().bootstrap()
    }
  },

  toggleOpen() {
    const next = !get().open
    get().setOpen(next)
  },

  setWideMode(wideMode) {
    set({ wideMode })
    savePanelPrefs({ wideMode, panelWidth: get().panelWidth })
  },

  setPanelWidth(width) {
    const clamped = Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)))
    set({ panelWidth: clamped })
    savePanelPrefs({ wideMode: get().wideMode, panelWidth: clamped })
  },

  openWithPrompt(prompt) {
    set({ open: true, pendingPromptText: prompt })
    if (!get().initialized) {
      void get().bootstrap()
    }
  },

  consumePendingPrompt() {
    const value = get().pendingPromptText
    if (value !== null) set({ pendingPromptText: null })
    return value
  },

  setModelOverride(providerId, modelId) {
    set({ selectedProviderOverride: providerId, selectedModelOverride: modelId })
  },

  setReasoningOverride(effort) {
    set({ reasoningEffortOverride: effort })
  },

  setContextAttached(contextAttached) {
    set({ contextAttached })
  },

  addStagedMention(mention) {
    set((state) => {
      if (
        state.stagedMentions.some((m) => m.kind === mention.kind && m.id === mention.id)
      ) {
        return state
      }
      return { stagedMentions: [...state.stagedMentions, mention] }
    })
  },

  removeStagedMention(kind, id) {
    set((state) => ({
      stagedMentions: state.stagedMentions.filter(
        (m) => !(m.kind === kind && m.id === id),
      ),
    }))
  },

  clearStagedAttachments() {
    set({ stagedMentions: [], stagedImages: [] })
  },

  async attachImageFile(input, api = assistantApi) {
    if (!api.native) {
      set({ error: '网页预览模式不支持保存图片附件' })
      return null
    }
    let sessionId = get().activeSessionId
    if (!sessionId) {
      const created = await get().createSession({}, api)
      if (!created) return null
      sessionId = created.id
    }
    try {
      const meta = await api.saveAttachment({
        sessionId,
        mimeType: input.mimeType,
        dataBase64: input.dataBase64,
        ...(input.name ? { name: input.name } : {}),
        ...(input.width ? { width: input.width } : {}),
        ...(input.height ? { height: input.height } : {}),
      })
      const previewUrl = `data:${meta.mimeType};base64,${input.dataBase64}`
      set((state) => ({
        stagedImages: [
          ...state.stagedImages,
          {
            attachmentId: meta.id,
            mimeType: meta.mimeType,
            previewUrl,
            ...(input.name ? { name: input.name } : {}),
            byteSize: meta.byteSize,
          },
        ],
      }))
      return meta
    } catch (error) {
      set({ error: formatAssistantError(error) })
      return null
    }
  },

  removeStagedImage(attachmentId) {
    set((state) => ({
      stagedImages: state.stagedImages.filter((img) => img.attachmentId !== attachmentId),
    }))
  },

  async decideApproval(input, api = assistantApi) {
    if (!api.native) return
    set((state) => ({
      decidingApprovalIds: { ...state.decidingApprovalIds, [input.approvalId]: true },
      error: null,
    }))
    try {
      const updated = await api.decideApproval(input)
      set((state) => {
        const list = state.pendingApprovalsBySession[updated.sessionId] ?? []
        const remaining = list.filter((a) => a.id !== updated.id)
        const nextDeciding = { ...state.decidingApprovalIds }
        delete nextDeciding[input.approvalId]
        return {
          decidingApprovalIds: nextDeciding,
          pendingApprovalsBySession: {
            ...state.pendingApprovalsBySession,
            [updated.sessionId]: remaining,
          },
          sessions: state.sessions.map((s) =>
            s.id === updated.sessionId
              ? { ...s, pendingApprovalCount: remaining.length }
              : s,
          ),
        }
      })
    } catch (error) {
      set((state) => {
        const nextDeciding = { ...state.decidingApprovalIds }
        delete nextDeciding[input.approvalId]
        return {
          decidingApprovalIds: nextDeciding,
          error: formatAssistantError(error),
        }
      })
    }
  },

  async resumeTakeover(input, api = assistantApi) {
    if (!api.native) return
    set((state) => ({
      resumingTakeoverIds: { ...state.resumingTakeoverIds, [input.takeoverId]: true },
      error: null,
    }))
    try {
      await api.resumeTakeover(input)
      const nextState = input.action === 'continue' ? 'resumed' : 'cancelled'
      set((state) => {
        const nextResuming = { ...state.resumingTakeoverIds }
        delete nextResuming[input.takeoverId]
        const nextMessagesBySession: Record<string, AssistantMessageRecord[]> = {}
        for (const [sid, list] of Object.entries(state.messagesBySession)) {
          nextMessagesBySession[sid] = list.map((msg) => ({
            ...msg,
            parts: msg.parts.map((part) =>
              part.type === 'takeover_ref' && part.takeoverId === input.takeoverId
                ? { ...part, state: nextState }
                : part,
            ),
          }))
        }
        return {
          resumingTakeoverIds: nextResuming,
          messagesBySession: nextMessagesBySession,
        }
      })
    } catch (error) {
      set((state) => {
        const nextResuming = { ...state.resumingTakeoverIds }
        delete nextResuming[input.takeoverId]
        return {
          resumingTakeoverIds: nextResuming,
          error: formatAssistantError(error),
        }
      })
    }
  },

  clearError() {
    set({ error: null })
  },

  async bootstrap(api = assistantApi) {
    if (!api.native) {
      set({ initialized: true, nativeAvailable: false, loading: false, error: null })
      return
    }
    set({ loading: true, error: null, nativeAvailable: true })
    try {
      const [settings, providers, mcpServers, sessions] = await Promise.all([
        api.getSettings(),
        api.listProviders(),
        api.listMcpServers(),
        api.listSessions(null),
      ])
      const activeId = get().activeSessionId ?? sessions[0]?.id ?? null
      set({
        initialized: true,
        loading: false,
        settings,
        providers,
        mcpServers,
        sessions,
        activeSessionId: activeId,
      })
      if (activeId) {
        await get().selectSession(activeId, api)
      }
    } catch (error) {
      set({
        initialized: true,
        loading: false,
        error: formatAssistantError(error),
      })
    }
  },

  async refreshProvidersAndSettings(api = assistantApi) {
    if (!api.native) return
    const [settings, providers, mcpServers] = await Promise.all([
      api.getSettings(),
      api.listProviders(),
      api.listMcpServers(),
    ])
    set({ settings, providers, mcpServers })
  },

  async saveProvider(input, api = assistantApi) {
    const saved = await api.saveProvider(input)
    const providers = await api.listProviders()
    set({ providers })
    return saved
  },

  async deleteProvider(providerId, api = assistantApi) {
    await api.deleteProvider(providerId)
    await get().refreshProvidersAndSettings(api)
  },

  async saveMcpServer(input, api = assistantApi) {
    const saved = await api.saveMcpServer(input)
    const mcpServers = await api.listMcpServers()
    set({ mcpServers })
    return saved
  },

  async deleteMcpServer(serverId, api = assistantApi) {
    await api.deleteMcpServer(serverId)
    const mcpServers = await api.listMcpServers()
    set((state) => {
      const nextTools = { ...state.mcpToolsByServer }
      delete nextTools[serverId]
      return { mcpServers, mcpToolsByServer: nextTools }
    })
  },

  async toggleMcpServer(serverId, enabled, api = assistantApi) {
    const updated = await api.toggleMcpServer(serverId, enabled)
    const mcpServers = await api.listMcpServers()
    set({ mcpServers })
    return updated
  },

  async probeMcpServer(serverId, api = assistantApi) {
    const result = await api.probeMcpServer(serverId)
    if (result.ok) {
      set((state) => ({
        mcpToolsByServer: {
          ...state.mcpToolsByServer,
          [serverId]: result.tools,
        },
      }))
    }
    return result
  },

  async saveSettings(input, api = assistantApi) {
    const settings = await api.saveSettings(input)
    set({ settings })
    return settings
  },

  async clearHistory(api = assistantApi) {
    await api.clearHistory()
    set({
      sessions: [],
      activeSessionId: null,
      messagesBySession: {},
      activeLeafBySession: {},
      pendingApprovalsBySession: {},
      activeRunId: null,
      startingRun: false,
      streamingSessionId: null,
      streamingMessageId: null,
      stagedMentions: [],
      stagedImages: [],
    })
  },

  async createSession(opts, api = assistantApi) {
    if (!api.native) return null
    const scopeConnectionId =
      opts?.scopeConnectionId !== undefined
        ? opts.scopeConnectionId
        : (workspace.state.connectionId ?? null)
    const created = await api.createSession({
      title: opts?.title ?? null,
      scopeConnectionId,
    })
    set((state) => ({
      sessions: [created, ...state.sessions],
      activeSessionId: created.id,
      messagesBySession: { ...state.messagesBySession, [created.id]: [] },
      activeLeafBySession: { ...state.activeLeafBySession, [created.id]: null },
      pendingApprovalsBySession: { ...state.pendingApprovalsBySession, [created.id]: [] },
      error: null,
    }))
    return created
  },

  async selectSession(sessionId, api = assistantApi) {
    set({ activeSessionId: sessionId, error: null })
    if (!api.native) return
    try {
      const detail = await api.getSessionMessages(sessionId)
      set((state) => {
        // Preserve live in-memory streaming message if this session is actively streaming.
        let nextMessages = detail.messages
        if (
          state.streamingSessionId === sessionId &&
          state.streamingMessageId
        ) {
          const liveMsg = (state.messagesBySession[sessionId] ?? []).find(
            (m) => m.id === state.streamingMessageId,
          )
          if (liveMsg) {
            const hasInDetail = nextMessages.some((m) => m.id === liveMsg.id)
            nextMessages = hasInDetail
              ? nextMessages.map((m) =>
                  m.id === liveMsg.id && liveMsg.parts.length >= m.parts.length
                    ? liveMsg
                    : m,
                )
              : [...nextMessages, liveMsg]
          }
        }
        return {
          sessions: state.sessions.some((s) => s.id === detail.session.id)
            ? state.sessions.map((s) =>
                s.id === detail.session.id ? detail.session : s,
              )
            : [detail.session, ...state.sessions],
          messagesBySession: {
            ...state.messagesBySession,
            [sessionId]: nextMessages,
          },
          activeLeafBySession: {
            ...state.activeLeafBySession,
            [sessionId]:
              state.streamingSessionId === sessionId && state.streamingMessageId
                ? state.streamingMessageId
                : detail.session.activeBranchLeafId,
          },
          pendingApprovalsBySession: {
            ...state.pendingApprovalsBySession,
            [sessionId]: detail.pendingApprovals,
          },
        }
      })
    } catch (error) {
      set({ error: formatAssistantError(error) })
    }
  },

  async renameSession(sessionId, title, api = assistantApi) {
    const updated = await api.renameSession(sessionId, title)
    set((state) => ({
      sessions: state.sessions.map((s) => (s.id === sessionId ? updated : s)),
    }))
  },

  async pinSession(sessionId, pinned, api = assistantApi) {
    const updated = await api.pinSession(sessionId, pinned)
    set((state) => ({
      sessions: [...state.sessions.map((s) => (s.id === sessionId ? updated : s))].sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt,
      ),
    }))
  },

  async deleteSession(sessionId, api = assistantApi) {
    await api.deleteSession(sessionId)
    set((state) => {
      const remaining = state.sessions.filter((s) => s.id !== sessionId)
      const nextActive =
        state.activeSessionId === sessionId
          ? (remaining[0]?.id ?? null)
          : state.activeSessionId
      const nextMessages = { ...state.messagesBySession }
      const nextLeaves = { ...state.activeLeafBySession }
      const nextApprovals = { ...state.pendingApprovalsBySession }
      delete nextMessages[sessionId]
      delete nextLeaves[sessionId]
      delete nextApprovals[sessionId]
      const isDeletedStreaming = state.streamingSessionId === sessionId
      return {
        sessions: remaining,
        activeSessionId: nextActive,
        messagesBySession: nextMessages,
        activeLeafBySession: nextLeaves,
        pendingApprovalsBySession: nextApprovals,
        ...(isDeletedStreaming
          ? {
              activeRunId: null,
              startingRun: false,
              streamingSessionId: null,
              streamingMessageId: null,
            }
          : {}),
      }
    })
    const nextId = get().activeSessionId
    if (nextId && !get().messagesBySession[nextId]) {
      await get().selectSession(nextId, api)
    }
  },

  async sendMessage(text, opts, api = assistantApi) {
    const clean = text.trim()
    const stagedMentions = get().stagedMentions
    const stagedImages = get().stagedImages
    if (!clean && stagedImages.length === 0) return
    if (get().activeRunId !== null || get().startingRun) return
    if (!api.native) {
      set({
        error: 'AI 助手仅在 Raccoon 原生桌面端可用，网页预览不调用本地存储或模型接口',
      })
      return
    }
    set({ error: null, startingRun: true })
    let sessionId = get().activeSessionId
    if (!sessionId) {
      const created = await get().createSession({}, api)
      if (!created) {
        set({ startingRun: false })
        return
      }
      sessionId = created.id
    }

    const state = get()
    const parentMessageId =
      opts?.parentMessageId !== undefined
        ? opts.parentMessageId
        : (state.activeLeafBySession[sessionId] ?? null)

    const bufferedEvents: AssistantEvent[] = []
    let runReady = false

    try {
      const response = await api.startRun(
        {
          sessionId,
          parentMessageId,
          text: clean,
          ...(stagedMentions.length > 0 ? { mentions: stagedMentions } : {}),
          ...(stagedImages.length > 0
            ? { attachmentIds: stagedImages.map((img) => img.attachmentId) }
            : {}),
          providerId: state.selectedProviderOverride ?? state.settings.primaryProviderId,
          modelId: state.selectedModelOverride ?? state.settings.primaryModelId,
          reasoningEffort:
            state.reasoningEffortOverride ?? state.settings.reasoningEffort,
          ...(state.contextAttached ? { context: captureWorkbenchContext() } : {}),
        },
        (event) => {
          if (!runReady) {
            bufferedEvents.push(event)
            return
          }
          get().applyStreamEvent(event)
        },
      )

      const now = Date.now()
      const userParts: AssistantMessagePart[] = [
        ...stagedMentions.map(
          (mention, idx): AssistantMessagePart => ({
            type: 'entity_mention',
            id: `${response.userMessageId}-m-${idx}`,
            mention,
          }),
        ),
        ...stagedImages.map(
          (img, idx): AssistantMessagePart => ({
            type: 'image_ref',
            id: `${response.userMessageId}-img-${idx}`,
            attachmentId: img.attachmentId,
            mimeType: img.mimeType,
            ...(img.name ? { name: img.name } : {}),
          }),
        ),
        ...(clean
          ? [
              {
                type: 'text' as const,
                id: `${response.userMessageId}-text`,
                text: clean,
              },
            ]
          : []),
      ]
      const userRecord: AssistantMessageRecord = {
        id: response.userMessageId,
        sessionId,
        parentId: parentMessageId,
        role: 'user',
        parts: userParts,
        status: 'completed',
        createdAt: now,
      }
      const assistantRecord: AssistantMessageRecord = {
        id: response.assistantMessageId,
        sessionId,
        parentId: response.userMessageId,
        role: 'assistant',
        parts: [],
        modelId: state.selectedModelOverride ?? state.settings.primaryModelId,
        status: 'streaming',
        createdAt: now + 1,
      }

      set((prev) => ({
        activeRunId: response.runId,
        startingRun: false,
        streamingSessionId: sessionId,
        streamingMessageId: response.assistantMessageId,
        stagedMentions: [],
        stagedImages: [],
        messagesBySession: {
          ...prev.messagesBySession,
          [sessionId]: [
            ...(prev.messagesBySession[sessionId] ?? []),
            userRecord,
            assistantRecord,
          ],
        },
        activeLeafBySession: {
          ...prev.activeLeafBySession,
          [sessionId]: response.assistantMessageId,
        },
        sessions: prev.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                messageCount: s.messageCount + 2,
                activeBranchLeafId: response.assistantMessageId,
                updatedAt: now,
              }
            : s,
        ),
      }))

      runReady = true
      for (const earlyEvent of bufferedEvents) {
        get().applyStreamEvent(earlyEvent)
      }
    } catch (error) {
      set({ startingRun: false, error: formatAssistantError(error) })
    }
  },

  async regenerateMessage(targetMessageId, api = assistantApi) {
    const sessionId = get().activeSessionId
    if (!sessionId || !api.native) return
    if (get().activeRunId !== null || get().startingRun) return
    set({ error: null, startingRun: true })
    const state = get()
    const bufferedEvents: AssistantEvent[] = []
    let runReady = false
    try {
      const response = await api.regenerateRun(
        {
          sessionId,
          targetMessageId,
          providerId: state.selectedProviderOverride ?? state.settings.primaryProviderId,
          modelId: state.selectedModelOverride ?? state.settings.primaryModelId,
          reasoningEffort:
            state.reasoningEffortOverride ?? state.settings.reasoningEffort,
          context: captureWorkbenchContext(),
        },
        (event) => {
          if (!runReady) {
            bufferedEvents.push(event)
            return
          }
          get().applyStreamEvent(event)
        },
      )
      const now = Date.now()
      const assistantRecord: AssistantMessageRecord = {
        id: response.assistantMessageId,
        sessionId,
        parentId: response.userMessageId,
        role: 'assistant',
        parts: [],
        modelId: state.selectedModelOverride ?? state.settings.primaryModelId,
        status: 'streaming',
        createdAt: now,
      }
      set((prev) => ({
        activeRunId: response.runId,
        startingRun: false,
        streamingSessionId: sessionId,
        streamingMessageId: response.assistantMessageId,
        messagesBySession: {
          ...prev.messagesBySession,
          [sessionId]: [...(prev.messagesBySession[sessionId] ?? []), assistantRecord],
        },
        activeLeafBySession: {
          ...prev.activeLeafBySession,
          [sessionId]: response.assistantMessageId,
        },
      }))

      runReady = true
      for (const earlyEvent of bufferedEvents) {
        get().applyStreamEvent(earlyEvent)
      }
    } catch (error) {
      set({ startingRun: false, error: formatAssistantError(error) })
    }
  },

  async cancelActiveRun(api = assistantApi) {
    const runId = get().activeRunId
    if (!runId || !api.native) return
    try {
      await api.cancelRun(runId)
    } catch (error) {
      set({ error: formatAssistantError(error) })
    }
  },

  applyStreamEvent(event) {
    set((state) => {
      const sessionId =
        event.type === 'run_started' ? event.sessionId : state.streamingSessionId
      const messageId =
        event.type === 'run_started' ? event.messageId : state.streamingMessageId
      if (!sessionId || !messageId) return state
      const list = state.messagesBySession[sessionId] ?? []

      const updateMsg = (
        updater: (msg: AssistantMessageRecord) => AssistantMessageRecord,
      ): AssistantMessageRecord[] =>
        list.map((msg) => (msg.id === messageId ? updater(msg) : msg))

      switch (event.type) {
        case 'run_started':
          return {
            activeRunId: state.activeRunId ?? event.runId,
            streamingSessionId: state.streamingSessionId ?? event.sessionId,
            streamingMessageId: state.streamingMessageId ?? event.messageId,
          }
        case 'thinking_delta':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: appendDeltaPart(msg.parts, 'thinking', event.partId, event.delta),
              })),
            },
          }
        case 'text_delta':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: appendDeltaPart(msg.parts, 'text', event.partId, event.delta),
              })),
            },
          }
        case 'tool_call_start':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: [
                  ...msg.parts.map((part) =>
                    part.type === 'thinking' ? { ...part, done: true } : part,
                  ),
                  {
                    type: 'tool_call',
                    id: `tc-${event.toolCallId}`,
                    toolCallId: event.toolCallId,
                    toolName: event.toolName,
                    source: event.source,
                    ...(event.riskLevel ? { riskLevel: event.riskLevel } : {}),
                    displayArgs: event.displayArgs,
                    state: 'running',
                  },
                ],
              })),
            },
          }
        case 'approval_required': {
          const existing = state.pendingApprovalsBySession[sessionId] ?? []
          const nextApprovals = existing.some((a) => a.id === event.approval.id)
            ? existing
            : [...existing, event.approval]
          return {
            pendingApprovalsBySession: {
              ...state.pendingApprovalsBySession,
              [sessionId]: nextApprovals,
            },
            sessions: state.sessions.map((s) =>
              s.id === sessionId
                ? { ...s, pendingApprovalCount: nextApprovals.length }
                : s,
            ),
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: [
                  ...msg.parts.map((part) =>
                    part.type === 'tool_call' &&
                    part.toolCallId === event.approval.toolCallId
                      ? { ...part, state: 'awaiting_approval' as const }
                      : part,
                  ),
                  {
                    type: 'approval_ref',
                    id: `ap-${event.approval.id}`,
                    approvalId: event.approval.id,
                  },
                ],
              })),
            },
          }
        }
        case 'tool_call_result':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: msg.parts.map((part) => {
                  if (
                    part.type === 'tool_call' &&
                    part.toolCallId === event.toolCallId
                  ) {
                    const nextState =
                      event.outcome === 'ok'
                        ? ('completed' as const)
                        : event.outcome === 'denied'
                          ? ('denied' as const)
                          : event.outcome === 'cancelled'
                            ? ('cancelled' as const)
                            : ('error' as const)
                    return {
                      ...part,
                      state: nextState,
                      summary: event.summary,
                      detail: event.detail,
                      durationMs: event.durationMs,
                    }
                  }
                  return part
                }),
              })),
            },
          }
        case 'ui_intent':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: [
                  ...msg.parts,
                  {
                    type: 'ui_intent',
                    id: `ui-${Date.now()}-${msg.parts.length}`,
                    intent: event.intent,
                  },
                ],
              })),
            },
          }
        case 'human_takeover_required':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                parts: [
                  ...msg.parts,
                  {
                    type: 'takeover_ref',
                    id: `tk-${event.takeoverId}`,
                    takeoverId: event.takeoverId,
                    profileId: event.profileId,
                    connectionId: event.connectionId,
                    reason: event.reason,
                    ...(event.url ? { url: event.url } : {}),
                    state: 'pending',
                  },
                ],
              })),
            },
          }
        case 'usage':
          return {
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                usage: event.usage,
              })),
            },
          }
        case 'run_finished':
          return {
            activeRunId: state.activeRunId === event.runId ? null : state.activeRunId,
            streamingSessionId:
              state.activeRunId === event.runId ? null : state.streamingSessionId,
            streamingMessageId:
              state.activeRunId === event.runId ? null : state.streamingMessageId,
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                status: 'completed',
                parts: msg.parts.map((part) =>
                  part.type === 'thinking' ? { ...part, done: true } : part,
                ),
              })),
            },
            sessions: event.sessionTitle
              ? state.sessions.map((s) =>
                  s.id === sessionId ? { ...s, title: event.sessionTitle! } : s,
                )
              : state.sessions,
          }
        case 'run_cancelled': {
          const remainingApprovals = (
            state.pendingApprovalsBySession[sessionId] ?? []
          ).filter((a) => a.runId !== event.runId)
          return {
            activeRunId: state.activeRunId === event.runId ? null : state.activeRunId,
            streamingSessionId:
              state.activeRunId === event.runId ? null : state.streamingSessionId,
            streamingMessageId:
              state.activeRunId === event.runId ? null : state.streamingMessageId,
            pendingApprovalsBySession: {
              ...state.pendingApprovalsBySession,
              [sessionId]: remainingApprovals,
            },
            sessions: state.sessions.map((s) =>
              s.id === sessionId
                ? { ...s, pendingApprovalCount: remainingApprovals.length }
                : s,
            ),
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                status: 'cancelled',
                errorMessage: event.reason,
                parts: msg.parts.map((part) => {
                  if (part.type === 'thinking') return { ...part, done: true }
                  if (
                    part.type === 'tool_call' &&
                    (part.state === 'running' || part.state === 'awaiting_approval')
                  ) {
                    return { ...part, state: 'cancelled' as const }
                  }
                  if (part.type === 'takeover_ref' && part.state === 'pending') {
                    return { ...part, state: 'cancelled' as const }
                  }
                  return part
                }),
              })),
            },
          }
        }
        case 'run_error': {
          const remainingApprovals = (
            state.pendingApprovalsBySession[sessionId] ?? []
          ).filter((a) => a.runId !== event.runId)
          return {
            activeRunId: state.activeRunId === event.runId ? null : state.activeRunId,
            streamingSessionId:
              state.activeRunId === event.runId ? null : state.streamingSessionId,
            streamingMessageId:
              state.activeRunId === event.runId ? null : state.streamingMessageId,
            error: event.message,
            pendingApprovalsBySession: {
              ...state.pendingApprovalsBySession,
              [sessionId]: remainingApprovals,
            },
            sessions: state.sessions.map((s) =>
              s.id === sessionId
                ? { ...s, pendingApprovalCount: remainingApprovals.length }
                : s,
            ),
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: updateMsg((msg) => ({
                ...msg,
                status: 'error',
                errorMessage: event.message,
                parts: msg.parts.map((part) => {
                  if (part.type === 'thinking') return { ...part, done: true }
                  if (
                    part.type === 'tool_call' &&
                    (part.state === 'running' || part.state === 'awaiting_approval')
                  ) {
                    return { ...part, state: 'error' as const }
                  }
                  if (part.type === 'takeover_ref' && part.state === 'pending') {
                    return { ...part, state: 'cancelled' as const }
                  }
                  return part
                }),
              })),
            },
          }
        }
        default:
          return state
      }
    })
  },
}))
