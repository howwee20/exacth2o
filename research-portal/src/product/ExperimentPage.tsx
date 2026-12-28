import { DisclosureMenu } from "./DisclosureMenu";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { PortalExperiment } from "../experimentRegistry";
import type { HomeException } from "../homeExceptions";
import type { ExperimentTab, PortalRoute } from "../portalRoute";
import { PortalLink, useCopyRoute } from "./PortalLink";
import { MoistureRibbon } from "../brand/MoistureRibbon";
import "./product.css";

export function ExperimentNotFound({ id, loading }: { id: string; loading: boolean }) {
  return (
    <section className="px-page">
      <PortalLink className="px-home-button" to={{ view: "home" }}>← Home</PortalLink>
      {loading ? (
        <p className="px-empty" role="status">Loading the experiment…</p>
      ) : (
        <div className="px-empty has-ribbon" role="alert">
          <MoistureRibbon />
          <p><b>Experiment “{id}”</b></p>
          <p>Not available to this account</p>
        </div>
      )}
    </section>
  );
}

/** Quiet experiment header shared by the graph and its record. */
export function ExperimentPage({
  experiment,
  tab,
  experiments = [],
  onExperimentChange,
  onExport,
  exceptions,
  recordAvailable,
  actions,
  secondaryActions,
  endActions,
  shareRoute,
  tabRoute,
  notice,
  children,
}: {
  experiment: Pick<PortalExperiment, "id" | "name">;
  tab: ExperimentTab;
  experiments?: readonly Pick<PortalExperiment, "id" | "name">[];
  onExperimentChange?: (id: string) => void;
  onExport?: () => void;
  exceptions: readonly HomeException[];
  recordAvailable: boolean;
  actions?: ReactNode;
  secondaryActions?: ReactNode;
  /** Pause recording, Stop, Complete and the like: shown last in More, under a rule. */
  endActions?: ReactNode;
  shareRoute?: { route: PortalRoute; extra: Record<string, string | null> };
  /** Where the traces and the history of this experiment live, for a system that keeps them under its own view. */
  tabRoute?: (tab: "pots" | "record") => { to: PortalRoute; extra?: Record<string, string | null> };
  /** A line about the experiment's own state, such as paused recording, shown above the graph. */
  notice?: ReactNode;
  children: ReactNode;
}) {
  const { copied, copy } = useCopyRoute();
  useEffect(() => { const previous = document.title; document.title = `${experiment.name} · ExactH2O`; return () => { document.title = previous; }; }, [experiment.name]);
  const headerRef = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);
  const [headerHeight, setHeaderHeight] = useState(64);
  useEffect(() => {
    const header = document.querySelector<HTMLElement>('.px-header');
    let frame = 0;
    const update = () => { frame = 0; const height = header?.getBoundingClientRect().height ?? 0; setHeaderHeight(height); setCompact((headerRef.current?.getBoundingClientRect().bottom ?? Infinity) < height); };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(update); };
    const resize = new ResizeObserver(schedule);
    if (header) resize.observe(header);
    if (headerRef.current) resize.observe(headerRef.current);
    window.addEventListener('scroll', schedule, { passive: true }); window.addEventListener('resize', schedule); update();
    return () => { window.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); resize.disconnect(); cancelAnimationFrame(frame); };
  }, [experiment.id]);
  const own = exceptions.filter((item) => item.scope !== "experiment" || item.experimentId === experiment.id);
  return (
    <section className={`px-page is-wide px-experiment-page ${tab !== "record" ? "is-traces" : ""}`} aria-label={experiment.name}>
      <PortalLink className="px-home-button" to={{ view: "home" }}>← Home</PortalLink>
      {compact ? <div className="px-compact-experiment" style={{ top: headerHeight }} aria-label="Current experiment">
        <div><strong>{experiment.name}</strong></div>
        {onExport ? <button className="px-button is-small" onClick={onExport}>Export</button> : null}
      </div> : null}
      <div className="px-exp-head" ref={headerRef}>
        <div className="px-exp-head-row">
          {experiments.length > 1 && onExperimentChange ? <h1 className="px-title px-experiment-switcher" aria-label={experiment.name}>
            <span aria-hidden="true">{experiment.name}</span>
            <ChevronDown size={22} aria-hidden="true" />
            <select aria-label="Experiment" value={experiment.id} onChange={event => onExperimentChange(event.target.value)}>
              {experiments.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </h1> : <h1 className="px-title">{experiment.name}</h1>}
          <div className="px-toolbar">
            {actions}
            <DisclosureMenu className="px-menu px-more-actions">
              <summary>More</summary><div className="px-menu-panel" onClick={(event) => { if ((event.target as HTMLElement).closest("a,button")) event.currentTarget.closest("details")?.removeAttribute("open"); }}>
              {tab === "record" ? <PortalLink {...(tabRoute?.("pots") ?? { to: { view: "experiment", experiment: experiment.id, tab: "pots", pot: null } })}>Back to traces</PortalLink>
                : recordAvailable ? <PortalLink {...(tabRoute?.("record") ?? { to: { view: "experiment", experiment: experiment.id, tab: "record", pot: null } })}>History</PortalLink> : null}
              {secondaryActions}
              <button type="button" onClick={() => void copy(shareRoute?.route ?? { view: "experiment", experiment: experiment.id, tab, pot: null }, "Link copied", shareRoute?.extra)}>{copied ?? "Copy link"}</button>
              {/* What ends the experiment sits apart, under one rule. */}
              {endActions ? <><hr />{endActions}</> : null}
              </div>
            </DisclosureMenu>
          </div>
        </div>
      </div>
      {own.map((item, index) => (
        <p key={`${item.kind}-${index}`} className={`px-notice ${item.kind === "controller-offline" || item.kind === "activation-failed" ? "is-bad" : ""}`} role="status">
          <span className="px-notice-mark" aria-hidden="true">{item.kind === "refresh-failed" ? "↻" : "!"}</span>
          <span>{item.sentence}</span>
        </p>
      ))}
      {notice}
      {children}
    </section>
  );
}
