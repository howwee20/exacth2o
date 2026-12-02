import { expect, test } from '@playwright/test';

const project = '22222222-2222-4222-8222-222222222222';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

test('recording can be paused, resumed and stopped without touching watering, and an archived link opens its record', async ({ page }) => {
  const now = Date.now();
  const iso = (offset: number) => new Date(now + offset).toISOString();
  const user = { id: userId, email: 'test@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: iso(-86_400_000) };
  const payload = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })).toString('base64url');
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
  }, { token: `eyJhbGciOiJIUzI1NiJ9.${payload}.test`, user });
  // Pausing, resuming and stopping change the experiment's record only. Nothing here may reach a controller.
  const recording: { recording_state: string; recording_pauses: { from: string; to?: string }[]; recording_stopped_at: string | null } = { recording_state: 'recording', recording_pauses: [], recording_stopped_at: null };
  const actions: string[] = [];
  const writes: string[] = [];
  const row = (id: string, name: string, status: string) => ({ id: `${id}-id`, slug: id, name, mode: 'controlled', status, watering_state: status === 'active' ? 'controller_managed' : 'off',
    started_at: iso(-3_600_000), ended_at: status === 'active' ? null : iso(-600_000), pairing_names: ['Zone1-Pot1'], assignments: [{ pairing_name: 'Zone1-Pot1', zone: 1, pot_number: 1, measurement_interval_minutes: 1 }],
    ...(status === 'active' ? recording : { recording_state: 'recording', recording_pauses: [], recording_stopped_at: null }) });
  await page.route('https://*.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const statusRead = url.pathname.endsWith('/rhee-discovery') && route.request().postDataJSON()?.action === 'status';
    if (route.request().method() === 'POST' && !statusRead && !url.pathname.includes('/rpc/')) writes.push(url.pathname);
    let data: unknown = [];
    if (url.pathname === '/auth/v1/user') data = user;
    else if (url.pathname.endsWith('/portal_access')) data = [{ project_id: project, role: 'researcher', access_scope: 'project', email: user.email, created_at: iso(-86_400_000) }];
    else if (url.pathname.endsWith('/projects')) data = [{ id: project, name: 'Rhee Lab' }];
    else if (url.pathname.endsWith('/devices')) data = [{ id: 'main-device' }];
    else if (url.pathname.endsWith('/device_config_state')) data = url.searchParams.get('select') === '*' ? { pairings: [{ name: 'Zone1-Pot1', sensorId: 1, valveId: 1, Sensor: { boardSerialId: 'test-sensor', address: '1' }, Valve: { relayAddress: 'test-relay', address: '1' }, WTCPercentLimit: -1000, ValveOpenTime: 2000, MeasurementInterval: 60000 }], groups: [], updated_at: iso(0), config_hash: 'test-config' } : [];
    else if (url.pathname.endsWith('/latest_device_state') || url.pathname.endsWith('/device_runtime_state')) data = null;
    else if (url.pathname.endsWith('/portal_experiment_catalog')) data = [row('pan', 'Huiqiao Pan experiment', 'active')];
    else if (url.pathname.endsWith('/portal_experiment_archive')) data = url.searchParams.get('slug') === 'eq.old-study' ? [row('old-study', 'Old study', 'archived')] : [];
    else if (url.pathname.endsWith('/experiment_assignments')) data = [{ pairing_name: 'Zone1-Pot1' }];
    else if (url.pathname.endsWith('/sensor_readings')) {
      data = url.searchParams.has('pairing_name') ? [1, 2, 3].map((n) => ({ id: n, event_id: `live-device:${n}`, pairing_name: 'Zone1-Pot1', sensor_key: 'test-sensor:1', raw_value: 30 + n, calibrated_value: 30 + n,
        temperature: null, electrical_conductivity: null, device_recorded_at: iso(-n * 60_000), server_received_at: iso(-n * 60_000) }))
        : url.searchParams.get('select') === 'id, server_received_at' ? [{ id: 1, server_received_at: iso(0) }] : [];
    } else if (url.pathname.endsWith('/rpc/set_experiment_recording')) {
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ requested_project_id: project, requested_experiment_id: 'pan-id' });
      actions.push(body.requested_action);
      if (body.requested_action === 'pause') { recording.recording_state = 'paused'; recording.recording_pauses = [{ from: iso(0) }]; }
      else if (body.requested_action === 'resume') { recording.recording_state = 'recording'; recording.recording_pauses = [{ from: iso(-1000), to: iso(0) }]; }
      else { recording.recording_state = 'stopped'; recording.recording_stopped_at = iso(0); }
      data = [{ experiment_id: 'pan-id', experiment_slug: 'pan', state: recording.recording_state }];
    } else if (url.pathname.includes('/rpc/')) data = false;
    await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: JSON.stringify(data) });
  });
  await page.goto('/portal?experiment=pan');
  await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment' })).toBeVisible();
  const more = page.locator('.px-more-actions > summary');
  const menu = (name: string) => page.locator('.px-more-actions').getByRole('button', { name, exact: true });
  await more.click();
  await expect(menu('Resume recording')).toHaveCount(0);
  await menu('Pause recording').click();
  await expect(page.getByText(/^Recording paused since .* · watering unchanged$/)).toBeVisible();
  await more.click();
  await expect(menu('Pause recording')).toHaveCount(0);
  await menu('Resume recording').click();
  await expect(page.getByText(/^Recording paused/)).toHaveCount(0);
  await more.click();
  await menu('Stop recording').click();
  const review = page.getByRole('dialog', { name: 'Stop recording' });
  await expect(review.getByText('The pots stay reserved until the experiment is completed.', { exact: false })).toBeVisible();
  expect(actions).toEqual(['pause', 'resume']);
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Stop recording', exact: true }).click();
  await review.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText(/^Recording stopped .* · watering unchanged$/)).toBeVisible();
  await more.click();
  // A stopped record cannot be paused or resumed. It can still be completed, which is what frees its pots.
  await expect(menu('Pause recording')).toHaveCount(0);
  await expect(menu('Resume recording')).toHaveCount(0);
  await expect(menu('Stop recording')).toHaveCount(0);
  await expect(menu('Complete experiment')).toBeVisible();
  expect(actions).toEqual(['pause', 'resume', 'stop']);
  expect(writes).toEqual([]);

  // A saved link to an archived experiment opens its record, read only, with a way to restore it.
  await page.goto('/portal?experiment=old-study');
  await expect(page.getByRole('heading', { name: 'Old study' })).toBeVisible();
  await expect(page.getByText('Archived · read only')).toBeVisible();
  await more.click();
  await expect(menu('Restore experiment')).toBeVisible();
  await expect(menu('Edit experiment')).toHaveCount(0);
  await expect(menu('Archive experiment')).toHaveCount(0);
  await expect(menu('Pause recording')).toHaveCount(0);
  expect(writes).toEqual([]);
});
