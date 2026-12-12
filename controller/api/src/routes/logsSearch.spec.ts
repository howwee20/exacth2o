// The watering search ("Opened Valve:") must stay quick however large the log grows.
// The model is a fake that records what the route asked the database for.

let calls: any[] = []
let failHinted = false
const rows = [{ id: 2, message: 'Opened Valve: 52-3; measured=24.10' }]

jest.mock('../database', () => ({ sequelize: { define: jest.fn(), query: jest.fn() } }))

jest.mock('../models/log', () => ({
  __esModule: true,
  default: {
    findAll: async (options: any) => {
      calls.push(options)
      if (options.indexHints && failHinted) throw new Error("Key 'idx_logs_message_created_at' doesn't exist in table 'logs'")
      return rows
    },
  },
}))

import { searchLogsRoute, wateringSearchNeedsIndex } from './logs'

const day = 24 * 60 * 60 * 1000
const ago = (ms: number) => new Date(Date.now() - ms).toISOString()

async function search(body: Record<string, unknown>) {
  const sent: any[] = []
  const reply: any = { send: (value: unknown) => { sent.push(value); return reply }, code: () => reply, status: () => reply }
  await (searchLogsRoute.handler as any)({ body }, reply)
  return sent[0]
}

beforeEach(() => { calls = []; failHinted = false })

describe('watering log search', () => {
  it('reads a long stretch through the message index', async () => {
    const found = await search({ message: 'Opened Valve:', startDate: ago(21 * day), limit: 1000 })
    expect(found).toBe(rows)
    expect(calls).toHaveLength(1)
    expect(calls[0].indexHints).toEqual([{ type: 'USE', values: ['idx_logs_message_created_at'] }])
    expect(calls[0].limit).toBe(1000)
  })

  it('uses the index when no start is given', async () => {
    await search({ message: 'Opened Valve:' })
    expect(calls[0].indexHints).toBeDefined()
  })

  it('leaves a short stretch to the time index', async () => {
    await search({ message: 'Opened Valve:', startDate: ago(5 * 60 * 1000), endDate: ago(60 * 1000), limit: 1000 })
    expect(calls).toHaveLength(1)
    expect(calls[0].indexHints).toBeUndefined()
  })

  it('answers the plain way on a database without the index', async () => {
    failHinted = true
    const found = await search({ message: 'Opened Valve:', startDate: ago(21 * day) })
    expect(found).toBe(rows)
    expect(calls).toHaveLength(2)
    expect(calls[1].indexHints).toBeUndefined()
  })

  it('does not touch other searches', async () => {
    await search({ message: 'Sensor fault', startDate: ago(21 * day) })
    expect(calls).toHaveLength(1)
    expect(calls[0].indexHints).toBeUndefined()
  })

  it('decides by the length of the stretch', () => {
    const now = Date.parse('2026-12-12T12:00:00.000Z')
    expect(wateringSearchNeedsIndex('Opened Valve:', '2026-11-21T12:00:00.000Z', undefined, now)).toBe(true)
    expect(wateringSearchNeedsIndex(' Opened Valve: ', '2026-12-04T00:09:12.000Z', '2026-12-12T11:59:00.000Z', now)).toBe(true)
    expect(wateringSearchNeedsIndex('Opened Valve:', '2026-12-12T11:00:00.000Z', '2026-12-12T11:59:00.000Z', now)).toBe(false)
    expect(wateringSearchNeedsIndex('Opened Valve:', undefined, undefined, now)).toBe(true)
    expect(wateringSearchNeedsIndex('Opened Valve:', 'not a date', undefined, now)).toBe(true)
    expect(wateringSearchNeedsIndex('Sensor fault', '2026-11-21T12:00:00.000Z', undefined, now)).toBe(false)
  })
})
