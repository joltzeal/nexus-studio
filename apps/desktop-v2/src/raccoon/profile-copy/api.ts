import {
  BrowserWindowSchema,
  CopyPlanSchema,
  ExecuteCopyProfileInputSchema,
  PrepareCopyProfileInputSchema,
  type BrowserWindow,
  type CopyPlan,
  type ExecuteCopyProfileInput,
  type PrepareCopyProfileInput,
} from '@nexus/contracts/browser'
import { nativeApi, nativeError } from '../api'

export async function prepareNativeProfileCopy(
  input: PrepareCopyProfileInput,
): Promise<CopyPlan> {
  try {
    const request = PrepareCopyProfileInputSchema.parse(input)
    const value = await nativeApi.call('browser_window_copy_prepare', { input: request })
    const parsed = CopyPlanSchema.safeParse(value)
    if (!parsed.success) throw new Error('复制方案返回格式无效')
    return parsed.data
  } catch (cause) {
    throw nativeError(cause)
  }
}

export async function executeNativeProfileCopy(
  input: ExecuteCopyProfileInput,
): Promise<BrowserWindow> {
  try {
    const request = ExecuteCopyProfileInputSchema.parse(input)
    const value = await nativeApi.call('browser_window_copy', { input: request })
    const parsed = BrowserWindowSchema.safeParse(value)
    if (!parsed.success) throw new Error('目标 Profile 返回格式无效')
    return parsed.data
  } catch (cause) {
    throw nativeError(cause)
  }
}
