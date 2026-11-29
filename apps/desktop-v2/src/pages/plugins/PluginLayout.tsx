import type { ReactNode } from 'react'
import { Button, EmptyState, cn } from '@proxyshard/shardx-ui-kit'
import { NavExtensionsIcon } from '../../shared/icons'
import { useT } from '../../shared/i18n'
import { ListColumn } from '../../shared/ui/ListColumn'
import { PageBody, PageHeader } from '../../widgets/PageHeader'

export {
  LoadMoreSentinel,
  PluginBulkAction,
  PluginBulkBar,
  PluginPropertyRow,
  focusPluginRow,
  usePeekDismiss,
} from './PluginControls'

export function PluginPageLayout({
  filters,
  notice,
  list,
  footer,
  peek = null,
  className,
}: {
  filters?: ReactNode
  notice?: ReactNode
  list: ReactNode
  footer?: ReactNode
  peek?: ReactNode
  className?: string
}) {
  return (
    <PageBody scroll={false} className={cn('relative', className)}>
      {filters}
      {notice}
      <div className="relative flex min-h-0 flex-1 gap-panel">
        {footer ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ListColumn>{list}</ListColumn>
            {footer}
          </div>
        ) : (
          <ListColumn>{list}</ListColumn>
        )}
        {peek}
      </div>
    </PageBody>
  )
}

export function PluginUnavailableView({
  title,
  heading,
  hint,
  icon,
  onManage,
}: {
  title: string
  heading: string
  hint: string
  icon?: ReactNode
  onManage: () => void
}) {
  const t = useT()
  return (
    <>
      <PageHeader
        title={title}
        actions={
          <Button size="xsmall" mode="stroke" variant="neutral" onClick={onManage}>
            {t('raccoon.plugins.managePlugins')}
          </Button>
        }
      />
      <PluginPageLayout
        list={
          <div className="list-tile flex flex-1 items-center justify-center">
            <EmptyState
              icon={icon ?? <NavExtensionsIcon />}
              title={heading}
              hint={hint}
              action={{ label: t('raccoon.plugins.goToCenter'), onClick: onManage }}
            />
          </div>
        }
      />
    </>
  )
}
