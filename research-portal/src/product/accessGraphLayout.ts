// The access graph draws each system on its own: the system in the middle, with the people who can open it
// and the experiments running on it around it. Systems are never joined to each other, so someone who can
// open three systems is drawn three times, once beside each. The same data always gives the same picture;
// anything the administrator drags afterwards stays where they put it.

export type GraphNode = { id: string; kind: "machine" | "person" | "experiment"; label: string; detail?: string; role?: string; /** The system this circle is drawn with. */ system?: string };
export type GraphEdge = { from: string; to: string; kind: "access" | "runs" | "owner"; label?: string };
export type Point = { x: number; y: number };

/** Circle radius by kind. A name sits under each circle. */
export const nodeRadius = { machine: 30, person: 22, experiment: 17 } as const;
/** The widest a name is drawn before it is cut short. A system's name gets more room. */
export const labelWidth = { machine: 176, person: 128, experiment: 128 } as const;
const labelHeight = 20, pad = 14, margin = 40;
const box = (kind: GraphNode["kind"]) => ({ w: labelWidth[kind], h: nodeRadius[kind] * 2 + 4 + labelHeight });
/** How long each kind of link wants to be, and how hard it pulls. */
const rest = { access: 170, runs: 120, owner: 150 } as const, pull = { access: 0.05, runs: 0.22, owner: 0.03 } as const;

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

/** Everyone who administers any system. */
function administrators(machines: readonly GraphMachineData[]) {
  return new Set(machines.flatMap(machine => (machine.team ?? []).filter(member => member.role === "admin").map(member => member.email.trim().toLowerCase())));
}

export type AccessRow = { id: string; name: string; experiments: { name: string; pots: number }[] | null; people: string[] | null };
/** The same systems as a table: what runs on each and who else can open it. Null where it could not be read. */
export function accessTable(machines: readonly GraphMachineData[]): AccessRow[] {
  const admins = administrators(machines);
  return machines.map(machine => ({
    id: machine.id, name: machine.name,
    experiments: machine.studies?.map(study => ({ name: study.name, pots: study.count })) ?? null,
    people: machine.team ? [...new Set(machine.team.map(member => member.email.trim().toLowerCase()).filter(email => email && !admins.has(email)))].sort() : null,
  }));
}

/**
 * Cards and links from what each system reported. A person is linked to a study only by the owner
 * record for that study's id: never by a name, and never because they can open the system.
 * Administrators are left out: they can open everything, so drawing them says nothing.
 */
export function buildAccessGraph(machines: readonly GraphMachineData[]) {
  const gaps: string[] = [], ownerGaps: string[] = [], edges: GraphEdge[] = [];
  const people = new Map<string, { roles: string[]; systems: string[] }>();
  const owned = new Map<string, number>();
  const admins = administrators(machines);
  const perMachine = machines.map(machine => {
    const id = `m:${machine.id}`, experiments: GraphNode[] = [];
    if (!machine.team || !machine.studies) gaps.push(machine.name);
    let members = 0;
    for (const member of machine.team ?? []) {
      const email = member.email.trim().toLowerCase();
      if (!email || admins.has(email)) continue;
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
      if (!email || admins.has(email)) continue;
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

/**
 * One picture per system from the whole graph. A person is repeated under every system they can open, and
 * under a system where they own a study without being able to open it; each copy says what they are there.
 */
export function splitBySystem(graph: { nodes: readonly GraphNode[]; edges: readonly GraphEdge[] }): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [], edges: GraphEdge[] = [];
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  for (const machine of graph.nodes.filter(node => node.kind === "machine")) {
    const system = machine.id;
    nodes.push({ ...machine, system });
    const running = new Set(graph.edges.filter(edge => edge.kind === "runs" && edge.to === system).map(edge => edge.from));
    for (const id of running) { const node = byId.get(id); if (node) nodes.push({ ...node, system }); }
    edges.push(...graph.edges.filter(edge => edge.kind === "runs" && edge.to === system));
    const here = new Map<string, { role?: string; owns: string[] }>();
    for (const edge of graph.edges) if (edge.kind === "access" && edge.to === system) here.set(edge.from, { role: edge.label, owns: [] });
    for (const edge of graph.edges) if (edge.kind === "owner" && running.has(edge.to)) {
      const entry = here.get(edge.from) ?? { owns: [] };
      entry.owns.push(edge.to); here.set(edge.from, entry);
    }
    for (const person of graph.nodes) {
      const entry = person.kind === "person" ? here.get(person.id) : undefined;
      if (!entry) continue;
      const id = `${person.id}@${system}`;
      nodes.push({ id, kind: "person", label: person.label, role: entry.role, system,
        detail: [entry.role ? roleName(entry.role) : "No system access", entry.owns.length ? `owns ${entry.owns.length}` : null].filter(Boolean).join(" · ") });
      if (entry.role) edges.push({ from: id, to: system, kind: "access", label: entry.role });
      for (const study of entry.owns) edges.push({ from: id, to: study, kind: "owner" });
    }
  }
  return { nodes, edges };
}

/** One system's picture: the system in the middle, everything linked to it around it. */
function layoutCluster(nodes: readonly GraphNode[], edges: readonly GraphEdge[]): { places: Map<string, Point>; width: number; height: number } {
  const at = new Map<string, Point>();
  const ids = nodes.map(node => node.id), kindOf = new Map(nodes.map(node => [node.id, node.kind]));
  const live = edges.filter(edge => kindOf.has(edge.from) && kindOf.has(edge.to));
  // Everything starts evenly round the system, each experiment followed by the people who own it.
  const around: GraphNode[] = [], placed = new Set<string>();
  for (const study of nodes.filter(node => node.kind === "experiment")) {
    around.push(study);
    for (const edge of live) if (edge.kind === "owner" && edge.to === study.id && !placed.has(edge.from)) { placed.add(edge.from); around.push(nodes.find(node => node.id === edge.from)!); }
  }
  for (const node of nodes) if (node.kind === "person" && !placed.has(node.id)) around.push(node);
  around.forEach((node, index) => {
    const angle = -Math.PI / 2 + index * 2 * Math.PI / around.length, reach = node.kind === "experiment" ? rest.runs : rest.access;
    at.set(node.id, { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach });
  });
  for (const node of nodes) if (!at.has(node.id)) at.set(node.id, { x: 0, y: 0 });
  // Every circle pushes every other away and every link pulls its two ends together, a little less each step.
  const steps = 320;
  for (let step = 0; step < steps; step++) {
    const heat = 1 - step / steps, move = new Map(ids.map(id => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = at.get(ids[i])!, b = at.get(ids[j])!;
      let dx = a.x - b.x, dy = a.y - b.y, distance = Math.hypot(dx, dy);
      if (distance < 0.01) { dx = Math.cos(i + j); dy = Math.sin(i + j); distance = 1; }
      const force = Math.min(60, 9000 / (distance * distance)), ma = move.get(ids[i])!, mb = move.get(ids[j])!;
      ma.x += dx / distance * force; ma.y += dy / distance * force; mb.x -= dx / distance * force; mb.y -= dy / distance * force;
    }
    for (const edge of live) {
      const a = at.get(edge.from)!, b = at.get(edge.to)!, dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy) || 1;
      const force = (distance - rest[edge.kind]) * pull[edge.kind], ma = move.get(edge.from)!, mb = move.get(edge.to)!;
      ma.x += dx / distance * force; ma.y += dy / distance * force; mb.x -= dx / distance * force; mb.y -= dy / distance * force;
    }
    for (const id of ids) {
      const point = at.get(id)!, shift = move.get(id)!, length = Math.hypot(shift.x, shift.y) || 1, cap = Math.min(length, 30 * heat + 1);
      point.x += shift.x / length * cap - point.x * 0.004; point.y += shift.y / length * cap - point.y * 0.004;
    }
  }
  // A circle and its name never sit on top of another.
  for (let pass = 0; pass < 80; pass++) {
    let clear = true;
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
      const a = at.get(ids[i])!, b = at.get(ids[j])!, sizeA = box(kindOf.get(ids[i])!), sizeB = box(kindOf.get(ids[j])!);
      const overX = (sizeA.w + sizeB.w) / 2 + pad - Math.abs(a.x - b.x), overY = (sizeA.h + sizeB.h) / 2 + pad - Math.abs(a.y - b.y);
      if (overX <= 0 || overY <= 0) continue;
      clear = false;
      if (overX < overY) { const shift = (a.x >= b.x ? 1 : -1) * overX / 2; a.x += shift; b.x -= shift; }
      else { const shift = (a.y >= b.y ? 1 : -1) * overY / 2; a.y += shift; b.y -= shift; }
    }
    if (clear) break;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const id of ids) {
    const point = at.get(id)!, kind = kindOf.get(id)!, size = box(kind), radius = nodeRadius[kind];
    minX = Math.min(minX, point.x - size.w / 2); maxX = Math.max(maxX, point.x + size.w / 2);
    minY = Math.min(minY, point.y - radius); maxY = Math.max(maxY, point.y - radius + size.h);
  }
  const places = new Map(ids.map(id => [id, { x: Math.round(at.get(id)!.x - minX + margin), y: Math.round(at.get(id)!.y - minY + margin) }]));
  return { places, width: Math.round(maxX - minX + 2 * margin), height: Math.round(maxY - minY + 2 * margin) };
}

/**
 * Every system's picture, set out in rows of `columns`. `origins` gives the corner of the picture each
 * circle belongs to, so a circle that was dragged keeps its place beside its own system however the rows fall.
 */
export function layoutAccessGraph(nodes: readonly GraphNode[], edges: readonly GraphEdge[], columns = Infinity): { places: Map<string, Point>; origins: Map<string, Point>; width: number; height: number } {
  const places = new Map<string, Point>(), origins = new Map<string, Point>();
  if (!nodes.length) return { places, origins, width: 400, height: 300 };
  const groups = new Map<string, GraphNode[]>();
  for (const node of nodes) { const key = node.system ?? ""; groups.set(key, [...(groups.get(key) ?? []), node]); }
  const drawn = [...groups.values()].map(group => {
    const ids = new Set(group.map(node => node.id));
    return layoutCluster(group, edges.filter(edge => ids.has(edge.from) && ids.has(edge.to)));
  });
  const perRow = Math.max(1, Math.min(drawn.length, Number.isFinite(columns) ? Math.floor(columns) : drawn.length));
  const rows: typeof drawn[] = [];
  for (let index = 0; index < drawn.length; index += perRow) rows.push(drawn.slice(index, index + perRow));
  const width = Math.max(...rows.map(row => row.reduce((sum, cluster) => sum + cluster.width, 0)));
  let y = 0;
  for (const row of rows) {
    const tall = Math.max(...row.map(cluster => cluster.height));
    // A short row sits in the middle, and a short picture in the middle of its row.
    let x = Math.round((width - row.reduce((sum, cluster) => sum + cluster.width, 0)) / 2);
    for (const cluster of row) {
      const origin = { x, y: y + Math.round((tall - cluster.height) / 2) };
      for (const [id, point] of cluster.places) { places.set(id, { x: origin.x + point.x, y: origin.y + point.y }); origins.set(id, origin); }
      x += cluster.width;
    }
    y += tall;
  }
  return { places, origins, width, height: y };
}
