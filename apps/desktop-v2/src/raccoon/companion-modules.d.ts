// Ambient TypeScript declarations for Companion browser extension ES modules tested in Vitest.
declare module '*/extensions/raccoon-companion/who/infer.mjs' {
  export function nationality(input: Record<string, unknown>): { cc: string; from: string[] } | null
  export function device(
    ua?: string,
    hi?: Record<string, unknown>,
    touch?: number,
  ): { os: string | null; osv: string; kind: string; model: string }
  export function browser(
    ua?: string,
    brands?: Array<{ brand: string; version: string }>,
  ): { name: string | null; v: string }
  export function checks(input: Record<string, unknown>): Record<string, [string, string, Record<string, unknown>] | null>
  export function grade(
    res: Record<string, [string, string, Record<string, unknown>] | null>,
    ids?: string[],
  ): { grade: string; score: number }
  export function keystrokeStats(pairs: Array<[number, number]>): {
    keys: number
    held: number
    gap: number
    pattern: string
  }
  export function macOf(ip: string): string | null
  export function netKind(asn?: number | null, org?: string | null): string
  export function physicalScreen(
    w: number,
    h: number,
    dpr: number,
    viewport?: { w: number; h: number },
  ): [number, number]
  export function splitOf(
    exits: Array<[string, string]>,
  ): { a: string; b: string; ipA: string; ipB: string; n: number } | null
  export function v6Type(ips: string[]): string | null
}

declare module '*/extensions/raccoon-companion/who/models.mjs' {
  export function appleModel(input: Record<string, unknown>): { name?: string; list?: string[] } | null
  export function batteryReading(b: Record<string, unknown>): {
    level: number
    charging: boolean
    chargingTime: number
  } | null
  export function pcKind(input: Record<string, unknown>): string | null
}

declare module '*/extensions/raccoon-companion/who/exif.mjs' {
  export function exifOf(
    bytes: Uint8Array,
  ): { cam?: string; time?: string; lat?: number; lon?: number; soft?: string } | null
}

declare module '*/extensions/raccoon-companion/who/regions.mjs' {
  export const TW: Record<string, string>
  export function flagCode(cc: string): string
  export function flagEmoji(cc: string): string
}

declare module '*/extensions/raccoon-companion/who/sniffers.mjs' {
  export const GROUPS: Array<[string, Array<{ id: string; m: string; s?: number; note?: number }>]>
  export const SNIFFERS: Array<{ id: string; m: string; s?: number; note?: number }>
  export const CHECKS: string[]
  export const PROTO: string[]
}

declare module '*/extensions/raccoon-companion/who/who-engine.mjs' {
  export function createWhoController(options?: {
    rpc?: (method: string, params?: Record<string, unknown>) => Promise<unknown>
    getSnapshot?: () => Record<string, unknown> | null
    resolveAssetUrl?: (rel: string) => string
  }): {
    state: {
      completed: boolean
      doneIds: Set<string>
      checks: Record<string, { level: string; counted: boolean; text: string }>
      rows: Record<string, { text: string; na?: boolean }>
      grade: { grade: string; score: number } | null
      targetChecklist: { targetCC: string; left: number } | null
    }
    run: () => Promise<void>
    runTrackers: () => Promise<void>
    evaluateTyping: (pairs: Array<[number, number]>, pasted: boolean) => string
    setTargetCC: (cc: string) => void
    setScene: (scene: 'all' | 'priv') => void
    toggleMask: () => void
    asText: () => string
    exportData: () => { readings: unknown[]; profile: string | null }
    forgetHistory: () => Promise<void>
    detachAgentListeners: () => void
  }
}

declare module '*/extensions/raccoon-companion/who/who-panel.mjs' {
  export function mountWhoPanel(
    container: HTMLElement,
    controller: unknown,
    options?: {
      mode?: 'page' | 'sidepanel'
      onCopy?: (text: string, label?: string) => void | Promise<void>
      onToast?: (msg: string) => void
      modalRoot?: HTMLElement | null
    },
  ): { rerender: () => void; destroy: () => void }
}

declare module '*/extensions/raccoon-companion/payment/payment-panel.mjs' {
  export function createPaymentController(options?: {
    rpc?: (method: string, params?: Record<string, unknown>) => Promise<unknown>
    getSnapshot?: () => Record<string, unknown> | null
  }): {
    setGateway: (gw: 'stripe' | 'paypal' | 'all') => void
    setMode: (mode: 'fast' | 'live') => void
    verify: (overrides?: { gateway?: string; mode?: string }) => Promise<unknown>
    formatReportText: () => string
  }
  export function mountPaymentPanel(
    container: HTMLElement,
    controller: unknown,
    options?: {
      mode?: 'page' | 'sidepanel'
      onCopy?: (text: string, label?: string) => void | Promise<void>
    },
  ): { rerender: () => void; destroy: () => void }
}
