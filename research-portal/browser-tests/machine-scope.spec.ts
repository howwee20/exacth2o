import { expect, test, type Page } from '@playwright/test';

// Find pot lists every system the account can open, the one on screen first. The pot panel and every valve control
// still belong to the machine on screen: a pot of another system opens on its own page.
// Dec 2 audit, finding 01: on Walker Pi, Find pot → 96 opened Rhee's pot 96 (valve 0x20 channel 38)
// with an enabled Hold to water. Finding 21: the testbed alone had a header Water button, enabled while offline.
// Every backend here is a test double. No hold is ever pressed.
const rhee = { project: '22222222-2222-4222-8222-222222222222', device: '3100e37ee3205651fe3dd86dafd4dc0c', name: 'Rhee Lab' };
const bench = { project: 'ef09cfa5-2efe-49bb-b628-3272300092f7', device: 'a3aff410ae08406cbf6a3545df4c7472', name: '4 Pot Testbed' };
const walker = { project: '33333333-3333-4333-8333-333333333331', device: 'balena:a1c4ace2b367fbee8521f1aff6a6329b' };
const user = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
type Hold = { action: string; projectId: string; deviceId: string; destination?: { kind: string; potNumber?: number; expected?: { relayAddress: number; channel: number } } };

const reported = (name: string, sensor: string, relay: string, channel: number, watering: boolean, id: number) => ({
  name, sensorId: id, valveId: 1000 + id, Sensor: { boardSerialId: sensor.split(':')[0], address: sensor.split(':')[1] },
  Valve: { relayAddress: relay, address: String(channel) }, WTCPercentLimit: watering ? 35 : -999999, ValveOpenTime: watering ? 4000 : 0, MeasurementInterval: 600000,
});

async function open(page: Page, machine: typeof rhee, options: { online: boolean; path: string }) {
  const now = Date.now(), iso = (offset = 0) => new Date(now + offset).toISOString();
  const exp = Math.floor(now / 1000) + 3600;
  const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: user.id, role: 'authenticated', aud: 'authenticated', exp })).toString('base64url')}.test`;
  await page.addInitScript(({ token, user, exp }) => localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })), { token, user, exp });
  const isRhee = machine.project === rhee.project;
  // Rhee: Pan's pot 65 on 0x20 channel 17. Its pot 96 has a valve (0x20 channel 38) and no sensor.
  const pairings = isRhee ? [reported('Huiqiao-Zone3-Pot65', 'D30GQN2E:O', '0x20', 17, true, 65)] : [reported('Sensor One', 'D30GQN2Q:1', '0x20', 1, false, 1)];
  const config = { project_id: machine.project, device_id: machine.device, pairings, sensors: [], valves: [{ relayAddress: '0x20', address: '17' }, { relayAddress: '0x20', address: '38' }],
    board_config: [{ address: '0x24' }, { address: '0x20' }], calibrations: [], groups: [], observed_at: iso(), updated_at: iso(), config_hash: 'scope-test' };
  const study = isRhee
    ? { id: 'fc188542-e070-48a2-8da4-57fea6ef3130', slug: 'pan', name: 'Huiqiao Pan experiment', mode: 'controlled', status: 'active', watering_state: 'controller_managed', started_at: iso(-86_400_000), pairing_names: ['Huiqiao-Zone3-Pot65'],
      assignments: [{ pairing_name: 'Huiqiao-Zone3-Pot65', zone: 3, pot_number: 65, sensor_key_snapshot: 'D30GQN2E:O', valve_key_snapshot: '0x20:17', measurement_interval_minutes: 10 }] }
    : { id: 'bench-id', slug: 'four-pot-testbed', name: 'Four-Pot Testbed', mode: 'observation', status: 'active', watering_state: 'off', started_at: iso(-86_400_000), pairing_names: ['Sensor One'],
      assignments: [{ pairing_name: 'Sensor One', zone: 1, pot_number: 1, sensor_key_snapshot: 'D30GQN2Q:1', valve_key_snapshot: '0x20:1', measurement_interval_minutes: 10 }] };
  const routes = isRhee
    ? [{ pot: 65, status: 'ready', relayAddress: 32, channel: 17, source: 'field_record_2026-11-01', pairing: { name: 'Huiqiao-Zone3-Pot65', sensorKey: 'D30GQN2E:O', namedPot: 65 } },
       { pot: 96, status: 'ready', relayAddress: 32, channel: 38, source: 'field_record_2026-11-01', pairing: null }]
    : [{ pot: 1, status: 'ready', relayAddress: 32, channel: 1, source: 'admin', pairing: { name: 'Sensor One', sensorKey: 'D30GQN2Q:1', namedPot: null } }];
  const walkerStatus = { project_id: walker.project, device_id: walker.device, device_name: 'Walker Pi', observation_only: true, portal_control_available: false, expected_sensor_count: 96,
    current_sensor_count: 1, evidenced_sensor_count: 1, stale_sensor_count: 0, missing_numeric_positions: [], window_hours: 72, freshness: 'live', overall_status: 'operational',
    latest_live_reading_at: iso(-60_000), publisher: { status: 'healthy', last_success_at: iso(-10_000) } };
  const walkerSensors = [{ source_sensor_id: 960, sensor_key: 'D30GQN2F:d', display_label: '96-d', source_pairing_name: 'Walker-D30GQN2F-d', position_number: 96, board_serial_id: 'D30GQN2F',
    sensor_address: 'd', latest_calibrated_value: -1.3, latest_reading_at: iso(-60_000), live_point_count: 3 }];
  const walkerStudy = { id: 'aaaaaaaa-0000-4000-8000-000000000096', project_id: walker.project, device_id: walker.device, name: 'Test', sensor_ids: [960], started_at: iso(-7_200_000), created_at: iso(-7_200_000), created_by: user.id, status: 'active' };
  const holds: Hold[] = [];
  const controllerWrites: string[] = [];
  await page.route('https://*.supabase.co/**', async route => {
    const req = route.request(), url = new URL(req.url()), endpoint = url.pathname.split('/').pop();
    let data: unknown = [];
    switch (endpoint) {
      case 'user': data = user; break;
      case 'portal_access': data = [{ project_id: machine.project, role: 'admin', access_scope: 'project', email: user.email, created_at: iso(), user_id: user.id }]; break;
      case 'projects': data = [{ id: machine.project, name: machine.name }]; break;
      case 'devices': data = [{ id: machine.device }]; break;
      case 'device_config_state': data = url.searchParams.has('device_id') ? config : [config]; break;
      case 'device_runtime_state': data = { project_id: machine.project, device_id: machine.device, controller_state: 'RUNNING', pi_online: options.online,
        state_observed_at: iso(options.online ? -10_000 : -18 * 86_400_000), state_fresh_until: iso(options.online ? 300_000 : -18 * 86_400_000 + 300_000) }; break;
      case 'latest_device_state': data = null; break;
      case 'portal_experiment_catalog': data = [study]; break;
      case 'walker_live_observation_status': data = walkerStatus; break;
      case 'walker_portal_experiments': data = url.searchParams.has('id') ? walkerStudy : [walkerStudy]; break;
      case 'walker_observation_sensor_metadata': data = walkerSensors; break;
      case 'walker_study_setup_access': data = { can_edit_any: true, autopair_ready: false, reason: 'Walker Pi records sensors only.' }; break;
      case 'walker_live_observation_snapshot': data = { ...walkerStatus, sensors: walkerSensors, range_start: iso(-3_600_000), range_end: iso(), point_budget: 288, bucket_seconds: 900,
        series: [{ source_sensor_id: 960, display_label: '96-d', source_pairing_name: 'Walker-D30GQN2F-d', position_number: 96, board_serial_id: 'D30GQN2F',
          points: [-2_700_000, -1_800_000, -60_000].map((offset, index) => ({ at: iso(offset), minimum: -1.5, maximum: -1.2, average: -1.5 + index * 0.1, sample_count: 1 })) }] }; break;
      case 'manual-hold': {
        const body = req.postDataJSON() as Hold;
        holds.push(body);
        if (body.action === 'inventory' || body.action === 'routes') data = { pots: routes, boards: [36, 32], outputs: [], canConfirm: true, canTakeover: true, leaseMs: 2500, renewMs: 500, serverTime: Date.now() };
        else if (body.action === 'status') data = { status: 'closed', ready: true, busy: false, available: true, serverTime: Date.now() };
        else { controllerWrites.push('manual-hold:' + body.action); data = { error: 'This test never opens a valve' }; }
        break;
      }
      default:
        if (req.method() === 'POST' && /control-command|experiment-builder/.test(url.pathname)) { controllerWrites.push(url.pathname); throw Error('Unexpected controller write ' + url.pathname); }
        if (url.pathname.includes('/rpc/')) data = false;
    }
    await route.fulfill({ json: data, headers: { 'content-range': '*/0' } });
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(options.path);
  return { holds, controllerWrites };
}

async function findPot(page: Page, pot: string) {
  await page.getByRole('button', { name: 'Find pot' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Pot number or experiment' }).fill(pot);
  return dialog;
}

test('on Walker Pi, pot 96 opens Walker sensor 96-d and offers no valve of any machine', async ({ page }) => {
  // The account's own project is Rhee: the portal knows Rhee's pot 96 and could reach its valve.
  const { holds, controllerWrites } = await open(page, rhee, { online: true, path: '/portal?view=walker&study=aaaaaaaa-0000-4000-8000-000000000096' });
  await expect(page.getByRole('heading', { name: 'Test', exact: true })).toBeVisible();
  const dialog = await findPot(page, '96');
  const result = dialog.getByRole('option').first();
  // Walker's own pot comes first and Rhee's, which has a valve but no sensor, is not offered from here.
  await expect(dialog.getByRole('option')).toHaveCount(1);
  await expect(result).toContainText('Pot 96');
  await expect(result).toContainText('Test');
  await expect(result).toContainText('Walker Pi');
  await dialog.getByRole('button', { name: /^Walker Pi/ }).click();
  await expect(result).toContainText('96-d');
  await expect(result).not.toContainText('Watering ready');
  await expect(result).not.toContainText('No sensor linked');
  await dialog.getByRole('combobox').press('Enter');
  // Walker's own record of the pot: its sensor, its reading, and why there is no valve control.
  await expect(dialog.getByRole('heading', { name: 'Pot 96', exact: true })).toBeVisible();
  await expect(dialog.locator('.px-pot-facts')).toContainText('Sensor96-d');
  await expect(dialog.locator('.px-pot-facts')).toContainText('WateringNo valves on this machine');
  await expect(dialog.locator('.px-pot-now')).toContainText('-1.3%');
  await expect(dialog.getByRole('button', { name: /Hold to/ })).toHaveCount(0);
  await expect(dialog.getByText('Hardware details')).toHaveCount(0);
  await expect(dialog).not.toContainText(/0x20|channel 38|Watering ready/);
  await page.screenshot({ path: test.info().outputPath('walker-pot-96.png') });
  // The same from the all-readings view, and nothing was asked of any valve controller.
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.goto('/portal?view=walker');
  await expect(page.getByRole('heading', { name: 'Walker Pi', exact: true })).toBeVisible();
  const again = await findPot(page, '96');
  await expect(again.getByRole('option')).toHaveCount(1);
  await expect(again.getByRole('option')).toContainText('Walker Pi');
  // A pot number that exists on Rhee only is Rhee's: it is named so, and its link opens Rhee's page.
  await again.getByRole('combobox').fill('65');
  await expect(again.getByRole('option')).toHaveCount(1);
  await expect(again.getByRole('option')).toContainText('Rhee Lab');
  await expect(again.getByRole('option')).toHaveAttribute('href', new RegExp(`pot=Huiqiao-Zone3-Pot65&project=${rhee.project}$`));
  // Its tab leaves Walker alone.
  await again.getByRole('button', { name: /^Walker Pi/ }).click();
  await expect(again.getByText('No pot on Walker Pi matches “65”.')).toBeVisible();
  expect(holds).toEqual([]);
  expect(controllerWrites).toEqual([]);
});

test('Find pot lays out every system, narrows to one, and never waters a pot of another', async ({ page }) => {
  const { holds, controllerWrites } = await open(page, rhee, { online: true, path: '/portal?experiment=pan' });
  await page.getByRole('button', { name: 'Find pot' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('link', { name: 'Pot 65, Huiqiao Pan experiment, Rhee Lab' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Pot 96, Test, Walker Pi' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('all-systems.png') });
  await dialog.getByRole('button', { name: /^Rhee Lab/ }).click();
  await expect(dialog.getByRole('link', { name: /Walker Pi/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'All systems' }).click();
  // Walker's pot 96 opens as Walker's sensor, though Rhee's own pot 96 has a working valve.
  await dialog.getByRole('link', { name: 'Pot 96, Test, Walker Pi' }).click();
  await expect(dialog.locator('.px-pot-facts')).toContainText('Sensor96-d');
  await expect(dialog.getByRole('button', { name: /Hold to/ })).toHaveCount(0);
  for (const hold of holds) expect([hold.projectId, hold.deviceId, hold.action]).toEqual([rhee.project, rhee.device, 'inventory']);
  expect(controllerWrites).toEqual([]);
});

test('on Rhee, Pan pot 65 still opens its own route, and every valve request names Rhee', async ({ page }) => {
  const { holds, controllerWrites } = await open(page, rhee, { online: true, path: '/portal?experiment=pan' });
  await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment' })).toBeVisible();
  // Pan's header keeps automatic watering only. The pot-specific control is checked below.
  await expect(page.getByRole('button', { name: 'Water', exact: true })).toHaveCount(0);
  const dialog = await findPot(page, '65');
  await expect(dialog.getByRole('option').first()).toContainText('Pot 65');
  await expect(dialog.getByRole('option').first()).toContainText('Huiqiao Pan experiment');
  await dialog.getByRole('combobox').press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Pot 65', exact: true })).toBeVisible();
  await expect(dialog.getByText('Huiqiao Pan experiment', { exact: true })).toBeVisible();
  await dialog.getByText('Hardware details').click();
  await expect(dialog.locator('.px-details .px-pot-facts')).toContainText('Valve0x20 · channel 17');
  await expect(dialog.locator('.px-details .px-pot-facts')).toContainText('SensorD30GQN2E:O');
  await expect(dialog.locator('.px-details .px-pot-facts')).toContainText('PairingHuiqiao-Zone3-Pot65');
  // The control is offered, and is never pressed here.
  await expect(dialog.getByRole('button', { name: /Hold to water/ })).toBeEnabled();
  expect(holds.length).toBeGreaterThan(1);
  for (const hold of holds) expect([hold.projectId, hold.deviceId]).toEqual([rhee.project, rhee.device]);
  // The route the operator sees travels with the request, so the server can refuse any other.
  const status = holds.find(hold => hold.action === 'status');
  expect(status?.destination).toEqual({ kind: 'pot', potNumber: 65, expected: { relayAddress: 32, channel: 17 } });
  expect(holds.some(hold => ['start', 'takeover', 'renew'].includes(hold.action))).toBe(false);
  expect(controllerWrites).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('rhee-pot-65.png') });
});

test('an offline machine keeps its pots readable and disables every valve control with a short reason', async ({ page }) => {
  const { holds, controllerWrites } = await open(page, bench, { online: false, path: '/portal?experiment=four-pot-testbed' });
  await expect(page.getByRole('heading', { name: 'Four-Pot Testbed' })).toBeVisible();
  // Finding 21: the header Water button was enabled on the offline testbed.
  const water = page.getByRole('button', { name: 'Water · Controller offline' });
  await expect(water).toBeDisabled();
  await expect(water).toHaveAttribute('title', 'Controller offline');
  const dialog = await findPot(page, '1');
  // The routes arrive after the dialog opens.
  await expect(dialog.getByRole('option').first()).toContainText('Controller offline');
  await dialog.getByRole('combobox').press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Pot 1', exact: true })).toBeVisible();
  await expect(dialog.locator('.px-water-blocked')).toHaveText('Controller offline');
  await expect(dialog.getByRole('button', { name: /Hold to/ })).toHaveCount(0);
  // Its route and sensor are still there to review.
  await dialog.getByText('Hardware details').click();
  await expect(dialog.locator('.px-details .px-pot-facts')).toContainText('Valve0x20 · channel 1');
  for (const hold of holds) {
    expect([hold.projectId, hold.deviceId]).toEqual([bench.project, bench.device]);
    expect(hold.action).toBe('inventory');
  }
  expect(controllerWrites).toEqual([]);
});

test('standard machine opens all sensors without issuing a command',async({page})=>{
 const {controllerWrites}=await open(page,rhee,{online:true,path:'/portal'});
 const link=page.getByRole('link',{name:/All sensors on .*Rhee|All sensors on .*Matt/}).first();
 await expect(link).toBeVisible();await link.click();await expect(page).toHaveURL(/view=machine-traces/);
 await expect(page.getByRole('heading',{name:'All sensors'})).toBeVisible();
 await expect(page.getByRole('button',{name:'Pots',exact:true})).toBeVisible();
 await expect(page.getByLabel('All sensors chart')).toBeVisible();
 await page.getByText(/^\d+ sensors/).click();
 await expect(page.getByRole('table',{name:'Sensor status and latest measurements'})).toBeVisible();
 expect(controllerWrites).toEqual([]);
});
