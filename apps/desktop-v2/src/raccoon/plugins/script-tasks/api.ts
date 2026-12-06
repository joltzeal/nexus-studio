import { invoke, isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import {
  ScriptPackCatalogSchema,
  ScriptPackViewSchema,
  ScriptRunListSchema,
  ScriptRunRecordSchema,
  ScriptRunRequestSchema,
  type ScriptPackView,
  type ScriptRunRecord,
  type ScriptRunRequest,
} from '@nexus/contracts/script-tasks'

export function formatScriptTaskError(cause: unknown): string {
  if (cause && typeof cause === 'object') {
    const record = cause as Record<string, unknown>
    if (typeof record.message === 'string' && record.message.trim()) {
      return record.message
    }
    if (typeof record.error === 'string' && record.error.trim()) {
      return record.error
    }
  }
  if (cause instanceof Error && cause.message.trim()) {
    return cause.message
  }
  return '脚本任务操作失败，请重试'
}

function ensureDesktopApp(): void {
  if (!isTauri()) {
    throw new Error('请在 Raccoon 桌面应用中导入或执行本地脚本任务')
  }
}

export async function pickScriptPackDirectory(): Promise<string | null> {
  ensureDesktopApp()
  const selected = await open({
    directory: true,
    multiple: false,
    title: '选择包含 raccoon.script.json 的脚本包目录',
  })
  return typeof selected === 'string' && selected.trim() ? selected : null
}

export const scriptTasksApi = {
  async catalog(): Promise<ScriptPackView[]> {
    if (!isTauri()) return []
    const raw = await invoke('script_task_catalog')
    return ScriptPackCatalogSchema.parse(raw)
  },

  async importDir(dir: string): Promise<ScriptPackView> {
    ensureDesktopApp()
    const raw = await invoke('script_task_import_dir', { dir })
    return ScriptPackViewSchema.parse(raw)
  },

  async removePack(packId: string): Promise<void> {
    ensureDesktopApp()
    await invoke('script_task_remove', { packId })
  },

  async listRuns(connectionId: string | null): Promise<ScriptRunRecord[]> {
    if (!isTauri()) return []
    const raw = await invoke('script_task_runs', {
      connectionId: connectionId ?? null,
    })
    return ScriptRunListSchema.parse(raw)
  },

  async run(input: ScriptRunRequest): Promise<ScriptRunRecord> {
    ensureDesktopApp()
    const validated = ScriptRunRequestSchema.parse(input)
    const raw = await invoke('script_task_run', { request: validated })
    return ScriptRunRecordSchema.parse(raw)
  },

  async cancelRun(runId: string): Promise<boolean> {
    ensureDesktopApp()
    const raw = await invoke('script_task_cancel', { runId })
    return Boolean(raw)
  },
}
