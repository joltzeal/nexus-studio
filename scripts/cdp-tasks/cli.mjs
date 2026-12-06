import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createSampleFormServer, sampleFormTask } from './examples/sample-form.task.mjs'
import { runCdpFormTask } from './runner.mjs'

const BUILTIN_TASKS = {
  'sample-form': sampleFormTask,
}

function parseArgs(argv) {
  const options = {
    task: 'sample-form',
    inputPath: null,
    stdin: false,
    serveExample: false,
    connectionId: undefined,
    profileId: undefined,
    targetUrl: undefined,
    screenshotPath: undefined,
    stopProfileOnBlocked: undefined,
    liveSubmit: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--task') options.task = argv[++index]
    else if (arg === '--input') options.inputPath = argv[++index]
    else if (arg === '--stdin') options.stdin = true
    else if (arg === '--serve-example') options.serveExample = true
    else if (arg === '--connection') options.connectionId = argv[++index]
    else if (arg === '--profile') options.profileId = argv[++index]
    else if (arg === '--target-url') options.targetUrl = argv[++index]
    else if (arg === '--screenshot') options.screenshotPath = argv[++index]
    else if (arg === '--stop-on-blocked') options.stopProfileOnBlocked = true
    else if (arg === '--live-submit') options.liveSubmit = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

function printUsage() {
  process.stderr.write(
    [
      'Raccoon CDP Task CLI (defaults to dryRun: true, no submit)',
      '',
      'Usage:',
      '  RACCOON_AUTOMATION_API=http://127.0.0.1:<port> \\',
      '  RACCOON_AUTOMATION_TOKEN=<token> \\',
      '  node scripts/cdp-tasks/cli.mjs \\',
      '    --task sample-form \\',
      '    --input scripts/cdp-tasks/examples/sample-form.input.example.json \\',
      '    --serve-example',
      '',
      'Options:',
      '  --task <name|path>     Built-in task ("sample-form") or ESM module path exporting default/task',
      '  --input <file.json>    JSON file containing TaskRunInput',
      '  --stdin                Read TaskRunInput JSON from stdin (useful for Agent / pipe callers)',
      '  --serve-example        Start an ephemeral local loopback sample form server for targetUrl',
      '  --connection <id>      Override input.connectionId',
      '  --profile <id>         Override input.profileId',
      '  --target-url <url>     Override input.targetUrl',
      '  --screenshot <path>    Save a full-page screenshot on completion or error',
      '  --stop-on-blocked      Stop the Raccoon Profile via local API if a blocked page is detected',
      '  --live-submit          Opt in to clicking submit (default is dryRun: true)',
      '',
    ].join('\n'),
  )
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function loadTaskDefinition(taskRef) {
  if (Object.hasOwn(BUILTIN_TASKS, taskRef)) {
    return BUILTIN_TASKS[taskRef]
  }
  const moduleUrl = pathToFileURL(resolve(taskRef)).href
  const loaded = await import(moduleUrl)
  const taskDef = loaded.default ?? loaded.task ?? Object.values(loaded)[0]
  if (!taskDef || typeof taskDef !== 'object') {
    throw new Error(`Task module "${taskRef}" did not export a task definition object`)
  }
  return taskDef
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printUsage()
    return
  }
  if (!options.inputPath && !options.stdin) {
    printUsage()
    process.exitCode = 2
    return
  }

  const rawJson = options.stdin
    ? await readStdin()
    : await readFile(resolve(options.inputPath), 'utf8')
  const parsedInput = JSON.parse(rawJson)
  const taskDef = await loadTaskDefinition(options.task)

  let localServer = null
  try {
    if (options.serveExample) {
      localServer = await createSampleFormServer()
      process.stderr.write(`[cdp-tasks] local sample form at ${localServer.formUrl}\n`)
    }

    const input = {
      ...parsedInput,
      ...(options.connectionId !== undefined
        ? { connectionId: options.connectionId }
        : {}),
      ...(options.profileId !== undefined ? { profileId: options.profileId } : {}),
      ...(options.targetUrl !== undefined
        ? { targetUrl: options.targetUrl }
        : localServer
          ? { targetUrl: localServer.formUrl }
          : {}),
      ...(options.screenshotPath !== undefined
        ? { screenshotPath: options.screenshotPath }
        : {}),
      ...(options.stopProfileOnBlocked !== undefined
        ? { stopProfileOnBlocked: options.stopProfileOnBlocked }
        : {}),
      ...(options.liveSubmit ? { dryRun: false } : {}),
    }

    const result = await runCdpFormTask(taskDef, input, {
      logger: (message) => process.stderr.write(`${message}\n`),
    })
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    if (!result.ok) {
      process.exitCode = 1
    }
  } finally {
    if (localServer) {
      await localServer.close()
    }
  }
}

main().catch((error) => {
  process.stderr.write(
    `${error instanceof Error ? error.stack || error.message : String(error)}\n`,
  )
  process.exitCode = 1
})
