/** Display-only measurement and applied-controller target descriptions. */
import { fixed } from "./countText";
import { vwcText } from "./readingQuality";
import { measures, type Measure } from "./waterline";

export function formatMeasureValue(value: number | null | undefined, measure: Measure) {
  if (value == null || !Number.isFinite(value)) return "—";
  const info = measures[measure];
  return `${measure === "vwc" ? vwcText(value, info.digits) : fixed(value, info.digits)}${info.shortUnit}`;
}
