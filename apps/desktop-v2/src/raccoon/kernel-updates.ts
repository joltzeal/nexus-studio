import { useSyncExternalStore } from 'react'
import { nativeApi } from './api.ts'
import {
  KernelAutoUpdater,
  type KernelProvider,
  type KernelUpdateSnapshot,
} from './kernel-update.ts'

export const kernelUpdates = new KernelAutoUpdater(nativeApi)

export function useKernelUpdate(provider: KernelProvider): KernelUpdateSnapshot {
  return useSyncExternalStore(kernelUpdates.subscribe, () =>
    kernelUpdates.snapshot(provider),
  )
}
