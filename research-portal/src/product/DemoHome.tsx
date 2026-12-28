import { demoBenches } from "./demoBenches";
import { MachineHome, MachineTile } from "./MachineTile";

// The demo account: one system with two benches, each running its own experiment. It is the same home screen a
// signed-in account sees, with sample experiments behind the tiles.
export function DemoHome() {
  return <>
    <h1 className="px-sr-only">Your systems</h1>
    <MachineHome>
      {demoBenches.map((bench) => <MachineTile key={bench.name} name={bench.name} color={bench.color} experiments={[{ id: bench.experiment, name: bench.running, meta: `${bench.pots} pots` }]} status="Online" statusTone="online"
        tracesTo={{ view: "machine-traces" }} creation={{ to: { view: "new-experiment" } }}
        to={{ view: "experiment", experiment: bench.experiment, tab: "pots", pot: null }} />)}
    </MachineHome>
  </>;
}
