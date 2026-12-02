import { ChevronDown } from "lucide-react";

export function TracePotsButton({ open, count, onClick }: { open: boolean; count: number; onClick: () => void }) {
  return <button className="px-pots-disclosure" type="button" aria-label="Pots" aria-describedby="experiment-visible-pots" aria-expanded={open} aria-controls="experiment-pots" onClick={onClick}>
    Pots <span id="experiment-visible-pots" role="status">{count}<span className="px-pots-count-label"> shown</span></span><ChevronDown size={15} aria-hidden="true" />
  </button>;
}
