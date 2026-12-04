import { mkdtemp, readFile, rm } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'
import { ManualPulseManager, ManualPulseRequest } from '../services/ManualPulseManager'
import { ValveWatchdog } from '../watchdog/ValveWatchdog'

const request: ManualPulseRequest = { pulseId: 'c1:0x20:3', commandId: 'c1', relayAddress: 0x20, address: 3, durationMilliseconds: 20 }
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function valve() {
  const directory = await mkdtemp(path.join(tmpdir(), 'exacth2o-close-'))
  const file = path.join(directory, 'pulses.json')
  const state = { open: false, broken: true, closed: 0, faults: 0 }
  const close = () => { if (state.broken) throw new Error('i2c'); state.open = false }
  const make = () => new ManualPulseManager(file, () => { state.open = true }, close, close, 60_000, 120_000,
    { onClosed: () => { state.closed += 1 }, onCloseFailed: () => { state.faults += 1 } })
  return { directory, file, state, make }
}

describe('a timed pulse whose valve will not close', () => {
  let box: Awaited<ReturnType<typeof valve>>
  beforeEach(async () => { box = await valve(); jest.spyOn(console, 'error').mockImplementation(() => undefined) })
  afterEach(async () => { box.state.broken = false; jest.restoreAllMocks(); await wait(1_200); await rm(box.directory, { recursive: true, force: true }) })

  test('stays owned, keeps retrying, and closes when the board answers again', async () => {
    const manager = box.make()
    await manager.pulse(request)
    await wait(700)
    expect(box.state.open).toBe(true)
    expect(manager.hasActivePulse()).toBe(true)
    expect(manager.unclosedPulseId()).toBe(request.pulseId)
    expect(manager.remainingMilliseconds()).toBe(0)
    await expect(manager.pulse({ ...request, pulseId: 'c2:0x20:4', commandId: 'c2', address: 4 })).rejects.toThrow('already active')
    await wait(1_600)
    expect(box.state.faults).toBe(1)
    box.state.broken = false
    await wait(1_800)
    expect(box.state.open).toBe(false)
    expect(manager.hasActivePulse()).toBe(false)
    expect(manager.priorResult(request.pulseId)).toMatchObject({ status: 'closed', interruptedBy: 'close_failed' })
    expect(box.state.closed).toBe(1)
  })

  test('survives a restart: the new process closes it', async () => {
    const before = box.make()
    await before.pulse(request)
    await wait(700)
    expect(JSON.parse(await readFile(box.file, 'utf8')).active).toMatchObject({ pulseId: request.pulseId, status: 'close_failed' })
    const after = box.make()
    await expect(after.recover()).rejects.toThrow()
    expect(after.unclosedPulseId()).toBe(request.pulseId)
    box.state.broken = false
    await wait(1_800)
    expect(box.state.open).toBe(false)
    expect(after.hasActivePulse()).toBe(false)
  })

  test('an open that fails after touching the valve is also retried', async () => {
    const { state } = box
    const manager = new ManualPulseManager(box.file, () => { state.open = true; throw new Error('late open error') },
      () => { if (state.broken) throw new Error('i2c'); state.open = false }, () => { throw new Error('i2c') })
    await expect(manager.pulse(request)).rejects.toThrow('late open error')
    expect(manager.hasActivePulse()).toBe(true)
    state.broken = false
    await wait(1_800)
    expect(state.open).toBe(false)
    expect(manager.hasActivePulse()).toBe(false)
  })

  test('the timer and a takeover asking together close once and record once', async () => {
    box.state.broken = false
    const manager = box.make()
    await manager.pulse({ ...request, durationMilliseconds: 5_000 })
    await Promise.all([manager.closeActive(), manager.closeActive('preempted_by_manual_hold')])
    expect(box.state.closed).toBe(1)
    expect(JSON.parse(await readFile(box.file, 'utf8')).records).toHaveLength(1)
  })

  test('the independent watchdog cuts every output when closing keeps failing', async () => {
    const manager = box.make()
    await manager.pulse(request)
    await wait(700)
    let now = 0
    const resets: string[] = []
    const dog = new ValveWatchdog({
      mono: () => now, assertReset: () => { resets.push('RESET') }, releaseReset: () => undefined, notifyTrip: async () => undefined, save: () => undefined, log: () => undefined,
      poll: async () => ({ owner: manager.hasActivePulse() ? { key: 'manual:' + request.pulseId, kind: 'pulse', deadlineInMs: manager.remainingMilliseconds() } : null }),
    } as any)
    for (; now <= 8_000; now += 500) await dog.tick()
    expect(dog.state.tripped).toBe(true)
    expect(resets.length).toBeGreaterThan(0)
  })

  test('an operator who confirms every outlet is closed can clear it', async () => {
    const manager = box.make()
    await manager.pulse(request)
    await wait(700)
    await manager.reconcileUnclosed()
    expect(manager.hasActivePulse()).toBe(false)
    expect(manager.priorResult(request.pulseId)?.closedAt).toBeTruthy()
  })
})
