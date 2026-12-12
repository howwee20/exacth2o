import { expect, test, type Page, type Route } from '@playwright/test';

const project = '22222222-2222-4222-8222-222222222222';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const now = Date.now();
const iso = (offset: number) => new Date(now + offset).toISOString();
const user = { id: userId, email: 'test@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: iso(-86_400_000) };

async function signIn(page: Page) {
  const payload = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(now / 1000) + 3600 })).toString('base64url');
  await page.addInitScript(({ token, user }) => {
    localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
  }, { token: `eyJhbGciOiJIUzI1NiJ9.${payload}.test`, user });
}
const fulfill = (route: Route, data: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: JSON.stringify(data) });
const more = (page: Page) => page.locator('.px-more-actions > summary');
const menu = (page: Page, name: string | RegExp) => page.locator('.px-more-actions').getByRole('button', { name, exact: true });
/** Every row of More, in order. */
const rows = (page: Page) => page.locator('.px-more-actions .px-menu-panel').locator('a,button');
/** The lifecycle rows: what More lists last, under its rule. */
const lifecycle = (page: Page) => page.locator('.px-more-actions .px-menu-panel > hr ~ button');
/** Watering has no Pause row in More, in any form. "Pause recording" is a different row. */
const pauseRow = /^Pause( ·.*)?$/;
const pairing = (name: string, n: number, limit = -1000) => ({ name, sensorId: n, valveId: n, Sensor: { boardSerialId: 'test-sensor', address: String(n) }, Valve: { relayAddress: 'test-relay', address: String(n) }, WTCPercentLimit: limit, ValveOpenTime: 2000, MeasurementInterval: 60000 });

test('recording can be paused and resumed without touching watering, Stop ends watering and recording in one review, and an archived link opens its record', async ({ page }) => {
  await signIn(page);
  // Pausing and resuming recording change the experiment's record only. Nothing they do may reach a controller.
  // Stop is the one way left to end recording: it is reviewed, and ends watering with it.
  const recording: { recording_state: string; recording_pauses: { from: string; to?: string }[]; recording_stopped_at: string | null } = { recording_state: 'recording', recording_pauses: [], recording_stopped_at: null };
  const watering = { on: true };
  const actions: string[] = [];
  const writes: string[] = [];
  const stops: string[] = [];
  const row = (id: string, name: string, status: string) => ({ id: `${id}-id`, slug: id, name, mode: 'controlled', status, watering_state: status === 'active' && watering.on ? 'controller_managed' : 'off',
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
    else if (url.pathname.endsWith('/device_config_state')) data = url.searchParams.get('select') === '*' ? { pairings: [pairing('Zone1-Pot1', 1)], groups: [], updated_at: iso(0), config_hash: 'test-config' } : [];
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
    } else if (url.pathname.endsWith('/functions/v1/experiment-builder')) {
      // The only reviewed change in this test is Stop.
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({ project_id: project, experiment_id: 'pan-id', watering_action: 'stop' });
      stops.push(body.action);
      const changes = watering.on;
      if (body.action === 'watering_preflight') data = { experiment_id: 'pan-id', experiment_slug: 'pan', experiment_name: 'Huiqiao Pan experiment', watering_action: 'stop', can_apply: true, reason: '',
        command_count: changes ? 1 : 0, controller_pauses: changes, watering_changes: changes, recording_stops: recording.recording_state !== 'stopped', watering_after: 'off', review_token: 'stop-token',
        pots: [{ pairing_name: 'Zone1-Pot1', pot_number: 1, watering_before: watering.on, target_before: watering.on ? 30 : null, watering_after: false, target_after: null, planned_target: 30,
          valve_open_seconds: 2, changes, sensor: 'matched' }] };
      else {
        // Only the reviewed plan is applied. It ends watering and recording together.
        expect(body).toMatchObject({ action: 'watering_apply', confirm: true, review_token: 'stop-token' });
        watering.on = false; recording.recording_state = 'stopped'; recording.recording_stopped_at = iso(0);
        data = { experiment_id: 'pan-id', command_count: changes ? 1 : 0, status: 'applied', recording_state: 'stopped' };
      }
    } else if (url.pathname.includes('/rpc/')) data = false;
    await fulfill(route, data);
  });
  await page.goto('/portal?experiment=pan');
  await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment' })).toBeVisible();
  await more(page).click();
  // Stop is the lifecycle action. The recording-only ones carry "recording" in their names, and watering has no Pause here.
  await expect(menu(page, pauseRow)).toHaveCount(0);
  await expect(menu(page, 'Resume')).toHaveCount(0);
  await expect(menu(page, 'Stop recording')).toHaveCount(0);
  await expect(menu(page, 'Stop')).toBeEnabled();
  await expect(menu(page, 'Resume recording')).toHaveCount(0);
  await menu(page, 'Pause recording').click();
  // The line states the watering as it is: recording paused, the pots still watered.
  await expect(page.getByText(/^Recording paused since .* · watering on$/)).toBeVisible();
  await more(page).click();
  await expect(menu(page, 'Pause recording')).toHaveCount(0);
  await menu(page, 'Resume recording').click();
  await expect(page.getByText(/^Recording paused/)).toHaveCount(0);
  // Pausing and resuming recording wrote nothing but the record.
  expect(actions).toEqual(['pause', 'resume']);
  expect(writes).toEqual([]);
  // Stop: the one row that ends recording. It is reviewed first, and says it ends watering too.
  await more(page).click();
  await menu(page, 'Stop').click();
  const review = page.getByRole('dialog', { name: 'Stop', exact: true });
  await expect(review.getByText('Huiqiao Pan experiment')).toBeVisible();
  await expect(review.getByRole('list', { name: 'What changes' }).getByRole('listitem'))
    .toHaveText(['Watering off · 1 pot', 'Recording stops · cannot be resumed', 'Pots stay reserved until Complete', '1 pot changes on the controller', 'Shared controller pauses while settings apply']);
  // Nothing is applied until it is confirmed.
  expect(stops).toEqual(['watering_preflight']);
  expect(recording.recording_state).toBe('recording');
  await review.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(review).toHaveCount(0);
  await expect(page.getByText(/^Stopped .* · watering off$/)).toBeVisible();
  await more(page).click();
  // A stopped record cannot be paused or resumed, and with watering off there is nothing left to stop. Complete remains.
  await expect(menu(page, 'Pause recording')).toHaveCount(0);
  await expect(menu(page, 'Resume recording')).toHaveCount(0);
  await expect(menu(page, 'Stop recording')).toHaveCount(0);
  await expect(menu(page, 'Stop')).toHaveCount(0);
  await expect(menu(page, 'Complete')).toBeVisible();
  await expect(menu(page, 'Archive')).toHaveCount(0);
  // Stop went through the review alone: the recording-only path was not used for it, and nothing else was written.
  expect(actions).toEqual(['pause', 'resume']);
  expect(stops).toEqual(['watering_preflight', 'watering_apply']);
  expect(writes).toEqual(['/functions/v1/experiment-builder', '/functions/v1/experiment-builder']);
  writes.length = 0;

  // Watering started again on a record that has stopped: recording stays stopped, and Stop is back to end the watering.
  watering.on = true;
  await page.reload();
  await expect(page.getByText(/^Recording stopped .* · watering on$/)).toBeVisible();
  await more(page).click();
  await expect(menu(page, 'Pause recording')).toHaveCount(0);
  await expect(menu(page, 'Resume recording')).toHaveCount(0);
  await expect(menu(page, 'Stop')).toBeEnabled();
  await expect(menu(page, 'Complete')).toBeVisible();

  // A saved link to an archived experiment opens its record, read only, with a way to restore it.
  await page.goto('/portal?experiment=old-study');
  await expect(page.getByRole('heading', { name: 'Old study' })).toBeVisible();
  await expect(page.getByText(/^Archived · completed .* · watering off · read only$/)).toBeVisible();
  await expect(page.getByRole('button', { name: /automatic watering/ })).toHaveCount(0);
  await more(page).click();
  await expect(menu(page, 'Restore')).toBeVisible();
  await expect(menu(page, 'Edit')).toHaveCount(0);
  await expect(menu(page, 'Archive')).toHaveCount(0);
  await expect(menu(page, 'Pause recording')).toHaveCount(0);
  await expect(menu(page, 'Stop')).toHaveCount(0);
  await expect(menu(page, 'Complete')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('watering starts, stops, starts again, resumes from an earlier pause and stops through a review, and a restored record stays completed and found in the archive', async ({ page }) => {
  await signIn(page);
  // "Calibration Test": twelve pots, watering off. Pots 1-7 have a measured sensor match, 8-12 were assigned by order.
  const pots = Array.from({ length: 12 }, (_, index) => `Zone1-Pot${index + 1}`);
  const study = { status: 'active', watering: false, target: null as number | null, pulse: 2, paused_at: null as string | null, kept: null as number | null,
    recording_state: 'recording', recording_stopped_at: null as string | null, ended_at: null as string | null };
  const sent: { action: string; watering_action?: string; lifecycle_action?: string; targets?: Record<string, number | null>; pulse_seconds?: number }[] = [];
  const forbidden: string[] = [];
  let token = 0;
  const catalogRow = () => ({ id: 'cal-id', slug: 'calibration-test', name: 'Calibration Test', description: '', mode: 'calibration', status: study.status,
    watering_state: study.watering ? 'controller_managed' : 'off', started_at: iso(-3_600_000), ended_at: study.ended_at, current_revision_id: 'rev-1', current_version: 1,
    pairing_names: pots, assignments: pots.map((name, index) => ({ pairing_name: name, zone: 1, pot_number: index + 1, target_vwc_percent: study.target, measurement_interval_minutes: 1 })),
    recording_state: study.recording_state, recording_pauses: [], recording_stopped_at: study.recording_stopped_at });
  const reviewFor = (action: string, targets?: Record<string, number | null>, pulseSeconds?: number) => {
    const pulse = action === 'start_watering' && pulseSeconds != null ? pulseSeconds : study.pulse;
    const target = action === 'resume' ? study.kept : action === 'start_watering' ? (targets ? targets[pots[0]] ?? null : study.target) : null;
    const on = action === 'start_watering' || action === 'resume' ? target != null : false;
    const changes = on !== study.watering || (on && (target !== study.target || pulse !== study.pulse));
    const reason = action === 'start_watering' && !on ? 'Set a target' : action === 'start_watering' && !changes ? 'Watering already on' : action === 'stop_watering' && !study.watering ? 'Watering already off'
      : action === 'pause' && !study.watering ? 'Watering off' : action === 'resume' && !study.paused_at ? 'Not paused' : '';
    return { experiment_id: 'cal-id', experiment_slug: 'calibration-test', experiment_name: 'Calibration Test', watering_action: action, can_apply: !reason, reason,
      command_count: changes ? 3 : 0, controller_pauses: changes, watering_changes: changes, recording_stops: action === 'stop' && study.recording_state !== 'stopped',
      watering_after: on ? 'on' : 'off', review_token: `token-${++token}`,
      pots: pots.map((name, index) => ({ pairing_name: name, pot_number: index + 1, watering_before: study.watering, target_before: study.watering ? study.target : null,
        watering_after: on, target_after: on ? target : null, planned_target: action === 'start_watering' && targets ? targets[name] ?? null : study.target ?? study.kept,
        valve_open_seconds: pulse, changes, sensor: index < 7 ? 'matched' : 'by_order' })) };
  };
  await page.route('https://*.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const post = route.request().method() === 'POST';
    let data: unknown = [];
    if (url.pathname === '/auth/v1/user') data = user;
    else if (url.pathname.endsWith('/portal_access')) data = [{ project_id: project, role: 'researcher', access_scope: 'project', email: user.email, created_at: iso(-86_400_000) }];
    else if (url.pathname.endsWith('/projects')) data = [{ id: project, name: 'Rhee Lab' }];
    else if (url.pathname.endsWith('/devices')) data = [{ id: 'main-device' }];
    else if (url.pathname.endsWith('/device_config_state')) data = url.searchParams.get('select') === '*'
      ? { pairings: pots.map((name, index) => pairing(name, index + 1, study.watering && study.target != null ? study.target : -1000)), groups: [], updated_at: iso(0), config_hash: 'test-config' } : [];
    else if (url.pathname.endsWith('/latest_device_state') || url.pathname.endsWith('/device_runtime_state')) data = null;
    else if (url.pathname.endsWith('/portal_experiment_catalog')) data = study.status === 'archived' ? [] : [catalogRow()];
    else if (url.pathname.endsWith('/portal_experiment_archive')) data = study.status === 'archived' && url.searchParams.get('slug') === 'eq.calibration-test' ? [catalogRow()] : [];
    else if (url.pathname.endsWith('/portal_experiment_lifecycle')) {
      // Two reads use this view: which experiments are paused, and the system's finished experiments for its archive.
      data = url.searchParams.get('select')?.includes('pot_count')
        ? (['completed', 'archived'].includes(study.status) ? [{ id: 'cal-id', slug: 'calibration-test', name: 'Calibration Test', status: study.status, ended_at: study.ended_at, pot_count: 12 }] : [])
        : study.paused_at ? [{ id: 'cal-id', watering_paused_at: study.paused_at }] : [];
    } else if (url.pathname.endsWith('/experiment_assignments')) data = pots.map(name => ({ pairing_name: name }));
    else if (url.pathname.endsWith('/sensor_readings')) {
      data = url.searchParams.has('pairing_name') ? [1, 2, 3].map((n) => ({ id: n, event_id: `live-device:${n}`, pairing_name: 'Zone1-Pot1', sensor_key: 'test-sensor:1', raw_value: 30 + n, calibrated_value: 30 + n,
        temperature: null, electrical_conductivity: null, device_recorded_at: iso(-n * 60_000), server_received_at: iso(-n * 60_000) }))
        : url.searchParams.get('select') === 'id, server_received_at' ? [{ id: 1, server_received_at: iso(0) }] : [];
    } else if (url.pathname.endsWith('/functions/v1/experiment-builder')) {
      const body = route.request().postDataJSON();
      sent.push({ action: body.action, watering_action: body.watering_action, lifecycle_action: body.lifecycle_action, targets: body.targets, pulse_seconds: body.pulse_seconds });
      expect(body.project_id).toBe(project);
      if (body.action === 'watering_preflight') { expect(body.experiment_id).toBe('cal-id'); data = reviewFor(body.watering_action, body.targets, body.pulse_seconds); }
      else if (body.action === 'watering_apply') {
        // Only the plan that was just reviewed is applied.
        expect(body).toMatchObject({ experiment_id: 'cal-id', confirm: true, review_token: `token-${token}` });
        const reviewed = reviewFor(body.watering_action, body.targets, body.pulse_seconds);
        if (body.watering_action === 'start_watering') { study.watering = true; study.target = body.targets[pots[0]]; study.pulse = body.pulse_seconds ?? study.pulse; study.paused_at = null; study.kept = null; }
        else if (body.watering_action === 'pause') { study.kept = study.target; study.watering = false; study.paused_at = iso(0); }
        else if (body.watering_action === 'resume') { study.watering = true; study.target = study.kept; study.paused_at = null; study.kept = null; }
        else { study.watering = false; study.paused_at = null; if (body.watering_action === 'stop') { study.recording_state = 'stopped'; study.recording_stopped_at = iso(0); } }
        data = { experiment_id: 'cal-id', command_count: reviewed.command_count, status: 'applied', recording_state: study.recording_state };
      } else if (body.action === 'lifecycle_preflight') {
        const watering = study.watering ? 'Watering on · stop it first' : '';
        data = { experiment_id: 'cal-id', experiment_slug: 'calibration-test', experiment_name: 'Calibration Test', lifecycle_action: body.lifecycle_action,
          can_apply: body.lifecycle_action === 'restore' ? study.status === 'archived' : !watering, reason: body.lifecycle_action === 'restore' ? '' : watering, review_token: 'lifecycle-token', ended_at: study.ended_at };
      } else if (body.action === 'lifecycle_apply') {
        expect(body).toMatchObject({ confirm: true, review_token: 'lifecycle-token', experiment_id: 'cal-id' });
        // Complete records the end time. Restore keeps it and returns the record to completed history.
        if (body.lifecycle_action === 'complete') { study.status = 'completed'; study.ended_at = iso(0); study.recording_state = 'stopped'; study.recording_stopped_at ??= iso(0); }
        else study.status = 'completed';
        data = { experiment_id: 'cal-id', experiment_slug: 'calibration-test', status: 'completed', lifecycle_action: body.lifecycle_action };
      } else if (body.action === 'archive_preflight') data = { experiment_id: 'cal-id', experiment_slug: 'calibration-test', experiment_name: 'Calibration Test', review_token: 'archive-token', can_archive: !study.watering, reason: '' };
      else if (body.action === 'archive') { study.status = 'archived'; data = { experiment_id: 'cal-id', experiment_slug: 'calibration-test', experiment_name: 'Calibration Test', status: 'archived', history_preserved: true }; }
    } else if (post && /create-control-command|manual-hold|rhee-discovery/.test(url.pathname) && route.request().postDataJSON()?.action !== 'status') forbidden.push(url.pathname);
    else if (url.pathname.includes('/rpc/')) data = false;
    await fulfill(route, data);
  });

  await page.goto('/portal?experiment=calibration-test');
  await expect(page.getByRole('heading', { name: 'Calibration Test' })).toBeVisible();
  // One obvious control, beside Export. Watering is off, so it offers to start.
  const start = page.locator('.px-exp-head').getByRole('button', { name: 'Start automatic watering', exact: true });
  await expect(start).toBeEnabled();
  // It fits a phone beside Export without sideways scrolling.
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(start).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 720 });
  // More lists only what can be used: no Pause for watering, and no Resume or Archive on an experiment that is running.
  await more(page).click();
  await expect(menu(page, pauseRow)).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Pause recording', 'Stop', 'Complete']);
  await more(page).click();
  await start.click();
  const startReview = page.getByRole('dialog', { name: 'Start automatic watering' });
  // No target is planned yet, so nothing can start, and the review says why in a label.
  await expect(startReview.getByRole('alert')).toHaveText('Set a target');
  await expect(startReview.getByRole('button', { name: 'Start automatic watering', exact: true })).toBeDisabled();
  // Every pot is listed with how its sensor was assigned.
  await expect(startReview.locator('tbody tr')).toHaveCount(12);
  await expect(startReview.locator('tbody tr td:last-child')).toHaveText([...Array(7).fill('Matched'), ...Array(5).fill('By order')]);
  await expect(startReview.getByText('5 sensors not matched by a measured response')).toBeVisible();
  await startReview.getByRole('spinbutton', { name: 'Target for all pots' }).fill('30');
  await startReview.getByRole('spinbutton', { name: 'Target for all pots' }).press('Enter');
  await expect(startReview.getByRole('spinbutton', { name: 'Target for pot 12' })).toHaveValue('30');
  await expect(startReview.getByRole('list', { name: 'What changes' }).getByRole('listitem'))
    .toHaveText(['Watering on · 12 of 12 pots', '12 pots change on the controller', 'Shared controller pauses while settings apply']);
  expect(sent.filter(item => item.action === 'watering_apply')).toEqual([]);
  await startReview.getByRole('button', { name: 'Start automatic watering', exact: true }).click();
  await expect(startReview).toHaveCount(0);
  expect(sent.at(-1)).toMatchObject({ action: 'watering_apply', watering_action: 'start_watering', targets: Object.fromEntries(pots.map(name => [name, 30])) });
  // The control now follows the real state.
  const stopWatering = page.locator('.px-exp-head').getByRole('button', { name: 'Stop automatic watering', exact: true });
  await expect(stopWatering).toBeEnabled();

  // Watering settings: the same review on an experiment that is watering, to change how long each watering runs.
  await more(page).click();
  await menu(page, 'Watering settings').click();
  const settingsReview = page.getByRole('dialog', { name: 'Watering settings' });
  const pulse = settingsReview.getByRole('spinbutton', { name: 'Pulse, seconds' });
  await expect(pulse).toHaveValue('2');
  // Nothing has changed yet, so there is nothing to apply and no warning.
  await expect(settingsReview.getByRole('alert')).toHaveCount(0);
  await expect(settingsReview.getByRole('button', { name: 'Apply', exact: true })).toBeDisabled();
  await pulse.fill('1.5');
  await pulse.press('Enter');
  await expect(settingsReview.locator('tbody tr').first().locator('td').nth(3)).toHaveText('1.5 s');
  await expect(settingsReview.getByRole('spinbutton', { name: 'Target for pot 12' })).toHaveValue('30');
  await settingsReview.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(settingsReview).toHaveCount(0);
  expect(sent.at(-1)).toMatchObject({ action: 'watering_apply', watering_action: 'start_watering', pulse_seconds: 1.5, targets: Object.fromEntries(pots.map(name => [name, 30])) });
  await expect(stopWatering).toBeEnabled();

  // More, in order: History, the experiment's own rows, Copy link, then the lifecycle rows under one rule.
  await more(page).click();
  await expect(rows(page)).toHaveText(['History', 'Edit', 'Settings', 'Watering settings', 'Duplicate', 'Copy link', 'Pause recording', 'Stop', 'Complete']);
  await expect(page.locator('.px-more-actions .px-menu-panel > hr')).toHaveCount(1);
  await expect(lifecycle(page)).toHaveText(['Pause recording', 'Stop', 'Complete']);
  await more(page).click();

  // Watering off, by pointer: More has no Pause, so it is the button beside Export, through the same review. Recording continues.
  await stopWatering.click();
  const offReview = page.getByRole('dialog', { name: 'Stop automatic watering' });
  await expect(offReview.getByRole('list', { name: 'What changes' }).getByRole('listitem'))
    .toHaveText(['Watering off · 12 pots', '12 pots change on the controller', 'Shared controller pauses while settings apply']);
  await expect(offReview.locator('tbody tr').first().locator('td')).toHaveText(['1', '30%', 'Off', '1.5 s', 'Matched']);
  await offReview.getByRole('button', { name: 'Stop automatic watering', exact: true }).click();
  await expect(offReview).toHaveCount(0);
  expect(sent.at(-1)).toMatchObject({ action: 'watering_apply', watering_action: 'stop_watering' });
  await expect(start).toBeEnabled();
  // Recording went on, and watering that was stopped this way is not a pause: there is nothing to resume.
  expect(study.recording_state).toBe('recording');
  await expect(page.getByText(/^(Paused|Stopped|Recording (paused|stopped))/)).toHaveCount(0);
  await more(page).click();
  await expect(lifecycle(page)).toHaveText(['Pause recording', 'Stop', 'Complete']);
  await more(page).click();

  // Watering on again, by keyboard: the same button, with the targets and pulse it had.
  await start.focus();
  await page.keyboard.press('Enter');
  const againReview = page.getByRole('dialog', { name: 'Start automatic watering' });
  await expect(againReview.getByRole('spinbutton', { name: 'Target for pot 1', exact: true })).toHaveValue('30');
  await expect(againReview.getByRole('spinbutton', { name: 'Pulse, seconds' })).toHaveValue('1.5');
  await expect(againReview.getByRole('list', { name: 'What changes' }).getByRole('listitem'))
    .toHaveText(['Watering on · 12 of 12 pots', '12 pots change on the controller', 'Shared controller pauses while settings apply']);
  await againReview.getByRole('button', { name: 'Start automatic watering', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(againReview).toHaveCount(0);
  expect(sent.at(-1)).toMatchObject({ action: 'watering_apply', watering_action: 'start_watering', pulse_seconds: 1.5, targets: Object.fromEntries(pots.map(name => [name, 30])) });
  await expect(stopWatering).toBeEnabled();

  // An experiment paused earlier: the server still keeps a pause, though More no longer offers one. The record here is
  // set as the server leaves it after a pause, and the page is read again.
  study.kept = study.target; study.watering = false; study.paused_at = iso(0);
  await page.reload();
  await expect(page.getByText(/^Paused .* · watering off · recording$/)).toBeVisible();
  await expect(start).toBeEnabled();

  // Resume, by keyboard: listed first, and only now that the experiment is paused.
  await more(page).focus();
  await page.keyboard.press('Enter');
  await expect(menu(page, pauseRow)).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Resume', 'Pause recording', 'Stop', 'Complete']);
  await menu(page, 'Resume').focus();
  await page.keyboard.press('Enter');
  const resumeReview = page.getByRole('dialog', { name: 'Resume' });
  await expect(resumeReview.locator('tbody tr').first().locator('td')).toHaveText(['1', 'Off', '30%', '1.5 s', 'Matched']);
  await resumeReview.getByRole('button', { name: 'Resume', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Paused/)).toHaveCount(0);
  await expect(stopWatering).toBeEnabled();
  expect(sent.at(-1)).toMatchObject({ action: 'watering_apply', watering_action: 'resume' });

  // Completing is refused while the pots are watered, in a short label. Resume left the list with the pause.
  await more(page).click();
  await expect(lifecycle(page)).toHaveText(['Pause recording', 'Stop', 'Complete']);
  await menu(page, 'Complete').click();
  const refused = page.getByRole('dialog', { name: 'Complete experiment' });
  await expect(refused.getByText('Active · watering on · recording')).toBeVisible();
  await expect(refused.getByText('Watering on · stop it first · no change')).toBeVisible();
  await refused.getByRole('button', { name: 'Close' }).click();

  // Stop, by keyboard: watering off and recording ended, in one review.
  await more(page).focus();
  await page.keyboard.press('Enter');
  await menu(page, 'Stop').focus();
  await page.keyboard.press('Enter');
  const stopReview = page.getByRole('dialog', { name: 'Stop', exact: true });
  await expect(stopReview.getByRole('list', { name: 'What changes' }).getByRole('listitem'))
    .toHaveText(['Watering off · 12 pots', 'Recording stops · cannot be resumed', 'Pots stay reserved until Complete', '12 pots change on the controller', 'Shared controller pauses while settings apply']);
  await stopReview.getByRole('button', { name: 'Stop', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Stopped .* · watering off$/)).toBeVisible();
  await more(page).click();
  await expect(menu(page, 'Stop')).toHaveCount(0);
  await expect(menu(page, 'Stop recording')).toHaveCount(0);
  // Archive follows Complete: it is not offered yet.
  await expect(lifecycle(page)).toHaveText(['Complete']);

  // Complete, then Archive.
  await menu(page, 'Complete').click();
  const complete = page.getByRole('dialog', { name: 'Complete experiment' });
  await expect(complete.getByRole('list', { name: 'What changes' }).getByRole('listitem')).toHaveText(['Frees the pots', 'Recording ends', 'Record kept, read only']);
  await complete.getByRole('checkbox').check();
  await complete.getByRole('button', { name: 'Complete', exact: true }).click();
  await expect(complete.getByText('Completed · pots released · read only')).toBeVisible();
  await complete.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText(/^Completed .* · watering off · read only$/)).toBeVisible();
  const completedAt = study.ended_at;
  expect(completedAt).not.toBeNull();
  await expect(page.locator('.px-exp-head').getByRole('button', { name: /automatic watering/ })).toHaveCount(0);
  await more(page).click();
  await expect(menu(page, 'Edit')).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Archive']);
  await menu(page, 'Archive').click();
  const archive = page.getByRole('dialog', { name: 'Archive experiment' });
  await archive.getByRole('checkbox').check();
  await archive.getByRole('button', { name: 'Archive', exact: true }).click();
  await archive.getByRole('button', { name: 'Done', exact: true }).click();

  // The archived record left Home's list and is found in the system's Archive, by keyboard.
  await expect(page.getByRole('group', { name: 'Rhee Lab' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Calibration Test', exact: true })).toHaveCount(0);
  const archiveToggle = page.locator('.px-home-archive > summary');
  // The Archive appears once the systems have reported; a key pressed before that reaches nothing.
  await expect(archiveToggle).toBeVisible();
  await archiveToggle.focus();
  await page.keyboard.press('Enter');
  const archived = page.getByRole('link', { name: /^Calibration Test, Archived · .* · 12 pots$/ });
  await expect(archived).toBeVisible();
  await archived.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Calibration Test' })).toBeVisible();
  await expect(page.getByText(/^Archived · completed .* · watering off · read only$/)).toBeVisible();
  // It can be exported from there.
  await page.locator('.px-exp-head').getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export experiment' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Export experiment' }).getByRole('button', { name: 'Close' }).click();

  // Restore returns it to completed history: same completion time, still read only, watering not restarted.
  await more(page).click();
  await expect(lifecycle(page)).toHaveText(['Restore']);
  await menu(page, 'Restore').click();
  const restore = page.getByRole('dialog', { name: 'Restore experiment' });
  await expect(restore.getByRole('list', { name: 'What changes' }).getByRole('listitem')).toHaveText(['Returns to completed history', 'Completion time kept', 'Pots stay released', 'Watering not restarted']);
  await restore.getByRole('checkbox').check();
  await restore.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(restore.getByText('Completed · read only · watering not restarted')).toBeVisible();
  await restore.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText(/^Completed .* · watering off · read only$/)).toBeVisible();
  expect(study).toMatchObject({ status: 'completed', ended_at: completedAt, watering: false, recording_state: 'stopped' });
  await expect(page.locator('.px-exp-head').getByRole('button', { name: /automatic watering/ })).toHaveCount(0);
  await more(page).click();
  await expect(menu(page, 'Edit')).toHaveCount(0);
  // Archive is all that is left: nothing to resume, stop or complete on a completed record.
  await expect(lifecycle(page)).toHaveText(['Archive']);

  // Restoring asked for no watering change, and the browser never queued a controller command itself.
  // No pause was sent: the page has no way to ask for one.
  expect(sent.filter(item => item.action === 'watering_apply').map(item => item.watering_action))
    .toEqual(['start_watering', 'start_watering', 'stop_watering', 'start_watering', 'resume', 'stop']);
  expect(sent.some(item => item.watering_action === 'pause')).toBe(false);
  expect(sent.filter(item => item.action === 'lifecycle_apply').map(item => item.lifecycle_action)).toEqual(['complete', 'restore']);
  expect(forbidden).toEqual([]);

  // The completed record is still in the archive list, and the page fits a phone.
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto('/portal');
  await page.locator('.px-home-archive > summary').click();
  await expect(page.getByRole('link', { name: /^Calibration Test, Completed · .* · 12 pots$/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('Walker has the same lifecycle with no valves, by pointer and by keyboard, and leaves a study on the same probes alone', async ({ page }) => {
  await signIn(page);
  const walker = { project_id: '33333333-3333-4333-8333-333333333331', device_id: 'balena:a1c4ace2b367fbee8521f1aff6a6329b' };
  const status = { ...walker, observation_only: true, portal_control_available: false, expected_sensor_count: 2, current_sensor_count: 2, evidenced_sensor_count: 2,
    latest_live_reading_at: iso(0), publisher_seen_at: iso(0), publisher_reachable: true };
  const sensors = [1, 2].map(n => ({ source_sensor_id: n, position_number: n, source_pairing_name: 'P' + n, display_label: 'Pot ' + n, sensor_key: 'SIM:' + n, board_serial_id: 'SIM',
    latest_reading_at: iso(0), latest_calibrated_value: 18, live_point_count: 1 }));
  const make = (id: string, name: string, sensor_ids: number[]) => ({ id, ...walker, name, sensor_ids, started_at: iso(-3_600_000), created_at: iso(-3_600_000), created_by: userId, plan: null, plan_version: 0,
    status: 'active', ended_at: null as string | null, recording_state: 'recording', recording_pauses: [] as { from: string; to?: string }[], recording_stopped_at: null as string | null });
  // Two studies on the same probes.
  const first = make('aaaaaaaa-0000-4000-8000-00000000000a', 'Shared probes A', [1, 2]);
  const second = make('aaaaaaaa-0000-4000-8000-00000000000b', 'Shared probes B', [2]);
  const untouched = JSON.stringify(second);
  const actions: string[] = [];
  await page.route('https://*.supabase.co/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    let data: unknown = [];
    if (path === '/auth/v1/user') data = user;
    else if (path === '/rest/v1/walker_researcher_access') data = [{ user_id: userId }];
    else if (path.endsWith('/walker_live_observation_status')) data = status;
    else if (path === '/rest/v1/walker_portal_experiments') { const id = url.searchParams.get('id')?.replace('eq.', ''); data = [first, second].filter(item => !id || item.id === id); }
    else if (path.endsWith('/walker_observation_sensor_metadata')) data = sensors;
    else if (path.endsWith('/walker_experiment_pot_reservations')) data = [];
    else if (path.endsWith('/walker_study_setup_access')) data = { can_edit_any: false, autopair_ready: false, reason: 'Walker needs confirmed valve routes.' };
    else if (path.endsWith('/walker_live_observation_snapshot')) data = { ...status, sensors, series: sensors.map(s => ({ source_sensor_id: s.source_sensor_id, points: [{ at: iso(-60_000), average: 18 }] })),
      range_start: iso(-3_600_000), range_end: iso(0), bucket_seconds: 900 };
    else if (path.endsWith('/rpc/set_walker_study_state')) {
      const body = route.request().postDataJSON();
      expect(body.study_id).toBe(first.id);
      actions.push(body.requested_action);
      if (body.requested_action === 'pause') { first.recording_state = 'paused'; first.recording_pauses = [{ from: iso(0) }]; }
      else if (body.requested_action === 'resume') { first.recording_state = 'recording'; first.recording_pauses = [{ from: iso(-1000), to: iso(0) }]; }
      else if (body.requested_action === 'stop') { first.recording_state = 'stopped'; first.recording_stopped_at = iso(0); }
      else if (body.requested_action === 'complete') { first.status = 'completed'; first.ended_at = iso(0); first.recording_state = 'stopped'; first.recording_stopped_at ??= iso(0); }
      else if (body.requested_action === 'archive') first.status = 'archived';
      else if (body.requested_action === 'restore') first.status = 'completed';
      data = first;
    }
    // Walker has no command path. Anything that would reach a controller fails the test.
    else if (/rhee-discovery|experiment-builder|control-command|manual-hold/.test(path)) throw Error('Unexpected controller path ' + path);
    else if (path.includes('/rpc/')) data = false;
    await route.fulfill({ json: data });
  });
  await page.goto(`/portal?view=walker&study=${first.id}`);
  await expect(page.getByRole('heading', { name: 'Shared probes A' })).toBeVisible();
  // The standard layout, with the reason watering is unavailable.
  await expect(page.locator('.px-exp-head').getByRole('button', { name: 'Start automatic watering · Unavailable in portal' })).toBeDisabled();
  await more(page).click();
  // The same lifecycle rows as a system with valves. There is no watering to pause or resume here, so neither is listed.
  await expect(menu(page, pauseRow)).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Pause recording', 'Stop', 'Complete']);
  // Recording-only pause and resume, by pointer.
  await menu(page, 'Pause recording').click();
  await expect(page.getByText(/^Recording paused since [^·]*$/)).toBeVisible();
  await more(page).click();
  await menu(page, 'Resume recording').click();
  await expect(page.getByText(/^Recording paused/)).toHaveCount(0);
  // Stop, by pointer: a dialog that says what it does here, and stays until it is saved.
  await more(page).click();
  await menu(page, 'Stop').click();
  const stop = page.getByRole('dialog', { name: 'Stop', exact: true });
  await expect(stop.getByRole('listitem')).toHaveText(['Recording stops', 'Cannot be resumed']);
  await stop.getByRole('button', { name: 'Cancel' }).click();
  expect(actions).toEqual(['pause', 'resume']);
  await more(page).click();
  await menu(page, 'Stop').click();
  await stop.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(stop).toHaveCount(0);
  await expect(page.getByText(/^Recording stopped [^·]*$/)).toBeVisible();
  // Complete, by keyboard: the same dialog opens.
  await more(page).focus();
  await page.keyboard.press('Enter');
  await expect(menu(page, 'Stop')).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Complete']);
  await menu(page, 'Complete').focus();
  await page.keyboard.press('Enter');
  const complete = page.getByRole('dialog', { name: 'Complete experiment' });
  await expect(complete.getByRole('listitem')).toHaveText(['Recording ends', 'Record kept, read only', 'No more edits']);
  await complete.getByRole('button', { name: 'Complete', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Completed .* · read only$/)).toBeVisible();
  const completedAt = first.ended_at;
  // Archive, by pointer.
  await more(page).click();
  await expect(menu(page, 'Edit')).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Archive']);
  await menu(page, 'Archive').click();
  await page.getByRole('dialog', { name: 'Archive experiment' }).getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(page.getByText(/^Archived · completed .* · read only$/)).toBeVisible();

  // Found again from Home, in Walker's own archive, and exported from its record.
  await page.goto('/portal');
  const tile = page.getByRole('group', { name: 'Walker Pi' });
  await expect(tile.getByRole('link', { name: 'Shared probes B', exact: true })).toBeVisible();
  await expect(tile.getByRole('link', { name: 'Shared probes A', exact: true })).toHaveCount(0);
  await page.locator('.px-home-archive > summary').click();
  await page.getByRole('region', { name: 'Walker Pi archive' }).getByRole('link', { name: /^Shared probes A, Archived · .* · 2 pots$/ }).click();
  await expect(page.getByRole('heading', { name: 'Shared probes A' })).toBeVisible();
  await expect(page.locator('.px-exp-head').getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  // Restore, by keyboard: back to completed, read only, with its completion time.
  await more(page).focus();
  await page.keyboard.press('Enter');
  await expect(lifecycle(page)).toHaveText(['Restore']);
  await menu(page, 'Restore').focus();
  await page.keyboard.press('Enter');
  const restore = page.getByRole('dialog', { name: 'Restore experiment' });
  await expect(restore.getByRole('listitem')).toHaveText(['Returns to completed history', 'Completion time kept', 'Read only']);
  await restore.getByRole('button', { name: 'Restore', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/^Completed .* · read only$/)).toBeVisible();
  await more(page).click();
  await expect(menu(page, 'Edit')).toHaveCount(0);
  await expect(lifecycle(page)).toHaveText(['Archive']);
  expect(actions).toEqual(['pause', 'resume', 'stop', 'complete', 'archive', 'restore']);
  expect(first).toMatchObject({ status: 'completed', ended_at: completedAt, recording_state: 'stopped' });
  // The other study on the same probes was never touched.
  expect(JSON.stringify(second)).toBe(untouched);
});
