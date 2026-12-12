import { create } from 'zustand'
import type {
  PaymentGateway,
  PaymentProfileVerifyResult,
  PaymentProxyVerifyResult,
} from '@nexus/contracts/browser'
import { t } from '../../shared/i18n'
import { nativeError } from '../api'
import { workspace } from '../store'
import { verifyPaymentProfile, verifyPaymentProxies } from './api'

export type PaymentVerifyTarget =
  | { kind: 'proxies'; proxyIds: string[] }
  | { kind: 'profile'; connectionId: string; profileId: string }

export type PaymentVerifyMode = 'fast' | 'live'

type PaymentVerifyState = {
  open: boolean
  target: PaymentVerifyTarget | null
  gateway: PaymentGateway
  mode: PaymentVerifyMode
  loading: boolean
  error: string | null
  proxyResults: PaymentProxyVerifyResult[] | null
  profileResult: PaymentProfileVerifyResult | null
  requestSeq: number
  openForProxies: (proxyIds: string[]) => void
  openForProfile: (profileId: string, connectionId?: string) => void
  close: () => void
  setGateway: (gateway: PaymentGateway) => void
  setMode: (mode: PaymentVerifyMode) => void
  runVerify: (override?: { gateway?: PaymentGateway; mode?: PaymentVerifyMode }) => Promise<void>
}

export const usePaymentVerifyStore = create<PaymentVerifyState>((set, get) => ({
  open: false,
  target: null,
  gateway: 'stripe',
  mode: 'fast',
  loading: false,
  error: null,
  proxyResults: null,
  profileResult: null,
  requestSeq: 0,

  openForProxies: (proxyIds) => {
    const unique = Array.from(new Set(proxyIds.filter(Boolean)))
    if (unique.length === 0) return
    set({
      open: true,
      target: { kind: 'proxies', proxyIds: unique },
      mode: 'fast',
      loading: false,
      error: null,
      proxyResults: null,
      profileResult: null,
    })
    void get().runVerify({ mode: 'fast' })
  },

  openForProfile: (profileId, connectionId) => {
    const resolvedConnectionId = connectionId ?? workspace.state.connectionId
    if (!profileId || !resolvedConnectionId) return
    set({
      open: true,
      target: { kind: 'profile', connectionId: resolvedConnectionId, profileId },
      mode: 'fast',
      loading: false,
      error: null,
      proxyResults: null,
      profileResult: null,
    })
    void get().runVerify({ mode: 'fast' })
  },

  close: () =>
    set((s) => ({
      open: false,
      loading: false,
      requestSeq: s.requestSeq + 1,
    })),

  setGateway: (gateway) => set({ gateway }),
  setMode: (mode) => set({ mode }),

  runVerify: async (override) => {
    const state = get()
    const target = state.target
    if (!target) return
    const gateway = override?.gateway ?? state.gateway
    const mode = target.kind === 'proxies' ? 'fast' : (override?.mode ?? state.mode)
    const seq = state.requestSeq + 1
    set({
      gateway,
      mode,
      loading: true,
      error: null,
      requestSeq: seq,
    })

    try {
      if (target.kind === 'proxies') {
        if (target.proxyIds.length > 50) {
          throw new Error(t('raccoon.paymentVerify.tooManyProxies', { max: 50 }))
        }
        const results = await verifyPaymentProxies(target.proxyIds, gateway)
        if (get().requestSeq !== seq) return
        set({ loading: false, proxyResults: results, profileResult: null })
      } else {
        const result = await verifyPaymentProfile({
          connectionId: target.connectionId,
          profileId: target.profileId,
          gateway,
          mode,
        })
        if (get().requestSeq !== seq) return
        set({ loading: false, profileResult: result, proxyResults: null })
      }
    } catch (cause) {
      if (get().requestSeq !== seq) return
      set({
        loading: false,
        error: nativeError(cause).message,
      })
    }
  },
}))

export function openPaymentVerifyProxies(proxyIds: string[]): void {
  usePaymentVerifyStore.getState().openForProxies(proxyIds)
}

export function openPaymentVerifyProfile(profileId: string, connectionId?: string): void {
  usePaymentVerifyStore.getState().openForProfile(profileId, connectionId)
}
