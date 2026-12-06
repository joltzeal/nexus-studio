import { mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

import { createDebugKit } from '../automation-debug-kit.mjs'
import { connectPlaywrightOverCdp } from './cdp-connector.mjs'
import {
  TASK_STATUS,
  redactFieldValue,
  validateTaskDefinition,
  validateTaskRunInput,
} from './contract.mjs'
import { resolveTaskFields, validateResolvedFields } from './data-resolver.mjs'

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function isTimeoutError(error) {
  const name = error instanceof Error ? error.name : ''
  const message = errorMessage(error)
  return name === 'TimeoutError' || /\btimeout\b|\btimed out\b/i.test(message)
}

async function detectBlockedState(page, taskDef) {
  const currentUrl = page.url()
  for (const pattern of taskDef.blockedUrlPatterns) {
    if (pattern.test(currentUrl)) {
      return {
        reason: 'blocked_url',
        matched: String(pattern),
        currentUrl,
      }
    }
  }
  for (const selector of taskDef.blockedSelectors) {
    try {
      const locator = page.locator(selector).first()
      if ((await locator.count()) > 0 && (await locator.isVisible())) {
        return {
          reason: 'blocked_selector',
          matched: selector,
          currentUrl,
        }
      }
    } catch {
      // Ignore selector inspection failure during fail-fast check.
    }
  }
  return null
}

async function collectInlineErrors(page, selectors) {
  const messages = []
  for (const selector of selectors) {
    try {
      const locator = page.locator(selector)
      const count = await locator.count()
      for (let index = 0; index < count; index += 1) {
        const item = locator.nth(index)
        if (!(await item.isVisible())) continue
        const text = (await item.textContent())?.trim() ?? ''
        if (text) messages.push({ selector, message: text })
      }
    } catch {
      // Skip unreadable error selector.
    }
  }
  return messages
}

async function captureOptionalScreenshot(page, screenshotPath) {
  if (!screenshotPath || !page || typeof page.screenshot !== 'function') {
    return null
  }
  try {
    await mkdir(dirname(screenshotPath), { recursive: true })
    await page.screenshot({ path: screenshotPath, fullPage: true })
    return screenshotPath
  } catch {
    return null
  }
}

async function fillSingleField(page, field, value, timeoutMs) {
  const locator = page.locator(field.selector).first()
  if (field.type === 'checkbox') {
    const desired = Boolean(value)
    await locator.waitFor({ state: 'attached', timeout: timeoutMs })
    if (desired) {
      try {
        await locator.check({ timeout: timeoutMs })
      } catch (checkError) {
        if (!field.labelSelector) throw checkError
        await page.locator(field.labelSelector).first().click({ timeout: timeoutMs })
      }
    } else {
      try {
        await locator.uncheck({ timeout: timeoutMs })
      } catch (uncheckError) {
        if (!field.labelSelector) throw uncheckError
        if (await locator.isChecked()) {
          await page.locator(field.labelSelector).first().click({ timeout: timeoutMs })
        }
      }
    }
    const actual = await locator.isChecked()
    return {
      verified: actual === desired,
      actual,
      expected: desired,
    }
  }

  await locator.waitFor({ state: 'visible', timeout: timeoutMs })
  const text = String(value)
  if (field.type === 'select') {
    await locator.selectOption(text, { timeout: timeoutMs })
  } else {
    await locator.fill(text, { timeout: timeoutMs })
  }
  const actual = await locator.inputValue()
  return {
    verified: actual === text,
    actual,
    expected: text,
  }
}

async function inspectSubmitButton(page, selector) {
  if (!selector) return { present: false, visible: false, enabled: false }
  try {
    const locator = page.locator(selector).first()
    const count = await locator.count()
    if (count === 0) return { present: false, visible: false, enabled: false }
    const visible = await locator.isVisible()
    const enabled = visible ? await locator.isEnabled() : false
    return { present: true, visible, enabled }
  } catch {
    return { present: false, visible: false, enabled: false }
  }
}

/**
 * Executes a declarative standard-CDP form task against a Raccoon Profile.
 *
 * Guarantees:
 * - Defaults to `dryRun: true` (fills and verifies fields without clicking submit).
 * - Fails fast with `status: "blocked"` on unexpected redirects or challenge/gate
 *   pages; never waits out, solves, or bypasses anti-bot challenges.
 * - Redacts secret/password values from all returned reports.
 * - Accepts injectable `kit` and `connectOverCdp` for deterministic unit tests
 *   and future MCP / Agent tool wrapping.
 */
export async function runCdpFormTask(rawTaskDef, rawInput, deps = {}) {
  const now = deps.now ?? (() => Date.now())
  const startedAt = now()
  const log = deps.logger ?? (() => {})

  let taskDef
  let input
  try {
    taskDef = validateTaskDefinition(rawTaskDef)
    input = validateTaskRunInput(rawInput, taskDef)
  } catch (error) {
    return {
      ok: false,
      status: TASK_STATUS.VALIDATION_ERROR,
      taskId: rawTaskDef?.id ?? null,
      step: 'validate_input',
      dryRun: rawInput?.dryRun !== false,
      durationMs: Math.max(0, now() - startedAt),
      currentUrl: null,
      reusedCdp: false,
      profileStopped: false,
      fieldReport: [],
      inlineErrors: [],
      validationErrors: [
        { field: null, code: 'invalid_spec', message: errorMessage(error) },
      ],
      submitReady: false,
      screenshotPath: null,
      error: { code: 'invalid_spec', message: errorMessage(error) },
    }
  }

  const kit =
    deps.kit ??
    createDebugKit({
      connectionId: input.connectionId,
    })
  const connectOverCdp = deps.connectOverCdp ?? connectPlaywrightOverCdp

  const makeResult = (overrides) => ({
    ok:
      overrides.status === TASK_STATUS.DRY_RUN_OK ||
      overrides.status === TASK_STATUS.COMPLETED,
    taskId: taskDef.id,
    connectionId: input.connectionId,
    profileId: input.profileId,
    dryRun: input.dryRun,
    durationMs: Math.max(0, now() - startedAt),
    currentUrl: null,
    reusedCdp: false,
    profileStopped: false,
    fieldReport: [],
    inlineErrors: [],
    validationErrors: [],
    submitReady: false,
    screenshotPath: null,
    ...overrides,
  })

  // Step 1: Resolve data from explicit fields + optional Raccoon plugin bindings.
  log(`[${taskDef.id}] resolving fields`)
  let resolved
  try {
    resolved = await resolveTaskFields(taskDef, input, kit)
  } catch (error) {
    return makeResult({
      status: TASK_STATUS.FAILED,
      step: 'resolve_data',
      error: { code: 'plugin_data_error', message: errorMessage(error) },
    })
  }

  const validationErrors = validateResolvedFields(taskDef, resolved.values)
  if (validationErrors.length > 0) {
    return makeResult({
      status: TASK_STATUS.VALIDATION_ERROR,
      step: 'resolve_data',
      validationErrors,
      error: {
        code: 'field_validation_failed',
        message: `${validationErrors.length} field(s) failed local validation`,
      },
    })
  }

  // Step 2: Obtain or reuse live Raccoon Profile CDP endpoint.
  log(`[${taskDef.id}] ensuring profile CDP`)
  let cdpInfo
  try {
    cdpInfo = await kit.ensureProfileCdp(input.profileId, {
      connectionId: input.connectionId,
      ...input.startOptions,
    })
  } catch (error) {
    return makeResult({
      status: TASK_STATUS.PROFILE_ERROR,
      step: 'connect_cdp',
      error: { code: 'cdp_unavailable', message: errorMessage(error) },
    })
  }

  let session = null
  let step = 'connect_cdp'
  let result = null
  const fieldReport = []

  try {
    session = await connectOverCdp(cdpInfo.cdp.web_socket_debugger_url, {
      timeoutMs: input.stepTimeoutMs,
      reuseExistingPage: input.reuseExistingPage,
    })
    const { page } = session

    // Step 3: Navigate and run fail-fast route / gate checks.
    step = 'navigate'
    log(`[${taskDef.id}] navigating to ${input.targetUrl}`)
    await page.goto(input.targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: input.stepTimeoutMs,
    })

    const immediateBlock = await detectBlockedState(page, taskDef)
    if (immediateBlock) {
      const screenshotPath = await captureOptionalScreenshot(page, input.screenshotPath)
      result = makeResult({
        status: TASK_STATUS.BLOCKED,
        step,
        reusedCdp: cdpInfo.reused,
        currentUrl: immediateBlock.currentUrl,
        screenshotPath,
        block: immediateBlock,
        error: {
          code: immediateBlock.reason,
          message: `Stopped immediately on blocked page (${immediateBlock.matched})`,
        },
      })
    } else if (
      taskDef.expectedUrlPattern &&
      !taskDef.expectedUrlPattern.test(page.url())
    ) {
      const currentUrl = page.url()
      const screenshotPath = await captureOptionalScreenshot(page, input.screenshotPath)
      result = makeResult({
        status: TASK_STATUS.BLOCKED,
        step,
        reusedCdp: cdpInfo.reused,
        currentUrl,
        screenshotPath,
        block: {
          reason: 'unexpected_redirect',
          matched: String(taskDef.expectedUrlPattern),
          currentUrl,
        },
        error: {
          code: 'unexpected_redirect',
          message: `Navigation landed outside expected URL pattern: ${currentUrl}`,
        },
      })
    } else {
      try {
        await page
          .locator(taskDef.formSelector)
          .first()
          .waitFor({ state: 'visible', timeout: input.stepTimeoutMs })
      } catch (waitError) {
        const postWaitBlock = await detectBlockedState(page, taskDef)
        const screenshotPath = await captureOptionalScreenshot(page, input.screenshotPath)
        if (postWaitBlock) {
          result = makeResult({
            status: TASK_STATUS.BLOCKED,
            step,
            reusedCdp: cdpInfo.reused,
            currentUrl: postWaitBlock.currentUrl,
            screenshotPath,
            block: postWaitBlock,
            error: {
              code: postWaitBlock.reason,
              message: `Stopped immediately on blocked page (${postWaitBlock.matched})`,
            },
          })
        } else {
          result = makeResult({
            status: isTimeoutError(waitError) ? TASK_STATUS.TIMEOUT : TASK_STATUS.FAILED,
            step,
            reusedCdp: cdpInfo.reused,
            currentUrl: page.url(),
            screenshotPath,
            error: {
              code: isTimeoutError(waitError) ? 'form_timeout' : 'form_unavailable',
              message: errorMessage(waitError),
            },
          })
        }
      }
    }

    // Step 4: Fill declarative fields and verify read-back values.
    if (!result) {
      step = 'fill_form'
      log(`[${taskDef.id}] filling ${taskDef.fields.length} field(s)`)
      for (const field of taskDef.fields) {
        const value = resolved.values[field.name]
        if (value === undefined || value === null) {
          fieldReport.push({
            name: field.name,
            type: field.type,
            selector: field.selector,
            source: resolved.sources[field.name] ?? 'skipped',
            skipped: true,
            verified: true,
            value: null,
          })
          continue
        }
        const outcome = await fillSingleField(page, field, value, input.stepTimeoutMs)
        fieldReport.push({
          name: field.name,
          type: field.type,
          selector: field.selector,
          source: resolved.sources[field.name] ?? 'input',
          skipped: false,
          verified: outcome.verified,
          value: redactFieldValue(field, outcome.actual),
        })
      }

      // Step 5: Verify read-back, inline errors, and submit button readiness.
      step = 'verify_form'
      const inlineErrors = await collectInlineErrors(page, taskDef.errorSelectors)
      const submitState = await inspectSubmitButton(page, taskDef.submitSelector)
      const unverified = fieldReport.filter((entry) => !entry.verified)

      if (unverified.length > 0 || inlineErrors.length > 0) {
        const screenshotPath = await captureOptionalScreenshot(page, input.screenshotPath)
        result = makeResult({
          status: TASK_STATUS.VALIDATION_ERROR,
          step,
          reusedCdp: cdpInfo.reused,
          currentUrl: page.url(),
          fieldReport,
          inlineErrors,
          submitReady: submitState.enabled,
          screenshotPath,
          error: {
            code:
              unverified.length > 0
                ? 'field_readback_mismatch'
                : 'form_inline_validation_error',
            message:
              unverified.length > 0
                ? `Read-back mismatch on field(s): ${unverified.map((f) => f.name).join(', ')}`
                : `Form displayed ${inlineErrors.length} inline validation error(s)`,
          },
        })
      } else if (input.dryRun) {
        const screenshotPath = await captureOptionalScreenshot(page, input.screenshotPath)
        result = makeResult({
          status: TASK_STATUS.DRY_RUN_OK,
          step,
          reusedCdp: cdpInfo.reused,
          currentUrl: page.url(),
          fieldReport,
          inlineErrors: [],
          submitReady: submitState.enabled,
          screenshotPath,
        })
      } else {
        // Explicit live submit (only when caller sets dryRun: false).
        step = 'submit'
        if (!taskDef.submitSelector || !submitState.enabled) {
          const screenshotPath = await captureOptionalScreenshot(
            page,
            input.screenshotPath,
          )
          result = makeResult({
            status: TASK_STATUS.VALIDATION_ERROR,
            step,
            reusedCdp: cdpInfo.reused,
            currentUrl: page.url(),
            fieldReport,
            inlineErrors: [],
            submitReady: submitState.enabled,
            screenshotPath,
            error: {
              code: 'submit_not_ready',
              message: 'Submit button is missing or disabled',
            },
          })
        } else {
          await page
            .locator(taskDef.submitSelector)
            .first()
            .click({ timeout: input.stepTimeoutMs })
          const postSubmitBlock = await detectBlockedState(page, taskDef)
          const postSubmitErrors = await collectInlineErrors(page, taskDef.errorSelectors)
          const screenshotPath = await captureOptionalScreenshot(
            page,
            input.screenshotPath,
          )
          if (postSubmitBlock) {
            result = makeResult({
              status: TASK_STATUS.BLOCKED,
              step,
              reusedCdp: cdpInfo.reused,
              currentUrl: postSubmitBlock.currentUrl,
              fieldReport,
              inlineErrors: postSubmitErrors,
              submitReady: submitState.enabled,
              screenshotPath,
              block: postSubmitBlock,
              error: {
                code: postSubmitBlock.reason,
                message: `Stopped immediately on blocked page (${postSubmitBlock.matched})`,
              },
            })
          } else if (postSubmitErrors.length > 0) {
            result = makeResult({
              status: TASK_STATUS.VALIDATION_ERROR,
              step,
              reusedCdp: cdpInfo.reused,
              currentUrl: page.url(),
              fieldReport,
              inlineErrors: postSubmitErrors,
              submitReady: submitState.enabled,
              screenshotPath,
              error: {
                code: 'form_submit_validation_error',
                message: `Form returned ${postSubmitErrors.length} validation error(s) after submit`,
              },
            })
          } else {
            result = makeResult({
              status: TASK_STATUS.COMPLETED,
              step,
              reusedCdp: cdpInfo.reused,
              currentUrl: page.url(),
              fieldReport,
              inlineErrors: [],
              submitReady: submitState.enabled,
              screenshotPath,
            })
          }
        }
      }
    }
  } catch (error) {
    const screenshotPath = await captureOptionalScreenshot(
      session?.page,
      input.screenshotPath,
    )
    result = makeResult({
      status: isTimeoutError(error) ? TASK_STATUS.TIMEOUT : TASK_STATUS.FAILED,
      step,
      reusedCdp: cdpInfo.reused,
      currentUrl: session?.page?.url?.() ?? null,
      fieldReport,
      screenshotPath,
      error: {
        code: isTimeoutError(error) ? 'step_timeout' : 'cdp_step_failed',
        message: errorMessage(error),
      },
    })
  } finally {
    if (session) {
      await session.disconnect()
    }
  }

  const shouldStopProfile =
    (result.status === TASK_STATUS.BLOCKED && input.stopProfileOnBlocked) ||
    ((result.status === TASK_STATUS.DRY_RUN_OK ||
      result.status === TASK_STATUS.COMPLETED) &&
      input.stopProfileOnComplete) ||
    ((result.status === TASK_STATUS.FAILED ||
      result.status === TASK_STATUS.TIMEOUT ||
      result.status === TASK_STATUS.VALIDATION_ERROR) &&
      input.stopProfileOnFailure)

  if (shouldStopProfile) {
    try {
      await kit.stopProfile(input.profileId, input.connectionId)
      result.profileStopped = true
    } catch (stopError) {
      result.profileStopped = false
      result.stopError = errorMessage(stopError)
    }
  }

  result.durationMs = Math.max(0, now() - startedAt)
  return result
}
