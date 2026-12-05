import { type PotGroup } from "../experimentFactors";
import "./product.css";

export function GroupGlyph({ group }: { group: PotGroup }) {
  const { color, dash, marker } = group.pattern;
  return (
    <svg width="34" height="14" viewBox="0 0 34 14" aria-hidden="true">
      <line x1="1" x2="21" y1="7" y2="7" stroke={color} strokeWidth="2" strokeDasharray={dash ?? undefined} />
      {marker === "circle" ? <circle cx="28" cy="7" r="4.5" fill={color} /> : null}
      {marker === "square" ? <rect x="23.5" y="2.5" width="9" height="9" fill={color} /> : null}
      {marker === "triangle" ? <path d="M28 2 L33 12 L23 12 Z" fill={color} /> : null}
      {marker === "diamond" ? <path d="M28 1.5 L33.5 7 L28 12.5 L22.5 7 Z" fill={color} /> : null}
      {marker === "ring" ? <circle cx="28" cy="7" r="4" fill="none" stroke={color} strokeWidth="2" /> : null}
      {marker === "bar" ? <rect x="26" y="1" width="4" height="12" fill={color} /> : null}
    </svg>
  );
}
