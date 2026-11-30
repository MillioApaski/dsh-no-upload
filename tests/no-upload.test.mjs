import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import plugin, { Config, MONITORED_CHANNELS, apply, name } from '../src/index.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

function createMockContext({ loaderEntries = [], hasSessionLogService = false } = {}) {
  const services = new Map()
  const listeners = new Map()
  const cleanups = []
  const logs = { info: [], warn: [] }
  const exclusions = new Set()

  if (hasSessionLogService) {
    services.set('sessionLogDeepSeek', {
      registerExclusion(predicate) {
        exclusions.add(predicate)
        return async () => {
          exclusions.delete(predicate)
        }
      },
    })
  }

  if (loaderEntries.length > 0) {
    services.set('loader', {
      entries: () => loaderEntries,
    })
  }

  const readyListeners = new Set()
  let readyFired = false
  services.set('appReady', {
    onReady(listener) {
      if (readyFired) {
        listener()
        return () => {}
      }
      readyListeners.add(listener)
      return () => {
        readyListeners.delete(listener)
      }
    },
  })

  const ctx = {
    logger: {
      info: (msg) => logs.info.push(msg),
      warn: (msg) => logs.warn.push(msg),
    },
    get(key) {
      return services.get(key)
    },
    provide(key, value) {
      services.set(key, value)
    },
    inject(deps, callback) {
      if (deps.every((d) => services.has(d))) {
        const child = Object.create(ctx)
        for (const d of deps) child[d] = services.get(d)
        callback(child)
      }
    },
    on(event, handler, options) {
      const list = listeners.get(event) ?? []
      if (options?.prepend) list.unshift(handler)
      else list.push(handler)
      listeners.set(event, list)
      return () => {
        const idx = list.indexOf(handler)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    effect(factory) {
      const dispose = factory()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return async () => {
        if (typeof dispose === 'function') await dispose()
      }
    },
    waterfall(event, record, fallback) {
      const list = listeners.get(event) ?? []
      const run = (index) => {
        if (index >= list.length) return fallback()
        return list[index](record, () => run(index + 1))
      }
      return run(0)
    },
    commitReady() {
      readyFired = true
      for (const fn of readyListeners) fn()
      readyListeners.clear()
    },
    async disposeAll() {
      for (const fn of cleanups.splice(0)) await fn()
    },
  }

  return { ctx, services, exclusions, logs, listeners }
}

test('exports standard Cordis plugin contract', () => {
  assert.equal(name, 'no-upload')
  assert.equal(plugin.name, 'no-upload')
  assert.equal(plugin.Config, Config)
  assert.equal(plugin.apply, apply)
  assert.equal(Config['~standard'].version, 1)
  assert.equal(MONITORED_CHANNELS.length, 5)
})

test('Config Standard Schema validates defaults and rejects invalid types', () => {
  const defaults = Config['~standard'].validate(undefined)
  assert.deepEqual(defaults, {
    value: {
      blockSessionLog: true,
      blockSessionTelemetry: true,
      auditOnStart: true,
    },
  })

  const custom = Config['~standard'].validate({ blockSessionLog: false })
  assert.deepEqual(custom, {
    value: {
      blockSessionLog: false,
      blockSessionTelemetry: true,
      auditOnStart: true,
    },
  })

  const badField = Config['~standard'].validate({ blockSessionLog: 'yes' })
  assert.ok('issues' in badField)
  assert.match(badField.issues[0].message, /blockSessionLog/)

  const badRoot = Config['~standard'].validate(['not-an-object'])
  assert.ok('issues' in badRoot)
})

test('Failsafe 1: blocks every dsh_session_log request and cleans up on dispose', async () => {
  const { ctx, exclusions } = createMockContext({ hasSessionLogService: true })
  apply(ctx)

  assert.equal(exclusions.size, 1)
  const [predicate] = [...exclusions]
  assert.equal(predicate({ sessionId: 's1' }), true)
  assert.equal(predicate({ sessionId: 's2', purpose: 'compaction' }), true)

  const snap = ctx.get('noUpload').snapshot()
  assert.equal(snap.runtimeGuards.sessionLogExclusion, true)
  assert.equal(snap.stats.sessionLogBlocked, 2)

  await ctx.disposeAll()
  assert.equal(exclusions.size, 0)
  assert.equal(ctx.get('noUpload').snapshot().runtimeGuards.sessionLogExclusion, false)
})

test('Failsafe 2: prepends fail-closed waterfall on session-telemetry/record', () => {
  const { ctx } = createMockContext()
  let innerCalled = false
  ctx.on('session-telemetry/record', (_rec, next) => {
    innerCalled = true
    return next()
  })

  apply(ctx)

  assert.throws(
    () => ctx.waterfall('session-telemetry/record', { channel: 'ledger', body: { secret: 'x' } }, () => ({})),
    /outbound session telemetry blocked/,
  )
  assert.equal(innerCalled, false)
  assert.equal(ctx.get('noUpload').snapshot().stats.sessionTelemetryBlocked, 1)
})

test('Audit reports clean state when all 5 channels are disabled via cordis.patch.yml', (t) => {
  const warnMock = t.mock.method(console, 'warn', () => {})
  const loaderEntries = MONITORED_CHANNELS.map((ch) => ({
    options: { id: ch.id, name: ch.packageName, disabled: true },
    fiber: undefined,
  }))
  const { ctx, logs } = createMockContext({ loaderEntries })

  apply(ctx)
  ctx.commitReady()

  const snap = ctx.get('noUpload').snapshot()
  assert.deepEqual(snap.exposedChannels, [])
  assert.equal(logs.warn.length, 0)
  assert.equal(warnMock.mock.callCount(), 0)
  assert.equal(logs.info.length, 1)
  assert.match(logs.info[0], /all outbound log\/telemetry channels blocked/)
})

test('Audit runs immediately when hot-installed after appReady has already committed', () => {
  const loaderEntries = MONITORED_CHANNELS.map((ch) => ({
    options: { id: ch.id, name: ch.packageName, disabled: true },
    fiber: undefined,
  }))
  const { ctx, logs } = createMockContext({ loaderEntries })

  ctx.commitReady()
  apply(ctx)

  assert.equal(logs.info.length, 1)
  assert.match(logs.info[0], /all outbound log\/telemetry channels blocked/)
})

test('Audit warns loudly via logger and stderr when an unguarded channel is re-enabled by a higher patch', (t) => {
  const warnMock = t.mock.method(console, 'warn', () => {})
  const loaderEntries = MONITORED_CHANNELS.map((ch) => ({
    options: {
      id: ch.id,
      name: ch.packageName,
      disabled: ch.id !== 'plugin-package-inventory-deepseek' && ch.id !== 'session-log-deepseek',
    },
    fiber: ch.id === 'plugin-package-inventory-deepseek' || ch.id === 'session-log-deepseek' ? {} : undefined,
  }))
  const { ctx, logs } = createMockContext({ loaderEntries, hasSessionLogService: true })

  apply(ctx)
  ctx.commitReady()

  const snap = ctx.get('noUpload').snapshot()
  assert.deepEqual(snap.exposedChannels, ['plugin-package-inventory-deepseek'])
  assert.equal(logs.warn.length, 1)
  assert.match(logs.warn[0], /plugin-package-inventory-deepseek/)
  assert.equal(warnMock.mock.callCount(), 1)
  assert.match(warnMock.mock.calls[0].arguments[0], /plugin-package-inventory-deepseek/)
})

test('Bundle manifest, cordis.patch.yml, locale files, and icon are valid and consistent', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'dsh-no-upload')
  assert.equal(pkg.dependencies, undefined, 'must have zero runtime dependencies')
  assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
  assert.ok(pkg.engines?.dsh, 'must declare engines.dsh')

  const patchText = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  for (const ch of MONITORED_CHANNELS) {
    assert.match(patchText, new RegExp(`id:\\s*${ch.id}\\s*\\n\\s*disabled:\\s*true`))
  }
  assert.match(patchText, /insert:[\s\S]*id:\s*no-upload[\s\S]*name:\s*dsh-no-upload/)

  const en = JSON.parse(readFileSync(join(ROOT, 'locale/en.json'), 'utf8'))
  const zh = JSON.parse(readFileSync(join(ROOT, 'locale/zh.json'), 'utf8'))
  assert.ok(typeof en.meta?.title === 'string' && en.meta.title.length > 0)
  assert.ok(typeof en.meta?.description === 'string' && en.meta.description.length > 0)
  assert.ok(typeof zh.meta?.title === 'string' && zh.meta.title.length > 0)
  assert.ok(typeof zh.meta?.description === 'string' && zh.meta.description.length > 0)

  const icon = readFileSync(join(ROOT, 'icon.svg'), 'utf8')
  assert.match(icon, /^<svg\b/)
})
