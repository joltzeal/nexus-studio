import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadLang, useLang } from '../../shared/i18n'
import {
  formatUploadBytes,
  PluginFileUploadField,
  PluginImageUploadField,
} from './PluginUploadField'

let container: HTMLDivElement
let root: Root

function dispatchDrag(
  target: Element,
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  files: File[],
  types: string[] = ['Files'],
) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      files,
      types,
      dropEffect: 'none',
    },
  })
  target.dispatchEvent(event)
  return event
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await loadLang('zh')
  useLang.getState().setLang('zh')
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

describe('PluginUploadField', () => {
  it('formats byte sizes cleanly across B, KB, and MB', () => {
    expect(formatUploadBytes(512)).toBe('512 B')
    expect(formatUploadBytes(2048)).toBe('2.0 KB')
    expect(formatUploadBytes(8 * 1024 * 1024)).toBe('8.0 MB')
    expect(formatUploadBytes(null)).toBeNull()
  })

  it('handles nested dragenter/dragleave without flickering and slices single-file drops', async () => {
    const onFiles = vi.fn()
    const onClear = vi.fn()
    await act(async () => {
      root.render(
        <PluginFileUploadField
          label="导入表格"
          accept=".csv,.xlsx"
          hint="支持 CSV 与 XLSX"
          selectedFile={{ name: 'accounts.xlsx', size: 4096 }}
          onFiles={onFiles}
          onClear={onClear}
        />,
      )
    })

    const zone = container.querySelector('[data-upload-kind="file"]')!
    const childText = zone.querySelector('p')!
    expect(zone.textContent).toContain('accounts.xlsx')
    expect(zone.textContent).toContain('4.0 KB')

    // Non-file drag (e.g. Profile row drag) is ignored
    await act(async () => {
      dispatchDrag(zone, 'dragenter', [], ['text/plain'])
    })
    expect(zone.getAttribute('data-dragging')).toBeNull()

    // Nested child enter/leave keeps dragging state stable until root leaves
    const first = new File(['a,b'], 'first.csv', { type: 'text/csv' })
    const second = new File(['c,d'], 'second.csv', { type: 'text/csv' })
    await act(async () => {
      dispatchDrag(zone, 'dragenter', [first, second])
      dispatchDrag(childText, 'dragenter', [first, second])
      dispatchDrag(zone, 'dragleave', [first, second])
    })
    expect(zone.getAttribute('data-dragging')).toBe('true')

    await act(async () => {
      dispatchDrag(childText, 'drop', [first, second])
    })
    expect(zone.getAttribute('data-dragging')).toBeNull()
    expect(onFiles).toHaveBeenCalledTimes(1)
    expect(onFiles).toHaveBeenCalledWith([first])

    const clearBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="移除已选文件"]',
    )!
    await act(async () => clearBtn.click())
    expect(onClear).toHaveBeenCalledOnce()
  })

  it('supports multi-image drops, enforces full limit state, and exposes cancel action', async () => {
    const onFiles = vi.fn()
    const onCancel = vi.fn()
    await act(async () => {
      root.render(
        <PluginImageUploadField
          label="商品图片"
          count={2}
          limit={4}
          onFiles={onFiles}
          onCancel={onCancel}
        />,
      )
    })

    const zone = container.querySelector('[data-upload-kind="image"]')!
    expect(container.textContent).toContain('已选 2 / 4 张')

    const img1 = new File([Uint8Array.of(1, 2)], '1.png', { type: 'image/png' })
    const img2 = new File([Uint8Array.of(3, 4)], '2.webp', { type: 'image/webp' })
    await act(async () => {
      dispatchDrag(zone, 'drop', [img1, img2])
    })
    expect(onFiles).toHaveBeenCalledWith([img1, img2])

    // Full limit blocks further drops
    onFiles.mockClear()
    await act(async () => {
      root.render(
        <PluginImageUploadField
          label="商品图片"
          count={4}
          limit={4}
          onFiles={onFiles}
        />,
      )
    })
    await act(async () => {
      dispatchDrag(zone, 'drop', [img1])
    })
    expect(onFiles).not.toHaveBeenCalled()
    expect(container.textContent).toContain('已达到图片数量上限')

    // Loading state renders cancel button
    await act(async () => {
      root.render(
        <PluginImageUploadField
          label="商品图片"
          count={1}
          limit={4}
          isLoading
          cancelLabel="停止上传"
          onFiles={onFiles}
          onCancel={onCancel}
        />,
      )
    })
    const stopBtn = [...container.querySelectorAll('button')].find(
      (b) => b.textContent === '停止上传',
    )!
    await act(async () => stopBtn.click())
    expect(onCancel).toHaveBeenCalledOnce()
  })
})
