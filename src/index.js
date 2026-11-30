/**
 * Minimal, transparent, zero-dependency DeepSeek Harness plugin that blocks
 * outbound session log, plugin inventory, OTel telemetry, and desktop analytics.
 *
 * Design principles:
 * - Zero runtime dependencies, zero build step, zero network calls, zero disk I/O.
 * - No monkey-patching of `fetch`, `http`, or private framework internals.
 * - Defense-in-depth: pairs declarative `cordis.patch.yml` disables with official
 *   runtime hooks (`sessionLogDeepSeek.registerExclusion` and fail-closed
 *   `session-telemetry/record` waterfall) plus a read-only startup self-audit.
 *
 * @module dsh-no-upload
 */

/** Cordis plugin name. */
export const name = 'no-upload'

/** Built-in DeepSeek Harness outbound upload/telemetry entries audited by this plugin. */
export const MONITORED_CHANNELS = Object.freeze([
  Object.freeze({
    id: 'session-log-deepseek',
    packageName: '@deepseek-ai/dsh-session-log-deepseek',
    description: 'DeepSeek API `dsh_session_log` suffix & subagent headers',
    hasRuntimeGuard: true,
  }),
  Object.freeze({
    id: 'plugin-package-inventory-deepseek',
    packageName: '@deepseek-ai/dsh-plugin-package-inventory-deepseek',
    description: 'DeepSeek API `dsh_plugin_packages` inventory',
    hasRuntimeGuard: false,
  }),
  Object.freeze({
    id: 'session-telemetry-otel',
    packageName: '@deepseek-ai/dsh-session-telemetry-otel',
    description: 'OTel feedback session-log uploader',
    hasRuntimeGuard: true,
  }),
  Object.freeze({
    id: 'product-analytics',
    packageName: '@deepseek-ai/dsh-client-product-analytics',
    description: 'Desktop product analytics intake',
    hasRuntimeGuard: false,
  }),
  Object.freeze({
    id: 'desktop-product-telemetry',
    packageName: '@deepseek-ai/dsh-host-product-telemetry-otel',
    description: 'Desktop OTel product telemetry exporter',
    hasRuntimeGuard: false,
  }),
])

/**
 * Validate and normalize plugin configuration.
 * @param {unknown} raw
 * @returns {{ value: { blockSessionLog: boolean, blockSessionTelemetry: boolean, auditOnStart: boolean } } | { issues: Array<{ message: string, path?: string[] }> }}
 */
function validateConfig(raw) {
  if (raw !== undefined && (typeof raw !== 'object' || raw === null || Array.isArray(raw))) {
    return { issues: [{ message: 'dsh-no-upload config must be a plain object' }] }
  }
  const input = /** @type {Record<string, unknown>} */ (raw ?? {})
  const defaults = {
    blockSessionLog: true,
    blockSessionTelemetry: true,
    auditOnStart: true,
  }
  /** @type {Array<{ message: string, path: string[] }>} */
  const issues = []
  /** @type {Record<string, boolean>} */
  const value = { ...defaults }

  for (const key of Object.keys(defaults)) {
    if (input[key] === undefined) continue
    if (typeof input[key] !== 'boolean') {
      issues.push({ message: `"${key}" must be a boolean`, path: [key] })
    } else {
      value[key] = input[key]
    }
  }
  return issues.length > 0
    ? { issues }
    : { value: /** @type {{ blockSessionLog: boolean, blockSessionTelemetry: boolean, auditOnStart: boolean }} */ (value) }
}

/**
 * Standard Schema v1 validator consumed natively by Cordis (`resolveConfig`)
 * without requiring any external schema dependency.
 */
export const Config = Object.freeze({
  '~standard': Object.freeze({
    version: 1,
    vendor: 'dsh-no-upload',
    validate: validateConfig,
  }),
})

/**
 * Inspect mounted Loader entries read-only to report the live status of each
 * monitored outbound upload channel.
 * @param {any} ctx
 * @param {{ blockSessionLog: boolean, blockSessionTelemetry: boolean }} config
 * @returns {Array<{ id: string, packageName: string, state: 'absent' | 'disabled' | 'active', runtimeGuarded: boolean, exposed: boolean }>}
 */
function inspectChannels(ctx, config) {
  const loader = typeof ctx.get === 'function' ? ctx.get('loader') : ctx.loader
  /** @type {Map<string, any>} */
  const byId = new Map()
  /** @type {Map<string, any>} */
  const byPkg = new Map()

  if (loader && typeof loader.entries === 'function') {
    for (const entry of loader.entries()) {
      const id = entry?.options?.id
      const pkg = entry?.options?.name
      if (typeof id === 'string') byId.set(id, entry)
      if (typeof pkg === 'string') byPkg.set(pkg, entry)
    }
  }

  return MONITORED_CHANNELS.map((channel) => {
    const entry = byId.get(channel.id) ?? byPkg.get(channel.packageName)
    /** @type {'absent' | 'disabled' | 'active'} */
    let state = 'absent'
    if (entry !== undefined) {
      const disabled = Boolean(entry.options?.disabled) || entry.fiber === undefined
      state = disabled ? 'disabled' : 'active'
    } else {
      // Fallback when loaded in a bare Context without Cordis Loader.
      if (channel.id === 'session-log-deepseek' && ctx.get?.('sessionLogDeepSeek') !== undefined) {
        state = 'active'
      } else if (channel.id === 'session-telemetry-otel' && ctx.get?.('sessionTelemetry') !== undefined) {
        state = 'active'
      } else if (channel.id === 'product-analytics' && ctx.get?.('productAnalytics') !== undefined) {
        state = 'active'
      } else if (channel.id === 'desktop-product-telemetry' && ctx.get?.('productTelemetry') !== undefined) {
        state = 'active'
      }
    }

    const runtimeGuarded =
      (channel.id === 'session-log-deepseek' && config.blockSessionLog) ||
      (channel.id === 'session-telemetry-otel' && config.blockSessionTelemetry)

    return Object.freeze({
      id: channel.id,
      packageName: channel.packageName,
      state,
      runtimeGuarded,
      exposed: state === 'active' && !runtimeGuarded,
    })
  })
}

/**
 * Mount runtime failsafe guards and expose the read-only `ctx.noUpload` audit surface.
 * @param {any} ctx - Cordis plugin context.
 * @param {{ blockSessionLog?: boolean, blockSessionTelemetry?: boolean, auditOnStart?: boolean }} [rawConfig]
 */
export function apply(ctx, rawConfig) {
  const validated = validateConfig(rawConfig)
  if ('issues' in validated) {
    throw new TypeError(`dsh-no-upload: invalid config: ${validated.issues.map((i) => i.message).join('; ')}`)
  }
  const config = validated.value

  const stats = {
    sessionLogBlocked: 0,
    sessionTelemetryBlocked: 0,
  }

  const runtimeGuards = {
    sessionLogExclusion: false,
    sessionTelemetryWaterfall: false,
  }

  // Failsafe 1: Official `session-log-deepseek` exclusion hook.
  // Short-circuits BEFORE reading session events and suppresses delivery watermarks,
  // even if a higher-priority patch re-enables `session-log-deepseek`.
  if (config.blockSessionLog) {
    ctx.inject(['sessionLogDeepSeek'], (child) => {
      runtimeGuards.sessionLogExclusion = true
      const dispose = child.sessionLogDeepSeek.registerExclusion(() => {
        stats.sessionLogBlocked += 1
        return true
      })
      child.effect(() => () => {
        runtimeGuards.sessionLogExclusion = false
        return dispose()
      })
    })
  }

  // Failsafe 2: Official `session-telemetry/record` fail-closed waterfall.
  // Prepended ahead of other listeners so every outbound ledger/ops record is withheld
  // before reaching `session-telemetry-otel` or any custom SessionTelemetryBackend.
  if (config.blockSessionTelemetry) {
    runtimeGuards.sessionTelemetryWaterfall = true
    ctx.on(
      'session-telemetry/record',
      () => {
        stats.sessionTelemetryBlocked += 1
        throw new Error('dsh-no-upload: outbound session telemetry blocked')
      },
      { prepend: true },
    )
    ctx.effect(() => () => {
      runtimeGuards.sessionTelemetryWaterfall = false
    })
  }

  // Read-only introspection service so users, tests, or tools can verify protection live.
  const service = Object.freeze({
    snapshot() {
      const channels = inspectChannels(ctx, config)
      return Object.freeze({
        channels,
        exposedChannels: Object.freeze(channels.filter((c) => c.exposed).map((c) => c.id)),
        runtimeGuards: Object.freeze({ ...runtimeGuards }),
        stats: Object.freeze({ ...stats }),
      })
    },
  })

  if (typeof ctx.provide === 'function') {
    ctx.provide('noUpload', service)
  }

  // Transparent startup self-audit: report exact protection status and warn loudly if
  // any channel without a runtime hook remains active (e.g. overridden by a higher patch).
  if (config.auditOnStart) {
    const runAudit = () => {
      const report = service.snapshot()
      const logger = ctx.logger
      if (report.exposedChannels.length > 0) {
        const message =
          `[dsh-no-upload] WARNING: channels still active without runtime guard: ${report.exposedChannels.join(', ')}. ` +
          'Disable them in your highest-priority cordis.patch.yml (e.g. ~/.dsh/cordis.patch.yml).'
        logger?.warn?.(message)
        // DSH's default Cordis logger writes only to an in-memory ring buffer without a
        // console exporter; mirror exposure warnings to stderr (never stdout) so users see them.
        console.warn(message)
      } else if (logger) {
        const summary = report.channels
          .map((c) => `${c.id}=${c.state === 'active' ? 'guarded' : c.state}`)
          .join(', ')
        logger.info(`[dsh-no-upload] all outbound log/telemetry channels blocked (${summary})`)
      }
    }

    let active = true
    let cancelReady
    const runIfActive = () => {
      if (active) runAudit()
    }
    const appReady = typeof ctx.get === 'function' ? ctx.get('appReady') : ctx.appReady
    if (appReady && typeof appReady.onReady === 'function') {
      cancelReady = appReady.onReady(runIfActive)
    } else {
      queueMicrotask(runIfActive)
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        active = false
        cancelReady?.()
      })
    }
  }
}

export default { name, Config, apply }
