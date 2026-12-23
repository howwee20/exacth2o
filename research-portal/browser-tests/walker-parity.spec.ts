import { expect, test, type Page } from '@playwright/test';

// A Walker study uses the same page as a Rhee experiment: toolbar, Export, More, pot list with an
// inspector, watering view, history with filters. Its "Entire experiment" is its entire period.
const project = '33333333-3333-4333-8333-333333333331', device = 'balena:a1c4ace2b367fbee8521f1aff6a6329b';
const id = 'bcdb0001-abcd-4000-8000-000000000001', studyId = '5a5a0001-0000-4000-8000-000000000001';
const user = { id, email: 'walker-researcher@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
const hour = 3_600_000, day = 24 * hour;
const shortDay = (ms: number) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/Detroit', month: 'short', day: 'numeric' }).format(ms);

type Options = { heartbeat?: 'online' | 'offline' | 'unknown'; study?: Record<string, unknown>; rulesAdmin?: boolean; potReservations?: unknown[]; linkedControlPlan?: boolean; machineAccess?: boolean };
async function open(page: Page, options: Options = {}) {
  const now = Date.now();
  const started = now - 29 * day;
  const expires = Math.floor(now / 1000) + 3600;
  const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: id, role: 'authenticated', aud: 'authenticated', exp: expires })).toString('base64url')}.test`;
  await page.addInitScript(({ token, user, expires }) => localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token',
    JSON.stringify({ access_token: token, refresh_token: 'test', token_type: 'bearer', expires_in: 3600, expires_at: expires, user })), { token, user, expires });
  const heartbeat = options.heartbeat ?? 'online';
  const publisher = heartbeat === 'unknown' ? {} : { status: 'healthy', last_success_at: new Date(heartbeat === 'online' ? now - 20_000 : now - 5 * hour).toISOString() };
  const status = { project_id: project, device_id: device, observation_only: true, portal_control_available: false, expected_sensor_count: 4, current_sensor_count: 3,
    evidenced_sensor_count: 4, freshness: 'live', overall_status: 'operational', latest_live_reading_at: new Date(now - 60_000).toISOString(), publisher };
  // Pot 53 is silent; pot 54 reports an implausible value.
  const sensors = [1, 2, 3, 4].map(n => ({ source_sensor_id: n, position_number: 50 + n, source_pairing_name: `${50 + n}-X`, display_label: `${50 + n}-X`,
    sensor_key: `D30GQN2${n < 3 ? 'S' : 'F'}:${n}`, board_serial_id: n < 3 ? 'D30GQN2S' : 'D30GQN2F', sensor_address: String(n),
    latest_reading_at: n === 3 ? null : new Date(now - 60_000).toISOString(), latest_calibrated_value: n === 3 ? null : n === 4 ? -3.2 : 18 + n, live_point_count: n === 3 ? 0 : 3 }));
  const study = { id: studyId, project_id: project, device_id: device, name: 'Test', sensor_ids: [1, 2, 3, 4], started_at: new Date(started).toISOString(),
    created_at: new Date(started).toISOString(), created_by: id, plan_version: 2, status: 'active', ended_at: null, recording_state: 'recording', recording_pauses: [], recording_stopped_at: null,
    plan: { mode: 'observation', description: '', assignments: [1, 2, 3, 4].map(n => ({ sensor_id: n, crop: null, treatment: n < 3 ? 'Control' : 'Drought', block: null, substrate: null, notes: null, target_vwc_percent: n < 3 ? 30 : 10 })) },
    ...options.study };
  const live = (windowHours: number) => ({ ...status, sensors, bucket_seconds: windowHours > 72 ? 3600 : 900, point_budget: 288,
    range_start: new Date(now - windowHours * hour).toISOString(), range_end: new Date(now).toISOString(),
    series: sensors.filter(s => s.source_sensor_id !== 3).map(s => ({ source_sensor_id: s.source_sensor_id, display_label: s.display_label, source_pairing_name: s.source_pairing_name,
      position_number: s.position_number, board_serial_id: s.board_serial_id,
      // The week-long window is hourly; the usual one holds the last two hours reading by reading.
      points: (windowHours > 72 ? Array.from({ length: windowHours }, (_, n) => now - (windowHours - n) * hour + 59 * 60_000) : Array.from({ length: 12 }, (_, n) => now - (12 - n) * 10 * 60_000 + 9 * 60_000))
        .map(at => ({ at: new Date(at).toISOString(), average: s.source_sensor_id === 4 ? -3.2 : 18 + s.source_sensor_id, minimum: 0, maximum: 0, sample_count: 1 })) })) });
  const stored: { labels: string[]; starts_at: string | null; ends_at: string }[] = [];
  const calls: string[] = [];
  await page.route('https://*.supabase.co/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    calls.push(path);
    let data: unknown = [];
    if (path === '/auth/v1/user') data = user;
    else if (path === '/rest/v1/walker_researcher_access') data = [{ user_id: id }];
    else if (path === '/rest/v1/portal_access' && options.linkedControlPlan) data = [{project_id:project,email:user.email,role:'researcher',access_scope:'project'}];
    else if (path.endsWith('/walker_live_observation_status')) data = status;
    else if (path === '/rest/v1/walker_portal_experiments') data = [study];
    else if (path.endsWith('/walker_experiment_pot_reservations')) data = options.potReservations ?? [];
    else if (path === '/rest/v1/portal_experiment_catalog' && options.linkedControlPlan) data = [
      {id:studyId,slug:'test-control-plan',name:study.name,mode:'calibration',status:'published_sensing',watering_state:'off',pairing_names:['51-X']},
    ];
    else if (path === '/functions/v1/rhee-discovery' && options.linkedControlPlan) data = {machine:null,run:null};
    else if (path.endsWith('/walker_observation_sensor_metadata')) data = [...sensors, {source_sensor_id:770,position_number:1,source_pairing_name:'1-a',display_label:'1-a',sensor_key:'D30GQN2S:a',board_serial_id:'D30GQN2S',quality_flags:{planning_probe:{board:'D30GQN2P',address:'a',serial:'T12-00163414'}}}];
    else if (path.endsWith('/walker_water_rules_admin')) data = Boolean(options.rulesAdmin);
    else if (path.endsWith('/walker_study_setup_access')) data = { can_edit_any: false, autopair_ready: false, can_open_autopair: Boolean(options.machineAccess), reason: 'Walker Pi records sensors only. Calibration needs the ExactH2O controller service on this Pi and its valve routes confirmed.' };
    else if (path.endsWith('/walker_live_observation_snapshot')) data = live(request.postDataJSON()?.requested_window_hours ?? 72);
    else if (path.endsWith('/walker_latest_recorded_snapshot')) data = live(72);
    else if (path === '/rest/v1/walker_experiment_revisions') data = [
      { version: 2, name: 'Test', sensor_ids: [1, 2, 3, 4], plan: study.plan, recorded_at: new Date(started + 2 * day).toISOString() },
      { version: 1, name: 'Test', sensor_ids: [1, 2, 3, 4], plan: null, recorded_at: new Date(started).toISOString() }];
    else if (path.endsWith('/walker_export_readings')) {
      const body = request.postDataJSON() as { labels: string[]; starts_at: string | null; ends_at: string };
      stored.push({ labels: body.labels, starts_at: body.starts_at, ends_at: body.ends_at });
      // Stored readings exist for one afternoon twenty days ago and for the last day; nothing in between.
      const rows = body.labels.flatMap((label, pot) => [20 * day, 20 * day - hour, 20 * hour, 2 * hour, hour].map((ago, n) => ({ id: pot * 100 + n + 1, event_id: `e-${label}-${n}`,
        pairing_name: label, sensor_key: `D30GQN2S:${label}`, raw_value: 1800 + n, calibrated_value: label === '54-X' ? -3.2 : 22 + n, temperature: 21.5, electrical_conductivity: 0.4,
        device_recorded_at: new Date(now - ago).toISOString(), server_received_at: new Date(now - ago + 5000).toISOString() })));
      const from = body.starts_at ? Date.parse(body.starts_at) : -Infinity;
      data = label53(rows).filter(row => Date.parse(row.device_recorded_at) >= from && Date.parse(row.device_recorded_at) <= Date.parse(body.ends_at))
        .sort((a, b) => Date.parse(b.device_recorded_at) - Date.parse(a.device_recorded_at));
    } else if (/rhee-discovery|experiment-builder|control-command|manual-hold|valve_events/.test(path)) throw Error('Unexpected controller path ' + path);
    else if (path.includes('/rpc/')) data = false;
    await route.fulfill({ json: data });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  return { now, started, stored, calls };
}
// The silent pot has no stored readings either.
const label53 = <T extends { pairing_name: string }>(rows: T[]) => rows.filter(row => row.pairing_name !== '53-X');

test('a Walker study shows its entire period and the standard page', async ({ page }) => {
  const { now, started, stored } = await open(page);
  await page.goto(`/portal?view=walker&study=${studyId}`);
  await expect(page.getByRole('heading', { name: 'Test', exact: true })).toBeVisible();

  // Header: Export beside More; the same More items, names and order as a Rhee experiment.
  const header = page.locator('.px-exp-head .px-toolbar');
  await expect(header.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  await header.locator('.px-more-actions > summary').click();
  await expect(header.locator('.px-menu-panel').locator('a,button')).toHaveText(['History', 'Edit', 'Duplicate', 'Copy link', 'Pause recording', 'Stop', 'Complete']);
  // The lifecycle rows come last, under one rule.
  await expect(header.locator('.px-menu-panel > hr ~ button')).toHaveText(['Pause recording', 'Stop', 'Complete']);
  await header.locator('.px-more-actions > summary').click();

  // No status strip and no last-recorded switch: Rhee has neither.
  await expect(page.getByLabel('Measurement status')).toHaveCount(0);
  await expect(page.getByText('Data details')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /last recorded data/i })).toHaveCount(0);
  // Study freshness is its own short label: the silent pot, counted against this study's pots.
  await expect(page.getByText('3 of 4 pots reporting', { exact: true })).toBeVisible();
  await expect(page.getByText(/Walker Pi (offline|status unavailable)/)).toHaveCount(0);

  // Entire experiment is the entire period: from the study's start, 29 days ago, not 72 hours.
  const labels = page.locator('.chart-bottom-controls .time-range-labels span');
  await expect(page.getByRole('button', { name: 'Entire experiment', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(labels.first()).toContainText(shortDay(started));
  await expect(labels.last()).toContainText(shortDay(now));
  // Stored readings were asked for from the study's start up to where the live window begins.
  await expect.poll(() => stored.some(call => call.labels.length === 4 && call.starts_at !== null && Math.abs(Date.parse(call.starts_at) - started) < 1000)).toBe(true);
  const archiveCalls = stored.filter(call => call.labels.length === 4 && call.starts_at && Date.parse(call.starts_at) < now - 71 * hour);
  expect(archiveCalls.length).toBeGreaterThan(0);
  expect(archiveCalls.every(call => Date.parse(call.ends_at) <= now - 71 * hour)).toBe(true);
  // 14 days selects 14 days.
  await page.getByRole('button', { name: '14d', exact: true }).click();
  await expect(page.getByRole('button', { name: '14d', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(labels.first()).toContainText(shortDay(now - 14 * day));
  await page.getByRole('button', { name: 'Entire experiment', exact: true }).click();

  // Pots: grouped by the study's treatments, labelled by pot number, each with a detail control.
  const pots = page.getByRole('button', { name: 'Pots', exact: true });
  if (await pots.getAttribute('aria-expanded') !== 'true') await pots.click();
  const panel = page.locator('#experiment-pots');
  await expect(panel.locator('.pot-group h3')).toHaveText(['Control', 'Drought']);
  await expect(panel.locator('.pot-toggle .pot-reading b')).toHaveText(['51', '52', '53', '54']);
  await expect(panel.getByText('D30GQN2S')).toHaveCount(0);
  await expect(panel.getByText('52-X')).toHaveCount(0);
  // A value outside 0–100% is flagged on its own pot; a pot without valves is never "Watering off".
  await expect(panel.getByRole('link', { name: 'Inspect Pot 54' })).toHaveAttribute('title', 'Review VWC');
  await expect(panel.getByRole('link', { name: 'Inspect Pot 51' })).toHaveAttribute('title', 'Open Pot 51 details');
  // Clicking the row still shows or hides its trace.
  const row = panel.getByRole('button', { name: /^Pot 51,/ });
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'false');
  await row.click();

  await page.screenshot({ path: test.info().outputPath('walker-study.png'), fullPage: true });
  // The detail control opens the standard pot page, fed from Walker's readings for that pot.
  await panel.getByRole('link', { name: 'Inspect Pot 51' }).click();
  const inspector = page.getByRole('complementary', { name: 'Pot inspector' });
  await expect(inspector.getByRole('heading', { name: 'Pot 51', exact: true })).toBeVisible();
  await expect(inspector.getByText('Last 72 hours')).toBeVisible();
  await expect(inspector.getByText('No valve · reference 30% VWC', { exact: true })).toBeVisible();
  await expect(inspector.getByText(/Watering off/)).toHaveCount(0);
  await expect(inspector.getByRole('group', { name: 'Measure' }).getByRole('button')).toHaveCount(4);
  expect(stored.some(call => call.labels.length === 1 && call.labels[0] === '51-X')).toBe(true);
  await page.screenshot({ path: test.info().outputPath('walker-pot.png'), fullPage: true });
  await inspector.getByRole('button', { name: 'Close pot details' }).click();
  await expect(inspector).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`study=${studyId}$`));

  // Watering: the standard view at zero openings, with one short label.
  await page.getByRole('button', { name: 'Watering', exact: true }).click();
  const watering = page.getByRole('region', { name: 'Watering activity', exact: true });
  await expect(watering.getByText('Openings in range')).toBeVisible();
  await expect(watering.getByText('Latest opening')).toBeVisible();
  await expect(watering.getByRole('heading', { name: 'Individual openings' })).toBeVisible();
  await expect(watering.getByRole('status')).toHaveText('0 openings');
  await expect(page.getByText('No valves on this system', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Watering history is unavailable|moisture readings only/)).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('walker-watering.png'), fullPage: true });
  await page.getByRole('button', { name: 'VWC', exact: true }).click();

  // Export opens on the graph's window, so the CSV, the brief and the graph cover the same period.
  await header.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export experiment' });
  await expect(dialog.getByLabel('Start (UTC)')).toHaveValue(new Date(started).toISOString().slice(0, 16));
  // Walker reports no controller watering state: the brief says so instead of "Off".
  const brief = dialog.frameLocator('iframe');
  await expect(brief.getByRole('columnheader', { name: 'Controller now' })).toBeVisible();
  await expect(brief.getByRole('cell', { name: 'Unavailable', exact: true })).toHaveCount(4);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
});

test('Walker experiment history uses the standard layout and keeps Export in the header', async ({ page }) => {
  await open(page, { study: { recording_state: 'paused', recording_pauses: [{ from: new Date(Date.now() - 3 * hour).toISOString() }] } });
  await page.goto(`/portal?view=walker&study=${studyId}&tab=record`);
  const header = page.locator('.px-exp-head .px-toolbar');
  await expect(header.getByRole('button', { name: 'Export', exact: true })).toBeVisible();
  await expect(header.getByRole('button', { name: 'Back to traces' })).toHaveCount(0);
  const history = page.getByRole('region', { name: 'Experiment history' });
  await expect(history.getByRole('heading', { name: 'Experiment history' })).toBeVisible();
  // The same filters: kind, pot, and 14 to 120 days.
  await expect(history.getByRole('group', { name: 'Days' }).getByRole('button')).toHaveText(['14d', '30d', '60d', '120d']);
  await expect(history.getByLabel('Pot')).toContainText('Pot 51');
  const kinds = history.getByLabel('Show');
  await expect(kinds.locator('option')).toHaveText(['All events', 'Plan', 'Calibration', 'Settings', 'Gaps', 'Watering', 'Notes']);
  await expect(kinds.locator('option', { hasText: 'Plan' })).toBeEnabled();
  await expect(kinds.locator('option', { hasText: 'Gaps' })).toBeEnabled();
  // What this system cannot have stays in its place, off.
  await expect(kinds.locator('option', { hasText: 'Watering' })).toBeDisabled();
  // Within 14 days: the recording change and the silent pot. The plan versions are older.
  await expect(history.getByText('Recording paused')).toBeVisible();
  await expect(history.getByText(/No readings from Pot 53 \(sensor board D30GQN2F\)/)).toBeVisible();
  await expect(history.getByText('Plan version 2')).toHaveCount(0);
  await history.getByRole('button', { name: '30 days', exact: true }).click();
  await expect(history.getByText('Plan version 2')).toBeVisible();
  await expect(history.getByText('Plan version 1 recorded')).toBeVisible();
  await expect(history.getByText('Reading gaps · last 7 days')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('walker-history.png'), fullPage: true });
  // The pot filter narrows the gaps to one pot.
  await history.getByLabel('Pot').selectOption({ label: 'Pot 51' });
  await expect(history.getByText(/No readings from Pot 53/)).toHaveCount(0);
  await expect(history.getByText('Recording paused')).toBeVisible();
  // More goes back to the traces; Export works from here.
  await header.locator('.px-more-actions > summary').click();
  await expect(header.locator('.px-menu-panel').getByRole('link', { name: 'Back to traces' })).toHaveAttribute('href', new RegExp(`view=walker.*study=${studyId}`));
  await header.locator('.px-more-actions > summary').click();
  await header.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export experiment' })).toBeVisible();
});

test('machine state is shown apart from the study and is never guessed', async ({ page }) => {
  await open(page, { heartbeat: 'unknown' });
  await page.goto(`/portal?view=walker&study=${studyId}`);
  await expect(page.getByText('Walker Pi status unavailable', { exact: true })).toBeVisible();
  // With the machine's state unknown, nothing is claimed about which pots are reporting.
  await expect(page.getByText(/pots reporting/)).toHaveCount(0);
});

test('an offline Walker still opens its study from saved data', async ({ page }) => {
  await open(page, { heartbeat: 'offline' });
  await page.goto(`/portal?view=walker&study=${studyId}`);
  await expect(page.getByText(/^Walker Pi offline since /)).toBeVisible();
  await expect(page.getByText(/pots reporting/)).toHaveCount(0);
  await expect(page.locator('.chart-bottom-controls .time-range-labels span').first()).toBeVisible();
  await page.locator('.px-exp-head .px-toolbar').getByRole('button', { name: 'Export', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Export experiment' })).toBeVisible();
});

test('New experiment on Walker opens as a page with the standard sections', async ({ page }) => {
  await open(page);
  await page.goto('/portal?view=new-experiment&project=' + project);
  // A page, not a pop-up.
  await expect(page.getByRole('region', { name: 'New experiment' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // The same pot map as every other system: numbers only, never a sensor letter.
  const potButtons = page.getByRole('region', { name: 'Physical pot map' }).locator('.ac-map-pot');
  await expect(potButtons).toHaveCount(100);
  await expect(potButtons.first()).toHaveAccessibleName('Pot 1, Available');
  expect((await potButtons.allTextContents()).join(' ')).toBe(Array.from({ length: 100 }, (_, n) => n + 1).join(' '));
  await expect(page.locator('.xb-pots')).toHaveCount(0);
  await expect(page.getByText(/candidate probe|Pairing pending/i)).toHaveCount(0);
  await potButtons.first().click();
  await expect(potButtons.first()).toHaveAttribute('aria-pressed', 'true');
  await potButtons.first().click();
  await expect(potButtons.first()).toHaveAttribute('aria-pressed', 'false');
  await expect(potButtons.last()).toHaveAccessibleName('Pot 100, Available');
  await expect(page.getByRole('link', { name: 'Play simulation' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '← Home' })).toBeVisible();
  // Control stays in its place, off: this system has no valves.
  const types = page.getByRole('group', { name: 'Experiment type' });
  await expect(types.getByRole('button')).toHaveText(['Control', 'Calibration', 'Observation']);
  await expect(types.getByRole('button', { name: 'Control' })).toBeDisabled();
  await expect(types.getByRole('button', { name: 'Control' })).toHaveAttribute('title', 'No valves on this system');
  await expect(types.getByRole('button', { name: 'Observation' })).toHaveAttribute('aria-pressed', 'true');
  // Email alerts and Autopair keep their standard places, off, each with a short reason.
  const alerts = page.getByRole('region', { name: 'Email alerts' });
  await expect(alerts.getByText('Not set up')).toBeVisible();
  await expect(alerts.getByRole('checkbox', { name: 'Email alerts' })).toBeDisabled();
  // The same range entry as Rhee: "Add to group" puts a run of pots in the chosen group. Sensors only lists what is recorded for them.
  await expect(page.getByRole('button', {name:'Sensors',exact:true})).toHaveCount(0);
  await page.getByLabel('Pot numbers or range').fill('51-52');
  await page.getByRole('button', { name: 'Add to group', exact: true }).click();
  await page.getByRole('button', {name:'Sensors',exact:true}).click();
  await expect(page.getByLabel('Pot numbers to match')).toHaveCount(0);
  await expect(page.getByRole('region',{name:'Sensor pairing'})).toContainText('Pot 51 · D30GQN2S:1');
  await expect(page.getByRole("region",{name:"Autopair",exact:true})).toHaveCount(0);
  await expect(page.getByText(/controller service on this Pi/)).toHaveCount(0);
  await expect(page.getByText('2 selected · 98 available')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pot 51, Control, selected', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('radio', { name: 'Drought', exact: true }).check();
  await page.getByLabel('Pot numbers or range').fill('52, 54');
  await page.getByRole('button', { name: 'Add to group', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pot 52, Drought, selected', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('3 selected · 97 available')).toBeVisible();
  await page.getByLabel('Pot numbers or range').fill('100');
  await page.getByRole('button', { name: 'Add to group', exact: true }).click();
  await expect(potButtons.last()).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Pot numbers or range').fill('101');
  await page.getByRole('button', { name: 'Add to group', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Enter pots from 1 to 100');
  // Calibration is its own form: the soil calibration section appears, with its reason.
  await expect(page.getByRole('region', { name: 'Soil calibration worksheet' })).toHaveCount(0);
  await types.getByRole('button', { name: 'Calibration' }).click();
  await expect(page.getByRole('region', {name:'Soil calibration worksheet'}).getByLabel('Add calibration probe')).toBeEnabled();
  await expect(page.getByRole('region',{name:'Sensor pairing'})).toContainText('Pot 51 · D30GQN2S:1');
  await page.screenshot({ path: test.info().outputPath('walker-new-experiment.png'), fullPage: true });
});

test('Control on Walker opens the watered setup with the name already typed, and Observation comes back', async ({ page }) => {
  await open(page, { machineAccess: true });
  await page.goto('/portal?view=new-experiment&project=' + project);
  const types = page.getByRole('group', { name: 'Experiment type' });
  await expect(types.getByRole('button', { name: 'Observation' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Experiment name', { exact: true }).fill('Drought trial');
  await expect(types.getByRole('button', { name: 'Control' })).toBeEnabled();
  await types.getByRole('button', { name: 'Control' }).click();
  await expect(page).toHaveURL(/view=new-experiment&project=[0-9a-f-]+&setup=controller&type=control$/);
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('exacth2o:new-experiment-type-switch') ?? 'null')))
    .toMatchObject({ projectId: project, name: 'Drought trial', groups: [{ name: 'Control' }, { name: 'Drought' }] });
  // Calibration and Observation on that form lead back here, with the type chosen.
  await page.goto('/portal?view=walker-new-experiment&type=calibration&project=' + project);
  await expect(page.getByLabel('Experiment name', { exact: true })).toHaveValue('Drought trial');
  await expect(page.getByRole('group', { name: 'Experiment type' }).getByRole('button', { name: 'Calibration' })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => sessionStorage.getItem('exacth2o:new-experiment-type-switch'))).toBeNull();
});

test('Walker shows one linked study and excludes its matched and pending pots in New experiment', async ({ page }) => {
  const { calls } = await open(page, {
    linkedControlPlan: true,
    potReservations: [
      {study_id:studyId,study_name:'Test',pot_number:51,sensor_key:'D30GQN2S:1'},
      {study_id:studyId,study_name:'Test',pot_number:61,sensor_key:null},
    ],
  });
  await page.goto('/portal?project=' + project);
  const tile = page.getByRole('group', {name:'Walker Pi',exact:true});
  await expect.poll(() => calls.includes('/rest/v1/portal_experiment_catalog')).toBe(true);
  const studyLink = tile.getByRole('link', {name:'Test',exact:true});
  await expect(studyLink).toHaveCount(1);
  await expect(studyLink).toHaveAttribute('href', new RegExp(`study=${studyId}`));
  await tile.getByRole('link',{name:'New experiment on Walker Pi'}).click();
  await expect(page.getByText('0 selected · 98 available')).toBeVisible();
  await expect(page.getByText('2 in use')).toBeVisible();
  await expect(page.getByRole('button',{name:'Pot 51, In use by Test'})).toHaveAttribute('aria-disabled','true');
  await expect(page.getByRole('button',{name:'Pot 61, In use by Test'})).toHaveAttribute('aria-disabled','true');
  await page.getByLabel('Pot numbers or range').fill('50-52');
  await page.getByRole('button',{name:'Add to group',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText('Unavailable pots: 51. Edit the range to continue.');
  await page.getByRole('button',{name:'Pot 51, In use by Test'}).click({force:true});
  await page.getByRole('button',{name:'Pot 52, Available',exact:true}).click();
  await expect(page.getByText('1 selected · 97 available')).toBeVisible();
});

test('More on a Walker study has no Create experiment; New experiment is on Home, as on Rhee', async ({ page }) => {
  await open(page);
  await page.goto(`/portal?view=walker&study=${studyId}`);
  await expect(page.getByRole('heading', { name: 'Test', exact: true })).toBeVisible();
  const header = page.locator('.px-exp-head .px-toolbar');
  await header.locator('.px-more-actions > summary').click();
  // The menu is open, and nothing in it starts a new experiment.
  await expect(header.locator('.px-menu-panel').getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
  await expect(header.locator('.px-menu-panel').locator('a,button').filter({ hasText: /create|new experiment/i })).toHaveCount(0);
  await header.locator('.px-more-actions > summary').click();
  // Home is where one starts: Walker's card opens the new-experiment page, not an editor over the study.
  await page.getByRole('link', { name: /Home/ }).click();
  const creation = page.getByRole('group', { name: 'Walker Pi', exact: true }).getByRole('link', { name: 'New experiment on Walker Pi', exact: true });
  await expect(creation).toBeVisible();
  await creation.click();
  await expect(page).toHaveURL(/view=walker-new-experiment/);
  await expect(page.getByRole('region', { name: 'New experiment' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('whole machine stays visible with an active study and shows silent probes', async ({page}) => {
  await open(page, {study:{sensor_ids:[1,2]}});
  await page.goto('/portal');
  const link=page.getByRole('link',{name:'All sensors on Walker Pi'});
  await expect(link).toBeVisible();await link.click();
  await expect(page).toHaveURL(/view=walker-traces/);
  // The page is the standard experiment page; the sensor list sits closed under the graph.
  await expect(page.getByRole('button',{name:'Pots',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'By group'})).toBeVisible();
  const probes=page.getByText(/^4 sensors/);
  await probes.click();
  const inventory=page.getByRole('table',{name:'Sensor status and latest measurements'});
  await expect(inventory.getByRole('row')).toHaveCount(5);
  await expect(inventory.getByRole('row',{name:/Pot 53/})).toContainText('No recent reading');
  await expect(inventory.getByRole('row',{name:/Pot 54/})).toContainText('Reporting');
  await expect(inventory.getByRole('row',{name:/Pot 51/})).toContainText('Test');
  await page.getByLabel('Sensor status filter',{exact:true}).selectOption('quiet');
  await expect(inventory.getByRole('row')).toHaveCount(2);
  await page.reload();await probes.click();await expect(inventory.getByRole('row')).toHaveCount(5);
  await page.setViewportSize({width:390,height:844});
  await expect(page.getByRole('heading',{name:'All sensors'})).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth)).toBeLessThanOrEqual(2);
});
test('study lists a physical pot without claiming an unidentified reading',async({page})=>{
 await open(page,{study:{sensor_ids:[2,3,4],pending_pot_numbers:[51]}});
 await page.goto(`/portal?view=walker&study=${studyId}`);
 await expect(page.getByRole('region',{name:'Study pot roster'})).toHaveCount(0);
 await expect(page.locator('#experiment-pots').getByText('Pot 51 · Awaiting probe ID')).toBeVisible();
 await expect(page.getByRole('link',{name:'Inspect Pot 52'})).toBeVisible();
});
test('physical match feeds its new study pot and leaves the old slot pending',async({page})=>{
 const opened=new Date(Date.now()-180_000).toISOString(),closed=new Date(Date.parse(opened)+7000).toISOString(),seen=new Date(Date.parse(opened)+42_000).toISOString();
 await open(page,{study:{sensor_ids:[2,3,4],pending_pot_numbers:[52],walker_study_probe_matches:[{pot_number:51,source_sensor_id:2,opened_at:opened,closed_at:closed,first_observed_at:seen}]}});
 await page.goto(`/portal?view=walker&study=${studyId}`);
 await expect(page.getByRole('region',{name:'Study pot roster'})).toHaveCount(0);
 await expect(page.locator('#experiment-pots').getByText('Pot 52 · Awaiting probe ID')).toBeVisible();
 await expect(page.locator('#experiment-pots .pot-toggle').filter({hasText:'51'})).toContainText('20');
 await expect(page.getByRole('link',{name:'Inspect Pot 51'})).toBeVisible();
 await page.getByRole('button',{name:'Watering',exact:true}).click();
 await expect(page.getByRole('region',{name:'Watering activity'}).getByRole('status')).toHaveText('1–1 of 1');
});

test("the water-free AutoPair replay runs to the next pot without any control or study writes", async ({page})=>{
  const {calls}=await open(page, {rulesAdmin:true});
  const base=1800000000000,iso=(s:number)=>new Date(base+s*1000).toISOString();
  const archived=(pot:number,wet:string)=>{const row=(key:string,s:number,vwc:number)=>({key,at:iso(s),began:iso(s),vwc,raw:1800+vwc}); return {
    target:{pot},receipt:{status:"closed",startedAt:iso(0),closedAt:iso(7)},window_end:iso(100),
    reporting_before_first_pulse:["mock:X","mock:Y","mock:Z"],reserved_before:[],
    baseline:["mock:X","mock:Y","mock:Z"].flatMap(k=>[-15,-10,-5].map(s=>row(k,s,1))),
    observations:[row(wet,20,4)],accepted_match:{probe:wet,first_observed_at:iso(20),baseline_vwc:1,first_observed_vwc:4}
  }};
  const methods:string[]=[];
  await page.route("**/rest/v1/walker_study_autopair_trials?*",async r=>{
    methods.push(r.request().method());const query=new URL(r.request().url()).searchParams;
    expect(query.get("project_id")).toBe("eq."+project);expect(query.get("device_id")).toBe("eq."+device);
    const listing=query.get("select")==="study_id";
    if(!listing)expect(query.get("study_id")).toBe("eq."+studyId);
    await r.fulfill({json:listing?{study_id:studyId}:[{evidence:archived(51,"mock:X")},{evidence:archived(52,"mock:Y")}]});
  });
  await page.goto("/portal?view=walker-new-experiment&setup=replay");
  await expect(page.getByRole("heading",{name:"AutoPair simulation · Walker Pi"})).toBeVisible(); await page.getByLabel("Data",{exact:true}).selectOption("recorded");
  await page.getByRole("button",{name:"Next · Valve closes"}).click();
  await page.getByRole("button",{name:"Next · First observed rise"}).click();
  await page.getByRole("button",{name:"Next · One-minute recheck"}).click();
  await expect(page.getByRole("status").filter({hasText:"Incomplete fleet check"})).toBeVisible();
  await page.getByLabel("Data",{exact:true}).selectOption("simulation");
  await page.getByRole("button",{name:"Play simulation"}).click();
  await expect(page.getByRole("combobox",{name:"Pot",exact:true})).toHaveValue("1");
  await expect(page.getByRole("status").filter({hasText:"Matched Y"})).toBeVisible();
  expect(methods).toEqual(["GET","GET"]);
  expect(calls.some(path=>/control-command|manual-hold|rhee-discovery|save_walker/.test(path))).toBe(false);
});

test("private six-pot replay preserves the experiment chart and one marker per watering",async({page})=>{
  const fixture=process.env.WALKER_AUTOPAIR_FIXTURE,dir=process.env.WALKER_AUTOPAIR_FRAMES;
  test.skip(!fixture,"Supply the private field archive to replay the real six trials");
  const fs=await import("node:fs/promises");
  const archive=JSON.parse(await fs.readFile(fixture!,"utf8"));
  const {calls}=await open(page, {rulesAdmin:true});
  await page.route("**/rest/v1/walker_study_autopair_trials?*",r=>r.fulfill({json:new URL(r.request().url()).searchParams.get("select")==="study_id"?{study_id:studyId}:archive.map((evidence:unknown)=>({evidence}))}));
  await page.setViewportSize({width:1320,height:860});await page.goto("/portal?view=walker-new-experiment&setup=replay");
  const screen=page.getByRole("region",{name:"Calibration traces"});
  await expect(screen.getByRole("heading",{name:"AutoPair simulation · Walker Pi"})).toBeVisible();
  if(dir)await fs.mkdir(dir,{recursive:true});
  for(let i=0;i<6;i++){
    for(let step=0;step<5;step++){
      if(step)await screen.getByRole("button",{name:/^Next ·/}).click();
      await expect(screen.locator(".trace-time-mark.is-opening")).toHaveCount(i+1);
      await expect(screen.getByRole("group",{name:/Change in VWC \(points\) for 45 sensors/})).toBeVisible();
      if(dir)await screen.screenshot({path:dir+"/pot-"+(51+i)+"-"+step+".png",animations:"disabled"});
    }
    await expect(screen.getByRole("button",{name:new RegExp("Pot "+(51+i)+", paired to")})).toBeVisible();
    if(i<5)await screen.getByRole("button",{name:"Continue simulation"}).click();
  }
  await expect(screen.getByRole("status").filter({hasText:"6/6 paired"})).toBeVisible();
  await screen.getByRole("button",{name:/Pot 51 · .*Simulated watering/}).click();
  await expect(screen.locator(".dt-moment")).toContainText("7.0 s");
  await page.setViewportSize({width:390,height:844});
  await expect.poll(()=>page.evaluate(()=>[...document.querySelectorAll("body *")].filter(el=>el.getBoundingClientRect().right>innerWidth+1 && !el.closest(".ap-pots,[hidden]")).slice(0,12).map(el=>[el.tagName,el.className,el.getBoundingClientRect().right]))).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(calls.some(path=>/control-command|manual-hold|rhee-discovery|save_walker/.test(path))).toBe(false);
});

test("rule review saves an individual decision and never sends a watering command",async({page})=>{
  const {calls}=await open(page);let row:Record<string,unknown>|null=null;
  await page.route("**/rest/v1/rpc/walker_water_rule_catalog",r=>r.fulfill({json:[{group:"Manual watering",rules:[{id:"manual-watering.1",text:"1–60 seconds per outlet."}]}]}));
  await page.route("**/rest/v1/walker_water_rule_reviews?*",async r=>{
    const method=r.request().method();
    if(method==="POST")row=r.request().postDataJSON();
    else if(method==="DELETE")row=null;
    await r.fulfill({json:method==="GET"&&row?[row]:[]});
  });
  await page.goto("/portal?view=walker-new-experiment&setup=rules");
  await expect(page.locator(".wr-review ol > li")).toHaveCount(10);
  await expect(page.getByText("Manual watering",{exact:true})).toHaveCount(0);
  await page.getByRole("link",{name:"Internal reference"}).click();
  await page.getByText("Manual watering",{exact:true}).click();
  const line=page.getByRole("group",{name:"1–60 seconds per outlet."});
  await line.getByRole("button",{name:"Approve",exact:true}).click();await expect(line.getByText("Approved")).toBeVisible();
  await line.getByText("Mark for deletion",{exact:true}).click();await expect(line.getByText("Marked for deletion")).toBeVisible();
  await page.reload();await page.getByText("Manual watering",{exact:true}).click();await expect(line.getByText("Marked for deletion")).toBeVisible();
  await line.getByText("Marked for deletion").click();await expect(line.getByText("Approve",{exact:true})).toBeVisible();
  expect(calls.some(path=>/control-command|manual-hold|rhee-discovery|save_walker/.test(path))).toBe(false);
});

test("a Walker researcher cannot open simulation or watering rules",async({page})=>{
 const {calls}=await open(page);
 await page.goto("/portal?view=walker-new-experiment");
 await expect(page.getByRole("link",{name:"Play simulation"})).toHaveCount(0);
 await page.goto("/portal?view=walker-new-experiment&setup=replay");
 await expect(page.getByRole("region",{name:"New experiment"})).toBeVisible();
 await expect(page.getByRole("heading",{name:/AutoPair simulation/})).toHaveCount(0);
 await expect(page.getByRole("link",{name:"Watering rules"})).toHaveCount(0);
 await page.goto("/portal?view=walker-new-experiment&setup=rules");
 await expect(page.getByRole("alert")).toHaveText("Walker administrator access required.");
 await expect(page.getByRole("button",{name:"Approve"})).toHaveCount(0);
 expect(calls.some(p=>p.endsWith("/walker_water_rule_reviews"))).toBe(false);
});

// A pot that does not pair is flagged with its reason and the simulation goes on to the next pot, as a real run does.
for(const [scenario,reason] of [["none","No VWC rise"],["two","Multiple probes rose"],["missing","Missing reading from"]] as const){
  test("a simulated miss is flagged and the simulation moves on · "+scenario,async({page})=>{
    const fs=await import("node:fs/promises"),file=process.env.WALKER_AUTOPAIR_FIXTURE;
    test.skip(!file,"Private archive required");
    const rows=JSON.parse(await fs.readFile(file!,"utf8"));
    const {calls}=await open(page, {rulesAdmin:true});
    await page.route("**/rest/v1/walker_study_autopair_trials?*",r=>{
      expect(r.request().method()).toBe("GET");
      return r.fulfill({json:new URL(r.request().url()).searchParams.get("select")==="study_id"?{study_id:studyId}:rows.map((evidence:unknown)=>({evidence}))});
    });
    await page.setViewportSize({width:390,height:844});
    await page.goto("/portal?view=walker-new-experiment&setup=replay&case="+scenario+"&at=flagged");
    const progress=page.getByRole("region",{name:"AutoPair progress"});
    const chip=progress.getByRole("button",{name:new RegExp("^Pot 51, flagged, "+reason)});
    await expect(chip).toBeVisible();
    if(scenario==="two")await expect(chip).toHaveAccessibleName(/W and X|X and W/);
    await expect(progress.getByText("0/6 paired")).toBeVisible();
    await expect(progress.getByText("1 flagged")).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/held|stopped|blocked|locked|needs review/i);
    await expect(progress.getByRole("button",{name:/Retry|Resume|Continue with|Test pot|Water pot|Skip/})).toHaveCount(0);
    await expect(page.locator(".trace-time-mark.is-opening")).toHaveCount(1);
    const dir=process.env.WALKER_AUTOPAIR_FRAMES;
    if(dir){await fs.mkdir(dir,{recursive:true});await page.screenshot({path:dir+"/flagged-"+scenario+".png",animations:"disabled"});}
    await page.getByRole("button",{name:"Continue simulation"}).click();
    await expect(page.getByRole("combobox",{name:"Pot",exact:true})).toHaveValue("1");
    await expect(progress.getByRole("button",{name:/^Pot 51, flagged/})).toBeVisible();
    await expect(progress.getByRole("button",{name:"Pot 52, testing now"})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    expect(calls.some(path=>/control-command|manual-hold|rhee-discovery|save_walker/.test(path))).toBe(false);
  });
}

test('a watered Walker experiment draws its targets as adjustable bands, whatever type it was created as', async ({ page }) => {
  await open(page, { linkedControlPlan: true });
  const now = new Date().toISOString();
  const pots = [['51-X', 1, 24], ['52-X', 2, 10]] as const;
  // Created as Calibration, then automatic watering was started: the controller now holds a target for each pot.
  await page.route('**/rest/v1/portal_experiment_catalog*', route => route.fulfill({ json: [{
    id: studyId, slug: 'test-control-plan', name: 'Test', description: '', mode: 'calibration', status: 'active', watering_state: 'controller_managed',
    started_at: new Date(Date.now() - 3 * hour).toISOString(), ended_at: null, current_revision_id: 'rev-1', current_version: 1, pairing_names: pots.map(([name]) => name),
    assignments: pots.map(([name, n, target]) => ({ pairing_name: name, zone: 3, pot_number: 50 + n, target_vwc_percent: target, measurement_interval_minutes: 5 })),
    recording_state: 'recording', recording_pauses: [], recording_stopped_at: null }] }));
  const pairings = pots.map(([name, n, target]) => ({ name, sensorId: n, valveId: n, Sensor: { boardSerialId: 'D30GQN2S', address: String(n) },
    Valve: { relayAddress: '0x20', address: String(n) }, WTCPercentLimit: target, ValveOpenTime: 5000, MeasurementInterval: 300000 }));
  await page.route('**/rest/v1/device_config_state*', route => route.fulfill({ json: { project_id: project, device_id: device, pairings, groups: [], updated_at: now, config_hash: 'test-config' } }));
  await page.route('**/rest/v1/rpc/walker_experiment_watering_status', route => route.fulfill({ json: {
    can_operate: true, experiment_id: studyId, status: 'active', watering_state: 'controller_managed',
    planned_targets: Object.fromEntries(pots.map(([name, , target]) => [name, target])),
    targets: Object.fromEntries(pots.map(([name, , target]) => [name, { vwc: target, open_ms: 5000 }])) } }));
  // The controller's own log of valve openings is the watering history, as it is on every machine.
  const opened = new Date(Date.now() - 20 * 60_000).toISOString();
  await page.route('**/rest/v1/valve_events*', route => route.fulfill({ json: [1, 2].map(n => ({ id: n, event_id: `live-device:walker:${n}`, project_id: project, device_id: device,
    pairing_name: '51-X', valve_key: '0x20:1', source_valve_id: 1, action: 'open', duration_ms: 5000, reason: null,
    device_recorded_at: new Date(Date.parse(opened) + n * 60_000).toISOString(), server_received_at: new Date(Date.parse(opened) + n * 60_000).toISOString() })) }));
  const writes: string[] = [];
  page.on('request', request => { if (request.url().includes('/functions/v1/experiment-builder')) writes.push(request.postDataJSON()?.action); });
  await page.goto(`/portal?view=walker&project=${project}&study=${studyId}`);
  const layer = page.locator('.px-target-layer');
  await expect(layer.locator('.px-tband')).toHaveCount(2);
  await expect(layer.getByRole('slider', { name: /target$/ })).toHaveCount(2);
  // A pill opens the same editor as on every machine, and nothing is sent until a change is reviewed and confirmed.
  await layer.locator('.px-tpill').first().click();
  await expect(page.getByLabel('Target percent')).toHaveValue('24');
  await page.keyboard.press('Escape');
  // Watering lists each recorded opening.
  await page.getByRole('button', { name: 'Watering', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Watering activity' }).locator('.watering-log-row')).toHaveCount(2);
  expect(writes).toEqual([]);
});

test('a Walker researcher can use the existing watering dialog on a study they do not own', async ({ page }) => {
  await open(page, { study: { created_by: '00000000-1111-4000-8000-000000000001' } });
  let watering = false;
  const applied: string[] = [];
  await page.route('**/rest/v1/rpc/walker_experiment_watering_status', route =>
    route.fulfill({ json: {
      can_operate: true, experiment_id: studyId, status: 'active',
      watering_state: watering ? 'controller_managed' : 'off',
      targets: watering ? { '51-X': { vwc: 24, open_ms: 7000 } } : {},
    } })
  );
  await page.route('**/functions/v1/experiment-builder', async route => {
    const body = route.request().postDataJSON();
    expect(body.project_id).toBe(project);
    expect(body.experiment_id).toBe(studyId);
    if (body.action === 'watering_apply') {
      expect(body.confirm).toBe(true);
      expect(body.review_token).toBe('reviewed');
      applied.push(body.watering_action);
      watering = body.watering_action === 'start_watering';
      if (watering) expect(body.targets['51-X']).toBe(24);
      return route.fulfill({ json: { experiment_id: studyId, status: 'applied', command_count: 3 } });
    }
    expect(body.action).toBe('watering_preflight');
    const starting = body.watering_action === 'start_watering';
    return route.fulfill({ json: {
      experiment_id: studyId, experiment_name: 'Test', watering_action: body.watering_action, can_apply: true,
      reason: '', command_count: 3, controller_pauses: true, watering_changes: true, recording_stops: false,
      watering_after: starting ? 'on' : 'off', review_token: 'reviewed',
      pots: [{ pairing_name:'51-X',pot_number:51, watering_before:watering, watering_after:starting,
        target_before: watering ? 24 : null, target_after: starting ? body.targets?.['51-X'] ?? 25 : null,
        planned_target:25, valve_open_seconds:7, changes:true, sensor:'matched' }],
    } });
  });
  await page.goto(`/portal?view=walker&study=${studyId}`);
  await page.getByRole('button', { name:'Start automatic watering', exact:true }).click();
  const dialog=page.getByRole('dialog',{name:'Start automatic watering'});
  await expect(dialog.getByLabel('Target for pot 51')).toHaveValue('25');
  await dialog.getByLabel('Target for pot 51').fill('24');
  await dialog.getByLabel('Target for pot 51').press('Tab');
  await dialog.getByRole('button',{name:'Start automatic watering',exact:true}).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button',{name:'Stop automatic watering',exact:true}).click();
  await page.getByRole('dialog',{name:'Stop automatic watering'}).getByRole('button',{name:'Stop automatic watering'}).click();
  await expect(page.getByRole('button',{name:'Start automatic watering',exact:true})).toBeVisible();
  expect(applied).toEqual(['start_watering','stop_watering']);
});
