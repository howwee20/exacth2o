// One check for the Pi's pairing editors, for one pot (PairingsModal) or many (MultiEditPairingsModal).
//
// The limits are the portal's WATERING_LIMITS (supabase/functions/_shared/watering-rule.mjs). This UI is
// built on its own and cannot import from supabase/, so the numbers are copied here; a test in
// controller/api (src/utils/pairingChecks.spec.ts) fails if they ever differ.

export const PAIRING_LIMITS = Object.freeze({
  targetPercent: { min: 0, max: 80 },
  openSeconds: { min: 0, max: 120 },
  intervalSeconds: { min: 30, max: 3600 },
})

/** What an editor holds: text from the inputs. A blank field keeps the pot's current value. */
export type PairingSettingsForm = {
  wtcPercentLimit: string
  valveOpenTime: string
  measurementInterval: string
}

export type PairingSettingsErrors = Partial<Record<keyof PairingSettingsForm, string>>

const blank = (value: string) => value.trim() === ''

function check(value: string, { min, max }: { min: number; max: number }, label: string, unit: string) {
  if (blank(value)) return undefined
  const number = Number(value.trim())
  return Number.isFinite(number) && number >= min && number <= max ? undefined : `${label} must be ${min}-${max}${unit}`
}

/** One message per bad field; an empty object means the form can be saved. */
export function pairingSettingsErrors(form: PairingSettingsForm): PairingSettingsErrors {
  const errors: PairingSettingsErrors = {}
  const target = check(form.wtcPercentLimit, PAIRING_LIMITS.targetPercent, 'VWC Percent Limit', '%')
  const open = check(form.valveOpenTime, PAIRING_LIMITS.openSeconds, 'Valve Open Time', ' seconds')
  const interval = check(form.measurementInterval, PAIRING_LIMITS.intervalSeconds, 'Measurement Interval', ' seconds')
  if (target) errors.wtcPercentLimit = target
  if (open) errors.valveOpenTime = open
  if (interval) errors.measurementInterval = interval
  return errors
}

/**
 * The controller fields to send, in its units (percent, ms). Blank fields are left out so the pot
 * keeps its current value; nothing is raised, so a 0 s opening stays 0 (watering off).
 */
export function pairingSettingsUpdate(form: PairingSettingsForm): {
  WTCPercentLimit?: number
  ValveOpenTime?: number
  MeasurementInterval?: number
} {
  const update: { WTCPercentLimit?: number; ValveOpenTime?: number; MeasurementInterval?: number } = {}
  if (!blank(form.wtcPercentLimit)) update.WTCPercentLimit = Math.round(Number(form.wtcPercentLimit.trim()))
  if (!blank(form.valveOpenTime)) update.ValveOpenTime = Math.round(Number(form.valveOpenTime.trim()) * 1000)
  if (!blank(form.measurementInterval)) update.MeasurementInterval = Math.round(Number(form.measurementInterval.trim()) * 1000)
  return update
}

/**
 * How a stored pot fills the single editor. Only a real 0-100 % target is shown (the -999999 "off"
 * value shows blank), and a 0 s opening shows as 0, so saving without edits keeps the pot as it is.
 */
export function pairingSettingsForm(pairing: { WTCPercentLimit?: number | null; ValveOpenTime?: number | null; MeasurementInterval?: number | null }): PairingSettingsForm {
  const finite = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value)
  const target = pairing.WTCPercentLimit
  return {
    wtcPercentLimit: finite(target) && target >= 0 && target <= 100 ? String(target) : '',
    valveOpenTime: finite(pairing.ValveOpenTime) && pairing.ValveOpenTime >= 0 ? String(pairing.ValveOpenTime / 1000) : '',
    measurementInterval: finite(pairing.MeasurementInterval) && pairing.MeasurementInterval > 0 ? String(pairing.MeasurementInterval / 1000) : '',
  }
}
