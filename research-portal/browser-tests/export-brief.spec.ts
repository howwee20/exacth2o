import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const project = '22222222-2222-4222-8222-222222222222';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

// A study like Rhee's "Calibration Test": watering off, its plan saved twice, one reading a hair
// below zero. The brief must read as a short record, on a phone, in print and as downloaded.
test('the export brief of a watering-off study is short, exact and downloads as shown', async ({ page }) => {
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const user = { id: userId, email: 'test@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: iso(-86_400_000) };
  const payload = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })).toString('base64url');
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
  }, { token: `eyJhbGciOiJIUzI1NiJ9.${payload}.test`, user });
  const writes: string[] = [];
  const study = { id: 'cal-id', current_revision_id: 'rev-2', current_version: 2, slug: 'cal', name: 'Calibration Test', description: '', mode: 'calibration', status: 'active', watering_state: 'off',
    started_at: iso(-3_600_000), ended_at: null, pairing_names: ['Zone1-Pot12'], recording_state: 'recording', recording_pauses: [], recording_stopped_at: null,
    assignments: [{ pairing_name: 'Zone1-Pot12', zone: 1, pot_number: 12, treatment: 'reference', target_vwc_percent: 30, measurement_interval_minutes: 10 }],
    current_spec: { name: 'Calibration Test', mode: 'calibration', assignments: [{ pairing_name: 'Zone1-Pot12', watering_enabled: false, target_vwc_percent: 30 }] } };
  const audit = (id: string, event_type: string, plan_id: string, at: number, command_count?: number) =>
    ({ id, event_type, revision_id: 'rev-2', details: { plan_id, ...(command_count == null ? {} : { command_count }) }, created_at: iso(at), actor_id: userId });
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
  await page.route('https://*.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const statusRead = url.pathname.endsWith('/rhee-discovery') && route.request().postDataJSON()?.action === 'status';
    if (route.request().method() !== 'GET' && route.request().method() !== 'HEAD' && !statusRead && !url.pathname.includes('/rpc/')) writes.push(url.pathname);
    let data: unknown = [];
    if (url.pathname === '/auth/v1/user') data = user;
    else if (url.pathname.endsWith('/portal_access')) data = [{ project_id: project, role: 'researcher', access_scope: 'project', email: user.email, created_at: iso(-86_400_000) }];
    else if (url.pathname.endsWith('/projects')) data = [{ id: project, name: 'Rhee Lab' }];
    else if (url.pathname.endsWith('/devices')) data = [{ id: 'main-device' }];
    else if (url.pathname.endsWith('/device_config_state')) data = url.searchParams.get('select') === '*' ? { pairings: [{ name: 'Zone1-Pot12', sensorId: 12, valveId: 12, Sensor: { boardSerialId: 'test-sensor', address: '1' }, Valve: { relayAddress: 'test-relay', address: '1' }, WTCPercentLimit: -1000, ValveOpenTime: 2000, MeasurementInterval: 600000 }], groups: [], updated_at: iso(0), config_hash: 'test-config' } : [];
    else if (url.pathname.endsWith('/latest_device_state') || url.pathname.endsWith('/device_runtime_state') || url.pathname.endsWith('/portal_experiment_views')) data = null;
    else if (url.pathname.endsWith('/portal_experiment_catalog')) data = [study];
    else if (url.pathname.endsWith('/experiment_assignments')) data = [{ revision_id: 'rev-2', pairing_name: 'Zone1-Pot12', pot_number: 12, treatment: 'reference', target_vwc_percent: 30, calibration_name_snapshot: null, sensor_key_snapshot: 'test-sensor:1', valve_key_snapshot: null }];
    else if (url.pathname.endsWith('/experiment_revisions')) data = [{ id: 'rev-2', version: 2, source: 'manual', created_at: iso(-3_000_000), created_by: userId }];
    else if (url.pathname.endsWith('/experiment_audit_events')) data = [audit('a1', 'activation_requested', 'plan-1', -2_900_000, 3), audit('a2', 'activation_succeeded', 'plan-1', -2_800_000), audit('a3', 'activation_requested', 'plan-2', -1_800_000, 3)];
    else if (url.pathname.endsWith('/experiment_control_plans')) data = [{ id: 'plan-1', final_watering_state: 'off' }, { id: 'plan-2', final_watering_state: 'off' }];
    else if (url.pathname.endsWith('/sensor_readings')) {
      data = url.searchParams.has('pairing_name') || url.searchParams.has('sensor_key') ? [[1, 31.2], [2, -0.04], [3, 30.6]].map(([n, value]) => ({ id: n, event_id: `live-device:${n}`, pairing_name: 'Zone1-Pot12', sensor_key: 'test-sensor:1', raw_value: 2000 + n, calibrated_value: value,
        temperature: null, electrical_conductivity: null, device_recorded_at: iso(-n * 600_000), server_received_at: iso(-n * 600_000 + 2000) }))
        : url.searchParams.get('select') === 'id, server_received_at' ? [{ id: 1, server_received_at: iso(0) }] : [];
    } else if (url.pathname.endsWith('/rpc/portal_reading_gaps')) data = [];
    else if (url.pathname.includes('/rpc/')) data = false;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: JSON.stringify(data) });
  });

  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto('/portal?experiment=cal');
  await expect(page.getByRole('heading', { name: 'Calibration Test' })).toBeVisible();
  await page.getByRole('button', { name: 'Export', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Export experiment' });
  await expect(dialog.getByText('Calibration Test · 3 readings · UTC')).toBeVisible();
  // Phone width: neither the page nor the dialog scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  expect(await dialog.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

  await page.screenshot({ path: test.info().outputPath('export-dialog-phone.png') });
  const brief = page.frameLocator('iframe[title="Experiment brief preview"]');
  await expect(brief.locator('header').getByText('1 pot', { exact: true })).toBeVisible();
  await expect(brief.getByText('1 pot in the plan', { exact: true })).toBeVisible();
  await expect(brief.getByText('3 readings', { exact: true })).toBeVisible();
  await expect(brief.getByText('1 reading outside 0–100% VWC · pot 12', { exact: true })).toBeVisible();
  await expect(brief.getByText('Plan revision 2 · controller values as of export', { exact: true })).toBeVisible();
  // Plan watering is one column, not a note on every row.
  await expect(brief.getByRole('columnheader', { name: 'Plan watering', exact: true })).toBeVisible();
  await expect(brief.getByText('Plan watering off')).toHaveCount(0);
  // The plan was sent to the controller twice. Both entries stay, and neither claims watering.
  await expect(brief.getByRole('heading', { name: 'Plan sent to controller · watering off', exact: true })).toHaveCount(2);
  await expect(brief.getByRole('heading', { name: 'Controller applied plan · watering off', exact: true })).toHaveCount(1);
  await expect(brief.getByText(/Watering activat/)).toHaveCount(0);
  await expect(brief.getByText('3 controller commands', { exact: true })).toHaveCount(2);
  const shown = await brief.locator('body').innerText();
  expect(shown).not.toContain('-0.0%');
  expect(shown).not.toMatch(/\b1 (readings|pots|labels|openings)\b/);
  for (const removed of ['not necessarily the complete experiment', 'Each line is one pot', 'All timestamps use UTC', 'Valve openings are controller records', 'quality_note column for each reading'])
    expect(shown).not.toContain(removed);
  expect(shown).toMatch(/Generated \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC\s*$/);

  // The saved files are what the preview shows.
  const [briefFile] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Save brief', exact: true }).click()]);
  expect(briefFile.suggestedFilename()).toMatch(/^exacth2o-cal-\d{4}-\d{2}-\d{2}-brief\.html$/);
  const saved = readFileSync(await briefFile.path(), 'utf8');
  expect(saved).toContain('1 reading outside 0–100% VWC · pot 12');
  expect(saved).toContain('<th>Plan watering</th>');
  expect(saved).not.toContain('-0.0%');
  const [csvFile] = await Promise.all([page.waitForEvent('download'), dialog.getByRole('button', { name: 'Readings CSV', exact: true }).click()]);
  const csv = readFileSync(await csvFile.path(), 'utf8').split('\r\n');
  expect(csv).toHaveLength(4);
  // The CSV keeps the value exactly as recorded.
  expect(csv.some(row => row.includes(',-0.04,'))).toBe(true);
  expect(writes).toEqual([]);

  // Print / PDF: the saved brief fits a phone screen and prints to a page.
  const printed = await page.context().newPage();
  await printed.setViewportSize({ width: 375, height: 760 });
  await printed.setContent(saved);
  expect(await printed.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await printed.screenshot({ path: test.info().outputPath('brief-phone.png'), fullPage: true });
  await printed.emulateMedia({ media: 'print' });
  expect(await printed.evaluate(() => getComputedStyle(document.querySelector('main')!).maxWidth)).toBe('none');
  const pdf = await printed.pdf({ format: 'Letter' });
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  await printed.close();
});
