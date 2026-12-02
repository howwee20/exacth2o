import type { ReactNode } from "react";
import "./health.css";

export type HealthTone = "ok" | "warning" | "bad" | "unknown";

/** One tile of the system health summary row. Every system's health page uses these. */
export function Stat({ label, value, note, tone }: { label: string; value: string; note: string; tone: HealthTone }) {
  return <div className="sh-stat">
    <span>{label}</span>
    <strong>{value}</strong>
    <small className={`is-${tone}`}><i aria-hidden="true" />{note}</small>
  </div>;
}

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return <section className="sh-card">
    <div className="sh-card-head"><h2>{title}</h2></div>
    {children}
  </section>;
}
