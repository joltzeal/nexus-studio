import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isVintedVerificationSubject,
  readLinkedMailboxOtp,
  type MailboxOtpReaderApi,
} from './mailbox-otp.ts'

test('isVintedVerificationSubject matches Verify your email and regional subjects', () => {
  assert.equal(isVintedVerificationSubject('Verify your email'), true)
  assert.equal(isVintedVerificationSubject('Verify your email address.'), true)
  assert.equal(isVintedVerificationSubject('Vérifie ton adresse e-mail'), true)
  assert.equal(isVintedVerificationSubject('Bestätige deine E-Mail-Adresse'), true)
  assert.equal(isVintedVerificationSubject('An unrelated Vinted message'), false)
})

test('readLinkedMailboxOtp extracts the latest 6-digit Vinted code from linked mailbox', async () => {
  const api: MailboxOtpReaderApi = {
    async getMailbox(id) {
      return { id, email: 'coryquiroga53@outlook.com', enabled: true }
    },
    async listMessages({ folder }) {
      if (folder !== 'inbox') return { items: [] }
      return {
        items: [
          {
            id: 'msg-vinted',
            subject: 'Verify your email',
            from: { name: 'Team Vinted', address: 'no-reply@vinted.com' },
            receivedAt: '2026-12-09T16:22:55Z',
            isRead: false,
            hasAttachments: false,
            preview: '163796',
          },
        ],
      }
    },
    async getMessage() {
      return {
        body: 'Hi,\n\nPlease verify your email address by entering the code below on Vinted.\n\n163796\n\nTeam Vinted',
        truncated: false,
      }
    },
  }

  const result = await readLinkedMailboxOtp(
    api,
    { mailboxId: 'mb-1', email: 'CoryQuiroga53@outlook.com' },
    () => new Date('2026-12-09T16:30:00.000Z'),
  )
  assert.equal(result.channel, 'email')
  assert.equal(result.code, '163796')
  assert.equal(result.fetchedAt, '2026-12-09T16:30:00.000Z')
})
