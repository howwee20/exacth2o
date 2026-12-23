import { rheeShownMachine } from './rhee-machine';
import { expect, test, type Locator, type Page } from '@playwright/test';

// Firefox caps a single wheel gesture at roughly one viewport. Keep scrolling
// with the pointer in the form until the action is reachable.
async function scrollToAction(page: Page, action: Locator) {
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(Math.floor(width / 2), Math.floor(height / 2));
  await expect(async () => {
    await page.mouse.wheel(0, height);
    await expect(action).toBeInViewport({ ratio: 0.95, timeout: 500 });
  }).toPass({ intervals: [100], timeout: 6000 });
}

const mainProject = '22222222-2222-4222-8222-222222222222';
const mainDevice = '3100e37ee3205651fe3dd86dafd4dc0c';
const testbedProject = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const user = { id: userId, email: 'test@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };

for (const email of ['test@example.invalid', 'alamriek@msu.edu']) {
  test(`direct system traces and scoped health for ${email}`, async ({ page }) => {
    page.setDefaultTimeout(15_000);
    const account = { ...user, email };
    const now = new Date().toISOString();
    const walkerStatus = { project_id: '33333333-3333-4333-8333-333333333331', device_id: 'balena:a1c4ace2b367fbee8521f1aff6a6329b', expected_sensor_count: 100, current_sensor_count: 98, evidenced_sensor_count: 100, freshness: 'live', overall_status: 'operational', latest_live_reading_at: now, publisher: { status: 'healthy', last_success_at: now } };
    const walkerExperiments = [
      { id: 'walker-previous', project_id: walkerStatus.project_id, device_id: walkerStatus.device_id, name: 'Previous Walker trial', sensor_ids: [1], started_at: '2026-01-01T00:00:00Z', created_at: '2026-01-01T00:00:00Z' },
      { id: 'walker-current', project_id: walkerStatus.project_id, device_id: walkerStatus.device_id, name: 'Current Walker trial', sensor_ids: [1], started_at: now, created_at: now },
    ];
    const payload = Buffer.from(JSON.stringify({ sub: userId, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
    const token = `eyJhbGciOiJIUzI1NiJ9.${payload}.test`;
    await page.addInitScript(({ token, user }) => {
      localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user }));
    }, { token, user: account });
    const pairingWrites:string[]=[];
    const preferenceWrites: Array<{selected_channel: string; selected_event_types: string[]}> = [];
    let showPotAlert = false;
    let savedAlerts: Record<string,unknown> | undefined;
    const inviteRequests: Array<{projectId: string; email: string}> = [];
    let savedCurve: Record<string, unknown> | undefined;
    let assignmentCommands: {command_type: string; payload: Record<string, unknown>}[] = [];
    const deviceLookups: string[] = [];
    const builderRequests: Array<{ action: string; project_id: string; draft: { assignments: Array<{ pairing_name: string }> } }> = [];
    const calibrationWrites: string[] = [];
    let createdExperiment: Record<string, unknown> | null = null;
    const configPairings = [1, 2].map(number => ({
      name: `Zone1-Pot${number}`, sensorId: number, valveId: number,
      Sensor: { boardSerialId: 'test-sensor', address: String(number) },
      Valve: { relayAddress: 'test-relay', address: String(number) },
      WTCPercentLimit: -1000, ValveOpenTime: 2000, MeasurementInterval: 60000,
    }));
    const legacyCurve = 'matts greenhouse pots';
    const panPairing = 'Huiqiao-Zone3-Pot66';
    const rheePairings = [
      { name: 'Zone4-Pot95', sensorId: 10, relayAddress: '0x20', address: '48' },
      { name: 'Zone3-Pot66', sensorId: 11, relayAddress: '0x24', address: '16' },
      { name: panPairing, sensorId: 12, relayAddress: '0x20', address: '18' },
    ].map(({ name, sensorId, relayAddress, address }) => ({
      name, sensorId, valveId: sensorId,
      Sensor: { boardSerialId: 'rhee-sensor', address: String(sensorId) },
      Valve: { relayAddress, address },
      Calibration: name === panPairing ? { name: legacyCurve } : null,
      WTCPercentLimit: -1000, ValveOpenTime: 2000, MeasurementInterval: 60000,
    }));
    await page.route('https://*.supabase.co/**', async route => {
      const url = new URL(route.request().url());
      if (route.request().method() === 'POST' && /commissioning_sessions|controller-command|settings-plan|command-plan/.test(url.pathname)) calibrationWrites.push(url.pathname);
      let data: unknown = [];
      if (url.pathname === '/auth/v1/user') data = account;
      else if (url.pathname === '/rest/v1/portal_access') data = [
        { project_id: mainProject, role: 'admin', access_scope: 'project', email: account.email, created_at: '2026-01-01T00:00:00Z' },
        { project_id: testbedProject, role: 'admin', access_scope: 'project', email: account.email, created_at: '2026-02-01T00:00:00Z' },
      ];
      else if (url.pathname === '/rest/v1/projects') data = [
        { id: mainProject, name: 'Matt Greenhouse' },
        { id: testbedProject, name: 'Four-pot testbed' },
        { id: 'unrelated', name: 'Unrelated installation' },
      ];
      else if (url.pathname === '/rest/v1/devices') {
        const project = url.searchParams.get('project_id')?.replace(/^eq\./, '') ?? '';
        deviceLookups.push(project);
        data = [{ id: project === testbedProject ? 'testbed-device' : mainDevice }];
      } else if (url.pathname === '/functions/v1/bench-sensor-read') {
        const body = route.request().postDataJSON();
        data = body.capabilities ? {singleProbe: true} : {sensorKey: body.sensorKey, rawValue: 20, capturedAt: now};
      } else if (url.pathname === '/rest/v1/soil_bench_calibrations') {
        if (route.request().method() === 'POST') {
          savedCurve = {...route.request().postDataJSON(), id: 'example-curve'}; data = savedCurve;
        } else data = savedCurve ? [savedCurve] : [];
      } else if (url.pathname === '/functions/v1/create-control-command') {
        const body = route.request().postDataJSON();
        assignmentCommands = body.batch_commands;
        data = {batch_id: body.batch_id, commands: body.batch_commands.map((c: {client_request_id: string}) => ({id:c.client_request_id, status:'queued'}))};
      } else if (url.pathname === '/rest/v1/device_config_state') {
        const pairings = url.searchParams.get('device_id') === `eq.${mainDevice}` ? rheePairings : configPairings;
        data = url.searchParams.get('select') === '*' ? { project_id: url.searchParams.get('project_id')?.slice(3), device_id: url.searchParams.get('device_id')?.slice(3), pairings, calibrations: pairings === rheePairings ? [{name: legacyCurve, polynomialCoefficientsCommaDelimited: '100.68,-0.1289,0.00004'}] : [], groups: [], observed_at: now, updated_at: now, config_hash: 'test-config' } : [];
      } else if (url.pathname === '/rest/v1/sensor_readings' && url.searchParams.get('device_id') === `eq.${mainDevice}` && url.searchParams.has('sensor_key')) {
        data = [10, 11, 12].map(id => ({ id, sensor_key: `rhee-sensor:${id}`, device_recorded_at: now, server_received_at: now, calibrated_value: 35 }));
      } else if (url.pathname === '/rest/v1/device_runtime_state' && url.searchParams.get('device_id') === 'eq.testbed-device') {
        data = {project_id:testbedProject, device_id:'testbed-device', controller_state:'running', state_fresh_until:new Date(Date.now()+600000).toISOString(),state_observed_at:now};
      } else if (url.pathname === '/rest/v1/device_runtime_state' || url.pathname === '/rest/v1/latest_device_state') {
        data = null;
      } else if (url.pathname === '/rest/v1/commissioning_sessions') {
        data = url.searchParams.has('active') ? null : [];
      } else if (url.pathname === '/rest/v1/rpc/walker_observation_team') {
        data = [{email:account.email, role:'admin'}, {email:'walker-researcher@example.invalid', role:'researcher'}];
      } else if (url.pathname === '/rest/v1/rpc/portal_study_owners') {
        // Owners are matched on the study's database id. The completed study has none on record.
        data = route.request().postDataJSON()?.requested_project_id === mainProject
          ? [{ study_id: 'pan', owner_email: 'pan@example.invalid', visible_to_roles: ['admin', 'researcher'] }, { study_id: 'completed', owner_email: null, visible_to_roles: ['admin'] }] : [];
      } else if (url.pathname === '/rest/v1/rpc/walker_study_owners') {
        data = [{ study_id: 'walker-current', owner_email: 'walker-researcher@example.invalid' }, { study_id: 'walker-previous', owner_email: account.email }];
      } else if (url.pathname === '/rest/v1/rpc/portal_team_snapshot') {
        const requested = route.request().postDataJSON()?.requested_project_id;
        data = {members:[{email:account.email,role:'admin',access_scope:'project'},
          ...(requested === mainProject ? [{email:'pan@example.invalid',role:'researcher',access_scope:'project'}] : [])],invites:[]};
      } else if (url.pathname === '/rest/v1/notification_preferences') {
        data = [{channel:'email',enabled:true,destination:email,event_types:preferenceWrites.at(-1)?.selected_event_types ?? ['operation_failed']}];
      } else if (url.pathname === '/rest/v1/rpc/set_notification_preference') {
        preferenceWrites.push(route.request().postDataJSON());
        data = 'saved';
      } else if (url.pathname === '/rest/v1/rpc/request_alert_test_email') {
        expect(route.request().postDataJSON()).toEqual({selected_project_id:testbedProject});
        data = '66fa562f-1916-4ef1-af9c-0ea867a95c6b';
      } else if (url.pathname === '/rest/v1/notification_outbox' && url.searchParams.has('id')) {
        data = [{status:'delivered'}];
      } else if (url.pathname === '/rest/v1/notification_outbox' && url.searchParams.get('event_type') === 'eq.pot_moisture') {
        data = showPotAlert ? [{id:'alert-1',subject:'Pot moisture alert',body:'Fixture pot 2 crossed its range.',created_at:now,metadata:{url:'/portal?experiment=new-study&pot=Zone1-Pot2'}}] : [];
      } else if (url.pathname === '/functions/v1/invite-member') {
        inviteRequests.push(route.request().postDataJSON());
        data = {ok:true};
      } else if (url.pathname === '/rest/v1/rpc/save_experiment_moisture_alerts') {
        savedAlerts = route.request().postDataJSON();
        data = {rule:{min:22,max:38,enabled:true,version:now},following:false};
      } else if (url.pathname === '/functions/v1/rhee-discovery') {
        const body = route.request().postDataJSON();
        const rhee = body.projectId === mainProject;
        if(body.action==='start')pairingWrites.push(body.action);
        data = body.action === 'machine' ? { machine: rhee ? rheeShownMachine : null }
          : body.action === 'readiness' ? { readiness: { ready: false, reasons: ['Rhee has not reported recently.'], darkAdapters: [], connected: false } } : { run: null };
      } else if (url.pathname === '/functions/v1/experiment-builder') {
        const body = route.request().postDataJSON();
        builderRequests.push(body);
        if (body.action === 'preflight') data = { draft: body.draft, plan: { change_count: 0, changes: [], commands: [], pairing_count: body.draft.assignments.length, requires_controller_stop: false, final_controller_state: 'running' }, config_hash: 'test-config', inventory_updated_at: now, validation_messages: [] };
        else if (body.action === 'launch') {
          createdExperiment = { id: 'new-study-id', slug: 'new-study', current_spec: body.draft, current_version: 1, name: body.draft.name, mode: body.draft.mode, status: 'active', watering_state: 'off', pairing_names: body.draft.assignments.map((assignment: { pairing_name: string }) => assignment.pairing_name), assignments: body.draft.assignments, project_id: body.project_id };
          data = { experiment_slug: 'new-study', experiment_id: 'new-study-id', operation_id: 'test-operation', command_ids: [], status: 'active' };
        }
      } else if (url.pathname === '/rest/v1/portal_experiment_catalog') {
        const project = url.searchParams.get('project_id');
        data = [...(project === `eq.${mainProject}` ? [
          { id: 'completed', slug: 'completed', name: 'Completed experiment', mode: 'observation', status: 'completed', watering_state: 'off', pairing_names: [], assignments: [] },
          { id: 'pan', slug: 'pan', name: 'Huiqiao Pan experiment', description: '', mode: 'controlled', status: 'active', watering_state: 'off', current_version: 9, pairing_names: [panPairing], assignments: [{ pairing_name: panPairing, pot_number: 66, zone: 3, sensor_key_snapshot: 'rhee-sensor:12', calibration_name_snapshot: legacyCurve }] },
        ] : []), ...(createdExperiment && project === `eq.${createdExperiment.project_id}` ? [createdExperiment] : [])];
      } else if (url.pathname === '/rest/v1/walker_observation_sensor_metadata') {
        data = [{ source_sensor_id: 1, display_label: 'Sensor 1', position_number: 1 }];
      } else if (url.pathname === '/rest/v1/rpc/walker_experiment_pot_reservations') {
        data = [];
      } else if (url.pathname === '/rest/v1/walker_portal_experiments') {
        const id = url.searchParams.get('id')?.replace(/^eq\./, '');
        data = id ? walkerExperiments.find(experiment => experiment.id === id) : walkerExperiments;
      } else if (url.pathname === '/rest/v1/rpc/walker_live_observation_status') {
        data = walkerStatus;
      } else if (url.pathname === '/rest/v1/rpc/walker_live_observation_snapshot') {
        data = { ...walkerStatus, sensors: [], series: [], bucket_seconds: 900, range_start: new Date(Date.now() - 72 * 3600000).toISOString(), range_end: now };
      } else if (url.pathname === '/rest/v1/rpc/has_gas_mixer_native_access') {
        data = email === 'alamriek@msu.edu';
      } else if (url.pathname === '/rest/v1/rpc/gas_mixer_native_status') {
        data = { online: true, last_seen_at: now, remote_control_allowed: true, active_session: false };
      } else if (url.pathname.startsWith('/rest/v1/rpc/')) data = false;
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'content-range': '*/0' }, body: JSON.stringify(data) });
    });

    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/portal');
    const testbed = page.getByRole('link', { name: 'Open Four-pot testbed', exact: true });
    const rhee = page.getByRole('link', { name: 'Huiqiao Pan experiment', exact: true });
    await expect(testbed).toBeVisible();
    await expect(rhee).toBeVisible();
    const tileNames = page.locator('.px-system-tile-name');
    const fixedOrder = ['Matt Greenhouse', 'Four-pot testbed', 'Walker Pi'];
    if (email === 'alamriek@msu.edu') fixedOrder.push('Chamber');
    await expect(tileNames).toHaveText(fixedOrder);
    await expect(page.getByRole('heading', { name: 'Systems', exact: true })).toHaveCount(0);
    await expect(rhee).toContainText('Huiqiao Pan experiment');
    await expect(page.getByRole('group', { name: 'Four-pot testbed', exact: true })).toContainText('No active experiment');
    const walker = page.getByRole('link', { name: 'Current Walker trial', exact: true });
    await expect(walker).toContainText('Current Walker trial');
    await expect(walker).toHaveAttribute('href', /study=walker-current/);
    await expect(page.locator('.px-system-tile-grid > .px-machine-tree > .px-system-card')).toHaveCount(email === 'alamriek@msu.edu' ? 4 : 3);
    await expect(page.locator('.px-system-tile-grid > .px-machine-tree > .px-system-card > .px-system-cap > .px-system-health-link')).toHaveCount(email === 'alamriek@msu.edu' ? 4 : 3);
    await expect(page.locator('.px-system-tile-icon')).toHaveCount(0);
    await expect(page.getByText(/^(Open traces|Sensing and irrigation|Moisture sensing|Gas mixer and lighting)$/)).toHaveCount(0);
    await expect(page.getByText('Unrelated installation')).toHaveCount(0);
    const health = page.getByRole('link', { name: /^Matt Greenhouse system health/ });
    const card = page.getByRole('group', { name: 'Matt Greenhouse', exact: true });
    const tileBox = await card.boundingBox();
    const healthBox = await health.boundingBox();
    expect(healthBox!.y + healthBox!.height).toBeLessThanOrEqual(tileBox!.y + tileBox!.height);
    await expect(card.locator('.px-system-status')).toBeVisible();
    // The experiment is a row inside its machine's card.
    await expect(card.locator('.px-system-card > .px-study-list').getByRole('link', { name: 'Huiqiao Pan experiment', exact: true })).toContainText('Huiqiao Pan experiment');
    // Administration is a view beside List, not a fold at the foot of the page.
    await expect(page.locator('details.px-home-administration')).toHaveCount(0);
    await expect(page.locator('.px-home-view button')).toHaveText(['List', 'Admin']);
    await page.screenshot({ path: test.info().outputPath('machine-home-desktop.png'), fullPage: true });
    // Admin holds the links, a graph of systems, people and experiments that can be arranged by hand, and the tables.
    await page.getByRole('button', { name: 'Admin', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open website analytics' })).toBeVisible();
    await expect(page.getByText('System Health', { exact: true })).toHaveCount(0);
    const graph = page.getByRole('region', { name: 'Systems, people and experiments' });
    await expect(graph.getByRole('button', { name: /^System Matt Greenhouse/ })).toBeVisible();
    await expect(graph.getByRole('button', { name: /^System Four-pot testbed/ })).toBeVisible();
    await expect(graph.getByRole('button', { name: /^System Walker Pi/ })).toBeVisible();
    await expect(graph.getByRole('button', { name: /^Experiment Current Walker trial/ })).toBeVisible();
    // Each system is drawn on its own. Administrators can open everything, so they are not drawn.
    await expect(graph.getByRole('button', { name: /^Person walker-researcher@example.invalid, Researcher( · owns \d+)?$/ })).toBeVisible();
    await expect(graph.getByRole('button', { name: new RegExp('^Person ' + account.email.split('@')[0]) })).toHaveCount(0);
    // Admin is the tiles and the graph: no tables under it.
    await expect(page.locator('.px-admin table')).toHaveCount(0);
    await expect(graph.getByRole('status')).toContainText(/^\d+ people · 3 systems · /);
    await page.screenshot({ path: test.info().outputPath('home-graph-desktop.png') });
    const dot = graph.getByRole('button', { name: /^System Matt Greenhouse/ });
    const before = await dot.boundingBox();
    const grab = { x: before!.x + before!.width / 2, y: before!.y + before!.height / 2 };
    await page.mouse.move(grab.x, grab.y); await page.mouse.down(); await page.mouse.move(grab.x + 160, grab.y + 120, { steps: 6 }); await page.mouse.up();
    const after = await dot.boundingBox();
    expect(Math.abs(after!.x - before!.x - 160)).toBeLessThan(6);
    expect(Math.abs(after!.y - before!.y - 120)).toBeLessThan(6);
    await page.reload();
    await page.getByRole('button', { name: 'Admin', exact: true }).click();
    await expect(graph.getByRole('button', { name: /^System Matt Greenhouse/ })).toBeVisible();
    await expect.poll(async () => Math.abs((await graph.getByRole('button', { name: /^System Matt Greenhouse/ }).boundingBox())!.x - after!.x)).toBeLessThan(4);
    await graph.getByRole('button', { name: 'Reset layout' }).click();
    await graph.getByRole('button', { name: /^System Matt Greenhouse/ }).click();
    // The selected dot opens its file: what it is and everything it is linked to.
    const file = graph.getByRole('complementary', { name: 'System Matt Greenhouse' });
    await expect(file.getByRole('button', { name: 'pan@example.invalid', exact: true })).toBeVisible();
    await expect(file.getByText('Researcher', { exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('home-graph-selected-desktop.png') });
    // Zoom keeps the drawing sharp because it is redrawn, not stretched.
    const fitted = parseInt(await graph.getByLabel('Zoom level').innerText(), 10);
    await graph.getByRole('button', { name: 'Zoom in' }).click();
    await graph.getByRole('button', { name: 'Zoom in' }).click();
    await expect.poll(async () => parseInt(await graph.getByLabel('Zoom level').innerText(), 10) / fitted).toBeGreaterThan(1.6);
    await page.screenshot({ path: test.info().outputPath('home-graph-zoomed-desktop.png') });
    await graph.getByRole('button', { name: 'Fit to view' }).click();
    await expect(graph.getByLabel('Zoom level')).toHaveText(`${fitted}%`);
    await graph.getByRole('button', { name: /^System Walker Pi/ }).click();
    const walkerFile = graph.getByRole('complementary', { name: 'System Walker Pi' });
    await expect(walkerFile.getByRole('button', { name: 'walker-researcher@example.invalid', exact: true })).toBeVisible();
    await expect(walkerFile.getByRole('button', { name: account.email, exact: true })).toHaveCount(0);
    // A person is linked to the studies they own: by the owner on record, not by a name or by system access.
    await graph.getByRole('button', { name: /^Experiment Huiqiao Pan experiment/ }).click();
    const study = graph.getByRole('complementary', { name: 'Experiment Huiqiao Pan experiment' });
    await expect(study.locator('li').filter({ hasText: 'Owner' }).getByRole('button', { name: 'pan@example.invalid', exact: true })).toBeVisible();
    await expect(study.getByRole('button', { name: account.email, exact: true })).toHaveCount(0);
    await study.getByRole('button', { name: 'pan@example.invalid', exact: true }).click();
    const owner = graph.getByRole('complementary', { name: 'Person pan@example.invalid' });
    await expect(owner.locator('li').filter({ hasText: 'Owns' }).getByRole('button', { name: 'Huiqiao Pan experiment', exact: true })).toBeVisible();
    await expect(graph.locator('path.ag-link.is-owner')).toHaveCount(2);
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(page.getByRole('link', { name: 'New experiment on Matt Greenhouse', exact: true })).toBeVisible();
    const rheeCreation = page.getByRole('link', { name: 'New experiment on Matt Greenhouse', exact: true });
    const testbedCreation = page.getByRole('link', { name: 'New experiment on Four-pot testbed', exact: true });
    await expect(rheeCreation).toHaveAttribute('href', /view=new-experiment/);
    await expect(testbedCreation).toHaveAttribute('href', new RegExp(`view=new-experiment&project=${testbedProject}`));
    await expect(page.getByText('Autopair', { exact: true })).toHaveCount(0);
    await rheeCreation.click();
    await expect(page).toHaveURL(/view=new-experiment/);
    await expect(page.getByRole('heading', { name: 'New experiment', exact: true })).toBeVisible();
    await expect(page.getByText('Matt Greenhouse', { exact: true })).toBeVisible();
    await page.getByLabel('Experiment name', { exact: true }).fill('Draft with optional calibration');
    const physicalMap = page.getByRole('region', { name: 'Physical pot map' });
    await expect(physicalMap.getByRole('button')).toHaveCount(100);
    const lockedOrUnresolved = [63, 87, 88, 89, 90, ...Array.from({ length: 12 }, (_, index) => 65 + index)];
    for (const pot of lockedOrUnresolved) {
      await expect(physicalMap.getByRole('button', { name: new RegExp(`^Pot ${pot},`) })).toBeDisabled();
    }
    const availableCount = page.getByText(/^0 selected · 83 available \(81 need AutoPair\)/);
    const selected = page.getByRole('region', { name: 'Selected', exact: true });
    await expect(availableCount).toBeVisible();
    await expect(page.getByRole('region', { name: 'Available', exact: true })).toHaveCount(0);
    const physical16 = physicalMap.getByRole('button', { name: /^Pot 16,/ });
    await physical16.click();
    await expect(page.getByRole('button', { name: 'Create experiment', exact: true })).toBeEnabled();
    await physicalMap.getByRole('button', { name: /^Pot 1,/ }).click();
    const selected1 = selected.getByRole('button', { name: 'Remove Pot 1, Control', exact: true });
    await expect(selected1).toContainText('Autopair needed');
    await expect(page.getByRole('button', { name: 'View AutoPair', exact: true })).toBeVisible();
    await selected1.click();
    await physical16.click();
    await expect(availableCount).toBeVisible();
    await expect(page.getByRole('region', { name: 'Available', exact: true })).toHaveCount(0);
    const physical86 = physicalMap.getByRole('button', { name: /^Pot 86,/ });
    await physical86.click();
    await expect(physical86).toHaveAttribute('aria-pressed', 'true');
    const selected86 = selected.getByRole('button', { name: 'Remove Pot 86, Control', exact: true });
    await selected86.click();
    await expect(physical86).toHaveAttribute('aria-pressed', 'false');
    await physical86.click();
    await page.getByRole('button', { name: 'Create experiment', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Ready to start', exact: true })).toBeVisible();
    expect(builderRequests[0].draft.assignments.map(assignment => assignment.pairing_name)).toEqual(['Zone4-Pot95']);
    await page.getByRole('button', { name: 'Edit setup', exact: true }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('rhee-pot-map-mobile.png'), fullPage: true });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.getByRole('radio', { name: 'Drought', exact: true }).check();
    await physical16.click();
    await expect(selected.getByRole('button', { name: 'Remove Pot 16, Drought', exact: true })).toContainText('Drought');
    await expect(selected.getByRole('button', { name: 'Remove Pot 86, Control', exact: true })).toContainText('Control');
    await page.getByRole('button', { name: 'View AutoPair' }).click();
    await expect(page.getByRole('region', { name: 'AutoPair live traces' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Sensor chart' })).toBeVisible();
    await expect(page.getByRole('button',{name:'AutoPair, then create'})).toBeDisabled();
    // A controller that is not connected is the one thing the form waits on, and it says exactly that.
    await expect(page.getByText('Rhee has not reported recently.',{exact:true})).toBeVisible();
    await expect(page.getByText(/watering unavailable|check every outlet|clear the lock/i)).toHaveCount(0);
    expect(pairingWrites).toEqual([]);
    await page.screenshot({ path: test.info().outputPath('optional-autocalibration.png'), fullPage: true });
    expect(calibrationWrites).toEqual([]);
    await page.getByRole('button', { name: 'Back to experiment setup' }).click();
    await expect(page.getByLabel('Experiment name', { exact: true })).toHaveValue('Draft with optional calibration');
    await expect(page.getByText('2 selected · 81 available')).toBeVisible();
    await expect(page.getByRole('button', { name: 'View AutoPair' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('new-experiment-desktop.png'), fullPage: true });
    await page.getByRole('link', { name: /Home/ }).click();

    // New experiment opens as a page on Walker, as it does on Rhee and the testbed.
    await page.getByRole('link', { name: 'New experiment on Walker Pi', exact: true }).click();
    await expect(page.getByRole('region', { name: 'New experiment', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByLabel('Experiment name')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create experiment', exact: true })).toBeDisabled();
    await page.reload();
    await expect(page.getByRole('region', { name: 'New experiment', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('link', { name: 'New experiment on Walker Pi', exact: true })).toBeVisible();

    await rhee.click();
    await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment', exact: true })).toBeVisible();
    await expect(page.getByLabel('Pot traces', { exact: true })).toBeVisible();
    await page.locator('.px-more-actions > summary').click();
    await page.locator('.px-more-actions .px-menu-panel').getByRole('button', { name: 'Edit', exact: true }).click();
    const curveInUse = page.getByRole('region', { name: 'Experiment soil calibration' });
    await expect(curveInUse.getByText(legacyCurve, { exact: true })).toBeVisible();
    // One short row for each fact: the plan and the controller both hold the one pot, and there is no worksheet.
    await expect(curveInUse.locator('.px-soil-row').filter({ hasText: /^Pots/ })).toHaveText('Pots1');
    await expect(curveInUse.locator('.px-soil-row').filter({ hasText: /^Worksheet/ })).toHaveText('WorksheetNone');
    await expect(curveInUse).not.toContainText(/Plan revision|Controller report|No bench worksheet/);
    // Exercise a short laptop window with a real wheel event. Locator clicks alone
    // can scroll clipped elements into view even when the user cannot scroll.
    await page.setViewportSize({ width: 1366, height: 650 });
    await curveInUse.getByText('Details', { exact: true }).click();
    await expect(curveInUse).toContainText('VWC = 100.68 − 0.1289x + 0.00004x²');
    await expect(page.getByRole('button', { name: 'Control', exact: true })).toHaveAttribute('aria-pressed', 'true');
    const save = page.getByRole('button', { name: 'Save changes', exact: true });
    await expect(save).not.toBeInViewport();
    await scrollToAction(page, save);
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.locator('body')).not.toHaveCSS('overflow-y', 'hidden');
    await page.setViewportSize({ width: 1440, height: 1000 });
    expect(assignmentCommands).toEqual([]);
    const profile = page.getByLabel('Profile menu', { exact: true });
    await profile.focus();
    await profile.press('Enter');
    await page.getByText('Account & access', { exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Account & access' })).toBeVisible({ timeout: 3500 });
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment', exact: true })).toBeVisible();

    await expect(page.getByRole('button', { name: 'Installation settings', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Experiments', exact: true })).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('rhee-direct-traces.png'), fullPage: true });
    await page.getByRole('combobox', { name: 'Experiment', exact: true }).selectOption('completed');
    await expect(page).toHaveURL(/experiment=completed/);
    await page.getByRole('link', { name: /Home/ }).click();
    await health.click();
    await expect(page.getByRole('heading', { name: 'Matt Greenhouse system health', exact: true })).toBeVisible();
    await expect.poll(() => page.locator('.sh-chart > svg:visible').first().evaluate(node => Math.abs(node.clientWidth - (node as SVGSVGElement).viewBox.baseVal.width))).toBeLessThan(2);
    await page.screenshot({ path: test.info().outputPath('system-health-desktop.png'), fullPage: true });
    await page.getByRole('button', { name: 'Home', exact: true }).click();

    await walker.click();
    await expect(page).toHaveURL(/view=walker/);
    await expect(page.getByRole('combobox', { name: 'Experiment', exact: true })).toHaveValue('walker-current');
    await expect(page.getByLabel('Walker VWC observation chart')).toBeVisible();
    // Walker exposes the shared graph views and identifies its moisture-only feed.
    await page.screenshot({ path: test.info().outputPath('walker-traces-desktop.png'), fullPage: true });
    await expect(page.getByRole('button', { name: 'Overlay', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Watering', exact: true }).click();
    await expect(page.getByLabel('Watering activity chart')).toBeVisible();
    // The standard watering view, at zero openings, with one short label.
    await expect(page.getByRole('region', { name: 'Watering activity', exact: true }).getByText('Openings in range')).toBeVisible();
    await expect(page.getByRole('region', {name:'Watering activity',exact:true}).locator('strong').filter({hasText:/^0 openings$/})).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('walker-watering-desktop.png'), fullPage: true });
    await page.getByRole('button', { name: 'VWC', exact: true }).click();
    // More has no Create experiment: Walker's New experiment is the control on its Home card, opened above.
    await page.locator('.px-more-actions > summary').click();
    await expect(page.locator('.px-more-actions .px-menu-panel').getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
    await expect(page.locator('.px-more-actions .px-menu-panel').locator('a,button').filter({ hasText: /create|new experiment/i })).toHaveCount(0);
    await page.reload();
    await expect(page.getByLabel('Walker VWC observation chart')).toBeVisible();
    await page.getByRole('link', { name: /Home/ }).click();
    await page.getByRole('link', { name: /^Walker Pi system health/ }).click();
    await expect(page.getByRole('heading', { name: 'Walker Pi system health', exact: true })).toBeVisible();
    await expect(page.getByText('98 / 100', { exact: true })).toBeVisible();
    // Walker's health uses the same four tiles and temperature card as every other system.
    await expect(page.locator('.sh-stats .sh-stat')).toHaveCount(4);
    await expect(page.getByRole('heading', { name: 'Temperature', exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('walker-health-desktop.png'), fullPage: true });
    await page.getByRole('button', { name: 'Home', exact: true }).click();

    if (email === 'alamriek@msu.edu') {
      await expect(page.getByRole('group', { name: 'Chamber', exact: true }).getByText('New experiment')).toHaveCount(0);
      await page.getByRole('link', { name: /^Chamber system health/ }).click();
      await expect(page.getByRole('heading', { name: 'Chamber system health', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Home', exact: true }).click();
    }
    await testbedCreation.click();
    await expect(page).toHaveURL(new RegExp(`view=new-experiment&project=${testbedProject}`));
    await expect(page.getByRole('heading', { name: 'New experiment', exact: true })).toBeVisible();
    await expect(page.getByText('Four-pot testbed', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: /Home/ }).click();
    await rhee.click();
    await page.getByRole('link', { name: /Home/ }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('machine-home-mobile.png'), fullPage: true });
    await testbed.click();
    await expect(page).toHaveURL(new RegExp(`project=${testbedProject}`));
    await expect(page.getByRole('heading', { name: 'Four-pot testbed', exact: true })).toBeVisible();
    await expect(page.getByLabel('Pot traces', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Installation settings', exact: true })).toHaveCount(0);
    expect(deviceLookups).toContain(testbedProject);
    await page.getByRole('link', { name: /Home/ }).click();
    await expect(tileNames).toHaveText(fixedOrder);
    await page.reload();
    await expect(tileNames).toHaveText(fixedOrder);
    await page.getByRole('link', { name: /^Four-pot testbed system health/ }).click();
    await expect(page).toHaveURL(new RegExp(`view=health&project=${testbedProject}`));
    await expect(page.getByRole('heading', { name: 'Four-pot testbed system health', exact: true })).toBeVisible();
    await expect.poll(() => page.locator('.sh-chart > svg:visible').first().evaluate(node => Math.abs(node.clientWidth - (node as SVGSVGElement).viewBox.baseVal.width))).toBeLessThan(2);
    const timeLabels = await page.locator('.sh-chart > svg:visible').first().locator('.sh-chart-time').evaluateAll(nodes => nodes.map(node => ({ left: node.getBoundingClientRect().left, right: node.getBoundingClientRect().right })));
    expect(timeLabels).toHaveLength(2);
    expect(timeLabels[0].right).toBeLessThan(timeLabels[1].left);
    await page.screenshot({ path: test.info().outputPath('system-health-mobile.png'), fullPage: true });
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await testbedCreation.click();
    await page.getByLabel('Experiment name', { exact: true }).fill('Testbed calibration trial');
    // A new experiment is Control or Calibration; the whole setup is one screen.
    await expect(page.getByRole('button', { name: 'Control', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Observation', exact: false })).toHaveCount(0);
    await expect(page.getByRole('list', { name: 'Experiment workflow' })).toHaveCount(0);
    await expect(page.getByText(/zone/i)).toHaveCount(0);
    await page.getByRole('button', { name: 'Calibration', exact: true }).click();
    const worksheet = page.getByRole('region', {name:'Soil calibration worksheet'});
    await expect(worksheet).toBeVisible();
    await scrollToAction(page, page.getByRole('button', { name: 'Create experiment', exact: true }));
    // Alerts are one tick: a range, and the signed-in address they go to. Nothing about phones.
    const alerts = page.getByRole('region',{name:'Email alerts'});
    await alerts.getByLabel('Email alerts').check();
    await alerts.getByLabel('Min VWC (%)').fill('22');
    await alerts.getByLabel('Max VWC (%)').fill('38');
    await expect(alerts.getByText(email, {exact:true})).toBeVisible();
    await expect(alerts.getByRole('button')).toHaveCount(0);
    await expect(page.getByText(/phone/i)).toHaveCount(0);
    expect(savedAlerts).toBeUndefined();
    expect(preferenceWrites).toEqual([]);
    await worksheet.getByLabel('Add calibration probe').selectOption('test-sensor:1');
    await worksheet.getByLabel('Add calibration probe').selectOption('test-sensor:2');
    await worksheet.getByRole('button', {name:'Read now'}).first().click();
    for (const [i,x] of [20,40,80,100].entries()) {
      if (i) await worksheet.getByLabel(`test-sensor:1 raw row ${i+1}`, {exact:true}).fill(String(x));
      await worksheet.getByLabel(`test-sensor:2 raw row ${i+1}`, {exact:true}).fill(String(x));
    }
    await expect(worksheet.getByLabel('test-sensor:1 raw row 1', {exact:true})).toHaveValue('20');
    await expect(worksheet.getByRole('img')).toBeVisible();
    await worksheet.getByRole('group', {name:'Fit model'}).getByRole('button', {name:'Cubic', exact:true}).click();
    await expect(worksheet.getByText(/R² 1.0000/)).toBeVisible();
    await worksheet.getByLabel('Calibration name').fill('Simulated peat');
    await worksheet.getByRole('button', {name:'Save calibration', exact:true}).click();
    await expect(worksheet.getByLabel('Curve to assign')).toHaveValue('Simulated peat');
    expect(savedCurve?.device_id).toBe('testbed-device');
    expect(assignmentCommands).toEqual([]);
    // Pots go into the picked group: both into Control, then pot 2 across to Drought.
    await expect(page.getByRole('radio', { name: 'Control', exact: true })).toBeChecked();
    await page.getByRole('button', { name: 'Select all', exact: true }).click();
    await page.getByRole('radio', { name: 'Drought', exact: true }).check();
    await page.getByRole('button', { name: /^Pot 2\b/ }).click();
    await expect(page.getByRole('button', { name: /^Pot 2\b/ })).toHaveAccessibleName(/Drought/);
    await worksheet.getByRole('button', {name:'Review assignment'}).click();
    expect(assignmentCommands).toEqual([]);
    await worksheet.getByRole('button', {name:'Confirm assignment'}).click();
    await expect.poll(() => assignmentCommands.map(c => c.command_type)).toEqual(['update_system_state','create_calibration','apply_calibration','update_system_state']);
    expect(assignmentCommands[2].payload.pairing_names).toEqual(['Zone1-Pot1','Zone1-Pot2']);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', {name:'Create experiment',exact:true}).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('new-experiment-mobile.png'), fullPage: true });
    // Create checks the setup and asks for confirmation on the same screen; nothing is created until it is given.
    await page.getByRole('button', { name: 'Create experiment', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Ready to start', exact: true })).toContainText('Current controller settings already match');
    await expect(page.getByLabel('Experiment name', { exact: true })).toBeDisabled();
    expect(builderRequests.map(request => request.action)).toEqual(['preflight', 'preflight']);
    await page.screenshot({ path: test.info().outputPath('new-experiment-confirm-mobile.png'), fullPage: true });
    await page.getByRole('button', { name: 'Edit setup', exact: true }).click();
    await expect(page.getByLabel('Experiment name', { exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Create experiment', exact: true }).click();
    await page.getByRole('button', { name: 'Confirm and create', exact: true }).click();
    // The new experiment opens by itself.
    await expect(page.getByRole('heading', { name: 'Testbed calibration trial', exact: true })).toBeVisible();
    expect(builderRequests.map(request => [request.action, request.project_id])).toEqual([['preflight', mainProject], ['preflight', testbedProject], ['preflight', testbedProject], ['launch', testbedProject]]);
    expect(builderRequests[3].draft.mode).toBe('calibration');
    expect(savedAlerts).toMatchObject({eid:'new-study-id',device:'testbed-device',low:22,high:38,active:true,follow:null});
    // Creating with alerts on also turns on this person's email for pot alerts, keeping what they had.
    expect(preferenceWrites.map(write => write.selected_channel)).toEqual(['email']);
    expect(preferenceWrites[0]).toMatchObject({selected_enabled:true,selected_destination:email,selected_event_types:['operation_failed', 'pot_moisture']});
    expect(builderRequests[3].draft.assignments.map((assignment: { treatment: string; watering_enabled: boolean; target_vwc_percent: number }) => [assignment.treatment, assignment.watering_enabled, assignment.target_vwc_percent]).sort())
      .toEqual([['Control', true, 30], ['Drought', true, 10]]);
    expect(calibrationWrites).toEqual([]);
    await page.getByRole('link', { name: /Home/ }).click();
    await expect(page.getByRole('group', { name: 'Four-pot testbed', exact: true })).toContainText('Testbed calibration trial');
    await expect(rhee).toContainText('Huiqiao Pan experiment');
    // Settings is retired: an old Settings link opens the experiment, and the menu has no Settings.
    await page.goto('/portal?experiment=new-study&settings=calibrations&project='+testbedProject);
    await expect(page).toHaveURL(url => !url.searchParams.has('settings') && url.searchParams.get('experiment') === 'new-study');
    await expect(page.getByRole('heading',{name:'Reference studies',exact:true})).toHaveCount(0);
    await page.locator('.px-more-actions > summary').click();
    const moreMenu = page.locator('.px-more-actions .px-menu-panel');
    await expect(moreMenu.getByRole('button', { name: 'Settings', exact: true })).toHaveCount(0);
    expect(calibrationWrites).toEqual([]);
    await page.goto('/portal?view=account&project='+testbedProject);
    // Account has email only, already on from the experiment.
    await expect(page.getByText(/phone/i)).toHaveCount(0);
    await expect(page.getByRole('button', {name:'Send test email'})).toBeVisible();
    await expect(page.getByText('Recent', {exact:true})).toHaveCount(0);
    await expect(page.getByLabel('Email me when a pot goes out of range')).toBeChecked();
    expect(preferenceWrites).toHaveLength(1);
    const machineAlerts = page.getByLabel(/Email me about sensor, valve and connection faults/);
    await expect(machineAlerts).not.toBeChecked();
    await machineAlerts.check();
    await page.getByRole('button', {name:'Save', exact:true}).click();
    await expect(page.getByText('Saved',{exact:true})).toBeVisible();
    expect(preferenceWrites[1]).toMatchObject({selected_project_id:testbedProject, selected_channel:'email',
      selected_event_types:['operation_failed', 'pot_moisture', 'machine_fault'],selected_destination:email});
    await page.reload();
    await expect(machineAlerts).toBeChecked();
    await expect(machineAlerts).toBeEnabled();
    await machineAlerts.uncheck();
    await page.getByRole('button', {name:'Save', exact:true}).click();
    await expect(page.getByText('Saved',{exact:true})).toBeVisible();
    expect(preferenceWrites[2].selected_event_types).toEqual(['operation_failed', 'pot_moisture']);
    // An administrator invites someone by email; the link itself never reaches this page.
    await page.getByLabel('Email to invite').fill('New.Person@example.edu');
    await page.getByRole('button', {name:'Send invite', exact:true}).click();
    await expect(page.getByText('Invitation sent to new.person@example.edu')).toBeVisible();
    expect(inviteRequests).toEqual([{projectId:testbedProject, email:'new.person@example.edu'}]);
    showPotAlert = true;
    await page.goto('/portal?view=account&project='+testbedProject+'#pot-alerts');
    const privateAlerts = page.getByRole('region',{name:'Pot alerts'});
    await expect(privateAlerts.getByRole('heading',{name:'Pot alerts'})).toBeVisible();
    await expect(privateAlerts.getByRole('link',{name:'Pot moisture alert'})).toHaveAttribute('href','/portal?experiment=new-study&pot=Zone1-Pot2');
  });
}
