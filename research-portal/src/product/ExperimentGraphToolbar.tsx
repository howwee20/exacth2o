import { LayoutGrid, Maximize2, Minimize2 } from "lucide-react";
import type { ExperimentGraphMode } from "../portalTypes";
import { TracePotsButton } from "./TracePotsButton";

const graphModes = { vwc: "VWC", watering: "Watering", overlay: "Overlay" } as const;

type Props = {
  mode: ExperimentGraphMode;
  onMode: (mode: ExperimentGraphMode) => void;
  potsOpen: boolean;
  potCount: number;
  onPots: () => void;
  groupCount: number;
  split: boolean;
  onSplit: () => void;
  expanded: boolean;
  onExpand: () => void;
};

export function ExperimentGraphToolbar({ mode, onMode, potsOpen, potCount, onPots, groupCount, split, onSplit, expanded, onExpand }: Props) {
  return <div className="chart-tools px-experiment-tools">
    <TracePotsButton open={potsOpen} count={potCount} onClick={onPots} />
    <div className="px-chart-actions">
      <div className="chart-view-toggle" aria-label="Graph view">
        {(Object.keys(graphModes) as ExperimentGraphMode[]).map(view =>
          <button key={view} type="button" className={mode === view ? "is-selected" : ""}
            aria-pressed={mode === view} onClick={() => onMode(view)}>{graphModes[view]}</button>)}
      </div>
      {groupCount > 1 && mode !== "watering" && <button type="button"
        className={`px-split-toggle ${split ? "is-selected" : ""}`} aria-pressed={split}
        title={split ? "Show one graph" : "Show a graph for each group"} onClick={onSplit}>
        <LayoutGrid size={15} aria-hidden="true" />By group
      </button>}
      <button type="button" className="expand-button" aria-label={expanded ? "Close expanded graph" : "Expand graph"}
        title={expanded ? "Close" : "Expand"} onClick={onExpand}>
        {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
      </button>
    </div>
  </div>;
}
