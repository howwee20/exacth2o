import { spawnSync } from 'child_process'

export type RelayReply = { ok?: boolean; error?: string; tripped?: boolean; active?: { channel: number } | null }
export type RelayCall = (request: Record<string, unknown>) => RelayReply

// Valve calls are synchronous everywhere in the controller, so one request runs in a short-lived process.
const CLIENT = `
const net = require('net'), [path, body] = process.argv.slice(1)
let data = ''
const socket = net.connect(path, () => socket.write(body + '\\n'))
socket.setTimeout(1500, () => { console.error('relay agent did not answer'); process.exit(1) })
socket.on('error', (error) => { console.error(error.message); process.exit(1) })
socket.on('data', (part) => { data += part; if (data.includes('\\n')) { process.stdout.write(data.split('\\n')[0]); socket.destroy(); } })
socket.on('end', () => { if (!data.includes('\\n')) { console.error('relay agent closed without a reply'); process.exit(1) } })
`

export function socketCall(path: string): RelayCall {
  return (request) => {
    const done = spawnSync(process.execPath, ['-e', CLIENT, path, JSON.stringify(request)], { encoding: 'utf8', timeout: 2_500 })
    if (done.error) throw done.error
    if (done.status !== 0) throw new Error(`Relay agent unavailable: ${done.stderr.trim().slice(0, 200) || `exit ${done.status}`}`)
    return JSON.parse(done.stdout) as RelayReply
  }
}

/**
 * Valves on GPIO relays, owned by the separate relay agent. The agent keeps its own closing
 * deadline for every opening, so a stopped controller cannot leave a valve open.
 */
export class GpioRelayBackend {
  constructor(
    readonly boardAddress: number,
    readonly channels: number,
    private readonly call: RelayCall,
    private readonly maxOpenMs: number,
  ) {}

  private request(body: Record<string, unknown>): RelayReply {
    const reply = this.call(body)
    if (reply?.ok !== true) throw new Error(reply?.error || 'Relay agent refused the request')
    return reply
  }

  operate(boardAddress: number, channel: number, state: 'OPEN' | 'CLOSE', pulseMs?: number): void {
    if (boardAddress !== this.boardAddress) throw new Error(`Relay board 0x${boardAddress.toString(16)} is not on this machine`)
    if (!Number.isInteger(channel) || channel < 1 || channel > this.channels) throw new Error(`Valve channel ${channel} is not on this machine`)
    if (state === 'OPEN') {
      const limit = pulseMs ?? this.maxOpenMs
      if (!Number.isInteger(limit) || limit < 1 || limit > this.maxOpenMs) throw new Error('Invalid relay deadline')
      const reply = this.request({ op: 'open', channel, maxMilliseconds: limit })
      if (reply.tripped !== false || reply.active?.channel !== channel) throw new Error(`Relay agent did not confirm channel ${channel} open`)
    } else {
      const reply = this.request({ op: 'close', channel })
      if (reply.active !== null || (pulseMs != null && reply.tripped !== false)) throw new Error(`Relay agent did not confirm channel ${channel} closed`)
    }
  }

  closeAll(): void {
    const reply = this.request({ op: 'close_all' })
    if (reply.active !== null) throw new Error('Relay agent did not confirm every valve closed')
  }

  /** The independent watchdog: every output off and locked until every output is confirmed closed. */
  trip(): void { this.request({ op: 'trip' }) }
  /** Whether the agent holds its lock: the watchdog's, or its own after a write it could not make. */
  isTripped(): boolean {
    const { tripped } = this.request({ op: 'status' })
    if (typeof tripped !== 'boolean') throw new Error('Relay agent did not report its lock state')
    return tripped
  }
  /** Closes every output and, only if that is confirmed, releases the agent's lock. */
  release(): void {
    const reply = this.request({ op: 'reconcile' })
    if (reply.active !== null || reply.tripped !== false) throw new Error('Relay agent did not confirm every valve closed')
  }
}

export function gpioRelayFromEnv(env: NodeJS.ProcessEnv = process.env): GpioRelayBackend | null {
  const kind = env.EXACTH2O_VALVE_BACKEND || 'expand13'
  if (kind === 'expand13') return null
  if (kind !== 'gpio_relay') throw new Error(`Unknown EXACTH2O_VALVE_BACKEND: ${kind}`)
  const board = Number(env.EXACTH2O_GPIO_RELAY_BOARD)
  const channels = Number(env.EXACTH2O_GPIO_RELAY_CHANNELS)
  if (!Number.isInteger(board) || board < 3 || board > 119) throw new Error('EXACTH2O_GPIO_RELAY_BOARD is required for gpio_relay')
  if (!Number.isInteger(channels) || channels < 1 || channels > 4) throw new Error('EXACTH2O_GPIO_RELAY_CHANNELS must be 1-4')
  const maxOpen = Number(env.EXACTH2O_GPIO_RELAY_MAX_OPEN_MS || 120_000)
  if (!Number.isInteger(maxOpen) || maxOpen < 1_000 || maxOpen > 180_000) throw new Error('EXACTH2O_GPIO_RELAY_MAX_OPEN_MS must be 1000-180000')
  return new GpioRelayBackend(board, channels, socketCall(env.EXACTH2O_GPIO_RELAY_SOCKET || '/run/exacth2o-relay/relay.sock'), maxOpen)
}
