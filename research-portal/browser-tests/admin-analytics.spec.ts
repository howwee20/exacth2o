import { expect, test } from '@playwright/test';

const project = '22222222-2222-4222-8222-222222222222';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const metric = (value: number, previous: number | null = null) => ({ value, previous, change: previous ? (value - previous) / previous : null });
const outcome = (key: string, sessions: number) => ({ key, sessions, engaged: Math.round(sessions / 2), quoteSessions: Math.round(sessions / 5), inquirySessions: 1 });

// Thirty days with a weekly rhythm, three inquiries, and today as a partial day.
const visitorsByDay = [9, 12, 14, 11, 13, 5, 4, 10, 15, 18, 14, 16, 6, 5, 12, 17, 21, 19, 15, 7, 6, 14, 19, 24, 20, 18, 8, 7, 16, 6];
const days = visitorsByDay.map((visitors, index) => ({
  date: new Date(Date.UTC(2026, 10, 14 + index)).toISOString().slice(0, 10), visitors, sessions: visitors + 3 + (index % 4), pageviews: visitors * 3 + index,
  inquiries: [9, 16, 23].includes(index) ? 1 : 0, acceptedInquiries: [9, 16, 23].includes(index) ? 1 : 0, partial: index === visitorsByDay.length - 1,
}));
const total = (pick: (day: typeof days[number]) => number) => days.reduce((sum, day) => sum + pick(day), 0);

const reports: Record<string, object> = {
  overview: {
    visitors: metric(total(day => day.visitors), 300), sessions: metric(total(day => day.sessions), 400), pageviews: metric(total(day => day.pageviews), 1000), engagedSessions: metric(212, 180), quotePageSessions: metric(64, 50),
    demoClicks: metric(70, 40), quoteClicks: metric(81, 60), demoInteractionSessions: metric(96, 80), formStartSessions: metric(21, 12), analyticsInquiries: metric(2, 1), acceptedInquiries: metric(3, 0),
    days,
  },
  acquisition: {
    referrers: [outcome('Direct or unknown', 248), outcome('google.com', 141), outcome('linkedin.com', 58), outcome('canr.msu.edu', 31), outcome('bing.com', 12)], campaigns: [outcome('newsletter / email / fall-trials', 6)],
    landingPages: [outcome('/', 301), outcome('/applications', 112), outcome('/quote', 43), outcome('/support', 21), outcome('/a/very/long/landing/page/address/that/does/not/fit/on/one/line', 13)],
    devices: [outcome('desktop', 352), outcome('mobile', 121), outcome('tablet', 17)], canonicalCampaigns: [{ key: 'newsletter / email / fall-trials', inquiries: 1 }],
  },
};

test('website analytics is one page of numbers and graphs, with no tabs, tables or explanatory text', async ({ page }) => {
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const user = { id: userId, email: 'test@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: iso(-86_400_000) };
  const payload = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })).toString('base64url');
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
  }, { token: `eyJhbGciOiJIUzI1NiJ9.${payload}.test`, user });
  const writes: string[] = [];
  const asked: string[] = [];
  await page.route('https://*.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    let data: unknown = [];
    if (url.pathname === '/auth/v1/user') data = user;
    else if (url.pathname.endsWith('/portal_access')) data = [{ project_id: project, role: 'admin', access_scope: 'project', email: user.email, created_at: iso(-86_400_000) }];
    else if (url.pathname.endsWith('/projects')) data = [{ id: project, name: 'Rhee Lab' }];
    else if (url.pathname.endsWith('/devices')) data = [{ id: 'main-device' }];
    else if (url.pathname.endsWith('/latest_device_state') || url.pathname.endsWith('/device_runtime_state') || url.pathname.endsWith('/device_config_state')) data = null;
    else if (url.pathname.endsWith('/website-analytics')) {
      const report = route.request().postDataJSON()?.report as string | undefined;
      if (report) asked.push(`${report}:${route.request().postDataJSON()?.range?.preset}`);
      data = report ? { status: 'ready', report, updatedAt: iso(0), timezone: 'America/Detroit', ...reports[report],
        range: { start: '2026-11-14', end: '2026-12-13', days: 30, preset: '30d', includesToday: true, previousStart: '2026-10-15', previousEnd: '2026-11-13' } }
        : { status: 'ready', visitors: 42, demoClicks: 7, demoInteractionSessions: 5, quoteClicks: 11, inquiries: 3, inquirySource: 'server', updatedAt: iso(0), days: [{ date: iso(0).slice(0, 10), visitors: 4 }] };
    } else if (url.pathname.includes('/rpc/')) data = false;
    else if (route.request().method() !== 'GET') writes.push(url.pathname);
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: JSON.stringify(data) });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/portal?view=analytics');
  const screen = page.getByRole('region', { name: 'Web Analytics' });
  await expect(screen.getByRole('heading', { name: 'Website analytics', exact: true })).toBeVisible();
  await expect(screen.locator('.an-status')).toHaveText(/^Nov 14 – Dec 13, 2026Updated \d+:\d\d [AP]MRefresh$/);

  // Eight cards, in this order: four over time, then the funnel and where sessions came from.
  await expect(screen.locator('.an-card h2')).toHaveText(['Visitors', 'Sessions', 'Page views', 'Inquiries', 'Funnel', 'Sources', 'First page', 'Devices']);
  const card = (name: string) => screen.getByRole('region', { name, exact: true });
  await expect(card('Visitors').locator('.an-total')).toHaveText('381+27%');
  // A previous period of zero has no percentage change, so none is shown.
  await expect(card('Inquiries').locator('.an-total')).toHaveText('3');
  await expect(card('Inquiries').locator('.an-bars i')).toHaveCount(30);
  await expect(card('Visitors').locator('.an-axis')).toHaveText('Nov 14Dec 13');
  await expect(card('Funnel').locator('li')).toHaveText([/^Sessions514100%$/, /^Engaged21241%$/, /^Used the demo9619%$/, /^Quote page6412%$/, /^Started the form214\.1%$/, /^Inquiries30\.6%$/]);
  await expect(card('Sources').locator('li').first()).toHaveText('Direct or unknown248');
  await expect(card('Devices').locator('li')).toHaveText(['Desktop352', 'Mobile121', 'Tablet17']);

  // Pointing at a graph reads out that day.
  const plot = card('Visitors').locator('.an-plot');
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
  await expect(plot.locator('.an-tip')).toHaveText('6Dec 13 · today');
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await expect(plot.locator('.an-tip')).toHaveText('9Nov 14');
  await expect(plot.locator('.an-cursor')).toHaveCSS('left', '0px');
  await page.screenshot({ path: test.info().outputPath('analytics-desktop.png'), fullPage: true });
  await page.mouse.move(0, 0);
  await expect(plot.locator('.an-tip')).toHaveCount(0);

  // Nothing but the cards: no tabs, tables, filters, downloads or notes.
  await expect(screen.getByRole('navigation')).toHaveCount(0);
  await expect(screen.locator('table, select, input, details, a[download], .analytics-note')).toHaveCount(0);
  await expect(screen.getByRole('button')).toHaveText(['Home', 'Refresh', '7 days', '30 days', '90 days']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(new Set(asked)).toEqual(new Set(['overview:30d', 'acquisition:30d']));

  await screen.getByRole('button', { name: '7 days', exact: true }).click();
  await expect(screen.getByRole('button', { name: '7 days', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => asked).toEqual(expect.arrayContaining(['overview:7d', 'acquisition:7d']));

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(card('Devices')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('analytics-phone.png'), fullPage: true });
  expect(writes).toEqual([]);
});
