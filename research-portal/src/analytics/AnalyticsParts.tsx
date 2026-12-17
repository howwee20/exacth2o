import { type PointerEvent, type ReactNode, useState } from "react";
import { axisTop, formatCount, formatDay, formatPercent } from "./analyticsFormat";

export type TrendPoint = { date: string; value: number; partial?: boolean };

/** A card: a label, then whatever it measures. `wide` spans two columns of the grid. */
export function AnalyticsCard({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="an-card" aria-label={label}>
      <h2>{label}</h2>
      {children}
    </section>
  );
}

/**
 * One number over time: the total, its change against the period before, and one mark per day.
 * `line` for a measure that is rarely zero, `bars` for a count that mostly is. Pointing at the
 * plot reads out that day.
 */
export function TrendCard({
  label,
  total,
  change,
  points,
  kind = "line",
}: {
  label: string;
  total: number | null | undefined;
  change?: string | null;
  points: TrendPoint[];
  kind?: "line" | "bars";
}) {
  const [active, setActive] = useState<number | null>(null);
  const count = points.length;
  const top = axisTop(Math.max(0, ...points.map((point) => point.value)));
  // Positions are percentages of the plot, so the drawing stretches with the card.
  const x = (index: number) => (kind === "bars" ? ((index + 0.5) / count) * 100 : count > 1 ? (index / (count - 1)) * 100 : 50);
  const y = (value: number) => 100 - (value / top) * 100;
  const line = points.map((point, index) => `${index ? "L" : "M"}${x(index).toFixed(2)} ${y(point.value).toFixed(2)}`).join(" ");
  const point = active == null ? null : points[active];
  const pick = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (!count || !box.width) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setActive(kind === "bars" ? Math.min(count - 1, Math.floor(ratio * count)) : Math.round(ratio * (count - 1)));
  };
  return (
    <section className="an-card an-trend" aria-label={label}>
      <h2>{label}</h2>
      <p className="an-total">
        <strong>{formatCount(total)}</strong>
        {change ? <span>{change}</span> : null}
      </p>
      {count ? (
        <>
          <div
            className="an-plot"
            role="img"
            aria-label={`${label} per day. ${points.map((item) => `${formatDay(item.date)}: ${formatCount(item.value)}`).join("; ")}`}
            onPointerMove={pick}
            onPointerDown={pick}
            onPointerLeave={() => setActive(null)}
          >
            <span className="an-plot-top" aria-hidden="true">{formatCount(top)}</span>
            {kind === "line" ? (
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                <path className="an-area" d={`${line} L${x(count - 1).toFixed(2)} 100 L${x(0).toFixed(2)} 100 Z`} />
                <path className="an-line" d={line} />
              </svg>
            ) : (
              <span className="an-bars" aria-hidden="true">
                {points.map((item, index) => (
                  <i key={item.date} className={index === active ? "is-active" : ""} style={{ height: `${(item.value / top) * 100}%` }} />
                ))}
              </span>
            )}
            {point && active != null ? (
              <>
                <span className="an-cursor" style={{ left: `${x(active)}%` }} aria-hidden="true" />
                {kind === "line" ? <span className="an-dot" style={{ left: `${x(active)}%`, top: `${y(point.value)}%` }} aria-hidden="true" /> : null}
                <span className="an-tip" style={{ left: `${Math.min(88, Math.max(12, x(active)))}%` }} aria-hidden="true">
                  <b>{formatCount(point.value)}</b>
                  {formatDay(point.date)}{point.partial ? " · today" : ""}
                </span>
              </>
            ) : null}
          </div>
          <p className="an-axis" aria-hidden="true">
            <span>{formatDay(points[0].date)}</span>
            <span>{formatDay(points[count - 1].date)}</span>
          </p>
        </>
      ) : <p className="an-empty">No data</p>}
    </section>
  );
}

export type BarRow = { key: string; value: number };

/** Ranked counts as bars on one scale, each with its number. `shareOf` adds a share of that whole. */
export function BarList({ rows, shareOf, limit = 6 }: { rows: BarRow[]; shareOf?: number; limit?: number }) {
  const shown = rows.slice(0, limit);
  const max = Math.max(1, ...shown.map((row) => row.value));
  if (!shown.length) return <p className="an-empty">No data</p>;
  return (
    <ol className="an-bar-list">
      {shown.map((row) => {
        const share = shareOf == null ? null : formatPercent(row.value, shareOf);
        return (
          <li key={row.key}>
            <span className="an-bar-label" title={row.key}>{row.key}</span>
            <span className="an-bar-value">{formatCount(row.value)}{share ? <em>{share}</em> : null}</span>
            <span className="an-bar-track" aria-hidden="true"><i style={{ width: `${row.value ? Math.max(1.5, (row.value / max) * 100) : 0}%` }} /></span>
          </li>
        );
      })}
    </ol>
  );
}
