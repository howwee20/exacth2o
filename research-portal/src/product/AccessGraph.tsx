import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Cpu, FlaskConical, Maximize, Minus, Plus } from "lucide-react";
import { loadTeam } from "../accountClient";
import { loadPortalExperimentCatalog } from "../experimentClient";
import { experimentIsCompleted } from "../experimentMeasurement";
import { loadWalkerExperiments, loadWalkerObservationTeam } from "../walkerExperimentClient";
import { cardSize, columns, layoutAccessGraph, worldWidth, type GraphEdge, type GraphNode, type Point } from "./accessGraphLayout";
import "./access-graph.css";

export type GraphMachine = { id: string; name: string; walker?: boolean };
type Loaded = { nodes: GraphNode[]; edges: GraphEdge[]; gaps: string[] };
type View = { k: number; x: number; y: number };

const storageKey = "exacth2o.accessGraph.v2";
const kindName = { machine: "System", person: "Person", experiment: "Experiment" } as const;
const roleName = (role?: string) => role === "admin" ? "Administrator" : role ? role[0].toUpperCase() + role.slice(1) : "Access";
const pots = (count: number) => `${count} ${count === 1 ? "pot" : "pots"}`;
const clampZoom = (k: number) => Math.min(4, Math.max(0.3, k));
/** Every card has its own colour, spaced the way trace colours are, so neighbours never look alike. */
const cardColor = (index: number) => `hsl(${((index * 137.50776405) % 360).toFixed(1)} ${58 + (index % 3) * 8}% ${38 + (index % 2) * 6}%)`;
function savedPlaces(): Record<string, Point> {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<string, Point>; } catch { return {}; }
}

async function loadGraph(machines: readonly GraphMachine[]): Promise<Loaded> {
  const gaps: string[] = [], edges: GraphEdge[] = [];
  const people = new Map<string, { roles: string[]; systems: string[] }>();
  const perMachine = await Promise.all(machines.map(async machine => {
    const id = `m:${machine.id}`, experiments: GraphNode[] = [];
    const teamRequest = machine.walker ? loadWalkerObservationTeam() : loadTeam(machine.id).then(team => team.members);
    const studiesRequest = machine.walker
      ? loadWalkerExperiments().then(studies => studies.filter(study => !study.status || study.status === "active")
        .map(study => ({ id: study.id, name: study.name, count: study.sensor_ids.length })))
      : loadPortalExperimentCatalog(machine.id).then(studies => studies.filter(study => study.status !== "archived" && !experimentIsCompleted(study, Date.now()))
        .map(study => ({ id: study.id, name: study.name, count: study.pairingNames.length })));
    const [team, studies] = await Promise.allSettled([teamRequest, studiesRequest]);
    if (team.status === "rejected" || studies.status === "rejected") gaps.push(machine.name);
    let members = 0;
    if (team.status === "fulfilled") for (const member of team.value) {
      const email = member.email.trim().toLowerCase();
      if (!email) continue;
      const person = people.get(email) ?? { roles: [], systems: [] };
      person.roles.push(member.role); person.systems.push(machine.name);
      people.set(email, person); members++;
      edges.push({ from: `p:${email}`, to: id, kind: "access", label: member.role });
    }
    if (studies.status === "fulfilled") for (const study of studies.value) {
      const node = `e:${machine.id}:${study.id}`;
      experiments.push({ id: node, kind: "experiment", label: study.name, detail: pots(study.count) });
      edges.push({ from: node, to: id, kind: "runs" });
    }
    const system: GraphNode = { id, kind: "machine", label: machine.name,
      detail: [experiments.length ? `${experiments.length} ${experiments.length === 1 ? "experiment" : "experiments"}` : "No experiment",
        team.status === "fulfilled" ? `${members} ${members === 1 ? "person" : "people"}` : null].filter(Boolean).join(" · ") };
    return [system, ...experiments];
  }));
  const persons = [...people].sort(([a], [b]) => a.localeCompare(b)).map(([email, person]): GraphNode => {
    const role = person.roles.includes("admin") ? "admin" : person.roles[0];
    return { id: `p:${email}`, kind: "person", label: email, role, detail: `${roleName(role)} · ${person.systems.length} ${person.systems.length === 1 ? "system" : "systems"}` };
  });
  return { nodes: [...perMachine.flat(), ...persons], edges, gaps };
}

/** Administrator's map of the whole installation: who can open each system and what is running on it. */
export function AccessGraph({ machines }: { machines: readonly GraphMachine[] }) {
  const [graph, setGraph] = useState<Loaded | null>(null);
  // Nothing is drawn until the canvas has been measured, so the picture never appears at one size and jumps to another.
  const [measured, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  const frameSize = measured ?? { width: 960, height: 600 };
  const [moved, setMovedState] = useState<Record<string, Point>>(savedPlaces);
  // The newest positions, readable by the pointer handlers before the next render has happened.
  const movedNow = useRef(moved);
  const setMoved = (places: Record<string, Point>) => { movedNow.current = places; setMovedState(places); };
  const [picked, setPicked] = useState<string | null>(null);
  const [view, setView] = useState<View | null>(null);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string | null; dx: number; dy: number; travelled: boolean } | null>(null);
  const key = machines.map(machine => machine.id).join("|");
  useEffect(() => {
    let active = true;
    void loadGraph(machines).then(next => { if (active) setGraph(next); });
    return () => { active = false; };
    // The machine list is rebuilt on every render; its ids say when it really changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // Measured before the first paint, so the picture never appears at the wrong size and then jumps.
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => {
      const width = Math.floor(element.clientWidth);
      if (width >= 240) setFrameSize(current => current?.width === width ? current : { width, height: Math.max(460, Math.min(780, Math.round(width * 0.6))) });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const layout = useMemo(() => graph ? layoutAccessGraph(graph.nodes, graph.edges) : { places: new Map<string, Point>(), height: 400 }, [graph]);
  const colors = useMemo(() => new Map((graph?.nodes ?? []).map((node, index) => [node.id, cardColor(index)])), [graph]);
  const at = useCallback((id: string): Point => moved[id] ?? layout.places.get(id) ?? { x: 0, y: 0 }, [moved, layout]);
  // The whole picture, centred, as large as fits without going past full size.
  const fitted = useMemo<View>(() => {
    const k = Math.min(1, (frameSize.width - 32) / worldWidth, (frameSize.height - 24) / layout.height);
    return { k, x: (frameSize.width - worldWidth * k) / 2, y: Math.max(8, (frameSize.height - layout.height * k) / 2) };
  }, [frameSize.width, frameSize.height, layout.height]);
  const shown = view ?? fitted;
  // Zoom about a point on screen, so what is under the pointer stays under it.
  const zoomAt = useCallback((factor: number, px: number, py: number) => setView(current => {
    const from = current ?? fitted, k = clampZoom(from.k * factor), ratio = k / from.k;
    return { k, x: px - (px - from.x) * ratio, y: py - (py - from.y) * ratio };
  }), [fitted]);
  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const box = element.getBoundingClientRect();
      zoomAt(Math.exp(-event.deltaY * (event.ctrlKey ? 0.01 : 0.0018)), event.clientX - box.left, event.clientY - box.top);
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, [zoomAt]);
  const linked = useMemo(() => {
    if (!picked || !graph) return null;
    const ids = new Set([picked]);
    for (const edge of graph.edges) { if (edge.from === picked) ids.add(edge.to); if (edge.to === picked) ids.add(edge.from); }
    return ids;
  }, [picked, graph]);
  const save = (places: Record<string, Point>) => { try { localStorage.setItem(storageKey, JSON.stringify(places)); } catch { /* The picture still holds for this visit. */ } };

  function start(event: ReactPointerEvent<HTMLElement>, id: string | null) {
    if (id) event.stopPropagation();
    else if ((event.target as HTMLElement).closest("button")) return;
    const box = frame.current!.getBoundingClientRect();
    const px = event.clientX - box.left, py = event.clientY - box.top;
    const point = id ? at(id) : null;
    drag.current = point ? { id, dx: (px - shown.x) / shown.k - point.x, dy: (py - shown.y) / shown.k - point.y, travelled: false }
      : { id: null, dx: px - shown.x, dy: py - shown.y, travelled: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function move(event: ReactPointerEvent<HTMLElement>) {
    const current = drag.current;
    if (!current) return;
    const box = frame.current!.getBoundingClientRect();
    const px = event.clientX - box.left, py = event.clientY - box.top;
    if (!current.id) { current.travelled = true; setView({ k: shown.k, x: px - current.dx, y: py - current.dy }); return; }
    const next = { x: (px - shown.x) / shown.k - current.dx, y: (py - shown.y) / shown.k - current.dy };
    const from = at(current.id);
    if (Math.hypot(next.x - from.x, next.y - from.y) * shown.k > 3) current.travelled = true;
    if (current.travelled) setMoved({ ...movedNow.current, [current.id]: next });
  }
  function end() {
    const current = drag.current;
    drag.current = null;
    if (!current) return;
    if (!current.travelled) { setPicked(current.id && picked !== current.id ? current.id : null); return; }
    if (current.id) save(movedNow.current);
  }
  function nudge(id: string, dx: number, dy: number) {
    const point = at(id), next = { ...movedNow.current, [id]: { x: point.x + dx, y: point.y + dy } };
    setMoved(next); save(next);
  }
  const chosen = graph?.nodes.find(node => node.id === picked);
  const links = !chosen || !graph ? [] : graph.edges.filter(edge => edge.from === chosen.id || edge.to === chosen.id).map(edge => {
    const other = graph.nodes.find(node => node.id === (edge.from === chosen.id ? edge.to : edge.from));
    const relation = edge.kind === "runs" ? (chosen.kind === "machine" ? "Running" : "Running on") : edge.kind === "owner" ? "Run by" : roleName(edge.label);
    return { id: other?.id ?? edge.to, relation, name: other?.label ?? "" };
  }).sort((a, b) => a.relation.localeCompare(b.relation) || a.name.localeCompare(b.name));
  const count = (kind: GraphNode["kind"]) => graph?.nodes.filter(node => node.kind === kind).length ?? 0;
  const centre = { x: frameSize.width / 2, y: frameSize.height / 2 };

  return <section className="ag" aria-label="Systems, people and experiments">
    <div className="ag-head">
      <p role="status">{!graph ? "Loading…" : `${count("person")} people · ${count("machine")} systems · ${count("experiment")} experiments`}
        {graph?.gaps.length ? <span className="ag-gap"> · Not loaded: {graph.gaps.join(", ")}</span> : null}</p>
      <div className="ag-tools">
        <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => zoomAt(1 / 1.3, centre.x, centre.y)}><Minus size={15} aria-hidden="true" /></button>
        <span aria-label="Zoom level">{Math.round(shown.k * 100)}%</span>
        <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => zoomAt(1.3, centre.x, centre.y)}><Plus size={15} aria-hidden="true" /></button>
        <button type="button" aria-label="Fit to view" title="Fit to view" onClick={() => setView(null)}><Maximize size={14} aria-hidden="true" /></button>
        <button type="button" className="is-text" disabled={!Object.keys(moved).length} onClick={() => { setMoved({}); try { localStorage.removeItem(storageKey); } catch { /* Nothing was saved. */ } }}>Reset layout</button>
      </div>
    </div>
    <div className={`ag-body ${chosen ? "has-file" : ""}`}>
    <div className="ag-frame" ref={frame} style={{ height: frameSize.height }}
      onPointerDown={event => start(event, null)} onPointerMove={move} onPointerUp={end} onPointerCancel={() => { drag.current = null; }}>
      <div className="ag-world" style={{ width: worldWidth, height: layout.height, transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.k})` }}>
        {(["person", "machine", "experiment"] as const).map(kind => <span key={kind} className="ag-column" style={{ left: columns[kind] }}>
          {kind === "person" ? "People" : kind === "machine" ? "Systems" : "Experiments"}</span>)}
        <svg className="ag-links" width={worldWidth} height={layout.height} aria-hidden="true">
          {measured && graph?.edges.map(edge => {
            const a = at(edge.from), b = at(edge.to);
            const bend = Math.max(40, Math.abs(b.x - a.x) * 0.45) * (b.x >= a.x ? 1 : -1);
            const lit = picked != null && (edge.from === picked || edge.to === picked);
            return <path key={`${edge.from}>${edge.to}`} className={`ag-link is-${edge.kind} ${edge.label === "admin" ? "is-admin" : ""} ${lit ? "is-lit" : ""} ${picked && !lit ? "is-dim" : ""}`}
              style={{ stroke: colors.get(edge.from) }} d={`M ${a.x} ${a.y} C ${a.x + bend} ${a.y}, ${b.x - bend} ${b.y}, ${b.x} ${b.y}`} />;
          })}
        </svg>
        {measured && graph?.nodes.map(node => {
          const point = at(node.id), size = cardSize[node.kind];
          return <button key={node.id} type="button" className={`ag-card is-${node.kind} ${picked === node.id ? "is-picked" : ""} ${linked && !linked.has(node.id) ? "is-dim" : ""}`}
            style={{ left: point.x, top: point.y, width: size.width, height: size.height, ["--card" as string]: colors.get(node.id) }}
            aria-pressed={picked === node.id} aria-label={`${kindName[node.kind]} ${node.label}${node.detail ? `, ${node.detail}` : ""}`} title={node.label}
            onPointerDown={event => start(event, node.id)} onPointerMove={move} onPointerUp={end}
            onKeyDown={event => {
              const step = (event.shiftKey ? 24 : 8) / shown.k;
              if (event.key === "ArrowLeft") { event.preventDefault(); nudge(node.id, -step, 0); }
              else if (event.key === "ArrowRight") { event.preventDefault(); nudge(node.id, step, 0); }
              else if (event.key === "ArrowUp") { event.preventDefault(); nudge(node.id, 0, -step); }
              else if (event.key === "ArrowDown") { event.preventDefault(); nudge(node.id, 0, step); }
              else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setPicked(picked === node.id ? null : node.id); }
            }}>
            <span className="ag-mark" aria-hidden="true">{node.kind === "machine" ? <Cpu size={17} /> : node.kind === "experiment" ? <FlaskConical size={15} />
              : node.label.slice(0, 1).toUpperCase()}</span>
            <span className="ag-text"><strong>{node.kind === "person" ? node.label.split("@")[0] : node.label}</strong>{node.detail ? <small>{node.detail}</small> : null}</span>
          </button>;
        })}
      </div>
      <ul className="ag-key" aria-label="Key"><li><i className="is-admin" />Administrator</li><li><i />Researcher</li><li><i className="is-runs" />Running on</li></ul>
    </div>
    {chosen ? <aside className="ag-file" aria-label={`${kindName[chosen.kind]} ${chosen.label}`}>
        <span className="ag-file-kind"><i style={{ background: colors.get(chosen.id) }} aria-hidden="true" />{kindName[chosen.kind]}</span>
        <strong>{chosen.label}</strong>
        {chosen.detail ? <p>{chosen.detail}</p> : null}
        {links.length ? <ul>{links.map(link => <li key={link.id + link.relation}>
          <span>{link.relation}</span><button type="button" onClick={() => setPicked(link.id)}><i style={{ background: colors.get(link.id) }} aria-hidden="true" />{link.name}</button>
        </li>)}</ul> : <p>No links</p>}
    </aside> : null}
    </div>
  </section>;
}
