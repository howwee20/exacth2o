import { spawn, ChildProcess, spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import path from 'path'
import { GpioRelayBackend, gpioRelayFromEnv, socketCall } from '../services/GpioRelayBackend'
import { ValveService } from '../services/ValveService'

jest.setTimeout(30_000)
const agentFile = path.join(__dirname, '../../../testbed/fake_relay_agent.py')
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('GPIO relay machine, against the real relay agent with pretend outputs', () => {
  let agent: ChildProcess, socket: string, log: string
  // Line offsets 5,6,7,8; a relay is on at level 0.
  const isOpen = (channel: number) => {
    const writes = readFileSync(log, 'utf8').trim().split('\n').filter((line) => line.startsWith(`${channel + 4}=`))
    return writes.at(-1) === `${channel + 4}=0`
  }
  const backend = (maxOpenMs = 60_000) => new GpioRelayBackend(0x20, 4, socketCall(socket), maxOpenMs)

  beforeEach(async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'relay-'))
    socket = path.join(dir, 'r.sock')
    log = path.join(dir, 'log')
    writeFileSync(log, '')
    agent = spawn('python3', [agentFile], { env: {
      ...process.env, FAKE_RELAY_LOG: log, EXACTH2O_GPIO_RELAY_SOCKET: socket, EXACTH2O_GPIO_RELAY_STATE: path.join(dir, 'state.json'),
      EXACTH2O_GPIO_RELAY_CONFIG: JSON.stringify({ boardAddress: 32, chip: 0, chipLabel: 'fake-chip', lineOffsets: [5, 6, 7, 8], activeLevel: 0 }),
    } })
    for (let n = 0; n < 100 && !existsSync(socket); n++) await wait(50)
  })
  afterEach(async () => {
    agent.kill('SIGKILL')
    await wait(50)
  })

  it('opens and closes exactly the chosen valve', () => {
    const relay = backend()
    relay.operate(0x20, 3, 'OPEN')
    expect([1, 2, 3, 4].map(isOpen)).toEqual([false, false, true, false])
    relay.operate(0x20, 3, 'CLOSE')
    expect([1, 2, 3, 4].map(isOpen)).toEqual([false, false, false, false])
  })

  it('refuses a second valve, another board and an unknown channel', () => {
    const relay = backend()
    relay.operate(0x20, 1, 'OPEN')
    expect(() => relay.operate(0x20, 2, 'OPEN')).toThrow(/already active/)
    expect(() => relay.operate(0x24, 2, 'OPEN')).toThrow(/not on this machine/)
    expect(() => relay.operate(0x20, 5, 'OPEN')).toThrow(/not on this machine/)
    expect(isOpen(2)).toBe(false)
  })

  it('closes on the agent\'s own deadline after the controller is killed', async () => {
    const script = `const net=require('net');const s=net.connect(${JSON.stringify(socket)},()=>s.write('{"op":"open","channel":2,"maxMilliseconds":1000}\\n'));s.on('data',()=>process.kill(process.pid,'SIGKILL'))`
    spawnSync(process.execPath, ['-e', script])
    expect(isOpen(2)).toBe(true)
    await wait(1_300)
    expect(isOpen(2)).toBe(false)
  })

  it('a watchdog trip closes the valve and blocks every opening until it is released', () => {
    const relay = backend()
    relay.operate(0x20, 1, 'OPEN')
    relay.trip()
    expect(isOpen(1)).toBe(false)
    expect(() => relay.operate(0x20, 1, 'OPEN')).toThrow(/reconciliation/)
    relay.release()
    relay.operate(0x20, 1, 'OPEN')
    expect(isOpen(1)).toBe(true)
  })

  it('says whether the agent holds its lock, and the valve service releases it only by closing everything', () => {
    const relay = backend()
    expect(relay.isTripped()).toBe(false)
    relay.trip()
    expect(relay.isTripped()).toBe(true)
    // Closing everything on its own never releases the lock.
    relay.closeAll()
    expect(relay.isTripped()).toBe(true)
    new ValveService({ postData: async () => undefined } as any, relay).closeAllAndRelease()
    expect(relay.isTripped()).toBe(false)
    relay.operate(0x20, 2, 'OPEN')
    expect(isOpen(2)).toBe(true)
  })

  it('reports an error when the agent is gone, never a false success', () => {
    agent.kill('SIGKILL')
    const relay = backend()
    expect(() => relay.operate(0x20, 1, 'OPEN')).toThrow()
    expect(() => relay.operate(0x20, 1, 'CLOSE')).toThrow()
    expect(() => relay.closeAll()).toThrow()
  })

  it('the valve service lists four valves and one board, and closes all', async () => {
    const posted: any[] = []
    const service = new ValveService({ postData: async (_: string, body: any) => { posted.push(body) } } as any, backend())
    const boards = service.getValveBoardConfigs(true)
    expect(boards).toEqual([{ address: 0x20 }])
    await service.setBoardConfigs(boards)
    await expect(service.setBoardConfigs([{ address: 0x24 }])).rejects.toThrow(/one GPIO relay board/)
    await service.setupValveConfigs()
    expect(posted.map((valve) => `${valve.relayAddress}:${valve.address}`)).toEqual(['0x20:1', '0x20:2', '0x20:3', '0x20:4'])
    for (const channel of [1, 2, 3, 4]) {
      const { column, pin } = service.calculateColumnAndPin(channel)
      service.operateValve(0x20, column, pin, 'OPEN')
      expect([1, 2, 3, 4].filter(isOpen)).toEqual([channel])
      service.closeAllValves()
    }
    expect([1, 2, 3, 4].filter(isOpen)).toEqual([])
  })
})

describe('valve wiring settings', () => {
  it('limits timed openings independently and refuses missing or contradictory OFF replies', () => {
    const call = jest.fn().mockReturnValueOnce({ok: true, tripped: false, active: {channel: 3}})
      .mockReturnValueOnce({ok: true}).mockReturnValueOnce({ok: true, active: null, tripped: true})
      .mockReturnValueOnce({ok: true, active: {channel: 4}, tripped: false})
    const relay = new GpioRelayBackend(32, 4, call, 120000)
    relay.operate(32, 3, 'OPEN', 7000)
    expect(call).toHaveBeenCalledWith({op: 'open', channel: 3, maxMilliseconds: 7000})
    for (let i = 0; i < 3; i++) expect(() => relay.operate(32, 3, 'CLOSE', 7000)).toThrow('did not confirm')
  })
  it('defaults to relay boards and rejects incomplete wiring', () => {
    expect(gpioRelayFromEnv({} as any)).toBeNull()
    expect(gpioRelayFromEnv({ EXACTH2O_VALVE_BACKEND: 'expand13' } as any)).toBeNull()
    expect(() => gpioRelayFromEnv({ EXACTH2O_VALVE_BACKEND: 'gpio' } as any)).toThrow(/Unknown/)
    expect(() => gpioRelayFromEnv({ EXACTH2O_VALVE_BACKEND: 'gpio_relay' } as any)).toThrow(/BOARD/)
    expect(() => gpioRelayFromEnv({ EXACTH2O_VALVE_BACKEND: 'gpio_relay', EXACTH2O_GPIO_RELAY_BOARD: '32', EXACTH2O_GPIO_RELAY_CHANNELS: '9' } as any)).toThrow(/CHANNELS/)
  })
})
