import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { ScriptPackManifestSchema } from '@nexus/contracts/script-tasks'
import sampleManifestJson from './sample-pack/raccoon.script.json' with { type: 'json' }

const WORKER_PATH = fileURLToPath(new URL('./stdio-worker.mjs', import.meta.url))

function runWorker(initFrame, onPluginCall) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const frames = []
    let buffer = ''
    let stderr = ''

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })

    child.stdout.on('data', async (chunk) => {
      buffer += chunk.toString('utf8')
      let newlineIndex
      while ((newlineIndex = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newlineIndex).trim()
        buffer = buffer.slice(newlineIndex + 1)
        if (!line) continue
        const frame = JSON.parse(line)
        frames.push(frame)
        if (frame.type === 'plugin.call' && onPluginCall) {
          const reply = await onPluginCall(frame)
          child.stdin.write(
            `${JSON.stringify({ type: 'plugin.response', requestId: frame.requestId, ...reply })}\n`,
          )
        }
      }
    })

    child.on('error', reject)
    child.on('close', (code) => {
      resolve({ code, frames, stderr })
    })

    child.stdin.write(`${JSON.stringify({ type: 'init', ...initFrame })}\n`)
  })
}

describe('stdio-worker and sample-pack', () => {
  it('validates sample-pack/raccoon.script.json against ScriptPackManifestSchema', () => {
    const parsed = ScriptPackManifestSchema.parse(sampleManifestJson)
    expect(parsed.id).toBe('raccoon.sample-pack')
    expect(parsed.tasks.map((t) => t.id)).toEqual([
      'profile-status-check',
      'page-warmup',
      'local-form-dryrun',
    ])
  })

  it('captures console.log cleanly as log frames, bridges plugin.call, and returns structured result', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'raccoon-worker-test-'))
    const entryPath = join(dir, 'task.mjs')
    await writeFile(
      entryPath,
      `
      export async function run(fields, ctx) {
        console.log('noisy console line', fields.tag)
        ctx.log('structured ctx log')
        const res = await ctx.callPlugin('studio.email', 'email.accounts.list', {})
        return {
          status: ctx.dryRun ? 'dry_run_ok' : 'completed',
          currentUrl: 'https://example.com/done',
          output: { email: res.items[0].email }
        }
      }
      `,
      'utf8',
    )

    try {
      const outcome = await runWorker(
        {
          entryPath,
          taskId: 'demo',
          connectionId: 'conn-1',
          profileId: 'prof-1',
          cdpWsUrl: 'ws://127.0.0.1:9999/unused',
          dryRun: true,
          fields: { tag: 'alpha' },
        },
        async (callFrame) => {
          expect(callFrame.pluginId).toBe('studio.email')
          expect(callFrame.method).toBe('email.accounts.list')
          return {
            ok: true,
            result: { items: [{ email: 'bridged@example.test' }] },
          }
        },
      )

      expect(outcome.code).toBe(0)
      const logs = outcome.frames.filter((f) => f.type === 'log').map((f) => f.message)
      expect(logs).toEqual(['noisy console line alpha', 'structured ctx log'])

      const finalResult = outcome.frames.find((f) => f.type === 'result')
      expect(finalResult).toEqual({
        type: 'result',
        status: 'dry_run_ok',
        currentUrl: 'https://example.com/done',
        output: { email: 'bridged@example.test' },
        error: null,
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('prevents mixing ctx.connectShardMotion and ctx.connectCdp in the same run so Runtime.enable cannot leak', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'raccoon-worker-stealth-'))
    const entryPath = join(dir, 'task.mjs')
    await writeFile(
      entryPath,
      `
      export async function run(_fields, ctx) {
        // Attempt connectShardMotion against an unreachable port first to lock sessionMode,
        // then confirm connectCdp is immediately blocked by the zero-exposure guard.
        await ctx.connectShardMotion({ timeoutMs: 60 }).catch(() => {})
        await ctx.connectCdp({ timeoutMs: 60 })
      }
      `,
      'utf8',
    )

    try {
      const outcome = await runWorker({
        entryPath,
        taskId: 'stealth-guard',
        connectionId: 'conn-1',
        profileId: 'prof-1',
        cdpWsUrl: 'ws://127.0.0.1:1/unreachable',
        dryRun: true,
        fields: {},
      })

      const finalResult = outcome.frames.find((f) => f.type === 'result')
      expect(finalResult?.status).toBe('failed')
      expect(finalResult?.error?.message).toMatch(/零暴露防线拦截/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
