import { useEffect } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useTheme, type Theme } from '@proxyshard/shardx-ui-kit'

const THEME_STORAGE_KEY = 'shardx-ui-kit-theme'

function parseStoredTheme(value: string | null): Theme {
  if (value === 'light' || value === 'dark' || value === 'system') return value
  return 'system'
}

/// The native window (its background while resizing, native menus, file
/// dialogs) follows the app's theme, not only the system's (WIG-11), and
/// auxiliary windows stay in sync when another window updates local storage.
export function NativeThemeSync() {
  const { theme, previewTheme, resolvedTheme, setTheme } = useTheme()
  const nativeTheme = (previewTheme ?? theme) === 'system' ? null : resolvedTheme
  useEffect(() => {
    if (!('__TAURI_INTERNALS__' in window)) return
    getCurrentWindow()
      .setTheme(nativeTheme)
      .catch(() => {})
  }, [nativeTheme])
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY && event.key !== null) return
      setTheme(parseStoredTheme(event.newValue))
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [setTheme])
  return null
}
