import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The deployed page is the repo-root portal.html, not the Vite entry. It once shipped without the
// font link, so every screen fell back to the system font. These checks fail if that returns.
const file = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
type PortalEntry = {
  fontLinks(html: string): string[];
  loadsFont(html: string, family?: string): boolean;
  fontPolicyProblem(html: string): string | null;
  withFontLinks(deployed: string, generated: string): string;
};
const entry = async () => await import(/* @vite-ignore */ new URL("../scripts/portal-entry.mjs", import.meta.url).href) as PortalEntry;
const wrapper = (head: string) => `<html><head>\n${head}\n    <!-- portal-modulepreloads:start -->\n    <!-- portal-modulepreloads:end -->\n</head></html>`;

describe("Geist in the deployed portal", () => {
  it("is linked from the source entry and from the built page", async () => {
    const { loadsFont, fontLinks, fontPolicyProblem } = await entry();
    const source = file("../index.html");
    const built = file("../../portal.html");
    expect(loadsFont(source)).toBe(true);
    expect(loadsFont(built)).toBe(true);
    expect(fontLinks(built)).toEqual(fontLinks(source));
    expect(fontLinks(built).some((link) => link.includes('href="https://fonts.gstatic.com"') && link.includes("crossorigin"))).toBe(true);
    expect(fontPolicyProblem(built)).toBeNull();
  });

  it("is the family the portal's type tokens name, including the controls styled by the public site's stylesheet", () => {
    expect(file("./product/styles/01-foundation.css")).toMatch(/--px-sans:\s*"Geist"/);
    const foundation = file("./styles/01-foundation-walker.css");
    expect(foundation).toMatch(/--portal-sans:\s*"Geist"/);
    expect(foundation).toMatch(/html:root\s*\{\s*--sans:\s*var\(--portal-sans\);/);
  });

  it("is carried into a page that lacks it on every build, and is not duplicated", async () => {
    const { withFontLinks, loadsFont, fontLinks } = await entry();
    const source = file("../index.html");
    const once = withFontLinks(wrapper("    <title>ExactH2O Portal</title>"), source);
    expect(loadsFont(once)).toBe(true);
    expect(once.indexOf("portal-fonts:end")).toBeLessThan(once.indexOf("portal-modulepreloads:start"));
    const twice = withFontLinks(once, source);
    expect(twice).toBe(once);
    expect(fontLinks(twice)).toHaveLength(3);
  });

  it("stops the build when the entry drops the font or a policy would block it", async () => {
    const { withFontLinks, fontPolicyProblem } = await entry();
    const source = file("../index.html");
    expect(() => withFontLinks(wrapper(""), source.replace(/<link rel="stylesheet" href="https:\/\/fonts[^>]*>/, ""))).toThrow(/Geist/);
    const blocked = wrapper(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self'">`);
    expect(() => withFontLinks(blocked, source)).toThrow(/style-src/);
    expect(fontPolicyProblem(wrapper(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com">`))).toBeNull();
    expect(fontPolicyProblem(wrapper(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' https://fonts.googleapis.com">`))).toMatch(/font-src/);
  });
});
