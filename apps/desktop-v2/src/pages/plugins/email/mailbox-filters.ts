import type { MailTransport, MailboxView } from '../../../raccoon/plugins/email/model'

export interface MailboxAdvancedFilters {
  group: string
  transport: MailTransport | ''
  addedFrom: string
  addedTo: string
}

export const UNGROUPED_FILTER = '__ungrouped__'

export const EMPTY_MAILBOX_ADVANCED_FILTERS: MailboxAdvancedFilters = {
  group: '',
  transport: '',
  addedFrom: '',
  addedTo: '',
}

export function mailboxAdvancedFilterCount(filters: MailboxAdvancedFilters) {
  return (
    Number(Boolean(filters.group)) +
    Number(Boolean(filters.transport)) +
    Number(Boolean(filters.addedFrom)) +
    Number(Boolean(filters.addedTo))
  )
}

function localDateKey(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

export function filterMailboxRows(
  items: readonly MailboxView[],
  filters: MailboxAdvancedFilters,
) {
  return items.filter((item) => {
    if (
      filters.group &&
      (filters.group === UNGROUPED_FILTER
        ? Boolean(item.group)
        : item.group !== filters.group)
    )
      return false
    if (filters.transport && item.transport !== filters.transport) return false
    const created = localDateKey(item.createdAt)
    if (filters.addedFrom && created < filters.addedFrom) return false
    if (filters.addedTo && created > filters.addedTo) return false
    return true
  })
}
