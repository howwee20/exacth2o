// Where each card of the access graph starts: people on the left, the systems they can open in the
// middle, and the experiments running on each system on the right. The same data always gives the
// same picture; anything the administrator drags afterwards stays where they put it.

export type GraphNode = { id: string; kind: "machine" | "person" | "experiment"; label: string; detail?: string; role?: string };
export type GraphEdge = { from: string; to: string; kind: "access" | "runs" | "owner"; label?: string };
export type Point = { x: number; y: number };

export const cardSize = { machine: { width: 232, height: 64 }, person: { width: 224, height: 48 }, experiment: { width: 248, height: 48 } } as const;
export const columns = { person: 136, machine: 500, experiment: 876 } as const;
export const worldWidth = 1012;
const top = 76, gap = 14;

export function layoutAccessGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): { places: Map<string, Point>; height: number } {
  const places = new Map<string, Point>();
  const machines = nodes.filter(node => node.kind === "machine");
  const linkedTo = (id: string, kind: GraphEdge["kind"]) => edges.filter(edge => edge.kind === kind && (edge.from === id || edge.to === id))
    .map(edge => edge.from === id ? edge.to : edge.from);
  // Each system gets a band tall enough for its experiments, which stack beside it.
  let y = top;
  for (const machine of machines) {
    const running = nodes.filter(node => node.kind === "experiment" && linkedTo(node.id, "runs").includes(machine.id));
    const step = cardSize.experiment.height + gap;
    const band = Math.max(cardSize.machine.height + 2 * gap, running.length * step);
    places.set(machine.id, { x: columns.machine, y: y + band / 2 });
    running.forEach((node, index) => places.set(node.id, { x: columns.experiment, y: y + band / 2 + (index - (running.length - 1) / 2) * step }));
    y += band + 2 * gap;
  }
  const height = y;
  // People sit level with the systems they can open, then spread just enough not to overlap.
  const people = nodes.filter(node => node.kind === "person").map(node => {
    const reach = linkedTo(node.id, "access").map(id => places.get(id)?.y).filter((value): value is number => value != null);
    return { node, want: reach.length ? reach.reduce((sum, value) => sum + value, 0) / reach.length : height / 2 };
  }).sort((a, b) => a.want - b.want || a.node.id.localeCompare(b.node.id));
  const step = cardSize.person.height + gap;
  const span = (people.length - 1) * step;
  const ideal = people.map(person => person.want);
  // Start evenly spaced around the middle of where they want to be, then pull each toward its own level.
  const centre = ideal.length ? ideal.reduce((sum, value) => sum + value, 0) / ideal.length : height / 2;
  const ys = people.map((_, index) => centre - span / 2 + index * step);
  for (let pass = 0; pass < 40; pass++) {
    for (let i = 0; i < ys.length; i++) {
      const low = i ? ys[i - 1] + step : -Infinity, high = i < ys.length - 1 ? ys[i + 1] - step : Infinity;
      ys[i] = Math.min(high, Math.max(low, ys[i] + (ideal[i] - ys[i]) * 0.5));
    }
  }
  const shift = ys.length ? Math.max(0, top + cardSize.person.height / 2 - ys[0]) : 0;
  people.forEach((person, index) => places.set(person.node.id, { x: columns.person, y: ys[index] + shift }));
  const bottom = Math.max(height, ...[...places.values()].map(point => point.y + 44));
  for (const node of nodes) if (!places.has(node.id)) places.set(node.id, { x: columns.machine, y: bottom });
  return { places, height: bottom };
}
