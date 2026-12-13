import { countText } from "../countText";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Cpu, FlaskConical, Maximize, Minus, Plus } from "lucide-react";
import { loadTeam } from "../accountClient";
import { loadPortalExperimentCatalog } from "../experimentClient";
import { experimentIsCompleted } from "../experimentMeasurement";
import { loadWalkerExperiments, loadWalkerObservationTeam } from "../walkerExperimentClient";
import { loadStudyOwners, loadWalkerStudyOwners } from "../studyOwnersClient";
import { accessTable, buildAccessGraph, layoutAccessGraph, nodeRadius, splitBySystem, type AccessRow, type GraphEdge, type GraphNode, type Point } from "./accessGraphLayout";
import "./access-graph.css";

export type GraphMachine = { id: string; name: string; walker?: boolean };
type Loaded = { nodes: GraphNode[]; edges: GraphEdge[]; rows: AccessRow[]; gaps: string[]; ownerGaps: string[]; counts: Record<GraphNode["kind"], number> };
type View = { k: number; x: number; y: number };

// v4: a dragged circle is stored by its distance from its own system's corner, not from the corner of the whole picture.
const storageKey = "exacth2o.accessGraph.v4";
const kindName = { machine: "System", person: "Person", experiment: "Experiment" } as const;
const roleName = (role?: string) => role === "admin" ? "Administrator" : role ? role[0].toUpperCase() + role.slice(1) : "Access";
const clampZoom = (k: number) => Math.min(4, Math.max(0.3, k));
function savedPlaces(): Record<string, Point> {
  try { return JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Record<string, Point>; } catch { return {}; }
}

const settled = <T,>(result: PromiseSettledResult<T>) => result.status === "fulfilled" ? result.value : null;
async function loadGraph(machines: readonly GraphMachine[]): Promise<Loaded> {
  const data = await Promise.all(machines.map(async machine => {
    const teamRequest = machine.walker ? loadWalkerObservationTeam() : loadTeam(machine.id).then(team => team.members);
    const studiesRequest = machine.walker
      ? loadWalkerExperiments().then(studies => studies.filter(study => !study.status || study.status === "active")
        .map(study => ({ id: study.id, key: study.id, name: study.name, count: study.sensor_ids.length })))
      : loadPortalExperimentCatalog(machine.id).then(studies => studies.filter(study => study.status !== "archived" && !experimentIsCompleted(study, Date.now()))
        .map(study => ({ id: study.id, key: study.databaseId ?? "", name: study.name, count: study.pairingNames.length })));
    const ownersRequest = machine.walker ? loadWalkerStudyOwners() : loadStudyOwners(machine.id);
    const [team, studies, owners] = await Promise.allSettled([teamRequest, studiesRequest, ownersRequest]);
    return { id: machine.id, name: machine.name, team: settled(team), studies: settled(studies), owners: settled(owners) };
  }));
  const whole = buildAccessGraph(data);
  const count = (kind: GraphNode["kind"]) => whole.nodes.filter(node => node.kind === kind).length;
  // Each system is drawn on its own; the counts are of the whole installation, each person once.
  return { ...splitBySystem(whole), rows: accessTable(data), gaps: whole.gaps, ownerGaps: whole.ownerGaps, counts: { person: count("person"), machine: count("machine"), experiment: count("experiment") } };
}

/** Administrator's map of the installation, one system at a time: who can open it and what is running on it. */
export function AccessGraph({ machines }: { machines: readonly GraphMachine[] }) {
  const [graph, setGraph] = useState<Loaded | null>(null);
  // Nothing is drawn until the canvas has been measured, so the picture never appears at one size and jumps to another.
  const [measured, setMeasured] = useState<number | null>(null);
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
      if (width >= 240) setMeasured(width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  // Side by side on a wide page; on a narrow one the systems fold into rows.
  const systems = graph?.counts.machine ?? 0, columns = (measured ?? 960) >= 900 ? Math.min(4, systems) : Math.ceil(Math.sqrt(systems));
  const layout = useMemo(() => graph ? layoutAccessGraph(graph.nodes, graph.edges, columns) : { places: new Map<string, Point>(), origins: new Map<string, Point>(), width: 400, height: 300 }, [graph, columns]);
  // The canvas takes the picture's own shape, within limits, so a narrow page does not shrink it to fit a wide box.
  const frameSize = useMemo(() => {
    const width = measured ?? 960, shape = graph ? (layout.height + 52) / layout.width : 0.6;
    return { width, height: Math.max(460, Math.min(780, Math.round(width * shape))) };
  }, [measured, graph, layout.width, layout.height]);
  // A dragged circle is remembered by how far it sits from its own system's corner.
  const origin = useCallback((id: string): Point => layout.origins.get(id) ?? { x: 0, y: 0 }, [layout]);
  const at = useCallback((id: string): Point => {
    const place = moved[id], corner = origin(id);
    return place ? { x: corner.x + place.x, y: corner.y + place.y } : layout.places.get(id) ?? { x: 0, y: 0 };
  }, [moved, layout, origin]);
  // The whole picture, centred, as large as fits without going past full size.
  const fitted = useMemo<View>(() => {
    // The key sits along the bottom edge, so the picture is fitted above it.
    const room = frameSize.height - 36;
    const k = Math.min(1, (frameSize.width - 24) / layout.width, (room - 16) / layout.height);
    return { k, x: (frameSize.width - layout.width * k) / 2, y: Math.max(8, (room - layout.height * k) / 2) };
  }, [frameSize.width, frameSize.height, layout.width, layout.height]);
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
    // The same person beside another system stays lit, so it is plain where else they are.
    const person = graph.nodes.find(node => node.id === picked && node.kind === "person");
    if (person) for (const node of graph.nodes) if (node.kind === "person" && node.label === person.label) ids.add(node.id);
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
    const corner = origin(current.id);
    if (current.travelled) setMoved({ ...movedNow.current, [current.id]: { x: next.x - corner.x, y: next.y - corner.y } });
  }
  function end() {
    const current = drag.current;
    drag.current = null;
    if (!current) return;
    if (!current.travelled) { setPicked(current.id && picked !== current.id ? current.id : null); return; }
    if (current.id) save(movedNow.current);
  }
  function nudge(id: string, dx: number, dy: number) {
    const point = at(id), corner = origin(id), next = { ...movedNow.current, [id]: { x: point.x + dx - corner.x, y: point.y + dy - corner.y } };
    setMoved(next); save(next);
  }
  const chosen = graph?.nodes.find(node => node.id === picked);
  const links = !chosen || !graph ? [] : graph.edges.filter(edge => edge.from === chosen.id || edge.to === chosen.id).map(edge => {
    const other = graph.nodes.find(node => node.id === (edge.from === chosen.id ? edge.to : edge.from));
    const relation = edge.kind === "runs" ? (chosen.kind === "machine" ? "Running" : "Running on") : edge.kind === "owner" ? (chosen.kind === "person" ? "Owns" : "Owner") : roleName(edge.label);
    return { id: other?.id ?? edge.to, relation, name: other?.label ?? "" };
  }).sort((a, b) => a.relation.localeCompare(b.relation) || a.name.localeCompare(b.name));
  const count = (kind: GraphNode["kind"]) => graph?.counts[kind] ?? 0;
  const centre = { x: frameSize.width / 2, y: frameSize.height / 2 };

  return <section className="ag" aria-label="Systems, people and experiments">
    <div className="ag-head">
      <p role="status">{!graph ? "Loading…" : `${countText(count("person"), "person", "people")} · ${countText(count("machine"), "system")} · ${countText(count("experiment"), "experiment")}`}
        {graph?.gaps.length ? <span className="ag-gap"> · Not loaded: {graph.gaps.join(", ")}</span> : null}
        {graph?.ownerGaps.length ? <span className="ag-gap"> · Owners not loaded: {graph.ownerGaps.join(", ")}</span> : null}</p>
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
      <div className="ag-world" style={{ width: layout.width, height: layout.height, transform: `translate(${shown.x}px, ${shown.y}px) scale(${shown.k})` }}>
        <svg className="ag-links" width={layout.width} height={layout.height} aria-hidden="true">
          {measured && graph?.edges.map(edge => {
            const a = at(edge.from), b = at(edge.to);
            const lit = picked != null && (edge.from === picked || edge.to === picked);
            return <path key={`${edge.from}>${edge.to}`} className={`ag-link is-${edge.kind} ${edge.label === "admin" ? "is-admin" : ""} ${lit ? "is-lit" : ""} ${picked && !lit ? "is-dim" : ""}`}
              d={`M ${a.x} ${a.y} L ${b.x} ${b.y}`} />;
          })}
        </svg>
        {measured && graph?.nodes.map(node => {
          const point = at(node.id), radius = nodeRadius[node.kind];
          return <button key={node.id} type="button" className={`ag-node is-${node.kind} ${picked === node.id ? "is-picked" : ""} ${linked && !linked.has(node.id) ? "is-dim" : ""}`}
            style={{ left: point.x, top: point.y - radius }}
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
            <span className="ag-dot" style={{ width: radius * 2, height: radius * 2 }} aria-hidden="true">{node.kind === "machine" ? <Cpu size={22} /> : node.kind === "experiment" ? <FlaskConical size={15} />
              : node.label.slice(0, 1).toUpperCase()}</span>
            <span className="ag-name">{node.kind === "person" ? node.label.split("@")[0] : node.label}</span>
          </button>;
        })}
      </div>
      <ul className="ag-key" aria-label="Key"><li><i />Researcher</li><li><i className="is-runs" />Running on</li><li><i className="is-owner" />Owner</li></ul>
    </div>
    {chosen ? <aside className="ag-file" aria-label={`${kindName[chosen.kind]} ${chosen.label}`}>
        <span className="ag-file-kind"><i className={`is-${chosen.kind}`} aria-hidden="true" />{kindName[chosen.kind]}</span>
        <strong>{chosen.label}</strong>
        {chosen.detail ? <p>{chosen.detail}</p> : null}
        {links.length ? <ul>{links.map(link => <li key={link.id + link.relation}>
          <span>{link.relation}</span><button type="button" onClick={() => setPicked(link.id)}>{link.name}</button>
        </li>)}</ul> : <p>No links</p>}
    </aside> : null}
    </div>
    {graph ? <div className="px-table-wrap px-quiet-table"><table className="px-table">
      <thead><tr><th>Machine</th><th>Experiments</th><th>People</th></tr></thead>
      <tbody>{graph.rows.map(row => <tr key={row.id}>
        <td>{row.name}</td>
        <td>{!row.experiments ? "Not loaded" : row.experiments.length ? row.experiments.map((study, index) => <div key={index}>{study.name} <small>{countText(study.pots, "pot")}</small></div>) : "None"}</td>
        <td>{!row.people ? "Not loaded" : row.people.length ? row.people.map(email => <div key={email}>{email}</div>) : "None"}</td>
      </tr>)}</tbody>
    </table></div> : null}
  </section>;
}
