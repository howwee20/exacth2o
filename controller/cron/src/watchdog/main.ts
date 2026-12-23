import { readFileSync, renameSync, writeFileSync } from 'fs'
import { Rp1Reset } from './Rp1Reset'
import { ValveWatchdog, WatchdogState } from './ValveWatchdog'
import { monotonicMs } from '../services/ValveArbiter'
import { gpioRelayFromEnv } from '../services/GpioRelayBackend'

// Entry point for the valve_watchdog service. See ValveWatchdog for the design.
const cronUrl = (process.env.VALVE_WATCHDOG_CRON_URL || 'http://cron_svc:3000/v1').replace(/\/+$/, '')
const secret = process.env.EXACTH2O_CONTROLLER_COMMAND_SECRET || ''
const stateFile = process.env.VALVE_WATCHDOG_STATE_FILE || '/data/valve-watchdog.json'
const pollMs = Math.min(2_000, Math.max(100, Number(process.env.VALVE_WATCHDOG_POLL_MS || 250)))
const pins = String(process.env.VALVE_WATCHDOG_RESET_GPIOS || '16')
  .split(',')
  .map((pin) => Number(pin.trim()))
  .filter((pin) => Number.isInteger(pin) && pin >= 0 && pin <= 27)

// GPIO relay machines have no RESET line: the relay agent locks its outputs off instead.
const relay = gpioRelayFromEnv()
// eslint-disable-next-line @typescript-eslint/no-var-requires
const isRp1 = process.env.EXACTH2O_RESET_DRIVER === 'rp1-watchdog'
const rpio = relay || isRp1 ? null : process.platform === 'linux' ? require('rpio') : require('../controllers/mocks/rpio')

function loadState(): WatchdogState | null {
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'))
  } catch (e: any) {
    if (isRp1 && e.code !== 'ENOENT') throw e
    return null
  }
}

const initial = loadState()
const rp1 = isRp1 ? new Rp1Reset(pins, Boolean(initial?.tripped)) : null
if (rp1) console.log('RP1 GPIO16 RESET output verified', initial?.tripped ? 'LOW' : 'HIGH')
// Match the controller's GPIO backend; this installation has no /dev/gpiomem.
if (rpio) rpio.init({ mapping: 'gpio', gpiomem: false })
if (rpio) for (const pin of pins) rpio.open(pin, rpio.OUTPUT, initial?.tripped ? rpio.LOW : rpio.HIGH)

const watchdog = new ValveWatchdog({
  mono: monotonicMs,
  poll: async () => {
    const response = await fetch(`${cronUrl}/valves/arbiter`, { signal: AbortSignal.timeout(Math.max(200, pollMs * 1.6)) })
    if (!response.ok) throw new Error(`arbiter status ${response.status}`)
    return response.json()
  },
  assertReset: () => {
    if (rp1) { rp1.drive(true); return }
    if (relay) {
      // Unreachable agent: it still closes on its own deadline. The next tick asserts again.
      try { relay.trip() } catch (error) { console.error('Relay lockout not confirmed', error) }
      return
    }
    for (const pin of pins) rpio.write(pin, rpio.LOW)
  },
  releaseReset: () => {
    if (rp1) { rp1.drive(false); return }
    if (relay) { relay.release(); return }
    for (const pin of pins) rpio.write(pin, rpio.HIGH)
  },
  notifyTrip: async (reason) => {
    await fetch(`${cronUrl}/valves/watchdog`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exacth2o-controller-secret': secret },
      body: JSON.stringify({ event: 'tripped', reason }),
      signal: AbortSignal.timeout(1_000),
    })
  },
  ...(relay ? { backendLocked: () => relay.isTripped() } : {}),
  recover: async (reason) => {
    const response = await fetch(`${cronUrl}/valves/watchdog`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-exacth2o-controller-secret': secret },
      body: JSON.stringify({ event: 'recover', reason }),
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) throw new Error(`recover refused ${response.status}`)
  },
  save: (state) => {
    writeFileSync(`${stateFile}.tmp`, JSON.stringify(state), { mode: 0o600 })
    renameSync(`${stateFile}.tmp`, stateFile)
  },
  log: (message) => console.log(message),
}, initial, {
  holdGraceMs: Number(process.env.VALVE_WATCHDOG_HOLD_GRACE_MS || 1_500),
  pulseGraceMs: Number(process.env.VALVE_WATCHDOG_PULSE_GRACE_MS || 5_000),
  automaticGraceMs: Number(process.env.VALVE_WATCHDOG_AUTOMATIC_GRACE_MS || 120_000),
})

console.log('Valve watchdog started', { cronUrl, pins, pollMs, tripped: watchdog.state.tripped })
const loop = async () => {
  for (;;) {
    const started = monotonicMs()
    try {
      await watchdog.tick()
    } catch (error) {
      console.error('Valve watchdog tick failed', error)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, pollMs - (monotonicMs() - started))))
  }
}
void loop()
