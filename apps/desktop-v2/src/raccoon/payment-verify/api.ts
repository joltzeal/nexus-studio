import {
  PaymentProfileVerifyResultSchema,
  PaymentProxyVerifyResultSchema,
  type PaymentGateway,
  type PaymentProfileVerifyResult,
  type PaymentProxyVerifyResult,
} from '@nexus/contracts/browser'
import { nativeApi } from '../api'

export async function verifyPaymentProxies(
  proxyIds: string[],
  gateway: PaymentGateway,
): Promise<PaymentProxyVerifyResult[]> {
  const res = await nativeApi.call('browser_payment_verify_proxies', {
    proxyIds,
    gateway,
  })
  return PaymentProxyVerifyResultSchema.array().parse(res)
}

export async function verifyPaymentProfile(input: {
  connectionId: string
  profileId: string
  gateway: PaymentGateway
  mode: 'fast' | 'live'
}): Promise<PaymentProfileVerifyResult> {
  const res = await nativeApi.call('browser_payment_verify_profile', {
    connectionId: input.connectionId,
    profileId: input.profileId,
    gateway: input.gateway,
    mode: input.mode,
  })
  return PaymentProfileVerifyResultSchema.parse(res)
}
