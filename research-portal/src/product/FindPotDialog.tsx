import { countText } from "../countText";
import { vwcText } from "../readingQuality";
import { HoldWaterControl } from '../HoldWaterControl';
import { ManualWaterClient, potDestination, routeLabel, type PotRoute, type RouteBook } from '../manualWaterApi';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from "react";
import type { PortalExperiment } from "../experimentRegistry";
import { navigatePortal, portalRouteHref, type PortalRoute } from "../portalRoute";
import { experimentsForPot, searchPots } from "../potIdentity";
import type { PairingRow, SensorReading, ValveEvent } from "../types";
import { colorForPotNumber } from "../potColors";
import { machineColors, potGroups, type PotMachine } from "./findPotMachines";

/** The one controller whose valves this dialog may operate. `blocked` is the short reason it may not operate them now. */
type ManualControl = { projectId: string; deviceId: string; controllerName: string; blocked?: string | null };

/** The short label shown where a valve control would be. */
export function WateringBlocked({ reason }: { reason: string }) {
  return <p className="px-water-blocked" role="status"><span className="px-route-badge" data-status="unmapped">{reason}</span></p>;
}
/** A search result. With manual control, `pot` is the physical pot its valve waters. */
type Result = { key: string; machine: PotMachine; pot: number | null; pairing: PairingRow | null; experiment: PortalExperiment | null; route: PotRoute | null };
const statusText = { ready: "Watering ready", needs_confirmation: "Needs check", no_water_line: "No water line", unmapped: "No route", conflict: "Conflict" } as const;

/** What the pot panel says while it has no valve route: still loading, refused, or not on this controller. */
export function missingRouteText(book: RouteBook | null, bookError: string) {
  if (bookError) return `Watering is unavailable: ${bookError}`;
  return book ? "This pot has no valve route on this controller." : "Loading valve routes…";
}

export function routeSourceText(route: PotRoute) {
  if (!route.source) return "—";
  if (route.source === "admin") {
    const date = route.updatedAt ? new Date(route.updatedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
    return `Confirmed by an admin${date ? ` · ${date}` : ""}`;
  }
  const match = /^field_(record|test)_(\d{4}-\d{2}-\d{2})$/.exec(route.source);
  if (!match) return route.source;
  const date = new Date(`${match[2]}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return `${match[1] === "test" ? "Field test" : "Field record"} · ${date}`;
}

/** Physical pots by number; pairings and experiments by name, shown at the pot their valve waters. */
function searchMachine(query: string, machine: PotMachine, book: RouteBook | null): Array<{ result: Result; score: number }> {
  const q = query.trim();
  const { pairings, experiments } = machine;
  const named = searchPots(query, pairings, experiments, Date.now(), Infinity);
  if (!book) {
    return named.map((match) => ({ score: match.score, result: { key: `${machine.id}:${match.pairing.name}`, machine, pot: match.pairing.pot_number, pairing: match.pairing, experiment: match.experiment, route: null } }));
  }
  const scored: Array<{ result: Result; score: number }> = [];
  const seen = new Set<number>();
  if (/^\d{1,3}$/.test(q)) {
    for (const route of book.pots) {
      const text = String(route.pot);
      const score = text === String(Number(q)) ? 100 : text.startsWith(q) ? 50 - text.length : 0;
      if (!score) continue;
      const pairing = route.pairing ? pairings.find((item) => item.name === route.pairing?.name) ?? null : null;
      seen.add(route.pot);
      scored.push({ score, result: { key: `${machine.id}:pot-${route.pot}`, machine, pot: route.pot, pairing, route,
        experiment: pairing ? experimentsForPot(pairing.name, experiments)[0] ?? null : null } });
    }
  }
  for (const match of named) {
    const route = book.pots.find((entry) => entry.pairing?.name === match.pairing.name) ?? null;
    if (route && seen.has(route.pot)) continue;
    if (route) seen.add(route.pot);
    scored.push({ score: Math.min(match.score, 49), result: { key: `${machine.id}:pairing-${match.pairing.name}`, machine, pot: route?.pot ?? null, pairing: match.pairing, experiment: match.experiment, route } });
  }
  return scored;
}

/** Best match first, and the system on screen before the others where they match equally well. */
function searchAllPots(query: string, machines: readonly PotMachine[], book: RouteBook | null): Result[] {
  return machines.flatMap((machine, order) => searchMachine(query, machine, order === 0 ? book : null).map((entry) => ({ ...entry, order: machines.indexOf(machine) })))
    .sort((a, b) => b.score - a.score || a.order - b.order || (a.result.pot ?? 999) - (b.result.pot ?? 999)).map((item) => item.result);
}

const noOthers: readonly PotMachine[] = [];
const most = 60;
const paint = (machine: string | undefined, pot?: string) => ({ "--machine-color": machine, ...(pot ? { "--pot-color": pot } : {}) }) as CSSProperties;

/**
 * Global pot lookup: number, pairing name or experiment name; Enter opens the first match. Before anything is typed
 * every pot is laid out by its system and experiment, in their colours. With `others` it covers those systems too, each
 * with a tab that narrows it to that one. Only a pot of the system on screen is ever offered a valve control here.
 */
export function FindPotDialog({
  open,
  onClose,
  pairings,
  experiments,
  routeFor,
  manualControl,
  machineName,
  machineId = "here",
  machineColor = null,
  others = noOthers,
  inspectHere = false,
  wateringBlocked = null,
  sensorLabels,
  readings = [],
  valveEvents = [],
}: {
  /** The system on screen. Its valves are the only ones this dialog may operate. */
  machineName?: string;
  machineId?: string;
  /** The colour chosen for it on Home. */
  machineColor?: string | null;
  /** The other systems this account can open. */
  others?: readonly PotMachine[];
  /** A machine without pot pages: a found pot opens here, with its own sensor record. */
  inspectHere?: boolean;
  /** Why this machine offers no valve control, when it has no `manualControl`. */
  wateringBlocked?: string | null;
  /** The sensor label a machine shows for each pairing ("96-d"). */
  sensorLabels?: ReadonlyMap<string, string>;
  /** Recent valve events, for when the chosen pot was last watered. */
  valveEvents?: readonly ValveEvent[];
  /** Recent readings, for the trace of the chosen pot. */
  readings?: readonly SensorReading[];
  manualControl?: ManualControl;
  open: boolean;
  onClose: () => void;
  pairings: readonly PairingRow[];
  experiments: readonly PortalExperiment[];
  routeFor: (pairingName: string) => PortalRoute;
}) {
  const [selected, setSelected] = useState<number | null>(null);
  const [inspected, setInspected] = useState<{ machine: string; name: string } | null>(null);
  const [only, setOnly] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [book, setBook] = useState<RouteBook | null>(null);
  const [bookError, setBookError] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const listId = useId();
  const client = useMemo(() => manualControl ? new ManualWaterClient(manualControl.projectId, manualControl.deviceId) : null,
    [manualControl?.projectId, manualControl?.deviceId]); // eslint-disable-line react-hooks/exhaustive-deps
  const machines = useMemo<PotMachine[]>(() => [
    { id: machineId, name: machineName ?? "This system", color: machineColor, pairings, experiments, labels: sensorLabels, readings, inspect: inspectHere }, ...others,
  ], [experiments, inspectHere, machineColor, machineId, machineName, others, pairings, readings, sensorLabels]);
  const several = machines.length > 1;
  const colors = useMemo(() => machineColors(machines), [machines]);
  const shown = useMemo(() => only ? machines.filter((machine) => machine.id === only) : machines, [machines, only]);
  const groups = useMemo(() => new Map(open ? machines.map((machine) => [machine.id, potGroups(machine, colors.get(machine.id)!)]) : []), [colors, machines, open]);
  const found = useMemo(() => searchAllPots(query, machines, book).filter((result) => !only || result.machine.id === only), [book, machines, only, query]);
  const results = found.slice(0, most);
  /** The colour of the experiment using the pot now. */
  const potColor = (result: Result) => groups.get(result.machine.id)?.find((group) => group.pairings.some((pairing) => pairing.name === result.pairing?.name))?.color ?? "#a1a1a6";
  // The newest moisture reading of each pairing, for the result rows.
  const latest = useMemo(() => {
    const byPot = new Map<string, { at: number; value: number }>();
    for (const machine of machines) for (const reading of machine.readings ?? []) {
      const at = Date.parse(reading.device_recorded_at), key = `${machine.id}:${reading.pairing_name}`;
      if (!Number.isFinite(at) || !Number.isFinite(reading.calibrated_value)) continue;
      if (at > (byPot.get(key)?.at ?? 0)) byPot.set(key, { at, value: reading.calibrated_value });
    }
    return byPot;
  }, [machines]);

  useEffect(() => {
    if (!open) return undefined;
    setSelected(null);
    setInspected(null);
    setQuery("");
    setOnly(null);
    setActive(0);
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0);
    const previous = document.activeElement as HTMLElement | null;
    return () => {
      window.clearTimeout(timer);
      previous?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open || !client) return undefined;
    let current = true;
    setBookError("");
    void client.inventory().then((result) => {
      if (!current || !result) return;
      if (result.ok) setBook(result.data); else setBookError(result.error);
    });
    return () => { current = false; };
  }, [client, open]);

  if (!open) return null;

  const here = machines[0];
  /** A pot's own page, on its own system. */
  const hrefOf = ({ machine, pairing }: Result) => !pairing || machine.inspect ? null
    : machine.project ? portalRouteHref({ view: "pot", pot: pairing.name }, { project: machine.project }) : portalRouteHref(routeFor(pairing.name));
  const choose = (result: Result) => {
    const { machine, pairing } = result;
    if (machine === here && client && result.pot != null) { setSelected(result.pot); return; }
    if (!pairing) return;
    if (machine.inspect) { setInspected({ machine: machine.id, name: pairing.name }); return; }
    if (machine.project) { window.location.assign(hrefOf(result)!); return; }
    onClose();
    navigatePortal(routeFor(pairing.name));
  };
  const follow = (event: MouseEvent, result: Result) => {
    if (hrefOf(result) && (event.metaKey || event.ctrlKey || event.shiftKey)) return;
    event.preventDefault();
    choose(result);
  };
  const route = selected == null ? null : book?.pots.find((entry) => entry.pot === selected) ?? null;
  const valvePairing = route?.pairing ? pairings.find((pairing) => pairing.name === route.pairing?.name) ?? null : null;
  const inspectedMachine = inspected ? machines.find((machine) => machine.id === inspected.machine) ?? null : null;
  const sensorPairing = inspectedMachine?.pairings.find((pairing) => pairing.name === inspected?.name) ?? null;
  const panelOpen = (selected != null && client) || sensorPairing;
  // The pot numbers this machine's controller answers for, not a fixed bench size.
  const highestPot = book?.pots.length ? Math.max(...book.pots.map((entry) => entry.pot)) : null;

  return (
    <div className="px-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`px-dialog ${panelOpen ? "is-pot" : "px-find"}`} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={(event) => {
        if (event.key === "Tab") {
          const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href]'));
          const first = nodes[0], last = nodes[nodes.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
        if (event.key === "Escape" && !(event.target instanceof HTMLElement && event.target.classList.contains("px-hold"))) {
          event.preventDefault();
          onClose();
        }
      }}>
        <div className="px-dialog-heading">
          {panelOpen ? <button type="button" className="px-button is-small is-quiet" onClick={() => { setSelected(null); setInspected(null); }}>← All pots</button> : <h2 id={titleId}>Find a pot</h2>}
          <button type="button" className="px-button is-small" onClick={onClose}>Close</button>
        </div>
        {selected != null && client && manualControl ? (
          <PotPanel
            titleId={titleId}
            pot={selected}
            route={route}
            experiment={valvePairing ? experimentsForPot(valvePairing.name, experiments)[0] ?? null : null}
            controllerName={machineName ?? manualControl.controllerName}
            blocked={manualControl.blocked ?? null}
            client={client}
            book={book}
            bookError={bookError}
            onBook={setBook}
            colorPot={valvePairing?.pot_number ?? selected}
            lastWateredAt={valvePairing ? valveEvents.reduce((newest, event) => event.pairing_name === valvePairing.name && event.action === "open"
              ? Math.max(newest, Date.parse(event.device_recorded_at) || 0) : newest, 0) || null : null}
            readings={valvePairing ? readings.filter((reading) => reading.pairing_name === valvePairing.name) : null}
            recordHref={valvePairing ? portalRouteHref(routeFor(valvePairing.name)) : null}
            onClose={onClose}
          />
        ) : sensorPairing && inspectedMachine ? (
          <SensorPanel
            titleId={titleId}
            pairing={sensorPairing}
            sensorLabel={inspectedMachine.labels?.get(sensorPairing.name) ?? sensorPairing.name}
            heading={experimentsForPot(sensorPairing.name, inspectedMachine.experiments)[0]?.name ?? inspectedMachine.name}
            readings={(inspectedMachine.readings ?? []).filter((reading) => reading.pairing_name === sensorPairing.name)}
            watering={(inspectedMachine === here ? wateringBlocked : null) ?? "No valves on this machine"}
          />
        ) : <>
        <input
          ref={inputRef}
          value={query}
          inputMode="search"
          role="combobox"
          aria-label="Pot number or experiment"
          aria-expanded={Boolean(query.trim() && results.length)}
          aria-autocomplete="list"
          placeholder={client && highestPot ? `Pot number 1–${highestPot} or experiment` : "Pot number or experiment"}
          aria-controls={listId}
          aria-activedescendant={results[active] ? `${listId}-${active}` : undefined}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setActive((value) => Math.min(results.length - 1, value + 1));
            } else if (event.key === "ArrowUp") {
              event.preventDefault();
              setActive((value) => Math.max(0, value - 1));
            } else if (event.key === "Enter" && results[active]) {
              event.preventDefault();
              choose(results[active]);
            }
          }}
        />
        {several ? <div className="px-find-systems" role="group" aria-label="Systems">
          <button type="button" className="px-find-system is-all" aria-pressed={!only} onClick={() => { setOnly(null); setActive(0); }}>All systems</button>
          {machines.map((machine) => (
            <button key={machine.id} type="button" className="px-find-system" aria-pressed={only === machine.id} style={paint(colors.get(machine.id))}
              onClick={() => { setOnly(only === machine.id ? null : machine.id); setActive(0); }}>
              {machine.name}{machine.state === "loading" ? <small>Loading…</small> : machine.state === "failed" ? <small>Unavailable</small>
                : <small aria-label={`${machine.pairings.length} pots`}>{machine.pairings.length}</small>}
            </button>
          ))}
        </div> : null}
        {query.trim() ? (
          results.length ? <>
            <ul className="px-results" id={listId} role="listbox" aria-label="Matching pots">
              {results.map((result, index) => {
                const { machine, pairing } = result;
                const reading = pairing ? latest.get(`${machine.id}:${pairing.name}`) : undefined;
                const mixed = several && !only;
                const label = pairing ? machine.labels?.get(pairing.name) ?? pairing.name : "";
                const status = machine !== here || !client ? null
                  : result.route ? result.route.status === "ready" && manualControl?.blocked ? { tone: "unmapped", text: manualControl.blocked }
                    : { tone: result.route.status, text: statusText[result.route.status] }
                  : { tone: "unmapped", text: "Valve not confirmed" };
                return (
                  <li key={result.key} role="presentation">
                    <a id={`${listId}-${index}`} role="option" aria-selected={index === active} href={hrefOf(result) ?? "#"}
                      style={paint(colors.get(machine.id), potColor(result))} onClick={(event) => follow(event, result)}>
                      <b>{result.pot != null ? `Pot ${result.pot}` : pairing?.name}</b>
                      <span className="px-result-where">{result.experiment?.name ?? (result.route ? (result.route.pairing?.sensorKey ? "Sensor linked" : "No sensor linked") : "Not in a current experiment")}</span>
                      {reading ? <span className="px-result-vwc">{vwcText(reading.value)}%</span> : null}
                      {/* Among several systems a row says whose pot it is, and its watering only when something is wrong with it. */}
                      {status && !(mixed && (status.tone === "ready" || !book)) ? <span className="px-route-badge" data-status={status.tone}>{status.text}</span> : null}
                      {mixed ? <span className="px-result-system">{machine.name}</span>
                        : status || label === `Pot ${result.pot}` ? null : <span className="px-mono">{label}</span>}
                    </a>
                  </li>
                );
              })}
            </ul>
            {found.length > most ? <p className="px-muted px-small">{found.length - most} more. Type more to narrow the list.</p> : null}
          </> : shown.some((machine) => machine.state === "loading") ? <p className="px-muted" role="status">Searching…</p> : (
            <p className="px-muted" role="status">No pot on {only || !several ? shown[0].name === "This system" ? "this controller" : shown[0].name : "any system"} matches “{query.trim()}”.</p>
          )
        ) : <>
          <div className="px-find-browse">
            {shown.map((machine) => (
              <section key={machine.id} className="px-find-machine" aria-label={machine.name} style={paint(colors.get(machine.id))}>
                {several && !only ? <h3>{machine.name}</h3> : null}
                {machine.state === "loading" ? <p className="px-muted px-small" role="status">Loading pots…</p>
                  : machine.state === "failed" ? null
                  : machine.pairings.length ? groups.get(machine.id)!.map((group) => (
                    <div key={group.key} className="px-find-group" style={paint(undefined, group.color)}>
                      <h4>{group.name}<small>{countText(group.pairings.length, "pot")}</small></h4>
                      <ul>
                        {group.pairings.map((pairing) => {
                          // On the system on screen a pot is its valve's pot number, once the valve map has been read.
                          const potRoute = machine === here ? book?.pots.find((entry) => entry.pairing?.name === pairing.name) ?? null : null;
                          const pot = potRoute?.pot ?? pairing.pot_number;
                          const result: Result = { key: pairing.name, machine, pot: machine === here && client && !potRoute ? null : pot, pairing, experiment: null, route: potRoute };
                          return <li key={pairing.name}><a href={hrefOf(result) ?? "#"} aria-label={`Pot ${pot}, ${group.name}, ${machine.name}`} onClick={(event) => follow(event, result)}>{pot}</a></li>;
                        })}
                      </ul>
                    </div>
                  )) : <p className="px-muted px-small">No pots set up.</p>}
              </section>
            ))}
          </div>
          {shown.some((machine) => machine.state === "failed") ? <p className="px-muted px-small" role="status">{shown.filter((machine) => machine.state === "failed").map((machine) => machine.name).join(", ")} could not be read. Close and reopen to try again.</p> : null}
          {bookError && shown.includes(here) ? <p className="px-muted px-small">Valve routes unavailable: {bookError}</p> : null}
        </>}
        </>}
      </div>
    </div>
  );
}

function PotPanel({ titleId, pot, colorPot, lastWateredAt, route, experiment, controllerName, blocked, client, book, bookError, onBook, readings, recordHref, onClose }: {
  titleId: string; pot: number; colorPot: number; lastWateredAt: number | null; route: PotRoute | null; experiment: PortalExperiment | null; controllerName: string; blocked: string | null;
  client: ManualWaterClient; book: RouteBook | null; bookError: string; onBook: (book: RouteBook) => void; readings: readonly SensorReading[] | null; recordHref: string | null; onClose: () => void;
}) {
  const trace = useMemo(() => potTrace(readings ?? []), [readings]);
  const last = trace[trace.length - 1];
  return (
    <div className="px-pot-panel">
      <header>
        <div>
          <h2 id={titleId}>Pot {pot}</h2>
          <p>{experiment?.name ?? controllerName}</p>
        </div>
        {last ? <p className="px-pot-now"><b>{vwcText(last.value)}%</b><span>VWC · {new Date(last.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span></p> : null}
      </header>
      {trace.length > 1 ? <PotTraceGraph pot={pot} colorPot={colorPot} trace={trace} />
        : route ? <p className="px-muted px-small">{route.pairing?.sensorKey ? "No recent readings." : "No sensor linked."}</p> : null}
      {lastWateredAt ? <p className="px-pot-watered">Last watered {whenText(lastWateredAt)}</p> : null}
      {!route ? <p className="px-muted px-small" role={bookError ? "alert" : undefined}>{missingRouteText(book, bookError)}</p>
        : route.status === "ready" ? blocked ? <WateringBlocked reason={blocked} />
          : <HoldWaterControl key={`${pot}:${route.relayAddress}:${route.channel}`} client={client} destination={potDestination(pot, route)} label={`Pot ${pot}`}
            renewMs={book?.renewMs} leaseMs={book?.leaseMs} canTakeover={book?.canTakeover} compact />
        : <RouteNeeded route={route} canConfirm={Boolean(book?.canConfirm)} book={book} client={client} onBook={onBook} blocked={blocked} />}
      <PotRouteFacts route={route} admin={Boolean(book?.canConfirm)} detailsOnly />
      {recordHref ? <a className="px-pot-record" href={recordHref} onClick={onClose}>Open sensor record <span aria-hidden="true">→</span></a> : null}
    </div>
  );
}

/** A pot on a machine that only records: its own sensor and readings, and why there is no valve control. */
function SensorPanel({ titleId, pairing, sensorLabel, heading, readings, watering }: {
  titleId: string; pairing: PairingRow; sensorLabel: string; heading: string; readings: readonly SensorReading[]; watering: string;
}) {
  const trace = useMemo(() => potTrace(readings), [readings]);
  const last = trace[trace.length - 1];
  return (
    <div className="px-pot-panel">
      <header>
        <div>
          <h2 id={titleId}>Pot {pairing.pot_number}</h2>
          <p>{heading}</p>
        </div>
        {last ? <p className="px-pot-now"><b>{last.value.toFixed(1)}%</b><span>VWC · {new Date(last.at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span></p> : null}
      </header>
      {trace.length > 1 ? <PotTraceGraph pot={pairing.pot_number} colorPot={pairing.pot_number} trace={trace} />
        : last ? null : <p className="px-muted px-small">No recent readings.</p>}
      <dl className="px-pot-facts">
        <div><dt>Sensor</dt><dd>{sensorLabel}</dd></div>
        <div><dt>Watering</dt><dd>{watering}</dd></div>
      </dl>
    </div>
  );
}

/** Today shows the time; any other day shows the date as well. */
function whenText(at: number) {
  const date = new Date(at);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString([], today ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

type TracePoint = { at: number; value: number };
const TRACE_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The pot's moisture over the last day of what is loaded, oldest first. */
function potTrace(readings: readonly SensorReading[]): TracePoint[] {
  const points = readings
    .map((reading) => ({ at: Date.parse(reading.device_recorded_at), value: reading.calibrated_value }))
    .filter((point) => Number.isFinite(point.at) && Number.isFinite(point.value))
    .sort((a, b) => a.at - b.at);
  if (!points.length) return points;
  const from = points[points.length - 1].at - TRACE_WINDOW_MS;
  const recent = points.filter((point) => point.at >= from);
  const step = Math.ceil(recent.length / 400);
  return step > 1 ? recent.filter((_, index) => index % step === 0 || index === recent.length - 1) : recent;
}

/** The pot's trace in the colour it has on every other graph. */
function PotTraceGraph({ pot, colorPot, trace }: { pot: number; colorPot: number; trace: TracePoint[] }) {
  const W = 520, H = 132, LEFT = 30, TOP = 8, BOTTOM = 112;
  // The sensor's pairing decides the colour, as on the experiment graphs.
  const color = colorForPotNumber(colorPot);
  const first = trace[0].at, last = trace[trace.length - 1].at;
  const values = trace.map((point) => point.value);
  const low = Math.floor(Math.min(...values) - 1), high = Math.ceil(Math.max(...values) + 1);
  const x = (at: number) => LEFT + ((W - LEFT - 6) * (at - first)) / Math.max(1, last - first);
  const y = (value: number) => BOTTOM - ((BOTTOM - TOP) * (value - low)) / (high - low);
  // A long silence breaks the line instead of drawing across it.
  const steps = trace.slice(1).map((point, index) => point.at - trace[index].at).sort((a, b) => a - b);
  const gap = Math.max(steps[Math.floor(steps.length / 2)] * 6, 20 * 60 * 1000);
  const line = trace.map((point, index) => `${index && point.at - trace[index - 1].at <= gap ? "L" : "M"}${x(point.at).toFixed(1)} ${y(point.value).toFixed(1)}`).join(" ");
  const hours = Math.round((last - first) / 3600000);
  const end = trace[trace.length - 1];
  return (
    <svg className="px-pot-trace" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Pot ${pot} moisture, last ${hours || 1} hours`} style={{ color }}>
      {[low, high].map((value) => (
        <g key={value}>
          <line x1={LEFT} x2={W} y1={y(value)} y2={y(value)} />
          <text x={LEFT - 7} y={y(value) + 3.5} textAnchor="end">{value}</text>
        </g>
      ))}
      <text x={LEFT} y={H - 4}>{hours >= 1 ? `${hours} h ago` : "Earlier"}</text>
      <text x={W} y={H - 4} textAnchor="end">Now</text>
      <path d={line} />
      <circle cx={x(end.at)} cy={y(end.value)} r="3.5" />
    </svg>
  );
}

/** Watering confirmation and sensor configuration are separate facts. */
export function PotRouteFacts({ route, admin, detailsOnly = false }: { route: PotRoute | null; admin: boolean; detailsOnly?: boolean }) {
  return <>
    {detailsOnly ? null : <dl className="px-pot-facts">
      <div><dt>Watering</dt><dd>{route ? (route.status === "ready" ? "Ready" : "Needs setup") : "Loading…"}</dd></div>
      <div><dt>Sensor</dt><dd>{route ? (route.pairing?.sensorKey ? "Linked" : "No sensor linked") : "Loading…"}</dd></div>
    </dl>}
    {admin && route ? <details className="px-details">
      <summary>Hardware details</summary>
      <dl className="px-pot-facts">
        <div><dt>Valve</dt><dd>{route.relayAddress != null && route.channel != null ? routeLabel(route.relayAddress, route.channel) : "Not confirmed"}</dd></div>
        <div><dt>Sensor</dt><dd>{route.pairing?.sensorKey ?? "Not linked"}</dd></div>
        <div><dt>Pairing</dt><dd>{route.pairing?.name ?? "None"}</dd></div>
        <div><dt>Verified</dt><dd>{routeSourceText(route)}</dd></div>
      </dl>
    </details> : null}
  </>;
}

const neededCopy = {
  needs_confirmation: ["Needs a physical check", "The recorded route for this pot has not been confirmed since the bench changed. Watch the valve water this pot, then confirm it."],
  no_water_line: ["No water line", "Field records show no water line to this pot."],
  unmapped: ["No recorded valve route", "No field record shows which valve waters this pot. Routes are never guessed from pot or channel numbers."],
  conflict: ["Route conflict", ""],
  ready: ["", ""],
} as const;

export function RouteNeeded({ route, canConfirm, book, client, onBook, blocked = null }: { route: PotRoute; canConfirm: boolean; book: RouteBook | null; client: ManualWaterClient; onBook: (book: RouteBook) => void; blocked?: string | null }) {
  const testClient = useMemo(() => client.candidateTestClient(), [client]);
  const start = route.candidate ?? (route.relayAddress != null && route.channel != null ? { relayAddress: route.relayAddress, channel: route.channel } : null);
  const [board, setBoard] = useState(start?.relayAddress ?? book?.boards[0] ?? 0);
  const [channel, setChannel] = useState(start?.channel ?? 0);
  const [note, setNote] = useState("");
  const [watched, setWatched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const used = useMemo(() => new Map((book?.pots ?? []).filter((entry) => entry.status === "ready" && entry.pot !== route.pot)
    .map((entry) => [`${entry.relayAddress}:${entry.channel}`, entry.pot])), [book, route.pot]);
  const submit = async (action: "confirm" | "remove") => {
    setBusy(true); setError("");
    const result = action === "confirm" ? await client.confirmRoute(route.pot, board, channel, note) : await client.removeRoute(route.pot);
    setBusy(false);
    if (!result) return;
    if (result.ok) onBook(result.data); else setError(result.error);
  };
  const [title, body] = neededCopy[route.status];
  if (!canConfirm) return <p className="px-muted">Watering needs setup. Contact your administrator.</p>;
  return (
    <details className="px-details" open><summary>Setup details</summary><section className="px-route-needed" data-status={route.status}>
      <h3>{title}</h3>
      <p>{route.status === "conflict" ? route.reason : body}</p>
      {route.evidence ? <p className="px-route-evidence">{route.evidence}</p> : null}
      {route.candidate ? <p className="px-route-evidence">Recorded route: <span className="px-mono">{routeLabel(route.candidate.relayAddress, route.candidate.channel)}</span></p> : null}
      {canConfirm && route.status === "needs_confirmation" && route.candidate ? <div>
        <p>Test the recorded valve while someone watches the pot. Testing does not confirm or change the mapping.</p>
        {blocked ? <WateringBlocked reason={blocked} />
          : <HoldWaterControl key={`test:${route.pot}:${route.candidate.relayAddress}:${route.candidate.channel}`} client={testClient} destination={potDestination(route.pot, route.candidate)}
          label={`Pot ${route.pot} (recorded route)`} renewMs={book?.renewMs} leaseMs={book?.leaseMs} canTakeover={book?.canTakeover} />}
      </div> : null}
      {canConfirm && route.status === "conflict" && route.source === "admin"
        ? <button type="button" className="px-button is-small" disabled={busy} onClick={() => void submit("remove")}>Remove confirmed route</button> : null}
      {canConfirm && route.status !== "conflict" ? (
        <form className="px-route-form" onSubmit={(event) => { event.preventDefault(); void submit("confirm"); }}>
          <label>Relay board
            <select value={board} onChange={(event) => { setBoard(Number(event.target.value)); setChannel(0); }}>
              {(book?.boards ?? []).map((address) => <option key={address} value={address}>0x{address.toString(16)}</option>)}
            </select>
          </label>
          <label>Channel
            <select value={channel} onChange={(event) => setChannel(Number(event.target.value))}>
              <option value={0} disabled>Select</option>
              {Array.from({ length: 48 }, (_, index) => index + 1).map((value) => {
                const owner = used.get(`${board}:${value}`);
                return <option key={value} value={value} disabled={owner != null}>{value}{owner != null ? ` · pot ${owner}` : ""}</option>;
              })}
            </select>
          </label>
          <label className="px-route-note"><span>Note <span className="px-muted">(optional)</span></span>
            <input value={note} maxLength={600} onChange={(event) => setNote(event.target.value)} placeholder="Who watched, and when" />
          </label>
          <label className="px-route-check"><input type="checkbox" checked={watched} onChange={(event) => setWatched(event.target.checked)} />
            I watched this valve water pot {route.pot}.</label>
          <button type="submit" className="px-button is-primary" disabled={busy || !watched || !channel}>Confirm route</button>
        </form>
      ) : route.status !== "conflict" ? <p className="px-muted px-small">A project admin confirms routes after watching the valve water the pot.</p> : null}
      {error ? <p className="px-route-error" role="alert">{error}</p> : null}
    </section></details>
  );
}
