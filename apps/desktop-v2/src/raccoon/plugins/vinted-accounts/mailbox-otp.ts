import type { MailFolder, MailMessage } from '../email/model.ts'

const VINTED_NOREPLY_SENDER = /^no-?reply@vinted\.[a-z]{2,10}(?:\.[a-z]{2,3})?$/
const VINTED_VERIFY_ACTION_SUBJECT =
  /\b(?:verify|confirm|verifie[rz]?|confirme[rz]?|bestatige|verifiziere|verifica|conferma|zweryfikuj|potwierdz|verifieer|bevestig|patvirtink)\b.*\b(?:e-?mail(?:\s*address|adres)?|correo|pa\w*|account|compte|konto|cuenta|login|connexion)\b/
const VINTED_VERIFY_CODE_SUBJECT =
  /\b(?:(?:verification|verificatie|verifizierung\w*|bestatigung\w*|weryfikac\w*|patvirtinimo|confirmation|security|login)\s*code|code\s+de\s+(?:verification|confirmation|securite)|codigo\s+de\s+(?:verificacion|confirmacion|seguridad)|codice\s+di\s+(?:verifica|conferma|sicurezza)|kod\s+(?:weryfikacyjny|potwierdzajacy|bezpieczenstwa))\b/

export function isVintedVerificationSubject(rawSubject: string): boolean {
  const normalized = rawSubject
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[.!?:]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!normalized) return false
  return (
    VINTED_VERIFY_ACTION_SUBJECT.test(normalized) ||
    VINTED_VERIFY_CODE_SUBJECT.test(normalized)
  )
}

export function isVintedVerificationMessage(
  message: Pick<MailMessage, 'from' | 'subject'>,
): boolean {
  const sender = message.from.address.trim().toLowerCase()
  return VINTED_NOREPLY_SENDER.test(sender) && isVintedVerificationSubject(message.subject)
}

export function extractSixDigitEmailCode(body: string): string | null {
  return /(?:^|[^\d])(\d{6})(?!\d)/.exec(body)?.[1] ?? null
}

export type MailboxOtpReaderApi = {
  getMailbox: (id: string) => Promise<{ id: string; email: string; enabled: boolean }>
  listMessages: (input: {
    accountId: string
    expectedEmail: string
    folder: MailFolder
  }) => Promise<{ items: MailMessage[] }>
  getMessage: (input: {
    accountId: string
    expectedEmail: string
    folder: MailFolder
    messageId: string
  }) => Promise<{ body: string; truncated: boolean }>
}

export async function readLinkedMailboxOtp(
  email: MailboxOtpReaderApi,
  linked: { mailboxId: string; email: string },
  now: () => Date = () => new Date(),
): Promise<{
  channel: 'email'
  code: string | null
  body: string
  truncated: boolean
  fetchedAt: string
}> {
  const current = await email.getMailbox(linked.mailboxId)
  if (
    current.id !== linked.mailboxId ||
    current.email.trim().toLowerCase() !== linked.email.trim().toLowerCase() ||
    !current.enabled
  ) {
    throw new Error('关联邮箱已变化或暂停，请重新关联。')
  }
  const folders: readonly MailFolder[] = ['inbox', 'junkemail']
  const pages = await Promise.all(
    folders.map(async (folder) => ({
      folder,
      page: await email.listMessages({
        accountId: current.id,
        expectedEmail: current.email,
        folder,
      }),
    })),
  )
  const candidates = pages
    .flatMap(({ folder, page }) =>
      page.items
        .filter((item) => isVintedVerificationMessage(item))
        .map((item) => ({
          folder,
          item,
          timestamp: item.receivedAt ? Date.parse(item.receivedAt) : Number.NEGATIVE_INFINITY,
        })),
    )
    .sort((left, right) => right.timestamp - left.timestamp)
    .slice(0, 4)

  const fetchedAt = now().toISOString()
  if (candidates.length === 0) {
    return {
      channel: 'email',
      code: null,
      body: '',
      truncated: false,
      fetchedAt,
    }
  }

  let fallbackDetail: { body: string; truncated: boolean } | null = null
  for (const candidate of candidates) {
    const detail = await email.getMessage({
      accountId: current.id,
      expectedEmail: current.email,
      folder: candidate.folder,
      messageId: candidate.item.id,
    })
    fallbackDetail ??= detail
    const code = extractSixDigitEmailCode(detail.body)
    if (code !== null) {
      return {
        channel: 'email',
        code,
        body: detail.body,
        truncated: detail.truncated,
        fetchedAt,
      }
    }
  }

  return {
    channel: 'email',
    code: null,
    body: fallbackDetail?.body ?? '',
    truncated: fallbackDetail?.truncated ?? false,
    fetchedAt,
  }
}
