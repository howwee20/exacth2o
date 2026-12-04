import { readFile, rename, writeFile } from 'fs/promises'

export interface ManualPulseRequest {
  pulseId: string
  commandId: string
  relayAddress: number
  address: number
  durationMilliseconds: number
}

interface ManualPulseRecord extends ManualPulseRequest {
  // close_failed: the valve may still be open. The record stays active and closing is retried.
  status: 'opening' | 'open' | 'closing' | 'close_failed' | 'closed' | 'failed' | 'recovered_closed'
  startedAt: string
  closedAt?: string
  error?: string
  /** Why a pulse ended before its timer, e.g. an operator took manual control. */
  interruptedBy?: string
}

interface ManualPulseState {
  active: ManualPulseRecord | null
  records: ManualPulseRecord[]
}

export interface ManualPulseResult {
  pulseId: string
  commandId: string
  status: ManualPulseRecord['status']
  duplicate: boolean
  startedAt: string
  closedAt?: string
  interruptedBy?: string
}

type ValveOperation = (request: ManualPulseRequest) => Promise<void> | void

export interface ManualPulseEvents {
  /** The output is confirmed closed, whichever way it was closed. */
  onClosed?: (request: ManualPulseRequest) => void
  /** Closing failed. Called once per pulse; the output must stay owned while closing is retried. */
  onCloseFailed?: (request: ManualPulseRequest, error: unknown) => void
}

const CLOSE_RETRY_MS = 1_000

const emptyState = (): ManualPulseState => ({ active: null, records: [] })

export class ManualPulseManager {
  private state: ManualPulseState = emptyState()
  private timer: NodeJS.Timeout | null = null
  private loaded = false
  private closing: Promise<ManualPulseResult | null> | null = null

  constructor(
    private readonly stateFile: string,
    private readonly openValve: ValveOperation,
    private readonly closeValve: ValveOperation,
    private readonly emergencyCloseAll: () => Promise<void> | void,
    private readonly maxDurationMilliseconds = 60_000,
    private readonly maxCommandValveMilliseconds = 120_000,
    private readonly events: ManualPulseEvents = {},
  ) {}

  hasActivePulse(): boolean {
    return this.state.active !== null
  }

  /** The pulse whose valve could not be closed, or null. */
  unclosedPulseId(): string | null {
    return this.state.active?.status === 'close_failed' ? this.state.active.pulseId : null
  }

  /** Called only after an operator has confirmed that every outlet is closed. */
  async reconcileUnclosed(): Promise<void> {
    const active = this.state.active
    if (active?.status !== 'close_failed') return
    await this.finish(active, 'closed')
  }

  private result(record: ManualPulseRecord, duplicate: boolean): ManualPulseResult {
    return {
      pulseId: record.pulseId,
      commandId: record.commandId,
      status: record.status,
      duplicate,
      startedAt: record.startedAt,
      closedAt: record.closedAt,
      interruptedBy: record.interruptedBy,
    }
  }

  /** The recorded outcome of a pulse that already ran (a replay or a status check). */
  priorResult(pulseId: string): ManualPulseResult | null {
    const prior = this.state.records.find((record) => record.pulseId === pulseId)
    if (prior) return this.result(prior, true)
    if (this.state.active?.pulseId === pulseId) return this.result(this.state.active, true)
    return null
  }

  /** Milliseconds until the active pulse's own timer closes it, or null when none is active. */
  remainingMilliseconds(): number | null {
    const active = this.state.active
    if (!active) return null
    const started = Date.parse(active.startedAt)
    return Number.isFinite(started) ? Math.max(0, started + active.durationMilliseconds - Date.now()) : 0
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const parsed = JSON.parse(await readFile(this.stateFile, 'utf8')) as ManualPulseState
      this.state = {
        active: parsed?.active ?? null,
        records: Array.isArray(parsed?.records) ? parsed.records.slice(-200) : [],
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') throw error
      this.state = emptyState()
    }
  }

  private async persist(): Promise<void> {
    const tempFile = `${this.stateFile}.tmp`
    await writeFile(tempFile, JSON.stringify(this.state, null, 2), { mode: 0o600 })
    await rename(tempFile, this.stateFile)
  }

  async recover(): Promise<void> {
    await this.load()
    if (!this.state.active) return

    const active = this.state.active
    try {
      await this.closeWithFallback(active)
    } catch (error: any) {
      // Keep the record: erasing it would leave nothing to close on the next start.
      await this.closeFailed(active, error, 'restart recovery close failed: ')
      throw error
    }
    await this.finish(active, 'recovered_closed')
  }

  private async finish(active: ManualPulseRecord, status: 'closed' | 'recovered_closed' | 'failed'): Promise<void> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    active.status = status
    active.closedAt = new Date().toISOString()
    this.state.records.push(active)
    this.state.records = this.state.records.slice(-200)
    if (this.state.active === active) this.state.active = null
    this.events.onClosed?.(active)
    await this.persist()
  }

  /** The valve may still be open: keep ownership, say so, and keep trying to close it. */
  private async closeFailed(active: ManualPulseRecord, error: any, prefix = ''): Promise<void> {
    const first = active.status !== 'close_failed'
    active.status = 'close_failed'
    active.error = prefix + (error?.message || String(error))
    // A pulse that closed late did not run for its requested time.
    active.interruptedBy ??= 'close_failed'
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.closeActive().catch(() => undefined)
    }, CLOSE_RETRY_MS)
    this.timer.unref?.()
    if (!first) return
    this.events.onCloseFailed?.(active, error)
    try {
      await this.persist()
    } catch (writeError) {
      console.error('Pulse close failure could not be saved; closing is still retried:', writeError)
    }
  }

  async pulse(request: ManualPulseRequest): Promise<ManualPulseResult> {
    await this.load()
    const duration = Number(request.durationMilliseconds)
    if (!request.pulseId || !request.commandId) throw new Error('pulseId and commandId are required')
    if (!Number.isInteger(duration) || duration < 1 || duration > this.maxDurationMilliseconds) {
      throw new Error(`durationMilliseconds must be between 1 and ${this.maxDurationMilliseconds}`)
    }

    const prior = this.state.records.find((record) => record.pulseId === request.pulseId)
    if (prior) return this.result(prior, true)
    if (this.state.active?.pulseId === request.pulseId) return this.result(this.state.active, true)
    if (this.state.active) throw new Error(`manual pulse already active: ${this.state.active.pulseId}`)

    const commandTotal = this.state.records
      .filter((record) => record.commandId === request.commandId)
      .reduce((sum, record) => sum + Number(record.durationMilliseconds || 0), 0)
    if (commandTotal + duration > this.maxCommandValveMilliseconds) {
      throw new Error(`manual pulse command exceeds ${this.maxCommandValveMilliseconds} aggregate valve-milliseconds`)
    }

    const active: ManualPulseRecord = {
      ...request,
      durationMilliseconds: duration,
      status: 'opening',
      startedAt: new Date().toISOString(),
    }
    this.state.active = active
    await this.persist()
    // A hold may have preempted this request while persistence was in flight.
    if (this.state.active !== active || active.status !== 'opening') return this.result(active, false)

    try {
      await this.openValve(active)
      active.status = 'open'
      // Closure must be armed before any fallible audit/state write.
      this.timer = setTimeout(() => {
        void this.closeActive().catch((error) => {
          console.error('Manual pulse close failed after fallback', error)
        })
      }, duration)
      this.timer.unref?.()
      try {
        await this.persist()
      } catch (error) {
        console.error('Pulse opened; state write failed, close timer remains armed:', error)
      }
      return this.result(active, false)
    } catch (error: any) {
      // An OPEN implementation may throw after touching hardware. Close before
      // releasing ownership; if closure fails, retain the active record.
      try {
        await this.closeWithFallback(active)
      } catch (closeError: any) {
        await this.closeFailed(active, closeError)
        throw error
      }
      active.error = error?.message || String(error)
      await this.finish(active, 'failed')
      throw error
    }
  }

  async closeActive(interruptedBy?: string): Promise<ManualPulseResult | null> {
    await this.load()
    if (!this.state.active) return null
    if (interruptedBy) this.state.active.interruptedBy = interruptedBy
    // The timer, a retry and an operator takeover can all ask at once: one close, one answer.
    this.closing ??= this.close(this.state.active).finally(() => { this.closing = null })
    return this.closing
  }

  private async close(active: ManualPulseRecord): Promise<ManualPulseResult> {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (active.status !== 'close_failed') active.status = 'closing'
    try {
      await this.closeWithFallback(active)
    } catch (error: any) {
      // An operator may have confirmed the outlet closed while this attempt was running.
      if (this.state.active === active) await this.closeFailed(active, error)
      throw error
    }
    if (this.state.active === active) await this.finish(active, 'closed')
    return this.result(active, false)
  }

  private async closeWithFallback(request: ManualPulseRequest): Promise<void> {
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.closeValve(request)
        return
      } catch (error) {
        lastError = error
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
    }
    try {
      await this.emergencyCloseAll()
      return
    } catch (error) {
      lastError = error
    }
    throw lastError instanceof Error ? lastError : new Error('manual pulse close failed')
  }
}
