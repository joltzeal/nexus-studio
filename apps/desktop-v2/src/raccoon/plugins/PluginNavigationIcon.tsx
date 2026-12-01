import {
  AccountPoolPluginIcon,
  NavExtensionsIcon,
  VirtualCardPluginIcon,
} from '../../shared/icons'
import type { PluginView } from './types'

export function PluginNavigationIcon({
  plugin,
  className,
}: {
  plugin?: { id?: string; ui?: PluginView['ui'] } | null
  className: string
}) {
  if (plugin?.id === 'studio.account-pool') {
    return <AccountPoolPluginIcon className={className} />
  }
  if (plugin?.id === 'studio.virtual-cards') {
    return <VirtualCardPluginIcon className={className} />
  }
  const icon = plugin?.ui?.navigation?.icon
  if (!icon) return <NavExtensionsIcon className={className} aria-hidden="true" />
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox={icon.viewBox}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {icon.paths.map((path, index) => (
        <path key={index} d={path} />
      ))}
    </svg>
  )
}
