/// <reference types="./probe-rises.d.mts" />
function median(samples) {
    const values = [...samples].sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    return values.length % 2
        ? values[middle]
        : (values[middle - 1] + values[middle]) / 2;
}
export function rankResponses(before, after, keys) {
    const rises = [];
    for (const key of keys) {
        const pre = before[key] ?? [], post = after[key] ?? [];
        if (pre.length < 3 || !post.length ||
            [...pre, ...post].some((s) => s.raw == null || !Number.isFinite(s.raw)))
            continue;
        const raw = pre.map((s) => s.raw), base = median(raw), center = median(pre.map((s) => s.v));
        const rawDelta = median(post.map((s) => s.raw)) - base;
        const delta = median(post.map((s) => s.v)) - center;
        if (delta <= 0 || !rawDelta)
            continue;
        // The same raw change can imply different VWC changes on different parts of the curve.
        const direction = Math.sign(rawDelta);
        const noise = Math.max(.01, Math.max(...raw) - Math.min(...raw), 1.4826 * median(raw.map((v) => Math.abs(v - base))));
        // Water reaches a sensor over minutes, so the first reading may still be small. Every reading
        // must be on the wet side and the newest two must hold. A spike that falls back does not.
        const sustained = post.length >= 3 &&
            post.every((s) => s.v > center && (s.raw - base) * direction > 0) &&
            post.slice(-2).every((s) => (s.raw - base) * direction >= Math.abs(rawDelta) * .5);
        rises.push({
            key,
            delta,
            rawDelta,
            sustained,
            strong: sustained && Math.abs(rawDelta) > 3 * noise,
        });
    }
    return rises.sort((a, b) => b.delta - a.delta);
}
export function clearResponse(rises, complete) {
    const best = rises[0];
    if (!complete || !best?.strong ||
        rises.slice(1).some((other) => other.delta >= .7 * best.delta))
        return null;
    return best;
}
