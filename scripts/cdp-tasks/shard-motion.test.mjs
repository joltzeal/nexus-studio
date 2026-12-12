import { describe, expect, it } from 'vitest'

import {
  connectShardMotion,
  getStealthBlockReason,
  parsePiercingHops,
} from './shard-motion.mjs'

function createFakeCdpSocketClass(onCommand) {
  return class FakeWebSocket {
    constructor(url) {
      this.url = url
      this.sentFrames = []
      this._listeners = new Map()
      FakeWebSocket.lastInstance = this
      queueMicrotask(() => this._emit('open', {}))
    }

    addEventListener(type, fn, opts) {
      if (!this._listeners.has(type)) this._listeners.set(type, [])
      this._listeners.get(type).push({ fn, once: Boolean(opts?.once) })
    }

    removeEventListener(type, fn) {
      const list = this._listeners.get(type)
      if (!list) return
      this._listeners.set(
        type,
        list.filter((entry) => entry.fn !== fn),
      )
    }

    _emit(type, payload) {
      const list = [...(this._listeners.get(type) ?? [])]
      for (const entry of list) {
        if (entry.once) this.removeEventListener(type, entry.fn)
        entry.fn(payload)
      }
    }

    pushServerEvent(eventFrame) {
      this._emit('message', { data: JSON.stringify(eventFrame) })
    }

    send(raw) {
      const msg = JSON.parse(raw)
      this.sentFrames.push(msg)
      queueMicrotask(async () => {
        try {
          const result = await onCommand(msg, this)
          this._emit('message', {
            data: JSON.stringify({ id: msg.id, result: result ?? {} }),
          })
        } catch (err) {
          this._emit('message', {
            data: JSON.stringify({
              id: msg.id,
              error: {
                code: err?.code ?? -32601,
                message: err instanceof Error ? err.message : String(err),
              },
            }),
          })
        }
      })
    }

    close() {
      this._emit('close', {})
    }
  }
}

describe('connectShardMotion zero-exposure ShardBrowser client', () => {
  it('blocks every detectable CDP command before sending a single frame over WebSocket', async () => {
    const FakeWS = createFakeCdpSocketClass((msg) => {
      if (msg.method === 'Target.getTargets') {
        return {
          targetInfos: [
            { targetId: 'page-1', type: 'page', url: 'https://example.com/' },
          ],
        }
      }
      if (msg.method === 'Target.attachToTarget') {
        return { sessionId: 'sess-1' }
      }
      if (msg.method === 'Page.getFrameTree') {
        return { frameTree: { frame: { id: 'f1', url: 'https://example.com/' } } }
      }
      if (msg.method === 'Script.run') {
        return { result: '1' }
      }
      return {}
    })

    const shard = await connectShardMotion('ws://127.0.0.1:9222/devtools/browser/1', {
      WebSocketImpl: FakeWS,
    })

    const ws = FakeWS.lastInstance
    const handshakeMethods = ws.sentFrames.map((f) => f.method)
    expect(handshakeMethods).toEqual([
      'Target.getTargets',
      'Target.attachToTarget',
      'Page.enable',
      'DOM.enable',
      'Page.getFrameTree',
      'Script.run',
    ])

    for (const forbidden of [
      'Runtime.enable',
      'Runtime.evaluate',
      'Runtime.callFunctionOn',
      'DOM.resolveNode',
      'DOM.requestNode',
      'Input.dispatchMouseEvent',
      'Input.dispatchKeyEvent',
      'Input.insertText',
      'Page.addScriptToEvaluateOnNewDocument',
      'Network.enable',
      'Fetch.enable',
      'Debugger.enable',
      'Console.enable',
      'Log.enable',
    ]) {
      expect(getStealthBlockReason(forbidden)).toBeTruthy()
      const countBefore = ws.sentFrames.length
      await expect(shard.pageCall(forbidden, {})).rejects.toThrow(/零暴露防线拦截/)
      expect(ws.sentFrames.length).toBe(countBefore)
    }

    await shard.disconnect()
    expect(ws.sentFrames.at(-1)?.method).toBe('Target.detachFromTarget')
  })

  it('pierces >>> shadow roots via pure DOM protocol, scrolls off-screen targets via Motion.wheel, and types via Motion.enterText', async () => {
    let scrollOffset = 0
    const FakeWS = createFakeCdpSocketClass((msg) => {
      switch (msg.method) {
        case 'Target.getTargets':
          return {
            targetInfos: [
              { targetId: 'page-1', type: 'page', url: 'https://example.com/register' },
            ],
          }
        case 'Target.attachToTarget':
          return { sessionId: 'sess-1' }
        case 'Page.getFrameTree':
          return {
            frameTree: { frame: { id: 'main', url: 'https://example.com/register' } },
          }
        case 'Page.getLayoutMetrics':
          return {
            cssVisualViewport: { clientWidth: 1280, clientHeight: 800 },
            cssLayoutViewport: { pageX: 0, pageY: scrollOffset },
          }
        case 'DOM.getDocument':
          return { root: { nodeId: 1 } }
        case 'DOM.querySelectorAll':
          if (msg.params.nodeId === 1 && msg.params.selector === 'auth-shell') {
            return { nodeIds: [10] }
          }
          if (msg.params.nodeId === 20 && msg.params.selector === 'input[name="email"]') {
            return { nodeIds: [30] }
          }
          return { nodeIds: [] }
        case 'DOM.describeNode':
          if (msg.params.nodeId === 10) {
            return { node: { nodeId: 10, shadowRoots: [{ nodeId: 20 }] } }
          }
          if (msg.params.nodeId === 30) {
            return {
              node: {
                nodeId: 30,
                localName: 'input',
                attributes: ['name', 'email', 'type', 'email'],
              },
            }
          }
          return {}
        case 'DOM.getBoxModel': {
          // Starts at y=1100 (below 800px viewport) until Motion.wheel scrolls down.
          const top = 1100 - scrollOffset
          const bottom = top + 40
          return {
            model: {
              width: 300,
              height: 40,
              content: [200, top, 500, top, 500, bottom, 200, bottom],
            },
          }
        }
        case 'Motion.createPointer':
          return {}
        case 'Motion.wheel':
          scrollOffset += msg.params.deltaY
          return { durationMs: 95 }
        case 'Motion.glideTo':
          return { durationMs: 180 }
        case 'Motion.tap':
          return { durationMs: 42 }
        case 'Motion.enterText':
          return { durationMs: 310 }
        case 'Script.run':
          if (msg.params.source === '1') return { result: '1' }
          return { result: JSON.stringify('alice@example.test') }
        default:
          return {}
      }
    })

    expect(parsePiercingHops('auth-shell >>> input[name="email"]')).toEqual([
      'auth-shell',
      'input[name="email"]',
    ])

    const shard = await connectShardMotion('ws://127.0.0.1:9222/devtools/browser/1', {
      WebSocketImpl: FakeWS,
    })

    const filled = await shard.motion.fill(
      'auth-shell >>> input[name="email"]',
      'alice@example.test',
    )
    expect(filled.mode).toBe('pointer')
    expect(filled.box.width).toBe(300)
    expect(filled.box.y).toBeGreaterThanOrEqual(800 * 0.12)
    expect(filled.box.y).toBeLessThanOrEqual(800 * 0.88)

    const readBack = await shard.readInputValue('auth-shell >>> input[name="email"]')
    expect(readBack).toBe('alice@example.test')

    const ws = FakeWS.lastInstance
    const sentMethods = ws.sentFrames.map((f) => f.method)
    expect(sentMethods).toContain('Motion.createPointer')
    expect(sentMethods).toContain('Motion.wheel')
    expect(sentMethods).toContain('Motion.glideTo')
    expect(sentMethods).toContain('Motion.tap')
    expect(sentMethods).toContain('Motion.enterText')
    // Pointer must be initialized only ONCE across scroll + glide + tap!
    expect(sentMethods.filter((m) => m === 'Motion.createPointer')).toHaveLength(1)
    // Verify ZERO forbidden methods ever crossed the wire.
    expect(sentMethods.some((m) => Boolean(getStealthBlockReason(m)))).toBe(false)

    await shard.disconnect()
  })

  it('fails fast with clear diagnostics when connected to a browser without --shardx-automation', async () => {
    const FakeWS = createFakeCdpSocketClass((msg) => {
      if (msg.method === 'Target.getTargets') {
        return {
          targetInfos: [{ targetId: 'p1', type: 'page', url: 'https://example.com' }],
        }
      }
      if (msg.method === 'Target.attachToTarget') {
        return { sessionId: 's1' }
      }
      if (msg.method === 'Script.run') {
        throw new Error("'Script.run' wasn't found")
      }
      return {}
    })

    await expect(
      connectShardMotion('ws://127.0.0.1:9222/devtools/browser/1', {
        WebSocketImpl: FakeWS,
      }),
    ).rejects.toThrow(/未启用 ShardBrowser 原生隐藏域/)
  })
})
