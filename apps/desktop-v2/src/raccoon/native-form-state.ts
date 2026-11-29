import { create } from 'zustand'
import type { BrowserProfileTemplate } from '@nexus/contracts/browser'

type NativeFormState = {
  connectionId: string | null
  operationId: string
  kernelVersion: string
  startUrl: string
  initialStartUrl: string
  extraLaunchArgs: string
  initialExtraLaunchArgs: string
  templates: BrowserProfileTemplate[]
  selectedTemplateId: string
  kernelPreparing: boolean
  loading: boolean
  error: string | null
}

export const useNativeForm = create<NativeFormState>(() => ({
  connectionId: null,
  operationId: '',
  kernelVersion: '',
  startUrl: '',
  initialStartUrl: '',
  extraLaunchArgs: '',
  initialExtraLaunchArgs: '',
  templates: [],
  selectedTemplateId: '',
  kernelPreparing: false,
  loading: false,
  error: null,
}))

/** Whether the start page differs from the one this form opened with. */
export function nativeStartUrlDirty(
  state: Pick<NativeFormState, 'startUrl' | 'initialStartUrl'> = useNativeForm.getState(),
): boolean {
  return state.startUrl.trim() !== state.initialStartUrl.trim()
}

/** The start page is now stored as typed: no longer a reason to save the form. */
export function settleNativeStartUrl() {
  const startUrl = useNativeForm.getState().startUrl.trim()
  useNativeForm.setState({ startUrl, initialStartUrl: startUrl })
}

/** Whether the per-Profile launch arguments differ from the opened form. */
export function nativeExtraLaunchArgsDirty(
  state: Pick<
    NativeFormState,
    'extraLaunchArgs' | 'initialExtraLaunchArgs'
  > = useNativeForm.getState(),
): boolean {
  return state.extraLaunchArgs.trim() !== state.initialExtraLaunchArgs.trim()
}

/** The launch arguments are stored as typed: no longer a reason to save. */
export function settleNativeExtraLaunchArgs() {
  const extraLaunchArgs = useNativeForm.getState().extraLaunchArgs.trim()
  useNativeForm.setState({
    extraLaunchArgs,
    initialExtraLaunchArgs: extraLaunchArgs,
  })
}
