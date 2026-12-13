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
  const sensors = [1,2].map(n => ({source_sensor_id:n, position_number:50 + n, source_pairing_name:"P"+n,
    display_label:"Pot "+n, sensor_key:"SIM:"+n, board_serial_id:"SIM", latest_reading_at:new Date().toISOString(),
    latest_calibrated_value:18, live_point_count:1}));
  let study: Record<string,unknown> | null = null;
  const writes:string[] = [];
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
    else if (path === '/rest/v1/walker_portal_experiments') data = new URL(route.request().url()).searchParams.has('id') ? study : study ? [study] : [];
    else if (path.endsWith('/walker_observation_sensor_metadata')) data = sensors;
    else if (path.endsWith('/walker_experiment_pot_reservations')) data = [];
    else if (path.endsWith('/walker_study_setup_access')) data = {can_edit_any:false,autopair_ready:false,reason:'Walker needs confirmed valve routes.'};
    else if (path.endsWith('/save_walker_observation_plan')) {
      const body = route.request().postDataJSON();
      writes.push(path);
      expect(body.expected_version).toBe(-1);
      expect(body.design.mode).toBe('observation');
      expect(body.design.assignments.map((a:{sensor_id:number;treatment:string; target_vwc_percent:number}) => [a.sensor_id,a.treatment,a.target_vwc_percent]))
        .toEqual([[1,'Drought',10],[2,'Control',30]]);
      expect(body.design.pending_assignments).toEqual([expect.objectContaining({pot_number:100,treatment:'Drought'})]);
      data = study = {pending_pot_numbers:[100],id:body.study_id,project_id:status.project_id,device_id:status.device_id,name:body.study_name,sensor_ids:[1,2],
        started_at:new Date(Date.now()-120000).toISOString(),created_at:new Date().toISOString(),created_by:id,plan:body.design,plan_version:1};
    } else if (path.endsWith('/walker_live_observation_snapshot')) data = { ...status, sensors,
      series:sensors.map(s => ({source_sensor_id:s.source_sensor_id,points:[{at:new Date().toISOString(),average:18}]})),
      range_start:new Date(Date.now()-3600000).toISOString(),range_end:new Date().toISOString(),bucket_seconds:900 };
    else if (/rhee-discovery|experiment-builder|control-command|manual-hold/.test(path)) throw Error('Unexpected controller path '+path);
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
  // More has no Create experiment. After the refresh the researcher still starts one from Walker's card on Home.
  await page.locator('.px-more-actions > summary').click();
  await expect(page.locator('.px-more-actions .px-menu-panel').getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
  await expect(page.locator('.px-more-actions .px-menu-panel').locator('a,button').filter({ hasText: /create|new experiment/i })).toHaveCount(0);
  await page.locator('.px-more-actions > summary').click();
  await page.getByRole('link', { name: /Home/ }).click();
  await expect(page.getByRole('link', { name: 'New experiment on Walker Pi', exact: true })).toHaveAttribute('href', /view=walker-new-experiment/);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Walker Pi', exact: true })).toBeVisible();
  const pots = page.getByRole('button', {name:'Pots', exact:true});
  if (await pots.getAttribute('aria-expanded') !== 'true') await pots.click();
  await expect(page.getByRole('button', {name:'Show all', exact:true})).toBeVisible();
  await expect(page.getByText('Saved views', {exact:true})).toBeVisible();
  await expect(page.getByText('Calibration & AutoPair', {exact:true})).toHaveCount(0);
  await page.goto('/portal?view=walker-new-experiment');
  await page.getByLabel('Experiment name',{exact:true}).fill('Walker group references');
  await page.getByRole('button',{name:'Pot 51, Available',exact:true}).click();
  await page.getByRole('button',{name:'Pot 52, Available',exact:true}).click();
  const first = page.getByRole('button', {name:/^Pot 51,/});
  const before = await first.evaluate(el => getComputedStyle(el).backgroundColor);
  await page.getByRole('radio',{name:'Drought',exact:true}).check();
  await first.click();
  await expect(first).toHaveAccessibleName('Pot 51, Drought, selected');
  await expect.poll(() => first.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(before);
  await page.getByRole('button',{name:'Pot 100, Available',exact:true}).click();
  await page.getByRole('button',{name:'Sensors',exact:true}).click();
  await expect(page.getByRole('region',{name:'Sensor pairing'}).getByRole('listitem').first()).toContainText('Pot ');
  await expect(page.getByLabel('Pot numbers to match')).toHaveCount(0);
  await page.getByRole('button',{name:'Create experiment',exact:true}).click();
  await page.getByRole('button',{name:'Confirm and create'}).click();
  await expect(page.getByRole('heading',{name:'Walker group references'})).toBeVisible();
  await expect(page.getByRole('slider',{name:/^(Control|Drought) target$/})).toHaveCount(2);
  await page.getByRole('button',{name:'Watering',exact:true}).click();
  await expect(page.getByRole('button', {name:'Start automatic watering · Unavailable in portal'})).toBeDisabled();
  await expect(page.getByText('Pot 100 · Awaiting probe ID', {exact:true})).toBeVisible();
  await expect(page.getByRole('region', { name: 'Watering activity', exact: true }).getByRole('status')).toHaveText('0 openings');
  expect(writes).toHaveLength(1);
  await page.goto('/portal?view=controller');
  await expect(page.locator('.px-system-tile-name')).toHaveText(['Walker Pi']);
});
