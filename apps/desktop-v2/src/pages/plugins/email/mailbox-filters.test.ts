import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MailboxView } from '../../../raccoon/plugins/email/model'
import {
  EMPTY_MAILBOX_ADVANCED_FILTERS,
  UNGROUPED_FILTER,
  filterMailboxRows,
  mailboxAdvancedFilterCount,
} from './mailbox-filters.ts'

function mailbox(patch: Partial<MailboxView>): MailboxView {
  return {
    id: 'mail-1',
    provider: 'microsoft',
    transport: 'graph',
    authMode: 'oauth',
    email: 'mail@example.test',
    clientId: 'client',
    hasClientSecret: false,
    imapPreset: 'outlook',
    imapHost: 'outlook.office365.com',
    imapPort: 993,
    imapSecure: true,
    smtpHost: 'smtp.office365.com',
    smtpPort: 587,
    smtpSecure: false,
    pinned: false,
    capabilities: {
      canRead: true,
      canSend: true,
      canModifyFlags: true,
      canMoveDelete: true,
      supportsThreads: true,
      supportsAttachments: true,
      supportsOAuth: true,
    },
    note: '',
    group: '',
    enabled: true,
    status: 'active',
    hasPassword: false,
    hasRefreshToken: true,
    refreshing: false,
    receiving: false,
    reception: {
      lastCheckedAt: null,
      nextCheckAt: null,
      latestReceivedAt: null,
      lastError: null,
      lastErrorCode: null,
      inbox: null,
      junkemail: null,
    },
    accessExpiresAt: null,
    lastAttemptAt: null,
    lastRefreshedAt: null,
    lastRotatedAt: null,
    nextRefreshAt: null,
    lastError: null,
    lastErrorCode: null,
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    ...patch,
  }
}

const rows = [
  mailbox({ id: 'vip', group: 'VIP' }),
  mailbox({
    id: 'warmup',
    group: 'Warmup',
    transport: 'imap',
    createdAt: '2026-11-10T00:00:00.000Z',
  }),
  mailbox({ id: 'plain' }),
]

test('mailbox advanced filters compose group, transport and added-date ranges', () => {
  assert.deepEqual(
    filterMailboxRows(rows, {
      ...EMPTY_MAILBOX_ADVANCED_FILTERS,
      group: 'VIP',
      transport: 'graph',
    }).map((row) => row.id),
    ['vip'],
  )
  assert.deepEqual(
    filterMailboxRows(rows, {
      ...EMPTY_MAILBOX_ADVANCED_FILTERS,
      group: UNGROUPED_FILTER,
    }).map((row) => row.id),
    ['plain'],
  )
  assert.deepEqual(
    filterMailboxRows(rows, {
      ...EMPTY_MAILBOX_ADVANCED_FILTERS,
      addedFrom: '2026-11-05',
      addedTo: '2026-11-10',
    }).map((row) => row.id),
    ['warmup'],
  )
  const localLate = mailbox({
    id: 'local-late',
    createdAt: new Date(2026, 10, 10, 23, 30).toISOString(),
  })
  assert.deepEqual(
    filterMailboxRows([localLate], {
      ...EMPTY_MAILBOX_ADVANCED_FILTERS,
      addedFrom: '2026-11-10',
      addedTo: '2026-11-10',
    }).map((row) => row.id),
    ['local-late'],
  )
})

test('advanced filter count reports each active condition independently', () => {
  assert.equal(mailboxAdvancedFilterCount(EMPTY_MAILBOX_ADVANCED_FILTERS), 0)
  assert.equal(
    mailboxAdvancedFilterCount({
      group: 'VIP',
      transport: 'imap',
      addedFrom: '2026-11-01',
      addedTo: '',
    }),
    3,
  )
})
