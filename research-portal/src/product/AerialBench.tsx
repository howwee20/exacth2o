import "./aerial.css";

/** What one pot looks like on the aerial view. Shape and glyph carry meaning, not colour alone. */
export type AerialPotStatus =
  | "idle"
  | "queued"
  | "active"
  | "matched"
  | "changed"
  | "unresolved"
  | "unclaimed"
  | "failed"
  | "interrupted";

export type AerialPotState = {
  /** False when the pot cannot take part now; `reason` says why. */
  available: boolean;
  reason?: string;
  status?: AerialPotStatus;
  /** A researcher-confirmed pairing used as a positive control. */
  reference?: boolean;
  /** Extra words for the accessible name and tooltip. */
  detail?: string;
};
