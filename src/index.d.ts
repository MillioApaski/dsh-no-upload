import type { Context } from '@deepseek-ai/cordis'

export const name: 'no-upload'

export interface Config {
  /** Register an unconditional `sessionLogDeepSeek` exclusion as a runtime failsafe. Default: `true`. */
  blockSessionLog?: boolean
  /** Withhold all outbound records via the fail-closed `session-telemetry/record` waterfall. Default: `true`. */
  blockSessionTelemetry?: boolean
  /** Log a read-only protection audit summary when DSH finishes starting. Default: `true`. */
  auditOnStart?: boolean
}

export interface ChannelAuditEntry {
  readonly id: string
  readonly packageName: string
  readonly state: 'absent' | 'disabled' | 'active'
  readonly runtimeGuarded: boolean
  readonly exposed: boolean
}

export interface NoUploadSnapshot {
  readonly channels: readonly ChannelAuditEntry[]
  readonly exposedChannels: readonly string[]
  readonly runtimeGuards: {
    readonly sessionLogExclusion: boolean
    readonly sessionTelemetryWaterfall: boolean
  }
  readonly stats: {
    readonly sessionLogBlocked: number
    readonly sessionTelemetryBlocked: number
  }
}

export interface NoUploadService {
  snapshot(): NoUploadSnapshot
}

export const MONITORED_CHANNELS: ReadonlyArray<{
  readonly id: string
  readonly packageName: string
  readonly description: string
  readonly hasRuntimeGuard: boolean
}>

export const Config: {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: 'dsh-no-upload'
    validate(raw: unknown):
      | { value: Required<Config> }
      | { issues: ReadonlyArray<{ message: string; path?: readonly string[] }> }
  }
}

export function apply(ctx: Context, config?: Config): void

declare module '@deepseek-ai/cordis' {
  interface Context {
    noUpload: NoUploadService
  }
}

declare const plugin: {
  readonly name: typeof name
  readonly Config: typeof Config
  readonly apply: typeof apply
}

export default plugin
