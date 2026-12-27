import { rheeShownMachine } from './rhee-machine';
import { expect, test, type Page } from '@playwright/test';

// One availability rule for study creation, study editing and both AutoPair screens.
// Dec 2 audit: finding 02 (Settings → Autopair called Calibration Test's pots 1 and 2 "ready"),
// finding 08 (Pan's editor listed pots 66, 68, 70, 72, 74 and 76 twice) and finding 09 (a tab left
// open offered pot 49 after another study took it). Every backend is a test double; nothing is watered.
const project = '22222222-2222-4222-8222-222222222222', device = '3100e37ee3205651fe3dd86dafd4dc0c';
const user = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', email: 'field@example.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
const qaName = 'QA Dec 2 Rhee lifecycle';

// Rhee's user-confirmed routes for the pots used here: pots 1-48 on 0x24, 49-96 on 0x20.
const valve = (pot: number) => pot <= 48 ? { relayAddress: '0x24', address: String(pot) } : { relayAddress: '0x20', address: String(pot - 48) };
const reported = (name: string, pot: number, sensor: string, watering = false) => ({
  name, sensorId: 500 + pot + (name.startsWith('Huiqiao') ? 1000 : 0), valveId: 1500 + pot, Sensor: { boardSerialId: sensor.split(':')[0], address: sensor.split(':')[1] }, Valve: valve(pot),
  WTCPercentLimit: watering ? 35 : -999999, ValveOpenTime: watering ? 4000 : 2000, MeasurementInterval: 600000,
});
const range = (from: number, count: number) => Array.from({ length: count }, (_, index) => from + index);
const calibration = range(1, 12).map(pot => reported(`Zone1-Pot${String(pot).padStart(2, '0')}`, pot, `D30GQN2D:${String.fromCharCode(64 + pot)}`));
const pan = range(65, 12).map(pot => reported(`Huiqiao-Zone3-Pot${pot}`, pot, `D30GQN2E:${String.fromCharCode(79 + pot - 65)}`, true));
// The six older pairings still on the valves of Pan's even pots.
const older = [66, 68, 70, 72, 74, 76].map(pot => reported(`Zone${Math.ceil(pot / 25)}-Pot${pot}`, pot, `D30GQN2D:${String.fromCharCode(97 + pot - 66)}`));
const free = [reported('Zone1-Pot13', 13, 'D30GQN2D:M'), reported('Zone2-Pot49', 49, 'D30GQN2D:x')];
const pairings = [...calibration, ...free, ...pan, ...older];
const potOf = (name: string) => Number(/Pot(\d+)$/.exec(name)![1]);
const assignment = (row: ReturnType<typeof reported>) => ({ pairing_name: row.name, zone: Math.ceil(potOf(row.name) / 25), pot_number: potOf(row.name), crop: null, treatment: 'Control', block: null, substrate: null,
  target_vwc_percent: null, measurement_interval_minutes: 10, sensor_key_snapshot: `${row.Sensor.boardSerialId}:${row.Sensor.address}`, valve_key_snapshot: `${row.Valve.relayAddress}:${row.Valve.address}` });
const study = (id: string, name: string, status: string, rows: ReturnType<typeof reported>[]) => ({ id: `${id}-0000-4000-8000-000000000000`.padStart(36, 'a'), slug: id, name, description: '', mode: 'calibration', status,
  watering_state: 'off', started_at: new Date(Date.now() - 86_400_000).toISOString(), current_revision_id: 'bbbbbbbb-0000-4000-8000-0000000000aa', current_version: 2,
  pairing_names: rows.map(row => row.name), assignments: rows.map(assignment) });

async function open(page: Page, path: string) {
  const now = Date.now(), iso = (offset = 0) => new Date(now + offset).toISOString();
  const exp = Math.floor(now / 1000) + 3600;
  const token = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: user.id, role: 'authenticated', aud: 'authenticated', exp })).toString('base64url')}.test`;
  await page.addInitScript(({ token, user, exp }) => localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token', JSON.stringify({ access_token: token, refresh_token: 'test', token_type: 'bearer', expires_in: 3600, expires_at: exp, user })), { token, user, exp });
  const config = { project_id: project, device_id: device, pairings, sensors: [], valves: range(1, 96).map(valve), board_config: [{ address: '0x24' }, { address: '0x20' }],
    calibrations: [{ name: 'matts greenhouse pots', polynomialCoefficientsCommaDelimited: '100.68,-0.1289,0.00004' }], groups: [], observed_at: iso(), updated_at: iso(), config_hash: 'availability-test' };
  const state = { qaTookPot49: false };
  const submitted: { action: string; names: string[] }[] = [];
  const controllerWrites: string[] = [];
  const catalog = () => [study('pan', 'Huiqiao Pan experiment', 'active', pan), study('calibration-test', 'Calibration Test', 'published_sensing', calibration),
    ...(state.qaTookPot49 ? [study('qa-dec-2', qaName, 'published_sensing', [free[1]])] : [])];
  await page.route('https://*.supabase.co/**', async route => {
    const req = route.request(), url = new URL(req.url()), endpoint = url.pathname.split('/').pop();
    let data: unknown = [], status = 200;
    switch (endpoint) {
      case 'user': data = user; break;
      case 'portal_access': data = [{ project_id: project, role: 'researcher', access_scope: 'project', email: user.email, created_at: iso(), user_id: user.id }]; break;
      case 'projects': data = [{ id: project, name: 'Rhee Lab' }]; break;
      case 'devices': data = [{ id: device }]; break;
      case 'device_config_state': data = url.searchParams.has('device_id') ? config : [config]; break;
      case 'device_runtime_state': data = { project_id: project, device_id: device, controller_state: 'RUNNING', pi_online: true, state_observed_at: iso(-10_000), state_fresh_until: iso(300_000) }; break;
      case 'latest_device_state': case 'commissioning_sessions': data = url.searchParams.has('limit') && endpoint === 'commissioning_sessions' ? [] : null; break;
      case 'portal_experiment_catalog': data = catalog(); break;
      case 'sensor_readings': {
        // Every sensor reported a minute ago, so the only reason a pot is not ready is the one under test.
        const keys = /^in\.\((.*)\)$/.exec(url.searchParams.get('sensor_key') ?? '')?.[1];
        if (keys && !url.searchParams.has('or')) data = keys.split(',').map((key, index) => ({ id: index + 1, sensor_key: key.replace(/^"|"$/g, ''), calibrated_value: 20, device_recorded_at: iso(-60_000), server_received_at: iso(-55_000) }));
        break;
      }
      case 'rhee-discovery': data = req.postDataJSON().action === 'machine' ? { machine: rheeShownMachine } : req.postDataJSON().action === 'readiness' ? { readiness: { ready: true, reasons: [] } } : { run: null }; break;
      case 'experiment-builder': {
        const body = req.postDataJSON();
        const names = (body.draft?.assignments ?? []).map((item: { pairing_name: string }) => item.pairing_name);
        submitted.push({ action: body.action, names });
        // The server's own check, as experiment-builder now answers when a running study holds a submitted pot.
        if (state.qaTookPot49 && names.includes('Zone2-Pot49')) { status = 409; data = { error: `Pot 49 is in use by ${qaName}.`, occupancy_conflicts: [{ pairing_name: 'Zone2-Pot49', experiment_name: qaName }] }; }
        else { controllerWrites.push('experiment-builder:' + body.action); status = 500; data = { error: 'This test saves nothing' }; }
        break;
      }
      default:
        if (req.method() === 'POST' && /control-command|manual-hold/.test(url.pathname)) { controllerWrites.push(url.pathname); throw Error('Unexpected controller write ' + url.pathname); }
        if (url.pathname.includes('/rpc/')) data = false;
    }
    await route.fulfill({ status, json: data, headers: { 'content-range': '*/0' } });
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.goto(path);
  return { state, submitted, controllerWrites };
}

const mapPot = (page: Page, pot: number) => page.locator(`.ac-map-pot[data-pot="${pot}"]`);

test('New experiment on Rhee locks Calibration Test pots 1-12 and Pan pots 65-76, each lock naming its study', async ({ page }) => {
  const { controllerWrites } = await open(page, '/portal?view=new-experiment');
  await expect(page.getByText('0 selected · 71 available')).toBeVisible();
  for (const pot of range(1, 12)) {
    await expect(mapPot(page, pot)).toHaveAccessibleName(`Pot ${pot}, In use by Calibration Test`);
    await expect(mapPot(page, pot)).toHaveAttribute('aria-disabled', 'true');
  }
  for (const pot of range(65, 12)) {
    await expect(mapPot(page, pot)).toHaveAccessibleName(`Pot ${pot}, In use by Huiqiao Pan experiment`);
    await expect(mapPot(page, pot)).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(mapPot(page, 13)).toHaveAccessibleName('Pot 13, Available');
  await expect(mapPot(page, 49)).toHaveAccessibleName('Pot 49, Available');
  // A locked pot cannot be taken by clicking it or by typing its number.
  await mapPot(page, 1).click({ force: true });
  await expect(mapPot(page, 1)).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Pot numbers or range').fill('1-2, 66');
  await page.getByRole('button', { name: 'Add to group' }).click();
  await expect(page.getByText('Unavailable pots: 1, 2, 66. Edit the range to continue.')).toBeVisible();
  await expect(page.getByText('0 selected · 71 available')).toBeVisible();
  expect(controllerWrites).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('new-experiment-locks.png'), fullPage: true });
});

test('the Autopair page locks the same pots, where pots 1 and 2 used to read as ready', async ({ page }) => {
  const { controllerWrites } = await open(page, '/portal?view=autocalibrate');
  await expect(page.getByRole('heading', { name: 'Autopair', level: 1 })).toBeVisible();
  // Only the two pots no study holds are ready.
  await expect(page.getByRole('button', { name: 'Select all ready (2)' })).toBeVisible();
  for (const pot of range(1, 12)) {
    await expect(mapPot(page, pot)).toHaveAccessibleName(new RegExp(`^Pot ${pot}, output ${pot}, 0x24:${pot}, In use by Calibration Test$`));
    await expect(mapPot(page, pot)).toHaveAttribute('aria-disabled', 'true');
  }
  for (const pot of range(65, 12)) {
    await expect(mapPot(page, pot)).toHaveAccessibleName(new RegExp(`^Pot ${pot}, output ${pot}, 0x20:${pot - 48}, In use by Huiqiao Pan experiment$`));
    await expect(mapPot(page, pot)).toHaveAttribute('aria-disabled', 'true');
  }
  await expect(mapPot(page, 13)).toHaveAccessibleName(/, ready$/);
  await expect(mapPot(page, 49)).toHaveAccessibleName(/, ready$/);
  // Selecting everything ready takes neither study's pots, and a locked pot does not respond.
  await mapPot(page, 1).click({ force: true });
  await mapPot(page, 2).click({ force: true });
  await expect(page.getByText('0 selected')).toBeVisible();
  await expect(page.locator('.ac-map-detail')).toContainText('In use by Calibration Test');
  await page.getByRole('button', { name: 'Select all ready (2)' }).click();
  await expect(page.locator('.ac-map-pot.is-selected')).toHaveCount(2);
  await expect(mapPot(page, 1)).toHaveAttribute('aria-pressed', 'false');
  await expect(mapPot(page, 65)).toHaveAttribute('aria-pressed', 'false');
  expect(controllerWrites).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('autopair-locks.png'), fullPage: true });
});

test('a tab left open cannot claim pot 49 after another study took it', async ({ page }) => {
  const { state, submitted, controllerWrites } = await open(page, '/portal?experiment=pan');
  await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment' })).toBeVisible();
  // Another session creates the QA study on pot 49. This tab is not reloaded.
  state.qaTookPot49 = true;
  await page.evaluate(() => { (window as unknown as { tabLeftOpen?: boolean }).tabLeftOpen = true; });
  // More has no Create experiment. A new experiment starts from the system's card on Home, in the same open tab.
  await page.locator('.px-more-actions > summary').click();
  await expect(page.locator('.px-more-actions .px-menu-panel').getByRole('button', { name: 'Copy link', exact: true })).toBeVisible();
  await expect(page.locator('.px-more-actions .px-menu-panel').locator('a,button').filter({ hasText: /create|new experiment/i })).toHaveCount(0);
  await page.locator('.px-more-actions > summary').click();
  await page.getByRole('link', { name: /Home/ }).click();
  await page.getByRole('link', { name: /^New experiment on / }).click();
  await expect(page).toHaveURL(/view=new-experiment/);
  expect(await page.evaluate(() => (window as unknown as { tabLeftOpen?: boolean }).tabLeftOpen)).toBe(true);
  // The picker reads the saved studies again as it opens.
  await expect(mapPot(page, 49)).toHaveAccessibleName(`Pot 49, In use by ${qaName}`);
  await expect(mapPot(page, 49)).toHaveAttribute('aria-disabled', 'true');
  await expect(page.getByText('0 selected · 70 available')).toBeVisible();
  expect(submitted).toEqual([]);
  expect(controllerWrites).toEqual([]);
});

test("Pan's editor lists each pot once, and the server refuses a pot taken while the editor was open", async ({ page }) => {
  const { state, submitted, controllerWrites } = await open(page, '/portal?experiment=pan');
  await expect(page.getByRole('heading', { name: 'Huiqiao Pan experiment' })).toBeVisible();
  await page.locator('.px-more-actions > summary').click();
  await page.locator('.px-more-actions').getByRole('button', { name: 'Edit', exact: true }).click();
  const pots = page.locator('.xb-pots button');
  // Twelve of Pan's own, plus free pots 13 and 49. The six older names are not second choices.
  await expect(page.getByText('12 selected · 14 available')).toBeVisible();
  await expect(pots).toHaveCount(14);
  for (const pot of [66, 68, 70, 72, 74, 76]) await expect(page.locator('.xb-pots').getByRole('button', { name: new RegExp(`^Pot ${pot}\\b`) })).toHaveCount(1);
  await expect(page.locator('.xb-pots').getByRole('button', { name: /^Pot 66, / })).toHaveAttribute('aria-pressed', 'true');
  // Calibration Test's pots are listed as in use, by name, when asked for.
  await page.getByLabel('Show pots in use (12)').check();
  await expect(pots).toHaveCount(26);
  await expect(page.locator('.xb-pots').getByRole('button', { name: 'Pot 1, In use by Calibration Test', exact: true })).toBeDisabled();
  await page.getByLabel('Show pots in use (12)').uncheck();

  // Pot 49 is free when the editor opens. Another session then takes it; this editor still shows it.
  await page.locator('.xb-pots').getByRole('button', { name: /^Pot 49\b/ }).click();
  await expect(page.getByText('13 selected · 14 available')).toBeVisible();
  state.qaTookPot49 = true;
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  // The server refuses on submit and names the study; the list then shows the pot as taken.
  await expect(page.getByRole('alert').filter({ hasText: `Pot 49 is in use by ${qaName}.` })).toBeVisible();
  await expect(page.getByLabel('Show pots in use (13)')).toBeVisible();
  // The taken pot stays in the list, named, so it can be removed; saving waits until it is.
  const taken = page.locator('.xb-pots').getByRole('button', { name: `Pot 49, In use by ${qaName}, selected`, exact: true });
  await expect(taken).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  await taken.click();
  await expect(page.getByText('12 selected · 13 available')).toBeVisible();
  await expect(page.locator('.xb-pots').getByRole('button', { name: /^Pot 49\b/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  expect(submitted).toHaveLength(1);
  expect(submitted[0].action).toBe('edit_preflight');
  // What was submitted used Pan's own names for its pots, never an older alias.
  expect(submitted[0].names.filter(name => /Pot(66|68|70|72|74|76)$/.test(name)).every(name => name.startsWith('Huiqiao-'))).toBe(true);
  expect(controllerWrites).toEqual([]);
  await page.screenshot({ path: test.info().outputPath('pan-editor.png'), fullPage: true });
});

test("Rhee researcher reviews a soil curve and pot sensor, and queues only the scoped calibration batch on confirmation", async ({page}) => {
  const {controllerWrites} = await open(page, '/portal?view=new-experiment');
  const commands: {workflow?:string;batch_commands: {command_type:string;payload:Record<string,unknown>}[]}[] = [];
  await page.route('**/functions/v1/create-control-command', async route => {
    commands.push(route.request().postDataJSON());
    await route.fulfill({status:409,json:{error:"Simulated controller is disconnected"}});
  });
  await page.getByRole('button',{name:'Calibration',exact:true}).click();
  await page.getByRole('button',{name:/^Pot 13,/}).click();
  await page.getByRole('button',{name:'Sensors',exact:true}).click();
  await expect(page.getByRole('region',{name:'Sensor pairing'})).toContainText('Pot 13 · D30GQN2D:M');
  await page.getByLabel('Curve to assign').selectOption({label:'matts greenhouse pots'});
  await page.getByRole('button',{name:'Review assignment'}).click();
  await expect(page.getByText('The shared controller pauses while this curve is assigned')).toBeVisible();
  expect(commands).toEqual([]);
  await page.getByRole('region',{name:'Soil calibration worksheet'}).getByRole('button',{name:'Confirm assignment'}).click();
  await expect.poll(()=>commands.length).toBe(1);
  expect(commands[0].workflow).toBe('experiment_calibration');
  expect(commands[0].batch_commands.map(row=>row.command_type)).toEqual(['update_system_state','apply_calibration','update_system_state']);
  expect(commands[0].batch_commands[1].payload.pairing_names).toEqual(['Zone1-Pot13']);
  expect(controllerWrites).toEqual([]);
});

test('a researcher can set an idle AutoPair review aside without losing the draft or starting another run', async ({page}) => {
  const {controllerWrites} = await open(page,'/portal?view=new-experiment');
  const id = 'aaaaaaaa-0000-4000-8000-000000000005';
  const review = {id,projectId:project,deviceId:device,system:'Rhee',status:'review',phase:'review',
    setup:{name:'Earlier trial',pots:[],existing:[]},matches:[],missing:[]};
  let aside = false;
  await page.route('**/functions/v1/rhee-discovery', async route => {
    const {action} = route.request().postDataJSON();
    expect(['machine','readiness','status','record']).toContain(action);
    await route.fulfill({json:action==='machine'?{machine:rheeShownMachine}:action==='readiness'?{readiness:{ready:true,reasons:[]}}:{run:aside?null:review}});
  });
  await page.route('**/rpc/parked_autopair_reviews',route=>route.fulfill({json:aside?[{id,name:'Earlier trial'}]:[]}));
  await page.route('**/rpc/set_autopair_review_aside',async route=>{
    expect(route.request().postDataJSON()).toEqual({project,device,run_id:id,put_aside:true});
    aside=true;
    await route.fulfill({json:null});
  });
  await page.reload();
  await page.getByLabel('Experiment name',{exact:true}).fill('Next trial');
  await page.getByRole('button',{name:/^Pot 14,/}).click();
  await expect(page.getByText('AutoPair is open for Earlier trial.')).toBeVisible();
  await expect(page.getByRole('button',{name:'Review AutoPair',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Set aside',exact:true}).click();
  await expect(page.getByRole('button',{name:'Reopen',exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'AutoPair, then create'})).toBeEnabled();
  await expect(page.getByLabel('Experiment name',{exact:true})).toHaveValue('Next trial');
  expect(controllerWrites).toEqual([]);
});

for(const result of ['matched','adaptive','held','reloaded','flagged','valve fault','server'] as const)test('native AutoPair '+result+' from new experiment',async({page})=>{
  await open(page,'/portal?view=new-experiment');
  const events:string[]=[];
  let run:Record<string,unknown>|null=null,saved=false,allowResult=result!=='reloaded';
  const pot=13,name='Pair from setup', slug='pair-from-setup';
  const match={pot,name:free[0].name,sensorKey:'D30GQN2D:M',valveKey:'0x24:13',delta:0.64};
  await page.route('**/functions/v1/rhee-discovery',async route=>{
    const b=route.request().postDataJSON();
    if(b.action==='machine')return route.fulfill({json:{machine:rheeShownMachine}});
    if(b.action==='readiness')return route.fulfill({json:{readiness:{ready:true,reasons:[]}}});
    if(b.action==='graph')return route.fulfill({json:{asOf:Date.now(),keys:[],samples:{},coefficients:[0,1],events:[]}});
    if(b.action==='start'){
      events.push('start');expect(b).toMatchObject({projectId:project,deviceId:device,setup:{name,retest:true,pots:[{pot}],existing:[]}});
      run={id:'native-run',intent:{draft:b.intent.draft,phase:'pairing'},projectId:project,deviceId:device,owner:true,system:'Test lab',sequence:true,workerVersion:2,status:'running',phase:'baseline',pot,finished:0,message:'Baseline 1/2 · 11/41',setup:b.setup,matches:[],missing:[]};
      if(result==='server')run.handsOff=true;
    }else if(result==='server' && b.action==='status' && run){
      if(!b.followId)return route.fulfill({json:{run}});
      expect(b.followId).toBe('native-run');
      saved=true;
      return route.fulfill({json:{run:{id:'native-run',projectId:project,deviceId:device,owner:true,status:'closed',completedSlug:slug}}});
    }else if(b.action==='status'&&run?.status==='running'&&allowResult&&['flagged','valve fault'].includes(result)){
      const valve=result==='valve fault';
      run={...run,continueOnMiss:true,phase:'review',status:'review',pot:undefined,finished:1,missing:[pot],retryRevision:98,
        evidence:{[pot]:{reason:valve?'Valve close not confirmed':'No VWC rise',rises:[]}},
        unconfirmed:valve?[{pot,at:Date.now(),why:'Output timing'}]:[]};
    }else if(b.action==='retry'){
      expect(b.retryRevision).toBe(98);expect(b.repulse??[]).toEqual(result==='valve fault'?[pot]:[]);events.push('retry');allowResult=false;
      run={...run,phase:'baseline',pot,status:'running',message:'Baseline 1/2 · 1/23',missing:[]};
    }else if(b.action==='status'&&run?.status==='running'&&allowResult){
      run={...run,status:'review',phase:'review',finished:1,matches:result==='held'?[]:[match],missing:result==='held'?[pot]:[],message:result==='held'?'No sensor rose.':'Review the results.'};
      if(result==='adaptive')run={...run,reviewPots:[pot],retryRevision:43,matches:[{...match,delta:0.22}]};
    }else if(b.action==='apply'){
      if(result==='adaptive')expect(b.reviewRevision).toBe(43);
      events.push('apply');run={...run,status:'ready',message:'Saved pairings confirmed.'};}
    else if(b.action==='claim_creation'){events.push('claim');run={...run,intent:{...run.intent,phase:'creating'}};}
    else if(b.action==='close'){events.push('close');run=null;}
    await route.fulfill({json:{run}});
  });
  await page.route('**/functions/v1/experiment-builder',async route=>{
    const b=route.request().postDataJSON();events.push(b.action);
    expect(b.draft.assignments.map((a:{pairing_name:string})=>a.pairing_name)).toEqual([match.name]);
    if(b.action==='preflight')return route.fulfill({json:{draft:b.draft,plan:{change_count:0,changes:[],commands:[],pairing_count:1,requires_controller_stop:false,final_controller_state:'running'},config_hash:'checked',inventory_updated_at:new Date().toISOString()}});
    expect(b.action).toBe('launch');saved=true;
    await route.fulfill({json:{experiment_id:'aaaaaaaa-0000-4000-8000-000000000001',experiment_slug:slug,status:'active',command_ids:[]}});
  });
  await page.route('**/rest/v1/portal_experiment_catalog*',r=>r.fulfill({json:saved?[study(slug,name,'active',[free[0]])]:[]}));
  await page.reload();await page.getByLabel('Experiment name',{exact:true}).fill(name);
  await page.getByRole('button',{name:'Calibration',exact:true}).click();
  await mapPot(page,pot).click();
  await page.getByRole('button',{name:'View AutoPair'}).click();
  await page.getByRole('button',{name:'AutoPair, then create'}).click();
  if(result==='reloaded'){
    await expect(page).toHaveURL(/discovery=native-run/);await page.evaluate(()=>sessionStorage.clear());await page.reload();
    await expect(page.getByRole('region',{name:'AutoPair progress'})).toContainText('Pot 13 · Baseline 1/2');
    await expect(page.locator('.trace-time-mark.is-opening')).toHaveCount(0);allowResult=true;
  }
  if(result==='flagged'||result==='valve fault'){
    const panel=page.getByRole('region',{name:'AutoPair progress'});
    // A flagged pot never stops the screen: it names the pot and the reason, and one button tries it again.
    await expect(panel).toContainText(result==='valve fault'?'Valve close not confirmed':'No VWC rise');
    await expect(panel).toContainText('0/1 paired');
    await expect(panel).not.toContainText(/stopped|blocked|locked/i);
    await panel.getByRole('button',{name:result==='valve fault'?'Test pot 13 again':'Retry pot 13'}).click();
    await expect(panel).toContainText('Pot 13 · Baseline 1/2');
    expect(events).toEqual(['start','retry']);
    return;
  }
  if(result==='held'){
    await expect(page.getByRole('region',{name:'AutoPair progress'})).toContainText('No sensor rose');
    await expect(page.getByRole('region',{name:'AutoPair progress'})).toContainText('0/1 paired');
    expect(events).toEqual(['start']);return;
  }
  if(result==='adaptive'){
    const panel=page.getByRole('region',{name:'AutoPair progress'});
    await expect(panel.getByRole('list',{name:'Proposed matches'})).toContainText('D30GQN2D:M · +0.22 VWC points');
    expect(events).toEqual(['start']);
    await panel.getByRole('button',{name:'Confirm and continue with 1 pot'}).click();
  }
  await expect(page).toHaveURL(/experiment=pair-from-setup/);
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'VWC',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(events).toEqual(result==='server'?['start']:['start','apply','preflight','claim','launch','close']);
});

test('valves finishing closing while looking at traces never arms or starts a valve',async({page})=>{
  await open(page,'/portal?view=new-experiment');
  let ready=false;const writes:string[]=[];
  await page.route('**/functions/v1/rhee-discovery',async r=>{
    const {action}=r.request().postDataJSON();
    if(!['machine','readiness','status','record'].includes(action))writes.push(action);
    await r.fulfill({json:action==='machine'?{machine:rheeShownMachine}:action==='readiness'?{readiness:{ready,reasons:ready?[]:['Valves closing on Test: valve watchdog: cron_svc unresponsive.'],darkAdapters:[],connected:true}}:{run:null}});
  });
  await page.clock.install();
  await page.reload();await page.getByLabel('Experiment name',{exact:true}).fill('View live readings');
  await mapPot(page,13).click();
  // Valves that are still closing hold back a pulse, never the experiment: creating stays open, with no reason to read.
  await expect(page.getByRole('button',{name:/^Create/})).toBeEnabled();
  await expect(page.getByText(/Valves closing|Watering unavailable/)).toHaveCount(0);
  await page.getByRole('button',{name:'View AutoPair'}).click();
  await expect(page.getByRole('button',{name:'AutoPair, then create'})).toBeDisabled();
  await expect(page.getByText('Valves closing on Test: valve watchdog: cron_svc unresponsive.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Pot 13 · M'})).toBeVisible();
  ready=true;await page.clock.fastForward(31000);
  await expect(page.getByRole('button',{name:'AutoPair, then create'})).toBeEnabled();
  expect(writes).toEqual([]);
});

test('a registered machine with no confirmed outlets still opens its selected sensor traces',async({page})=>{
  await open(page,'/portal?view=new-experiment');
  const writes:string[]=[];
  await page.route('**/functions/v1/rhee-discovery',async r=>{
    const {action}=r.request().postDataJSON();
    if(!['machine','readiness','status','record'].includes(action))writes.push(action);
    await r.fulfill({json:action==='machine'?{machine:{...rheeShownMachine,map:[],calibration:false,reason:'No valve route is confirmed on this system yet.'}}:
      action==='readiness'?{readiness:{ready:true,reasons:[]}}:{run:null}});
  });
  await page.reload();await page.getByLabel('Experiment name',{exact:true}).fill('No confirmed outlets');
  await page.getByRole('button',{name:/^Pot 13\b/}).click();
  await page.getByRole('button',{name:'View AutoPair'}).click();
  await expect(page.getByRole('button',{name:'Pot 13 · M'})).toBeVisible();
  await expect(page.getByText('No valve route is confirmed on this system yet.',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'AutoPair, then create'})).toBeDisabled();
  expect(writes).toEqual([]);
});

test('paired Control pots start on one press after preflight without an AutoPair pulse',async({page})=>{
  const {controllerWrites}=await open(page,'/portal?view=new-experiment');
  const actions:string[]=[];
  await page.route('**/functions/v1/experiment-builder',async route=>{
    const body=route.request().postDataJSON();
    actions.push(body.action);
    expect(body.draft.assignments.map((a:{pairing_name:string})=>a.pairing_name)).toEqual([free[0].name]);
    if(body.action==='preflight')return route.fulfill({json:{draft:body.draft,plan:{change_count:1,changes:[{pairing_names:[free[0].name]}],commands:[],pairing_count:1,requires_controller_stop:true,final_controller_state:'running'},inventory_updated_at:'2026-12-13T12:00:00Z',config_hash:'tested-hash'}});
    expect(body.reviewed_config_hash).toBe('tested-hash');
    await route.fulfill({json:{experiment_id:'aaaaaaaa-0000-4000-8000-000000000001',experiment_slug:'paired-control',status:'active',command_ids:[]}});
  });
  await page.getByLabel('Experiment name',{exact:true}).fill('Paired control');
  await mapPot(page,13).click();
  await page.getByRole('button',{name:'Create and start watering'}).click();
  await expect.poll(()=>actions).toEqual(['preflight','launch']);
  expect(controllerWrites).toEqual([]);
});

test('Edit offers AutoPair for free additions without testing existing assignments',async({page})=>{
  const {controllerWrites}=await open(page,'/portal?experiment=pan');
  await page.locator('.px-more-actions > summary').click();
  await page.locator('.px-more-actions').getByRole('button',{name:'Edit',exact:true}).click();
  await page.getByRole('button',{name:'Add unpaired pots',exact:true}).click();
  await mapPot(page,14).click();
  await expect(page.getByRole('button',{name:'AutoPair new pots'})).toBeEnabled();
  await expect(page.getByText(/Pots? 14 · .* per tested outlet/)).toBeVisible();
  const requested:number[][]=[];
  await page.route('**/functions/v1/rhee-discovery',async route=>{
    const request=route.request().postDataJSON();
    if(request.action!=='start')return route.fallback();
    requested.push(request.setup.pots.map((choice:{pot:number})=>choice.pot));
    expect(request.setup.existing).toEqual([]);
    expect(request.intent.experimentId).toBe(study('pan','Pan','active',pan).id);
    expect(request.intent.draft.assignments).toHaveLength(12);
    await route.fulfill({status:409,json:{error:'Mock only. No pulse.'}});
  });
  await page.getByRole('button',{name:'AutoPair new pots'}).click();
  await expect.poll(()=>requested).toEqual([[14]]);
  expect(controllerWrites).toEqual([]);
});

// A controller left stopped takes no readings and waters nothing. Every page says so, and an admin can start it.
for (const role of ['admin', 'researcher'] as const) test(`a controller left stopped is shown to a ${role}`, async ({ page }) => {
  await open(page, '/portal');
  const at = (offset: number) => new Date(Date.now() + offset).toISOString();
  await page.route('**/rest/v1/device_runtime_state*', route => route.fulfill({ json: { project_id: project, device_id: device, controller_state: 'STOPPED', pi_online: true,
    controller_state_updated_at: at(-59 * 3600_000), state_observed_at: at(-10_000), state_fresh_until: at(300_000) } }));
  await page.route('**/rest/v1/portal_access*', route => route.fulfill({ json: [{ project_id: project, role, access_scope: 'project', email: user.email, created_at: at(0), user_id: user.id }] }));
  const sent: { command_type?: string; payload?: Record<string, unknown> }[] = [];
  await page.route('**/functions/v1/create-control-command', async route => { sent.push(route.request().postDataJSON()); await route.fulfill({ status: 409, json: { error: 'This test sends nothing' } }); });
  await page.reload();
  const notice = page.locator('.px-stopped');
  await expect(notice).toContainText('Rhee Lab controller stopped');
  await expect(notice).toContainText('no readings, no automatic watering');
  await page.screenshot({ path: test.info().outputPath(`stopped-${role}.png`) });
  if (role === 'researcher') { await expect(notice.getByRole('button')).toHaveCount(0); return; }
  await notice.getByRole('button', { name: 'Start' }).click();
  await expect(notice).toContainText('can resume automatic watering');
  await notice.getByRole('button', { name: 'Keep stopped' }).click();
  expect(sent).toEqual([]);
  await notice.getByRole('button', { name: 'Start' }).click();
  await notice.getByRole('button', { name: 'Confirm start' }).click();
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  expect(sent.at(-1)).toMatchObject({ command_type: 'update_system_state', payload: { state: 'running' } });
});
