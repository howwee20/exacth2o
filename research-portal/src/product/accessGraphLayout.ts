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

export type GraphMachineData = {
  id: string;
  name: string;
  /** People who can open the system; null when that could not be read. */
  team: readonly { email: string; role: string }[] | null;
  /** `key` is the study's database id, the only thing an owner record is matched on. */
  studies: readonly { id: string; key: string; name: string; count: number }[] | null;
  /** The recorded creator of each study; null when that could not be read. */
  owners: readonly { study_id: string; owner_email: string | null; visible_to_roles?: readonly string[] | null }[] | null;
};
const roleName = (role?: string) => role === "admin" ? "Administrator" : role ? role[0].toUpperCase() + role.slice(1) : "Access";
const potCount = (count: number) => `${count} ${count === 1 ? "pot" : "pots"}`;

/**
 * Cards and links from what each system reported. A person is linked to a study only by the owner
 * record for that study's id: never by a name, and never because they can open the system.
 */
export function buildAccessGraph(machines: readonly GraphMachineData[]) {
  const gaps: string[] = [], ownerGaps: string[] = [], edges: GraphEdge[] = [];
  const people = new Map<string, { roles: string[]; systems: string[] }>();
  const owned = new Map<string, number>();
  const perMachine = machines.map(machine => {
    const id = `m:${machine.id}`, experiments: GraphNode[] = [];
    if (!machine.team || !machine.studies) gaps.push(machine.name);
    let members = 0;
    for (const member of machine.team ?? []) {
      const email = member.email.trim().toLowerCase();
      if (!email) continue;
      const person = people.get(email) ?? { roles: [], systems: [] };
      person.roles.push(member.role); person.systems.push(machine.name);
      people.set(email, person); members++;
      edges.push({ from: `p:${email}`, to: id, kind: "access", label: member.role });
    }
    if (machine.studies?.length && !machine.owners) ownerGaps.push(machine.name);
    const ownerOf = new Map((machine.owners ?? []).map(row => [row.study_id, row]));
    for (const study of machine.studies ?? []) {
      const node = `e:${machine.id}:${study.id}`, record = ownerOf.get(study.key);
      const adminsOnly = record?.visible_to_roles != null && !record.visible_to_roles.includes("researcher");
      experiments.push({ id: node, kind: "experiment", label: study.name, detail: [potCount(study.count), adminsOnly ? "Admins only" : null].filter(Boolean).join(" · ") });
      edges.push({ from: node, to: id, kind: "runs" });
      const email = record?.owner_email?.trim().toLowerCase();
      if (!email) continue;
      if (!people.has(email)) people.set(email, { roles: [], systems: [] });
      owned.set(email, (owned.get(email) ?? 0) + 1);
      edges.push({ from: `p:${email}`, to: node, kind: "owner" });
    }
    const system: GraphNode = { id, kind: "machine", label: machine.name,
      detail: [experiments.length ? `${experiments.length} ${experiments.length === 1 ? "experiment" : "experiments"}` : "No experiment",
        machine.team ? `${members} ${members === 1 ? "person" : "people"}` : null].filter(Boolean).join(" · ") };
    return [system, ...experiments];
  });
  const persons = [...people].sort(([a], [b]) => a.localeCompare(b)).map(([email, person]): GraphNode => {
    const role = person.roles.includes("admin") ? "admin" : person.roles[0];
    const studies = owned.get(email) ?? 0;
    return { id: `p:${email}`, kind: "person", label: email, role,
      detail: [person.systems.length ? `${roleName(role)} · ${person.systems.length} ${person.systems.length === 1 ? "system" : "systems"}` : "No system access",
        studies ? `owns ${studies}` : null].filter(Boolean).join(" · ") };
  });
  return { nodes: [...perMachine.flat(), ...persons], edges, gaps, ownerGaps };
}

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
    const level = (kind: GraphEdge["kind"]) => linkedTo(node.id, kind).map(id => places.get(id)?.y).filter((value): value is number => value != null);
    // Someone who only owns a study, with no system of their own, sits level with that study.
    const reach = level("access").length ? level("access") : level("owner");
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
