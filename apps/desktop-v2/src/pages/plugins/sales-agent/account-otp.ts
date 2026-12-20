import { emailApi } from '../../../raccoon/plugins/email/api'
import type { MailFolder, MailMessage } from '../../../raccoon/plugins/email/model'

const VERIFY_SUBJECT =
  /\b(?:verify|confirm|verification|confirmation|security|login|code|otp|pin|verifie[rz]?|confirme[rz]?|codigo|codice|kod|bestatig\w*)\b/i

function extractSixDigitCode(text: string): string | null {
  return /(?:^|[^\d])(\d{6})(?!\d)/.exec(text)?.[1] ?? /(?:^|[^\d])(\d{4,8})(?!\d)/.exec(text)?.[1] ?? null
}

function isLikelyVerificationMessage(message: MailMessage): boolean {
  const sender = message.from.address.trim().toLowerCase()
  return (
    /no-?reply|verify|security|vinted|poshmark|depop|mercari|ebay|grailed/.test(sender) ||
    VERIFY_SUBJECT.test(message.subject)
  )
}

export async function fetchLinkedMailboxOtp(linked: {
  mailboxId: string
  email: string
}): Promise<{
  code: string | null
  body: string
  subject: string
  fetchedAt: string
}> {
  const current = await emailApi.getMailbox(linked.mailboxId)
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
      page: await emailApi.listMessages({
        accountId: current.id,
        expectedEmail: current.email,
        folder,
      }),
    })),
  )
  const candidates = pages
    .flatMap(({ folder, page }) =>
      page.items
        .filter(isLikelyVerificationMessage)
        .map((item) => ({
          folder,
          item,
          timestamp: item.receivedAt ? Date.parse(item.receivedAt) : Number.NEGATIVE_INFINITY,
        })),
    )
    .sort((left, right) => right.timestamp - left.timestamp)
    .slice(0, 4)

  const fetchedAt = new Date().toISOString()
  for (const candidate of candidates) {
    const detail = await emailApi.getMessage({
      accountId: current.id,
      expectedEmail: current.email,
      folder: candidate.folder,
      messageId: candidate.item.id,
    })
    const code =
      extractSixDigitCode(candidate.item.subject) ?? extractSixDigitCode(detail.body)
    if (code) {
      return {
        code,
        body: detail.body.slice(0, 600),
        subject: candidate.item.subject,
        fetchedAt,
      }
    }
  }
  return {
    code: null,
    body: candidates[0]?.item.subject ?? '',
    subject: candidates[0]?.item.subject ?? '',
    fetchedAt,
  }
}
