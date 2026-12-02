import { expect, test } from '@playwright/test';

test('Walker invite opens only the observation workspace after signup and on refresh', async ({ page }) => {
  const id = 'bcdb0001-abcd-4000-8000-000000000001';
  const email = 'walker-researcher@example.invalid';
  const user = { id, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
  const expires = Math.floor(Date.now() / 1000) + 3600;
  const claims = Buffer.from(JSON.stringify({ sub: id, aud: 'authenticated', role: 'authenticated', exp: expires })).toString('base64url');
  const session = { access_token: 'eyJhbGciOiJIUzI1NiJ9.' + claims + '.test', refresh_token: 'fixture', expires_in: 3600, expires_at: expires, token_type: 'bearer', user };
  let accepted = false;
  const status = { project_id: '33333333-3333-4333-8333-333333333331', device_id: 'balena:a1c4ace2b367fbee8521f1aff6a6329b', observation_only: true, portal_control_available: false, expected_sensor_count: 100, current_sensor_count: 1, evidenced_sensor_count: 1, freshness: 'live', overall_status: 'operational', publisher: {} };
  await page.route('https://*.supabase.co/**', async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown = [];
    if (path === '/functions/v1/accept-invite') {
      expect(route.request().postDataJSON()).toMatchObject({ email, token: 'walker-test-invite', termsAccepted: true });
      accepted = true;
      data = { ok: true, projectId: status.project_id, session };
    } else if (path === '/auth/v1/user') data = user;
    else if (path === '/rest/v1/walker_researcher_access') data = accepted ? [{ user_id: id }] : [];
    else if (path.endsWith('/walker_live_observation_status')) data = status;
    else if (path.endsWith('/walker_live_observation_snapshot')) data = { ...status, sensors: [], series: [], bucket_seconds: 900 };
    else if (path.includes('/rpc/')) data = false;
    await route.fulfill({ json: data });
  });
  await page.goto('/portal.html?invite=walker-test-invite');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill('local-only-test-password');
  await page.getByRole('button', { name: 'Software Access Terms' }).click();
  await page.locator('.portal-terms-scroll').press('End');
  await page.getByRole('button', { name: 'I agree' }).click();
  await page.getByRole('button', { name: 'Accept Invite' }).click();
  await expect(page.locator('.px-system-tile-name')).toHaveText(['Walker Pi']);
  await page.getByRole('link', { name: 'Open Walker Pi' }).click();
  await expect(page.getByRole('heading', { name: 'Walker Pi', exact: true })).toBeVisible();
  await page.reload();
  await page.locator('.px-more-actions > summary').click();
  await expect(page.getByRole('button', { name: 'Create experiment on Walker Pi' })).toBeVisible();
  await page.locator('.px-more-actions > summary').click();
  await page.getByRole('button', {name:'Pots', exact:true}).click();
  await expect(page.getByRole('button', {name:'Show all', exact:true})).toBeVisible();
  await expect(page.getByText('Saved views', {exact:true})).toBeVisible();
  await expect(page.getByText('Calibration & AutoPair', {exact:true})).toHaveCount(0);
  await page.goto('/portal?view=controller');
  await expect(page.locator('.px-system-tile-name')).toHaveText(['Walker Pi']);
});
