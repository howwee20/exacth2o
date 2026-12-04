import { colorForPotNumber } from "./potColors";

// Pots of one run are compared side by side, so neighbours must never look alike.
const tones = ["#0f8b8d", "#f26a1b", "#5b4fc4", "#1f9a3d", "#8a16c4", "#a65300", "#1467c8", "#d1186f", "#12a5b0", "#6b8e0a", "#b03a2e", "#1420b8"];

export function autoPairColor(pots: readonly { pot: number }[], pot: number) {
  const index = pots.findIndex(p => p.pot === pot);
  return tones[index] ?? colorForPotNumber(pot);
}
