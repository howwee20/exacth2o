import { expect, test, type Page } from '@playwright/test';

const inbox = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const walker = '33333333-3333-4333-8333-333333333331';
const testbed = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const machines = [{ id: walker, name: 'Walker Pi' }, { id: inbox, name: 'Lab' }, { id: testbed, name: 'Testbed' }];
const openSales = (page: Page) => page.getByRole('button', { name: 'Open sales and support' });
const admin = (page: Page) => page.getByRole('button', { name: 'Admin', exact: true });

// Exercise the assembled /portal with a synthetic account and intercepted requests only.
async function account(page: Page, staff: boolean, testbedRole = 'admin') {
  const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'agent@example.invalid', role: 'authenticated', aud: 'authenticated', app_metadata: {}, user_metadata: {} };
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const payload = Buffer.from(JSON.stringify({ sub: user.id, role: user.role, aud: user.aud, exp })).toString('base64url');
  await page.addInitScript(session => {
    localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify(session));
  }, { user, access_token: `eyJhbGciOiJIUzI1NiJ9.${payload}.test`, refresh_token: 'test-only', token_type: 'bearer', expires_in: 3600, expires_at: exp });
  await page.routeWebSocket('wss://*.supabase.co/**', () => {});
  const requests: { name: string; project: string }[] = [];
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  let deleted = false;
  await page.route('https://*.supabase.co/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const name = url.pathname.split('/').pop()!;
    const body = req.postData() ? req.postDataJSON() : {};
    let data: unknown = [];
    if (url.pathname === '/auth/v1/user') data = user;
    else if (name === 'portal_access') data = machines.map(({ id }) => ({
      project_id: id, role: id === testbed ? testbedRole : 'admin', access_scope: 'project', email: user.email,
    }));
    else if (name === 'projects') data = machines;
    else if (name === 'is_sales_support_staff') data = staff && body.check_project_id === inbox;
    else if (name === 'devices') data = [{ id: 'fake-device' }];
    else if (['latest_device_state', 'device_runtime_state', 'device_config_state'].includes(name)) data = null;
    else if (name === 'portal_team_snapshot') data = { members: [], invites: [] };
    else if (/^(quote_requests|support_threads|support_messages|delete_quote_request|crm_.*)$/.test(name)) {
      const project = body.p_project_id ?? url.searchParams.get('project_id')?.replace(/^eq\./, '');
      requests.push({ name, project });
      if (name === 'quote_requests' && !deleted) data = [{ id: 'sample', name: 'Example Lab', email: 'lab@example.invalid', application: 'Test quote', created_at: '2026-12-01T12:00:00Z', message: 'Synthetic request' }];
      if (name === 'delete_quote_request') deleted = true;
      if (name === 'crm_pipeline_summary') data = { today: '2026-12-01', timezone: 'America/Detroit', open_leads: 7 };
      if (name === 'crm_prospect_page') data = { total: 0, rows: [], counts: { contacts: 12 } };
      if (name === 'crm_grant_page') data = { total: 0, all: 0, confirmed: 0, submitted: 0, awarded: 0, rows: [] };
    }
    await route.fulfill({ json: data, headers: { 'content-range': '*/0' } });
  });
  return { requests, errors };
}

for (const machine of machines) {
  test(`Sales & Support uses the approved inbox from ${machine.name} and preserves the machine`, async ({ page }) => {
    if (machine.id === testbed) await page.setViewportSize({ width: 390, height: 844 });
    const { requests, errors } = await account(page, true);
    await page.goto(`/portal?project=${machine.id}`);
    await admin(page).click();
    await expect(openSales(page)).toContainText('1Open quotes');
    await openSales(page).click();
    await expect(page.getByRole('button', { name: 'Open sales pipeline' })).toContainText('7Open leads');
    await expect(page.getByText('Test quote', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Open sales pipeline' }).click();
    await expect(page.getByRole('heading', { name: 'Sales pipeline', level: 1 })).toBeVisible();
    await expect.poll(() => requests.some(r => r.name === 'crm_leads')).toBe(true);
    await page.goBack();
    await page.reload();
    await expect(page.getByText('Test quote', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Prospects/ }).click();
    await expect(page.getByText('12 contacts · 12 records')).toBeVisible();
    await page.getByRole('button', { name: 'Grant proposals', exact: true }).click();
    await expect(page.getByRole('button', { name: '0 confirmed inclusions' })).toBeVisible();
    await page.getByRole('button', { name: 'Sales & support', exact: true }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete quote request from Example Lab' }).click();
    await expect(page.getByRole('heading', { name: 'Quotes · 0' })).toBeVisible();
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/portal\\?project=${machine.id}$`));
    expect(requests.map(r => r.name)).toEqual(expect.arrayContaining(['quote_requests', 'support_threads', 'support_messages',
      'crm_staff', 'crm_pipeline_summary', 'crm_prospect_page', 'crm_grant_page', 'delete_quote_request']));
    expect([...new Set(requests.map(r => r.project))]).toEqual([inbox]);
    expect(errors).toEqual([]);
  });
}

test('a staff member with viewer access to the machine gets only the sales shortcut', async ({ page }) => {
  const { requests } = await account(page, true, 'viewer');
  await page.goto(`/portal?project=${testbed}`);
  await openSales(page).click();
  await expect(page.getByText('Test quote', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  await expect(openSales(page)).toBeVisible();
  await expect(admin(page)).toHaveCount(0);
  expect([...new Set(requests.map(r => r.project))]).toEqual([inbox]);
});

test('a machine admin without staff approval cannot open the inbox even by direct link', async ({ page }) => {
  const { requests } = await account(page, false);
  await page.goto(`/portal?project=${walker}&view=support&crm=pipeline`);
  await admin(page).click();
  await expect(admin(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(openSales(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Sales pipeline' })).toHaveCount(0);
  expect(requests).toEqual([]);
});
