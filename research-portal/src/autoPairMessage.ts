// The researcher sees the watering state. System Health retains the controller diagnosis.
export function autoPairMessage(message: string): string {
  return message
    .replace(/Valves are locked on [\s\S]*?\. Check every outlet, then clear the lock\./gi, "Watering unavailable.")
    .replace(/Valves locked\. Check every outlet before clearing the lock\./gi, "Watering unavailable.")
    .replace(/[^.!?]*?does not report its valve lock\. Install the current controller release\./gi, " Watering unavailable.")
    .replace(/[^.!?]*?could not check its valve lock(?:[^.!?]*)\./gi, " Watering unavailable.")
    .trim();
}
