import { readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync(new URL("../../site-brand-footer.js", import.meta.url), "utf8");
const empty = "M600 250H1040V260H600Z";

/** A page 1900 high in a window 900 high, so its bottom is reached at 1000. */
function harness(start = 700) {
  const events: Record<string, (event?: Record<string, unknown>) => void> = {};
  const frames = new Map<number, (at: number) => void>();
  let serial = 0, now = 0, path = empty;
  const surface = { setAttribute: (_: string, value: string) => { path = value; } };
  const logo = { querySelector: () => surface, getBoundingClientRect: () => ({ top: 500, bottom: 700 }) };
  const motion = { matches: false, addEventListener: (name: string, fn: () => void) => { events[`motion:${name}`] = fn; } };
  const document = { hidden: false, querySelector: () => logo, scrollingElement: { scrollHeight: 1900 }, addEventListener: (name: string, fn: () => void) => { events[name] = fn; } };
  const window = { scrollY: start, innerHeight: 900, innerWidth: 1200, matchMedia: () => motion, addEventListener: (name: string, fn: () => void) => { events[name] = fn; } };
  vm.runInNewContext(source, {
    window, document, performance: { now: () => now },
    requestAnimationFrame: (fn: (at: number) => void) => { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame: (id: number) => frames.delete(id),
  });
  function tick(ms = 16) { now += ms; const pending = [...frames.values()]; frames.clear(); pending.forEach((fn) => fn(now)); }
  function scroll(y: number, ms = 16) { tick(ms); window.scrollY = y; events.scroll(); }
  /** Swipes to the bottom at a steady speed, in pixels a millisecond. */
  function swipe(speed: number) {
    for (let y = window.scrollY; y < 1000;) { y = Math.min(1000, y + speed * 16); events.wheel({ deltaY: 100 }); scroll(y); }
  }
  /** The highest the water reaches, smaller being higher, and the stripes drawn at that moment. */
  function crest() {
    let top = Infinity, stripes: string[] = [];
    for (let i = 0; i < 200; i += 1) {
      tick();
      const drawn = path === empty ? [] : path.split("Z").filter(Boolean);
      const lowest = drawn.length ? Math.max(...[...drawn[0].matchAll(/[ML]\d+ ([\d.]+)/g)].map((match) => Number(match[1]))) : Infinity;
      if (lowest < top) { top = lowest; stripes = drawn; }
    }
    return { top, stripes };
  }
  return { window, document, motion, events, tick, scroll, swipe, crest, active: () => frames.size, path: () => path };
}

describe("footer water", () => {
  it("covers the whole wordmark after a hard swipe, then drains and releases its frame", () => {
    const h = harness();
    h.swipe(5);
    // The tallest letters begin at about 36, so even the troughs stand above them.
    expect(h.crest().top).toBeLessThan(37);
    expect(h.path()).toBe(empty);
    expect(h.active()).toBe(0);
  });

  it("rises higher the harder the swipe", () => {
    const tops = [0.5, 1, 2, 3].map((speed) => { const h = harness(0); h.swipe(speed); return h.crest().top; });
    expect(tops).toEqual([...tops].sort((a, b) => b - a));
    expect(tops[0]).toBeGreaterThan(170);
    expect(new Set(tops).size).toBe(4);
  });

  it("resists a middling swipe: half of the hardest speed fills well under half", () => {
    const h = harness(0);
    h.swipe(2.1);
    // The water starts at 216 and a hard swipe takes it to 24, so half way is 120.
    expect(h.crest().top).toBeGreaterThan(135);
  });

  it("rolls the stripes at the surface as waves and leaves the deepest straight", () => {
    const h = harness();
    h.swipe(5);
    const { stripes } = h.crest();
    expect(new Set([...stripes[0].matchAll(/[ML]\d+ ([\d.]+)/g)].map((match) => match[1])).size).toBeGreaterThan(10);
    expect(stripes[1]).toBe("M600 204h440v1.5H600");
  });

  it("keeps the speed of a swipe through its slowing down", () => {
    const h = harness(550);
    h.events.wheel({ deltaY: 900 });
    for (const y of [750, 870, 930, 960, 980, 990, 995, 998, 1000]) h.scroll(y, 30);
    expect(h.crest().top).toBeLessThan(37);
  });

  it("follows a touch and its momentum, even as the address bar slides away", () => {
    const h = harness(0);
    h.events.touchstart({ touches: [{ clientY: 800 }] });
    h.events.touchmove({ touches: [{ clientY: 500 }] });
    h.events.touchend();
    for (let y = 100; y <= 1000; y += 100) { h.scroll(y, 60); h.events.resize(); }
    expect(h.active()).toBe(1);
  });

  it("counts the last wheel when the page has already reached the bottom", () => {
    const h = harness();
    h.window.scrollY = 1000;
    h.events.wheel({ deltaY: 900 });
    h.events.scroll();
    expect(h.active()).toBe(1);
  });

  it("stays still for a crawl, keyboard, zoom or a jump in the page", () => {
    const crawl = harness(970);
    for (let y = 975; y <= 1000; y += 5) { crawl.events.wheel({ deltaY: 300 }); crawl.scroll(y, 50); }
    expect(crawl.active()).toBe(0);
    for (const reason of ["jump", "keyboard", "zoom"]) {
      const h = harness();
      if (reason === "keyboard") { h.events.wheel({ deltaY: 300 }); h.events.keydown({ key: "End" }); }
      if (reason === "zoom") h.events.wheel({ deltaY: 300, ctrlKey: true });
      h.scroll(1000);
      expect(h.active()).toBe(0);
    }
  });

  it("plays once per arrival and again after leaving", () => {
    const h = harness();
    h.swipe(5);
    h.crest();
    for (let i = 0; i < 20; i += 1) { h.events.wheel({ deltaY: 1000 }); h.tick(); }
    expect(h.active()).toBe(0);
    h.scroll(700);
    h.swipe(5);
    expect(h.active()).toBe(1);
  });

  it("stops at once when hidden, resized, scrolled away or motion is reduced", () => {
    for (const reason of ["visibilitychange", "motion:change", "pagehide", "resize", "away"]) {
      const h = harness();
      h.swipe(5);
      h.tick(); h.tick(200);
      expect(h.path()).not.toBe(empty);
      if (reason === "visibilitychange") h.document.hidden = true;
      if (reason === "motion:change") h.motion.matches = true;
      if (reason === "resize") h.window.innerWidth = 800;
      if (reason === "away") h.scroll(900); else h.events[reason]();
      expect(h.path()).toBe(empty);
      expect(h.active()).toBe(0);
    }
    const still = harness();
    still.motion.matches = true;
    still.swipe(5);
    expect(still.active()).toBe(0);
  });
});
