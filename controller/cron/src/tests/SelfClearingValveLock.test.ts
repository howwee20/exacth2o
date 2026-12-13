jest.mock('i2c-bus', () => ({ openSync: jest.fn() }))
jest.mock('../services/BullQueueService', () => ({
  BullQueueService: class { setEventProcessor() {} wakeNextValveWaiter = async () => undefined; setLoadingPairings() {} registerValveWaiter = async () => undefined },
}))
import { mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { OutletFaults } from '../services/OutletFaults'
import { MachineState } from '../types'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// The real controller with relay writes replaced: `broken` makes every close fail, as a board that stopped answering would.
async function controller() {
  const directory = mkdtempSync(path.join(tmpdir(), 'exacth2o-lock-'))
  process.env.MANUAL_PULSE_STATE_FILE = path.join(directory, 'pulses.json')
  process.env.MANUAL_HOLD_STATE_FILE = path.join(directory, 'holds.json')
  process.env.AUTOMATIC_PULSE_LEDGER_PATH = path.join(directory, 'ledger.json')
  process.env.OUTLET_FAULT_STATE_FILE = path.join(directory, 'outlet-faults.json')
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  const { ValveService } = await import('../services/ValveService')
  const hardware = { open: new Set<number>(), broken: false, closeAlls: 0 }
  jest.spyOn(ValveService.prototype, 'getValveBoardConfigs').mockReturnValue([{ address: 0x20, resetPin: 16 }] as any)
  jest.spyOn(ValveService.prototype, 'setBoardConfigs').mockReturnValue(undefined as any)
  jest.spyOn(ValveService.prototype, 'operateValve').mockImplementation((_board, column, pin, state) => {
    const address = column * 8 + pin + 1
    if (state === 'OPEN') { hardware.open.add(address); return }
    if (hardware.broken) throw new Error('i2c')
    hardware.open.delete(address)
  })
  jest.spyOn(ValveService.prototype, 'closeAllValves').mockImplementation(() => {
    if (hardware.broken) throw new Error('i2c')
    hardware.closeAlls += 1
    hardware.open.clear()
  })
  const StateMachine = (await import('../StateMachine')).default
  const machine = new (StateMachine as any)('http://api.test', 1000)
  const logs: string[] = []
  machine.apiService = { postData: async (_path: string, body: any) => { logs.push(String(body?.message)) } }
  machine.state = MachineState.RUNNING
  await machine.wateringPulseLedger.init()
  const pulse = (id: string, address: number) => ({ pulseId: `${id}:0x20:${address}`, commandId: id, relayAddress: 0x20, address, durationMilliseconds: 20 })
  return { machine, hardware, logs, pulse, faultFile: process.env.OUTLET_FAULT_STATE_FILE! }
}

afterEach(() => { jest.restoreAllMocks() })

describe('a restart lock clears itself', () => {
  it('closes every output, clears the fault and tells the watchdog, with nobody present', async () => {
    const { machine, hardware, logs } = await controller()
    machine.recordWatchdogTrip('cron_svc unresponsive; valve ownership cannot be established')
    expect(machine.arbiter.automaticOpen()).toMatchObject({ allowed: false })
    const status = await machine.recoverFromWatchdogTrip('cron_svc unresponsive; valve ownership cannot be established')
    expect(hardware.closeAlls).toBe(1)
    expect(status).toMatchObject({ owner: null, watchdogReconciled: true })
    expect(status.arbiter.fault).toBeNull()
    expect(machine.arbiter.automaticOpen()).toEqual({ allowed: true })
    expect(machine.arbiter.timedPulse()).toEqual({ allowed: true })
    expect(logs.some((line) => /Valve fault reconciled: automatic, every output confirmed closed/.test(line))).toBe(true)
  })

  it('a controller that restarted and forgot the trip still clears it', async () => {
    const { machine } = await controller()
    expect(machine.arbiter.fault).toBeNull()
    const status = await machine.recoverFromWatchdogTrip('cron_svc unresponsive; valve ownership cannot be established')
    expect(status).toMatchObject({ watchdogReconciled: true })
    expect(status.arbiter.fault).toBeNull()
  })

  it('is refused, and the lock stays, while a close cannot be confirmed', async () => {
    const { machine, hardware } = await controller()
    hardware.broken = true
    await expect(machine.recoverFromWatchdogTrip('cron_svc unresponsive')).rejects.toThrow('i2c')
    expect(machine.arbiter.fault).toMatchObject({ source: 'watchdog' })
    expect(machine.getArbiterStatus().watchdogReconciled).toBe(false)
    expect(machine.arbiter.automaticOpen()).toMatchObject({ allowed: false })
    hardware.broken = false
    await machine.recoverFromWatchdogTrip('cron_svc unresponsive')
    expect(machine.arbiter.fault).toBeNull()
  })

  it('is refused while the controller is still starting', async () => {
    const { machine, hardware } = await controller()
    machine.state = MachineState.STARTUP
    await expect(machine.recoverFromWatchdogTrip('cron_svc unresponsive')).rejects.toThrow('still starting')
    expect(hardware.closeAlls).toBe(0)
  })
})

describe('a valve that fails to close is locked alone', () => {
  it('marks that outlet, keeps it marked through the recovery, and clears it on the next clean watering by a person', async () => {
    const { machine, hardware, pulse, faultFile } = await controller()
    hardware.broken = true
    await machine.pulseManualValve(pulse('c1', 3))
    await wait(700)
    expect(hardware.open.has(3)).toBe(true)
    expect(machine.getArbiterStatus().outletFaults).toEqual([expect.objectContaining({ relayAddress: 0x20, address: 3, reason: 'close unconfirmed' })])
    // The board answers again: the pulse's own retry closes it, then the watchdog's request clears the machine.
    hardware.broken = false
    await wait(1_800)
    expect(hardware.open.size).toBe(0)
    await machine.recoverFromWatchdogTrip('pulse output manual:c1:0x20:3 reported past its deadline')
    expect(machine.arbiter.timedPulse()).toEqual({ allowed: true })
    // Closing everything is not proof this relay answers: the outlet stays marked, and saved.
    expect(machine.getArbiterStatus().outletFaults).toHaveLength(1)
    expect(JSON.parse(readFileSync(faultFile, 'utf8'))).toHaveLength(1)
    // Another outlet waters normally and does not clear it.
    await machine.pulseManualValve(pulse('c2', 4))
    await wait(200)
    expect(machine.getArbiterStatus().outletFaults).toHaveLength(1)
    // A person waters the marked outlet and it closes cleanly.
    await machine.pulseManualValve(pulse('c3', 3))
    await wait(200)
    expect(hardware.open.size).toBe(0)
    expect(machine.getArbiterStatus().outletFaults).toEqual([])
    expect(JSON.parse(readFileSync(faultFile, 'utf8'))).toEqual([])
  }, 15_000)

  it('automatic watering skips the marked outlet and no other', async () => {
    const { machine, logs } = await controller()
    machine.outletFaults.record(0x20, 3, 'close unconfirmed')
    const pairing = (address: number) => ({
      sensorId: 700 + address, valveId: 1600 + address, Valve: { relayAddress: '0x20', address: String(address) },
      timingRules: { intervalTime: 60_000, valveOpenTime: 5_000 }, nextTransitionTime: 0,
    })
    machine.getLivePairing = async () => ({})
    machine.applyLivePairingConfig = () => undefined
    const marked = pairing(3)
    expect(await machine.handleValveOpenState(marked, '703-1603')).toBe('IDLE')
    expect(marked.nextTransitionTime).toBeGreaterThan(Date.now())
    expect(logs.at(-1)).toMatch(/703-1603.*valve fault on this outlet/)
    // The neighbouring outlet goes on to the ordinary watering checks.
    const before = logs.length
    await machine.handleValveOpenState(pairing(4), '704-1604')
    expect(logs.slice(before).join(' ')).not.toMatch(/valve fault on this outlet/)
  })

  it('remembers a marked outlet across a restart', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'exacth2o-faults-')), 'outlet-faults.json')
    new OutletFaults(file).record(0x24, 17, 'close unconfirmed')
    const restarted = new OutletFaults(file)
    expect(restarted.get(0x24, 17)).toMatchObject({ relayAddress: 0x24, address: 17 })
    expect(restarted.get(0x24, 18)).toBeNull()
    expect(restarted.clear(0x24, 17)).toBe(true)
    expect(new OutletFaults(file).list()).toEqual([])
  })
})
