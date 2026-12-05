// The Pi and the portal/cloud must agree on whether a pot waters. The shared cases live with the
// portal's rule (supabase/functions/_shared/watering-rule.mjs); this runs every one through the Pi's
// isWateringConfigEnabled.
import { readFileSync } from 'fs'
import { join } from 'path'
import { isWateringConfigEnabled } from '../services/WateringSafety'

type WateringCase = { name: string; target: number | null; openMs: number | null; intervalMs: number | null; on: boolean }

const fixture = join(__dirname, '..', '..', '..', '..', 'supabase', 'functions', '_shared', 'fixtures', 'watering-cases.json')
const cases: WateringCase[] = JSON.parse(readFileSync(fixture, 'utf8'))

describe('one watering rule on the Pi and in the portal', () => {
  it('has shared cases to check', () => {
    expect(cases.length).toBeGreaterThan(0)
    expect(cases.some((item) => item.on)).toBe(true)
    expect(cases.some((item) => !item.on)).toBe(true)
  })

  it.each(cases)('$name', (item) => {
    const pairing = {
      WTCPercentLimit: item.target,
      ValveOpenTime: item.openMs,
      MeasurementInterval: item.intervalMs,
    } as unknown as Parameters<typeof isWateringConfigEnabled>[0]
    expect(isWateringConfigEnabled(pairing)).toBe(item.on)
  })
})
