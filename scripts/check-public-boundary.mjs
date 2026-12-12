import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const tracked = spawnSync('git', ['ls-files', '-z'], {
  cwd: root,
  encoding: 'utf8',
})
if (tracked.error || tracked.status !== 0) {
  console.error('无法检查 Git 文件清单')
  process.exit(1)
}

function isPrivateBoundaryPath(filePath) {
  if (
    filePath.startsWith('plugins/') ||
    filePath.startsWith('market/') ||
    filePath.startsWith('script-packs/') ||
    filePath.startsWith('scripts/cdp-tasks/private/')
  ) {
    return true
  }
  if (
    filePath === 'scripts/cdp-tasks/debug-pack.mjs' ||
    filePath === 'scripts/cdp-tasks/debug-pack.test.mjs' ||
    /^scripts\/cdp-tasks\/.+\.local\./.test(filePath)
  ) {
    return true
  }
  if (
    /^scripts\/cdp-tasks\/[^/]+-pack\//.test(filePath) &&
    !filePath.startsWith('scripts/cdp-tasks/sample-pack/')
  ) {
    return true
  }
  if (/^scripts\/cdp-tasks\/[^/]+-pack\.test\./.test(filePath)) {
    return true
  }
  return false
}

const forbidden = tracked.stdout
  .split('\0')
  .filter(Boolean)
  .filter((filePath) => isPrivateBoundaryPath(filePath))

if (forbidden.length) {
  console.error(
    `公开仓库不能跟踪 plugins/、market/ 或私有业务脚本包中的文件（共 ${forbidden.length} 个）：`,
  )
  for (const item of forbidden.slice(0, 20)) {
    console.error(`  - ${item}`)
  }
  console.error('使用 git rm --cached 取消跟踪，保留本地源码和发布产物。')
  process.exit(1)
}
console.log('公开仓库边界检查通过：插件源码、商店产物和私有脚本包均留在本地。')
