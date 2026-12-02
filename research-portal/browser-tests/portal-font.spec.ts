import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// The portal's type is Geist. The deployed page once had no font link, and the public site's
// stylesheet (loaded after the portal's on that page) put controls back on the system font.
test('the portal asks for Geist and its controls keep it under the public site stylesheet', async ({ page }) => {
  const fontRequests: string[] = [];
  await page.route('https://*.supabase.co/**', (route) => route.abort());
  // No font is downloaded: the request is recorded and answered with an empty stylesheet.
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => {
    fontRequests.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/css', body: '' });
  });
  await page.goto('/portal');
  const signIn = page.getByRole('button', { name: 'Sign in', exact: true });
  await expect(signIn).toBeVisible();
  expect(fontRequests.some((url) => url.startsWith('https://fonts.googleapis.com/css2?family=Geist'))).toBe(true);

  // What portal.html adds after the portal's own stylesheet.
  await page.addStyleTag({ content: readFileSync(new URL('../../site-ui.css', import.meta.url), 'utf8') });
  const families = await page.evaluate(() => [document.body, ...document.querySelectorAll('button, input, select, textarea, label, h1, h2, a')]
    .map((element) => getComputedStyle(element).fontFamily.split(',')[0].replace(/"/g, '').trim()));
  expect(families.length).toBeGreaterThan(3);
  expect([...new Set(families)]).toEqual(['Geist']);
});
