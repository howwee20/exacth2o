// What the deployed page (repo-root portal.html) takes from the generated Vite entry
// (portal-app/index.html). portal.html is the public wrapper: Vite never writes it, so anything
// the source index.html adds to <head> reaches production only if it is carried across here.

export const fontStartMarker = "    <!-- portal-fonts:start -->";
export const fontEndMarker = "    <!-- portal-fonts:end -->";
export const preloadStartMarker = "    <!-- portal-modulepreloads:start -->";
export const preloadEndMarker = "    <!-- portal-modulepreloads:end -->";

const fontStylesheet = /<link\b[^>]*\bhref="https:\/\/fonts\.googleapis\.com\/css2\?[^"]*"[^>]*>/g;
const fontPreconnect = /<link\b[^>]*\brel="preconnect"[^>]*\bhref="https:\/\/fonts\.(?:googleapis|gstatic)\.com"[^>]*>/g;

/** The web-font links of a page, preconnects first, exactly as written. */
export function fontLinks(html) {
  return [...(html.match(fontPreconnect) ?? []), ...(html.match(fontStylesheet) ?? [])];
}

/** True when the page loads the named family from Google Fonts. */
export function loadsFont(html, family = "Geist") {
  return (html.match(fontStylesheet) ?? []).some((link) => new RegExp(`[?&]family=${family}(?:[:&"]|$)`).test(link.match(/href="([^"]*)"/)?.[1] ?? ""));
}

/** A Content-Security-Policy meta, if the page has one, must let the font stylesheet and files load. */
export function fontPolicyProblem(html) {
  const policy = html.match(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*content="([^"]+)"/i)?.[1];
  if (!policy) return null;
  const directives = new Map(policy.split(";").map((item) => {
    const [name, ...values] = item.trim().split(/\s+/);
    return [name, values];
  }));
  const allows = (name, host) => (directives.get(name) ?? directives.get("default-src") ?? ["*"]).some((value) => value === "*" || value === "https:" || value === host);
  if (!allows("style-src", "https://fonts.googleapis.com")) return "style-src does not allow https://fonts.googleapis.com";
  if (!allows("font-src", "https://fonts.gstatic.com")) return "font-src does not allow https://fonts.gstatic.com";
  return null;
}

/** portal.html with the generated entry's font links in its marked block (added before the preloads if absent). */
export function withFontLinks(deployedEntry, generatedEntry) {
  if (!loadsFont(generatedEntry)) throw new Error("The generated portal entry does not load the Geist font. Keep its Google Fonts link in research-portal/index.html.");
  const block = [fontStartMarker, ...fontLinks(generatedEntry).map((link) => `    ${link}`), fontEndMarker].join("\n");
  const existing = new RegExp(`${fontStartMarker}[\\s\\S]*?${fontEndMarker}`);
  let next;
  if (existing.test(deployedEntry)) next = deployedEntry.replace(existing, block);
  else if (deployedEntry.includes(preloadStartMarker)) next = deployedEntry.replace(preloadStartMarker, `${block}\n${preloadStartMarker}`);
  else throw new Error("portal.html is missing the generated modulepreload marker block.");
  const policy = fontPolicyProblem(next);
  if (policy) throw new Error(`portal.html would block the Geist font: ${policy}.`);
  if (!loadsFont(next)) throw new Error("portal.html does not load the Geist font.");
  return next;
}
