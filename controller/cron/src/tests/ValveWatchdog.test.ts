import { ArbiterStatus, ValveWatchdog, WatchdogIO, WatchdogState } from '../watchdog/ValveWatchdog'

function harness(initial: WatchdogState | null = null) {
  let now = 0
  let next: ArbiterStatus | Error = { owner: null }
  const events: string[] = []
  const saved: WatchdogState[] = []
  let refuseRecover = false
  const io: WatchdogIO = {
    mono: () => now,
    poll: async () => { if (next instanceof Error) throw next; return next },
    assertReset: () => { events.push('reset-low') },
    releaseReset: () => { events.push('reset-high') },
    notifyTrip: async () => { events.push('notify') },
    recover: async () => { events.push('recover'); if (refuseRecover) throw new Error('recover refused 409') },
    save: (state) => { saved.push({ ...state }) },
    log: () => undefined,
  }
  const watchdog = new ValveWatchdog(io, initial)
  return {
    watchdog, events, saved,
    set: (status: ArbiterStatus | Error) => { next = status },
    refuseRecover: (refuse: boolean) => { refuseRecover = refuse },
    tickAt: async (ms: number) => { now = ms; await watchdog.tick() },
  }
}

const hold = (deadlineInMs: number, key = 'hold:session-1') => ({ owner: { key, kind: 'hold' as const, deadlineInMs }, arbiter: { fault: null } })

describe('independent valve watchdog', () => {
  it('stays quiet while cron answers and closes its own holds on time', async () => {
    const h = harness()
    for (let t = 0; t <= 60_000; t += 250) {
      h.set(hold(2_000))
      await h.tickAt(t)
    }
    h.set({ owner: null, arbiter: { fault: null } })
    await h.tickAt(60_250)
    expect(h.events).toEqual([])
    expect(h.watchdog.state.tripped).toBe(false)
  })

  it('forces every output off when cron stops answering with a hold open past its lease', async () => {
    const h = harness()
    h.set(hold(2_000))
    await h.tickAt(0)
    h.set(new Error('connect ECONNREFUSED'))
    await h.tickAt(2_000)
    await h.tickAt(3_400)
    expect(h.events).toEqual([])
    // Deadline 2.0 s + 1.5 s grace: trips on the first poll after 3.5 s.
    await h.tickAt(3_750)
    expect(h.events).toEqual(['reset-low'])
    expect(h.watchdog.state).toMatchObject({ tripped: true, acknowledged: false })
    expect(h.saved.at(-1)?.tripped).toBe(true)
  })

  it('trips when cron is alive but keeps reporting an output past its deadline', async () => {
    const h = harness()
    h.set(hold(0))
    await h.tickAt(0)
    await h.tickAt(1_000)
    expect(h.events).toEqual([])
    await h.tickAt(1_600)
    expect(h.events).toEqual(['reset-low'])
  })

  it('gives automatic pulses a wider grace so queue delays do not trip it', async () => {
    const h = harness()
    h.set({ owner: { key: '712-1625', kind: 'automatic', deadlineInMs: 3_000 }, arbiter: { fault: null } })
    await h.tickAt(0)
    h.set(new Error('timeout'))
    await h.tickAt(60_000)
    expect(h.events).toEqual([])
    await h.tickAt(123_100)
    expect(h.events).toEqual(['reset-low'])
  })

  it('holds the lockout, re-asserting it, until cron confirms every output closed', async () => {
    const h = harness()
    h.set(hold(500))
    await h.tickAt(0)
    h.set(new Error('stalled'))
    await h.tickAt(2_500)
    expect(h.watchdog.state.tripped).toBe(true)
    // cron restarts without knowledge of the trip: the watchdog re-asserts and notifies.
    h.set({ owner: null, arbiter: { fault: null } })
    await h.tickAt(2_750)
    expect(h.events.slice(-2)).toEqual(['reset-low', 'notify'])
    expect(h.watchdog.state.acknowledged).toBe(false)
    // cron records the trip as a fault.
    h.set({ owner: null, arbiter: { fault: { reason: 'valve watchdog: stalled', source: 'watchdog' } } })
    await h.tickAt(3_000)
    expect(h.watchdog.state.acknowledged).toBe(true)
    // A restart loses the in-memory fault but must NOT count as confirmation.
    h.set({ owner: null, arbiter: { fault: null } })
    await h.tickAt(3_250)
    expect(h.watchdog.state.tripped).toBe(true)
    expect(h.events).not.toContain('reset-high')
    // cron closed everything and said so: fault cleared, nothing open.
    h.set({ owner: null, arbiter: { fault: null }, watchdogReconciled: true })
    await h.tickAt(3_500)
    expect(h.events.at(-1)).toBe('reset-high')
    expect(h.watchdog.state.tripped).toBe(false)
  })

  it('a restart lock clears itself: cron is asked to confirm every output closed, and the lockout is released', async () => {
    const h = harness()
    await h.tickAt(0)
    // cron restarts: silent for longer than five seconds with nothing known open.
    h.set(new Error('connect ECONNREFUSED'))
    await h.tickAt(250)
    await h.tickAt(5_500)
    expect(h.watchdog.state).toMatchObject({ tripped: true, reason: 'cron_svc unresponsive; valve ownership cannot be established' })
    // cron is back and knows nothing of the trip.
    h.set({ owner: null, arbiter: { fault: null }, watchdogReconciled: false })
    await h.tickAt(40_000)
    expect(h.events.at(-1)).toBe('notify')
    h.set({ owner: null, arbiter: { fault: { reason: 'valve watchdog: cron_svc unresponsive', source: 'watchdog' } }, watchdogReconciled: false })
    await h.tickAt(40_250)
    await h.tickAt(40_500)
    expect(h.events.slice(-2)).toEqual(['reset-low', 'recover'])
    // cron closed every output and cleared its fault.
    h.set({ owner: null, arbiter: { fault: null }, watchdogReconciled: true })
    await h.tickAt(40_750)
    expect(h.events.at(-1)).toBe('reset-high')
    expect(h.watchdog.state).toMatchObject({ tripped: false, reason: null })
    expect(h.saved.at(-1)?.tripped).toBe(false)
  })

  it('the lockout stays while cron cannot confirm a close, and cron is asked again every five seconds, not every tick', async () => {
    const h = harness({ tripped: true, reason: 'pulse output manual:c1 reported past its deadline for more than 5000 ms', trippedAtWall: '2026-12-13T15:00:00Z', acknowledged: true })
    h.refuseRecover(true)
    h.set({ owner: { key: 'manual:c1', kind: 'pulse', deadlineInMs: 0 }, arbiter: { fault: { reason: 'valve watchdog: past its deadline', source: 'watchdog' } } })
    for (let t = 0; t <= 12_000; t += 250) await h.tickAt(t)
    expect(h.events.filter((event) => event === 'recover')).toHaveLength(3)
    expect(h.events).not.toContain('reset-high')
    expect(h.watchdog.state.tripped).toBe(true)
    // The close is confirmed at last.
    h.refuseRecover(false)
    h.set({ owner: null, arbiter: { fault: null }, watchdogReconciled: true })
    await h.tickAt(12_250)
    expect(h.events.at(-1)).toBe('reset-high')
  })

  it('a cron restart that forgot an acknowledged trip is asked to recover, so the lockout is never left with nobody to clear it', async () => {
    const h = harness({ tripped: true, reason: 'cron_svc unresponsive; valve ownership cannot be established', trippedAtWall: '2026-12-07T19:36:00Z', acknowledged: true })
    h.set({ owner: null, arbiter: { fault: null }, watchdogReconciled: false })
    await h.tickAt(0)
    expect(h.events).toEqual(['reset-low', 'reset-low', 'recover'])
  })

  it('forces every output off when cron keeps reporting a close it could not confirm with nothing owned', async () => {
    const h = harness()
    h.set({ owner: null, arbiter: { fault: { reason: 'automatic valve 712-1625 close unconfirmed during manual takeover', source: 'close_failed' } } })
    await h.tickAt(0)
    await h.tickAt(9_750)
    expect(h.events).toEqual([])
    await h.tickAt(10_250)
    expect(h.events).toEqual(['reset-low'])
    expect(h.watchdog.state.reason).toContain('cron reports a valve fault')
  })

  it('takes over a relay agent that locked itself, so that lock also clears once every output is confirmed closed', async () => {
    let now = 0, agentLocked = false
    const events: string[] = []
    let next: ArbiterStatus = { owner: null, arbiter: { fault: null } }
    const watchdog = new ValveWatchdog({
      mono: () => now, poll: async () => next,
      assertReset: () => { events.push('reset-low') }, releaseReset: () => { events.push('reset-high'); agentLocked = false },
      notifyTrip: async () => { events.push('notify') }, recover: async () => { events.push('recover') },
      backendLocked: () => agentLocked, save: () => undefined, log: () => undefined,
    })
    const tickAt = async (ms: number) => { now = ms; await watchdog.tick() }
    await tickAt(0)
    expect(events).toEqual([])
    agentLocked = true
    // Asked every five seconds, not on every tick.
    await tickAt(250)
    expect(events).toEqual([])
    await tickAt(5_000)
    expect(events).toEqual(['reset-low'])
    expect(watchdog.state.reason).toBe('GPIO relay agent locked itself')
    next = { owner: null, arbiter: { fault: { reason: 'valve watchdog: GPIO relay agent locked itself', source: 'watchdog' } } }
    await tickAt(5_250)
    await tickAt(5_500)
    expect(events.at(-1)).toBe('recover')
    next = { owner: null, arbiter: { fault: null }, watchdogReconciled: true }
    await tickAt(5_750)
    expect(events.at(-1)).toBe('reset-high')
    expect(watchdog.state.tripped).toBe(false)
  })

  it('a watchdog restart keeps a persisted lockout asserted from the first moment', () => {
    const h = harness({ tripped: true, reason: 'earlier trip', trippedAtWall: '2026-10-21T15:00:00Z', acknowledged: true })
    expect(h.events).toEqual(['reset-low'])
  })
})


describe('watchdog observation gaps', () => {
  it('fails closed if cron dies after an idle poll before an opening is observed', async () => {
    const h = harness()
    await h.tickAt(0)
    h.set(new Error('cron crashed between polls'))
    await h.tickAt(250)
    await h.tickAt(5_500)
    expect(h.watchdog.state.tripped).toBe(true)
    expect(h.events).toEqual(['reset-low'])
  })
  it('allows controller startup but does not wait forever without a status', async () => {
    const h = harness()
    h.set(new Error('not started'))
    await h.tickAt(0)
    await h.tickAt(179_000)
    expect(h.events).toEqual([])
    await h.tickAt(180_250)
    expect(h.watchdog.state.tripped).toBe(true)
  })
})
