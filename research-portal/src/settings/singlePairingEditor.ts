import { wateringFields, wateringOn } from "../../../supabase/functions/_shared/watering-rule.mjs";
import { formatTargetVwc, numberInputString } from "../portalFormat";
import type { PairingRow } from "../types";

// The settings editor for one pot. One rule decides on/off (supabase/functions/_shared/watering-rule.mjs),
// so opening and saving an off pot keeps it off.

/**
 * What the single-pot editor opens with. One rule decides on/off
 * (supabase/functions/_shared/watering-rule.mjs): an off pot opens as off, and a 0 s opening
 * shows blank instead of being raised to 1 s.
 */
export function singlePairingEditorValues(pairing: PairingRow | null | undefined) {
  const fields = wateringFields(pairing);
  return {
    wateringEnabled: fields.on,
    target: fields.targetPercent != null ? numberInputString(fields.targetPercent) : "20",
    openSeconds: fields.openSeconds != null ? numberInputString(fields.openSeconds) : "",
    intervalSeconds: fields.intervalSeconds != null ? numberInputString(fields.intervalSeconds, 0) : "",
  };
}

/**
 * What Save sends for one pot. An off pot is sent as disable_watering (never with an opening), and
 * a blank interval keeps the pot's current one.
 */
export function singlePairingUpdatePayload(form: {
  pairingName: string;
  newName: string;
  groupName: string;
  wateringEnabled: boolean;
  target: string;
  openSeconds: string;
  intervalSeconds: string;
}) {
  return {
    pairing_name: form.pairingName,
    new_name: form.newName,
    group_name: form.groupName,
    ...(form.wateringEnabled
      ? { target_vwc: Number(form.target.trim()), open_time_seconds: Number(form.openSeconds.trim()) }
      : { disable_watering: true }),
    ...(form.intervalSeconds.trim() ? { measurement_interval_seconds: Number(form.intervalSeconds.trim()) } : {}),
  };
}

/** Shows a pot as Disabled whenever the shared watering rule says it is off. */
export function pairingTargetLabel(pairing: PairingRow) {
  return wateringOn(pairing) ? formatTargetVwc(pairing.wtc_percent_limit) : "Disabled";
}
