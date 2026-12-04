jest.mock('i2c-bus', () => ({ openSync: jest.fn() }))
jest.mock('../services/BullQueueService', () => ({
  BullQueueService: class { setEventProcessor() {} wakeNextValveWaiter = async () => undefined; setLoadingPairings() {} },
}))
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
test('the real controller keeps the output owned, blocks every opening, and recovers after reconciliation', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'exacth2o-machine-'))
  process.env.MANUAL_PULSE_STATE_FILE = path.join(directory, 'pulses.json')
  process.env.MANUAL_HOLD_STATE_FILE = path.join(directory, 'holds.json')
  process.env.AUTOMATIC_PULSE_LEDGER_PATH = path.join(directory, 'ledger.json')
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  const { ValveService } = await import('../services/ValveService')
  let open = false, broken = true
  jest.spyOn(ValveService.prototype, 'getValveBoardConfigs').mockReturnValue([{ address: 0x20, resetPin: 16 }] as any)
  jest.spyOn(ValveService.prototype, 'setBoardConfigs').mockReturnValue(undefined as any)
  jest.spyOn(ValveService.prototype, 'operateValve').mockImplementation((_b, _c, _p, state) => {
    if (state === 'OPEN') { open = true; return }
    if (broken) throw new Error('i2c')
    open = false
  })
  jest.spyOn(ValveService.prototype, 'closeAllValves').mockImplementation(() => { if (broken) throw new Error('i2c'); open = false })
  const StateMachine = (await import('../StateMachine')).default
  const machine = new (StateMachine as any)('http://api.test', 1000)
  machine.apiService = { postData: async () => undefined }
  await machine.wateringPulseLedger.init()
  const pulse = { pulseId: 'c1:0x20:3', commandId: 'c1', relayAddress: 0x20, address: 3, durationMilliseconds: 20 }
  await machine.pulseManualValve(pulse)
  await wait(700)
  expect(open).toBe(true)
  const status = machine.getArbiterStatus()
  expect(status.owner).toEqual({ key: 'manual:c1:0x20:3', kind: 'pulse', deadlineInMs: 0 })
  expect(status.arbiter.fault.source).toBe('close_failed')
  expect(machine.arbiter.automaticOpen().allowed).toBe(false)
  await expect(machine.pulseManualValve({ ...pulse, pulseId: 'c2:0x20:4', commandId: 'c2', address: 4 })).rejects.toThrow('valve fault')
  await expect(machine.reconcileValveFault('checked')).rejects.toThrow()
  broken = false
  await wait(1_800)
  expect(open).toBe(false)
  expect(machine.getArbiterStatus().owner).toBeNull()
  // Closed late: nothing opens until a person confirms the outlets.
  expect(machine.arbiter.timedPulse().allowed).toBe(false)
  await machine.reconcileValveFault('checked')
  expect(machine.arbiter.timedPulse().allowed).toBe(true)
  jest.restoreAllMocks()
})
