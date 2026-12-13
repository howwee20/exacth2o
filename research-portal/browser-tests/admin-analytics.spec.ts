import { expect, test } from '@playwright/test';

const project = '22222222-2222-4222-8222-222222222222';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const metric = (value: number, previous: number | null = null) => ({ value, previous, change: previous ? (value - previous) / previous : null });
const outcome = (key: string, sessions: number) => ({ key, sessions, engaged: Math.round(sessions / 2), quoteSessions: Math.round(sessions / 5), inquirySessions: 1 });
const stage = (sessions: number) => ({ sessions, events: sessions * 2 }), step = (count: number) => ({ count, events: count * 2 });
const vital = (p75: number) => ({ samples: 12, p75, p50: p75 / 2 });

const reports: Record<string, object> = {
  overview: {
    visitors: metric(42, 30), sessions: metric(60, 50), pageviews: metric(180, 150), engagedSessions: metric(24, 20), quotePageSessions: metric(9, 6),
    demoClicks: metric(7, 4), quoteClicks: metric(11, 9), demoInteractionSessions: metric(5, 5), formStartSessions: metric(4, 2), analyticsInquiries: metric(2, 1), acceptedInquiries: metric(3, 1),
    days: Array.from({ length: 7 }, (_, index) => ({ date: `2026-12-${String(7 + index).padStart(2, '0')}`, visitors: 4 + index, sessions: 6 + index, pageviews: 20 + index, inquiries: index === 3 ? 1 : 0, acceptedInquiries: index === 3 ? 1 : 0, partial: index === 6 })),
  },
  acquisition: {
    referrers: [outcome('Direct or unknown', 30), outcome('google.com', 18)], campaigns: [outcome('newsletter / email / fall-trials', 6)],
    landingPages: [outcome('/', 40), outcome('/applications', 12)], devices: [outcome('desktop', 44), outcome('mobile', 16)], canonicalCampaigns: [{ key: 'newsletter / email / fall-trials', inquiries: 1 }],
  },
  journeys: {
    demoFunnel: [{ key: 'a', label: 'Viewed Applications', sessions: 20 }, { key: 'b', label: 'Used the demo', sessions: 5 }],
    quoteFunnel: [{ key: 'a', label: 'Opened the quote page', sessions: 9 }, { key: 'b', label: 'Accepted', sessions: 2 }],
    routes: { direct: { sessions: 3, inquirySessions: 1 }, withoutApplications: { sessions: 4, inquirySessions: 1 }, afterApplications: { sessions: 2, inquirySessions: 0 } },
    entryPages: [outcome('/', 40)], exitPages: [{ key: '/quote', sessions: 9, singlePage: 3 }], beforeQuote: [{ key: '/applications', sessions: 4 }],
  },
  demo: {
    stages: { applications: stage(20), viewed: stage(14), ready: stage(13), interacted: stage(5), loadFailed: stage(1) },
    actions: [{ action: 'open_experiment', view: 'home', events: 9, sessions: 5 }], demoLinks: [{ placement: 'hero', events: 7, sessions: 6 }],
    readyWait: { samples: 13, medianMs: 1800, p90Ms: 4200 }, afterInteraction: { sessions: 5, reachedQuote: 2, submitted: 1 },
  },
  quote: {
    steps: { quotePage: step(9), formViewed: step(8), formStarted: step(4), validationFailed: step(1), submitAttempted: step(3), submitted: step(2), submitFailed: step(0) },
    acceptedInquiries: { current: 3, previous: 1 }, issues: [{ issue: 'email:invalid_format', events: 1 }], failures: [], quoteLinks: [{ placement: 'header', events: 11, sessions: 9 }],
  },
  experience: {
    vitals: [{ page: '/', device: 'all', lcp: vital(1900), inp: vital(120), cls: vital(0.04) }], vitalPageViews: [{ page: '/', device: 'all', pageViews: 40 }],
    errors: [], failures: [{ event: 'demo_load_failed', events: 1, sessions: 1 }], scroll: [{ page: '/', samples: 30, medianMaxScroll: 0.62, reached75: 9 }],
  },
  quality: {
    collectionStartDate: '2026-10-01', events: [{ event: '$pageview', inRange: 180, firstSeen: '2026-10-01T12:00:00Z', lastSeen: '2026-12-13T12:00:00Z' }],
    schemas: [{ version: 2, events: 90, firstSeen: '2026-11-02T12:00:00Z', lastSeen: '2026-12-13T12:00:00Z' }],
    daily: [{ date: '2026-12-12', events: 40, visitors: 9, partial: false }, { date: '2026-12-13', events: 12, visitors: 4, partial: true }], canonicalAvailable: true,
  },
};

test('website analytics shows each report as counts and tables, with no explanatory text', async ({ page }) => {
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const user = { id: userId, email: 'test@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: iso(-86_400_000) };
  const payload = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })).toString('base64url');
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
  }, { token: `eyJhbGciOiJIUzI1NiJ9.${payload}.test`, user });
  const writes: string[] = [];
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
      data = report ? { status: 'ready', report, updatedAt: iso(0), timezone: 'America/Detroit', ...reports[report],
        range: { start: '2026-12-07', end: '2026-12-13', days: 7, preset: '7d', includesToday: true, previousStart: '2026-11-30', previousEnd: '2026-12-06' } }
        : { status: 'ready', visitors: 42, demoClicks: 7, demoInteractionSessions: 5, quoteClicks: 11, inquiries: 3, inquirySource: 'server', updatedAt: iso(0), days: [{ date: iso(0).slice(0, 10), visitors: 4 }] };
    } else if (url.pathname.includes('/rpc/')) data = false;
    else if (route.request().method() !== 'GET') writes.push(url.pathname);
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: JSON.stringify(data) });
  });
  await page.goto('/portal?view=analytics');
  const screen = page.getByRole('region', { name: 'Web Analytics' });
  await expect(screen.getByRole('heading', { name: 'Website analytics', exact: true })).toBeVisible();
  const facts: Record<string, string> = { Overview: 'Visitors', Acquisition: 'google.com', Journeys: 'Viewed Applications', Demo: 'Opened an experiment', 'Quote form': 'Opened the quote page', 'Site experience': 'Core Web Vitals (75th percentile)', 'Data quality': 'Events received' };
  for (const [tab, fact] of Object.entries(facts)) {
    await screen.getByRole('navigation', { name: 'Reports' }).getByRole('button', { name: tab, exact: true }).click();
    await expect(screen.getByText(fact, { exact: true }).first()).toBeVisible();
    await expect(screen.locator('.analytics-report-status')).toContainText('Updated');
    // Facts only: a range, counts and tables. No notes, no descriptions under a heading.
    await expect(screen.locator('.analytics-note')).toHaveCount(0);
    await expect(screen.locator('.analytics-section > header p')).toHaveCount(0);
    await expect(screen.locator('.analytics-range-line')).toHaveText(/^Dec 7 – Dec 13.* · Eastern Time( · Compared with [^.]+)?$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`analytics-${tab.toLowerCase().replace(/ /g, '-')}.png`), fullPage: true });
  }
  expect(writes).toEqual([]);
});
