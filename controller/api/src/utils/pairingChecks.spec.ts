// The Pi UI is built on its own and cannot import the portal's watering rule, so
// controller/ui/src/app/lib/pairingChecks.ts copies WATERING_LIMITS. This fails if they drift.
import { readFileSync } from 'fs'
import { join } from 'path'

const repo = join(__dirname, '..', '..', '..', '..')

function limits(file: string, name: string) {
  const text = readFileSync(join(repo, file), 'utf8')
  const block = new RegExp(`${name}\\s*=\\s*Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\)`).exec(text)
  if (!block) throw new Error(`${name} not found in ${file}`)
  const found: Record<string, { min: number; max: number }> = {}
  for (const match of block[1].matchAll(/(\w+)\s*:\s*\{\s*min\s*:\s*([\d_.]+)\s*,\s*max\s*:\s*([\d_.]+)\s*\}/g)) {
    found[match[1]] = { min: Number(match[2].replace(/_/g, '')), max: Number(match[3].replace(/_/g, '')) }
  }
  return found
}

describe('Pi pairing editor limits', () => {
  it('match the portal and cloud WATERING_LIMITS exactly', () => {
    const shared = limits('supabase/functions/_shared/watering-rule.mjs', 'WATERING_LIMITS')
    const pi = limits('controller/ui/src/app/lib/pairingChecks.ts', 'PAIRING_LIMITS')
    expect(Object.keys(shared).sort()).toEqual(['intervalSeconds', 'openSeconds', 'targetPercent'])
    expect(pi).toEqual(shared)
  })
})
