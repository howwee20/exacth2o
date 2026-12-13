import { ArrowRight, ChevronDown, Pencil, Plus } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { PortalRoute } from "../portalRoute";
import { PortalLink } from "./PortalLink";
import "./product.css";

// The home screen's system card and the column the cards sit in. This file imports nothing from the backend, so the
// demo's first screen can show the same cards without loading any data code.
//
// One card is one machine. Its title opens the machine's health, never an experiment, and holds the key that starts
// a new experiment. Under it is one row for each experiment running on the machine.
export type MachineExperiment = {
  id: string;
  name: string;
  to?: PortalRoute;
  extra?: Record<string, string | null>;
  /** Shown beside the name, such as "12 pots". Worked out from pairingNames when left out. */
  meta?: string;
  pairingNames?: readonly string[];
};

/**
 * Home keeps every system's finished experiments in one Archive under the cards, so a card lists only what is running.
 * A card hands its archive to that place; the archive reports how many records it holds and reads them when opened.
 */
export const HomeArchiveContext = createContext<{ slot: HTMLElement | null; open: boolean; report: (system: string, count: number | null | undefined) => void } | null>(null);

/** Given to a card whose viewer may rename the machine and choose its colour. */
export type MachineIdentityEdit = { save: (patch: { name?: string; color?: string }) => Promise<void> };

const unsetColor = "#c7c7cc";

/** The part of the colour bar beside the name. It opens the browser's own colour picker, so any colour can be chosen. */
function MachineColor({ name, color, identity, onPreview, onFailed }: {
  name: string; color: string | null; identity: MachineIdentityEdit; onPreview: (color: string | null) => void; onFailed: (failed: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const input = ref.current;
    if (!input) return undefined;
    // The picker reports every colour passed over; only the one left when it closes is saved.
    const commit = () => {
      const chosen = input.value.toLowerCase();
      onFailed(false);
      identity.save({ color: chosen }).catch(() => onFailed(true)).finally(() => onPreview(null));
    };
    input.addEventListener("change", commit);
    return () => input.removeEventListener("change", commit);
  }, [identity, onFailed, onPreview]);
  return <input ref={ref} type="color" className="px-machine-color" aria-label={`${name} color`} title="Color"
    value={color ?? unsetColor} onChange={event => onPreview(event.currentTarget.value)} />;
}

function MachineRename({ name, identity, onDone, onFailed }: { name: string; identity: MachineIdentityEdit; onDone: () => void; onFailed: (failed: boolean) => void }) {
  const settled = useRef(false);
  const finish = (value: string | null) => {
    if (settled.current) return;
    settled.current = true;
    const next = value?.replace(/\s+/g, " ").trim();
    onDone();
    if (!next || next === name) return;
    onFailed(false);
    identity.save({ name: next }).catch(() => onFailed(true));
  };
  return <form className="px-system-tile px-machine-rename-form" onSubmit={event => { event.preventDefault(); finish(new FormData(event.currentTarget).get("name") as string); }}>
    <input className="px-machine-name-input" name="name" aria-label="Machine name" defaultValue={name} maxLength={60} autoFocus autoComplete="off"
      onFocus={event => event.currentTarget.select()}
      onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); finish(null); } }}
      onBlur={event => finish(event.currentTarget.value)} />
  </form>;
}

export function MachineTile({ name, color = null, identity, detail, status, statusTone = "unknown", to, extra, traceExtra, tracesTo, healthTo, creation, onPrepare, experiments, setup, archive }: {
  name: string;
  /** The machine's own colour, shown as a bar down the card's left edge. */
  color?: string | null;
  /** Present when the viewer may rename the machine and choose its colour. */
  identity?: MachineIdentityEdit;
  /** What the card says when nothing is running on the machine. */
  detail?: string;
  experiments?: readonly MachineExperiment[];
  /** A setup in progress on this machine. It takes a row of its own under the experiments. */
  setup?: ReactNode;
  /** This machine's completed and archived experiments, opened from the foot of the card. */
  archive?: ReactNode;
  status?: ReactNode;
  statusTone?: "online" | "warning" | "offline" | "unknown";
  to: PortalRoute;
  extra?: Record<string, string | null>;
  traceExtra?: Record<string, string | null>;
  /** Left out where there is no health screen to open, as in the demo. */
  healthTo?: PortalRoute;
  tracesTo?: PortalRoute;
  /** Left out where an experiment cannot be started from here. */
  creation?: { to: PortalRoute };
  onPrepare?: () => void;
}) {
  const reload = Boolean(extra?.project);
  const home = useContext(HomeArchiveContext);
  const [renaming, setRenaming] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = preview ?? color;
  const title = <>
    <span className="px-system-tile-name">{name}</span>
    {status ? <span className={`px-system-status is-${statusTone}`}><span className="px-system-status-dot" aria-hidden="true"/>{status}</span> : null}
  </>;
  return <div className="px-machine-tree" role="group" aria-label={name}>
    <div className={`px-system-card ${shown || identity ? "has-machine-bar" : ""}`} style={shown ? { "--machine-color": shown } as CSSProperties : undefined}>
      {shown || identity ? <span className="px-machine-bar" aria-hidden="true" /> : null}
      <div className={`px-system-cap ${identity ? "is-editable" : ""}`}>
        {identity ? <MachineColor name={name} color={shown} identity={identity} onPreview={setPreview} onFailed={setFailed} /> : null}
        {renaming && identity ? <MachineRename name={name} identity={identity} onDone={() => setRenaming(false)} onFailed={setFailed} />
          : healthTo ? <PortalLink className="px-system-tile px-system-health-link" to={healthTo} extra={extra} reloadDocument={reload}
          aria-label={typeof status === "string" ? `${name} system health, ${status}` : `${name} system health`} title="System health">{title}</PortalLink>
          : <div className="px-system-tile">{title}</div>}
        {identity && !renaming ? <button type="button" className="px-machine-rename" aria-label={`Rename ${name}`} title="Rename" onClick={() => setRenaming(true)}>
          <Pencil size={13} aria-hidden="true" />
        </button> : null}
        {failed ? <span className="px-machine-unsaved" role="alert">Not saved</span> : null}
        {tracesTo ? <PortalLink className="px-system-create px-system-sensors" to={tracesTo} extra={extra} reloadDocument={reload}
          aria-label={`All sensors on ${name}`}>All sensors</PortalLink> : null}
        {creation ? <PortalLink className="px-system-create" to={creation.to} extra={extra} reloadDocument={reload} aria-label={`New experiment on ${name}`}>
          <Plus size={14} aria-hidden="true" /> New experiment
        </PortalLink> : null}
      </div>
      <div className="px-study-list">
        {experiments?.map(study => {
          const meta = study.meta ?? (study.pairingNames?.length ? `${study.pairingNames.length} ${study.pairingNames.length === 1 ? "pot" : "pots"}` : null);
          return <PortalLink key={study.id} className="px-study-row"
            aria-label={study.name}
            to={study.to ?? {view:"experiment",experiment:study.id,tab:"pots",pot:null}}
            extra={{...extra,...study.extra}} reloadDocument={reload}
            onPointerEnter={onPrepare} onFocus={onPrepare}>
            <span className="px-study-text"><strong>{study.name}</strong></span>
            {meta ? <span className="px-study-meta">{meta}</span> : null}
            <ArrowRight size={15} aria-hidden="true"/>
          </PortalLink>;
        })}
        {setup}
        {/* With nothing running, one row opens the machine itself. It is shown only while it is the one thing in the list. */}
        {!experiments?.length && <PortalLink className="px-study-row px-study-empty" to={to} extra={{...extra,...traceExtra}} reloadDocument={reload}
          aria-label={`Open ${name}`} onPointerEnter={onPrepare} onFocus={onPrepare}>
          <span className="px-study-text">{detail ?? "No active experiment"}</span>
          <ArrowRight size={15} aria-hidden="true"/>
        </PortalLink>}
      </div>
      {home ? null : archive}
    </div>
    {home?.slot && archive ? createPortal(archive, home.slot) : null}
  </div>;
}

export function MachineHome({ children, tools, switcher, wide = false }: { children: ReactNode; tools?: ReactNode; /** Shown above the systems, for a choice of view. */ switcher?: ReactNode; wide?: boolean }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<Record<string, number | null>>({});
  const report = useCallback((system: string, count: number | null | undefined) => setCounts(old => {
    if (count === undefined) { if (!(system in old)) return old; const next = { ...old }; delete next[system]; return next; }
    return old[system] === count && system in old ? old : { ...old, [system]: count };
  }), []);
  const archive = useMemo(() => ({ slot, open, report }), [slot, open, report]);
  const known = Object.values(counts);
  const counted = known.length > 0 && known.every(count => count != null);
  const total = known.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  return <section className={`px-home px-machine-home ${wide ? "is-wide" : ""}`} aria-label="Your systems">
    <HomeArchiveContext.Provider value={archive}>
      {switcher}
      <div className="px-system-tile-grid">{children}</div>
      <details className="px-tools px-home-fold px-home-archive" hidden={!known.length || (counted && total === 0)} onToggle={event => setOpen(event.currentTarget.open)}>
        <summary>Archive{counted ? ` · ${total}` : ""}<ChevronDown size={15} aria-hidden="true" /></summary>
        <div className="px-home-archive-body" ref={setSlot} />
      </details>
    </HomeArchiveContext.Provider>
    {tools ? <details className="px-tools px-home-fold px-home-administration">
      <summary>Administration<ChevronDown size={15} aria-hidden="true" /></summary>
      <div className="px-admin-tools-body">{tools}</div>
    </details> : null}
  </section>;
}
