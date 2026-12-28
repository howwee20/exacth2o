import { useEffect, useRef } from "react";

declare global { interface Window { exacth2oRibbon?: (canvas: HTMLCanvasElement) => void } }
let loading: Promise<void> | null = null;

/** The homepage's ribbon, drawn by the homepage's own script. Where that script is not served there is no ribbon. */
function ribbonScript() {
  loading ??= window.exacth2oRibbon ? Promise.resolve() : new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = "/homepage-ribbon.js?v=20261227-whole1";
    script.onload = () => resolve();
    script.onerror = () => { script.remove(); resolve(); };
    document.head.append(script);
  });
  return loading;
}

/** Lies behind its parent's content; the parent must be positioned. It thins out behind words unless they sit on a card of their own (`whole`). */
export function MoistureRibbon({ whole = false }: { whole?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let gone = false;
    const canvas = ref.current;
    void ribbonScript().then(() => { if (!gone && canvas && window.exacth2oRibbon && canvas.getContext("2d")) window.exacth2oRibbon(canvas); });
    return () => { gone = true; };
  }, []);
  return <canvas ref={ref} className="portal-ribbon" data-hero-ribbon={whole ? "whole" : "sheet"} aria-hidden="true" />;
}
