// Reaching the page bottom fills the footer's H2O once, as high as the swipe was hard: a hard one covers it to the top.
// The stripes near the surface roll as waves and lie straighter the deeper they are.
(() => {
  const logo = document.querySelector('.brand-finale');
  const water = logo?.querySelector('.brand-water-level');
  // Hides the still grey stripes under the moving ones.
  const cover = logo?.querySelector('.brand-water-cover');
  if (!water || !cover) return;
  const empty = 'M600 250H1040V260H600Z';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const left = 600, right = 1040, step = 8;
  // In the drawing's units: where the water starts, how high the hardest swipe takes it, and the wordmark's own stripes.
  const bottom = 216, full = 24, gap = 6, thick = 1.5, lowest = 204;
  const reach = 28;
  // Page speeds in pixels a millisecond: slower than the first stays quiet, the second fills to the top.
  const quiet = .3, hardest = 4.2;
  // The water resists: half the speed gives well under half the height.
  const strengthOf = speed => .1 + .9 * Math.min(1, (speed - quiet) / (hardest - quiet)) ** 1.5;
  let frame = 0, touchY = null;
  let gestureAt = -Infinity, travel = 0, peakSpeed = 0;
  let previousScroll = window.scrollY, previousTime = performance.now(), previousWidth = window.innerWidth;
  const page = () => document.scrollingElement || document.documentElement;
  function atBottom() {
    const rect = logo.getBoundingClientRect();
    return rect.top < window.innerHeight && rect.bottom > 0 && page().scrollHeight - window.innerHeight - window.scrollY <= 3;
  }
  let wasAtBottom = atBottom();
  function settle() {
    cancelAnimationFrame(frame);
    frame = 0;
    cover.setAttribute('d', empty);
    water.setAttribute('d', empty);
  }
  // Narrow crests and wide troughs, with a smaller swell passing through so no two waves match.
  function swell(x, time) {
    const main = x / 23 - time / 210, small = x / 13.5 - time / 150;
    return Math.cos(main) + .3 * Math.cos(2 * main) + .28 * Math.cos(small);
  }
  function edge(y, height, time, back) {
    let line = '';
    for (let x = left; x <= right; x += step) {
      const at = back ? left + right - x : x;
      line += `${line || back ? 'L' : 'M'}${at} ${(y - height * swell(at, time)).toFixed(1)}`;
    }
    return line;
  }
  function stripe(y, depth, high, time, width) {
    const height = high * Math.exp(-depth / reach);
    if (height < .6) return `M${left} ${y}h${right - left}v${width}H${left}Z`;
    return `${edge(y, height, time, false)}${edge(y + width, height, time, true)}Z`;
  }
  function play(strength) {
    if (frame || reducedMotion.matches || document.hidden || !atBottom()) return;
    const rise = 360 + 600 * strength, hold = 350 + 450 * strength, fall = 300 + 350 * strength;
    const top = bottom - (bottom - full) * strength;
    let start;
    function draw(now) {
      if (reducedMotion.matches || document.hidden || !atBottom()) { settle(); return; }
      start ??= now;
      const elapsed = now - start;
      if (elapsed >= rise + hold + fall) { settle(); return; }
      const retreat = Math.max(0, (elapsed - rise - hold) / fall);
      const fill = elapsed < rise ? 1 - (1 - elapsed / rise) ** 3 : 1 - retreat ** 2;
      const level = bottom - (bottom - top) * fill;
      // The rush in throws the waves up; they ease while the water stands.
      const high = 4 + 3 * strength + 4 * strength * Math.max(0, 1 - elapsed / (rise + hold));
      let path = stripe(level, 0, high, elapsed, 2.4);
      for (let y = lowest; y > level + 3; y -= gap) path += stripe(y, y - level, high, elapsed, thick);
      cover.setAttribute('d', `${edge(level - 1, high, elapsed, false)}V${bottom + 4}H${left}Z`);
      water.setAttribute('d', path);
      frame = requestAnimationFrame(draw);
    }
    frame = requestAnimationFrame(draw);
  }
  window.addEventListener('scroll', () => {
    const now = performance.now(), y = window.scrollY;
    const delta = y - previousScroll, elapsed = now - previousTime;
    const bottomed = atBottom(), arriving = bottomed && !wasAtBottom;
    previousScroll = y; previousTime = now; wasAtBottom = bottomed;
    if (delta <= 0 || elapsed > 160) { travel = 0; peakSpeed = 0; }
    if (delta > 0) {
      travel += delta;
      peakSpeed = Math.max(peakSpeed, delta / Math.max(16, Math.min(elapsed, 100)));
      // Momentum carries the page on after the fingers leave it.
      if (now - gestureAt <= 180) gestureAt = now;
    }
    if (!bottomed) { if (frame) settle(); return; }
    // Only the page's own travel counts, so swiping on at the bottom never fills it again.
    if (!arriving || now - gestureAt > 180) return;
    if (travel >= 24 && peakSpeed >= quiet) play(strengthOf(peakSpeed));
    travel = 0; peakSpeed = 0;
  }, { passive: true });
  // The page may have moved before this arrives, so it is judged by the last scroll handled.
  window.addEventListener('wheel', event => {
    if (!event.ctrlKey && event.deltaY > 0 && !wasAtBottom) gestureAt = performance.now();
  }, { passive: true });
  window.addEventListener('touchstart', event => { touchY = event.touches[0]?.clientY ?? null; }, { passive: true });
  window.addEventListener('touchmove', event => {
    const y = event.touches[0]?.clientY;
    if (touchY !== null && y !== undefined && touchY > y && !wasAtBottom) gestureAt = performance.now();
    touchY = y ?? null;
  }, { passive: true });
  for (const type of ['touchend', 'touchcancel']) window.addEventListener(type, () => { touchY = null; }, { passive: true });
  window.addEventListener('keydown', () => { gestureAt = -Infinity; });
  window.addEventListener('resize', () => {
    // A phone's address bar sliding away changes only the height, in the middle of a swipe.
    if (window.innerWidth === previousWidth) return;
    previousWidth = window.innerWidth; previousScroll = window.scrollY; previousTime = performance.now();
    wasAtBottom = atBottom(); travel = 0; peakSpeed = 0; gestureAt = -Infinity;
    settle();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) settle(); });
  reducedMotion.addEventListener('change', settle);
  window.addEventListener('pagehide', settle);
})();
