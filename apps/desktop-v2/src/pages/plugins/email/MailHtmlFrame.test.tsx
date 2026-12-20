import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MailHtmlFrame } from './MailHtmlFrame'

describe('MailHtmlFrame', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  })

  afterEach(() => {
    act(() => root.unmount())
    host.remove()
  })

  it('renders HTML inside a script-free sandboxed iframe preserving links, selectability and anti-overflow CSS', async () => {
    const onBlocked = vi.fn()
    await act(async () => {
      root.render(
        <MailHtmlFrame
          html={`
            <div>
              <p>Your code is <strong>163796</strong></p>
              <a href="https://example.com/verify">Verify Now</a>
              <script>window.pwned = true</script>
              <img src="https://tracker.example.com/pixel.gif" alt="tracker" />
              <img src="cid:logo123" alt="logo" />
              <a href="javascript:alert(1)">Bad Link</a>
            </div>
          `}
          body="Your code is 163796"
          plainText={false}
          paperMode={true}
          showRemoteImages={false}
          inlineImages={{ logo123: 'data:image/png;base64,iVBORw0KGgo=' }}
          onBlockedImagesChange={onBlocked}
        />,
      )
    })

    const iframe = host.querySelector('iframe')
    expect(iframe).not.toBeNull()
    expect(iframe?.getAttribute('sandbox')).toBe('allow-same-origin')
    expect(iframe?.getAttribute('scrolling')).toBe('no')

    const srcDoc = iframe?.getAttribute('srcdoc') ?? ''
    expect(srcDoc).toContain('href="https://example.com/verify"')
    expect(srcDoc).toContain('163796')
    expect(srcDoc).not.toContain('<script')
    expect(srcDoc).not.toContain('window.pwned')
    expect(srcDoc).not.toContain('javascript:')
    expect(srcDoc).toContain('data:image/png;base64,iVBORw0KGgo=')
    expect(srcDoc).toContain('data-blocked-src="https://tracker.example.com/pixel.gif"')
    expect(srcDoc).toContain('overflow-x: hidden !important')
    expect(srcDoc).toContain('user-select: text !important')
    expect(onBlocked).toHaveBeenCalledWith(1)
  })

  it('allows remote images when showRemoteImages is true', async () => {
    const onBlocked = vi.fn()
    await act(async () => {
      root.render(
        <MailHtmlFrame
          html={`<img src="https://cdn.example.com/banner.png" alt="banner" />`}
          body="banner"
          plainText={false}
          paperMode={false}
          showRemoteImages={true}
          onBlockedImagesChange={onBlocked}
        />,
      )
    })

    const srcDoc = host.querySelector('iframe')?.getAttribute('srcdoc') ?? ''
    expect(srcDoc).toContain('src="https://cdn.example.com/banner.png"')
    expect(srcDoc).not.toContain('data-blocked-src=')
    expect(onBlocked).toHaveBeenCalledWith(0)
  })

  it('renders selectable plain text pre block when plainText is enabled', async () => {
    await act(async () => {
      root.render(
        <MailHtmlFrame
          html="<p>ignored</p>"
          body="Plain body text 998877"
          plainText={true}
          paperMode={false}
          showRemoteImages={false}
        />,
      )
    })

    expect(host.querySelector('iframe')).toBeNull()
    const pre = host.querySelector('pre')
    expect(pre).not.toBeNull()
    expect(pre?.hasAttribute('data-selectable')).toBe(true)
    expect(pre?.textContent).toContain('Plain body text 998877')
  })
})
