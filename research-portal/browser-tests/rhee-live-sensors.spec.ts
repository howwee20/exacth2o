import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

// The live sensor graph on the Calibration Test screen, drawn from real Rhee readings taken on 2026-12-01
// while the operator opened pot 1's outlet for 5 s. The page may start, annotate and stop readings only.
const saved=JSON.parse(readFileSync(new URL('./fixtures/rhee-pot4-saved-run.json',import.meta.url),'utf8'));
const live=JSON.parse(readFileSync(new URL('./fixtures/rhee-live-readings-2026-12-01.json',import.meta.url),'utf8'));
test('Rhee phone shows live readings for every sensor outside an experiment', async ({ page }) => {
  const project='22222222-2222-4222-8222-222222222222', device='3100e37ee3205651fe3dd86dafd4dc0c';
  const user={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',email:'field@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
  const exp=Math.floor(Date.now()/1000)+3600;
  const token=`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({sub:user.id,role:'authenticated',aud:'authenticated',exp})).toString('base64url')}.test`;
  await page.addInitScript(({token,user,exp})=>localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token',JSON.stringify({access_token:token,refresh_token:'test',token_type:'bearer',expires_in:3600,expires_at:exp,user})),{token,user,exp});
  const now=new Date().toISOString(), base=saved.status.run, opened=Date.parse(live.valve.openedAt);
  const keys=Object.keys(live.samples), started=Math.min(...keys.map(k=>live.samples[k][0][0]));
  const watch=(isLive:boolean)=>({live:isLive,startedAt:started,until:started+3600000,sweeps:12,sweepMs:70000,cursor:3,probing:55,scheduled:26,reporting:keys.length,
    keys:[...keys,...Object.keys(live.quiet)],coefficients:[100.68,-0.1289,0.00004],samples:live.samples,quiet:live.quiet});
  let state:'review'|'live'|'stopped'='review';
  const notes:{t:number;by:string;text:string}[]=[{t:opened,by:user.id,text:'Opened pot 1 for 5 s'}];
  const run=()=>state==='review'?base:{...base,status:state==='live'?'running':'review',phase:state==='live'?'monitor':'review',updatedAt:now,
    message:state==='live'?'Reading 81 sensors that are not in an experiment · pass 13 · 3/55 probed. No valve opens.':'Live readings stopped. No valve was opened. Your setup is saved.',
    setup:{...base.setup,observations:notes},watch:watch(state==='live')};
  const config={project_id:project,device_id:device,pairings:[],sensors:[],calibrations:[{name:base.setup.curve,polynomialCoefficientsCommaDelimited:'100.68,-0.1289,0.00004'}],groups:[],observed_at:now,updated_at:now,config_hash:'preview'};
  const actions:string[]=[];
  await page.route('https://*.supabase.co/**',async route=>{
    const req=route.request(),url=new URL(req.url()),endpoint=url.pathname.split('/').pop();let data:unknown=[];
    switch(endpoint){
      case 'user':data=user;break;
      case 'portal_access':data=[{project_id:project,role:'researcher',access_scope:'project',email:user.email,created_at:now}];break;
      case 'projects':data=[{id:project,name:'Matt Greenhouse'}];break;
      case 'devices':data=[{id:device}];break;
      case 'device_config_state':data=url.searchParams.has('device_id')?config:[config];break;
      case 'rhee-discovery':{
        const body=req.postDataJSON();if(!['status','trace'].includes(body.action))actions.push(body.action);
        if(body.action==='trace'){data=saved.traces[body.pot]??{trace:null,coverage:null};break;}
        if(body.action==='monitor')state='live';
        else if(body.action==='stop')state='stopped';
        else if(body.action==='mark')notes.push({t:opened+240000,by:user.id,text:body.text});
        else expect(body.action).toBe('status');
        data={run:run()};break;}
      case 'device_runtime_state':case 'latest_device_state':case 'commissioning_sessions':data=null;break;
      default:if(req.method()==='POST' && /control-command|manual-hold/.test(url.pathname))throw Error('Unexpected controller write');
    }
    await route.fulfill({json:data,headers:{'content-range':'*/0'}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(`/portal?view=new-experiment&discovery=${base.id}`);
  // From the reviewed setup, one tap starts readings. The copy says what it will and will not do.
  await expect(page.getByText('Readings only. No valve opens.')).toBeVisible();
  await page.getByRole('button',{name:'Start live readings'}).click();
  const card=page.getByRole('region',{name:'Live sensor readings'});
  await expect(card.getByRole('heading',{name:'Sensors not in an experiment'})).toBeVisible();
  await expect(card.getByText('37 of 81 reporting · pass 13 · each read about every 1 min')).toBeVisible();
  await expect(card.getByText('Live',{exact:true})).toBeVisible();
  await expect(card.getByRole('img',{name:/Live VWC % for 37 sensors not in an experiment/})).toBeVisible();
  await expect(card.getByText('Lines between dots are not measurements.',{exact:false})).toBeVisible();
  await expect(card.getByText('D30GQN2D:d (no answer)')).toBeVisible();
  await expect(card.getByText('Opened pot 1 for 5 s')).toBeVisible();
  // The sensor that rose leads the table: the real response to the pot 1 pulse.
  const first=card.locator('.dt-readings button.dt-row').first();
  await expect(first).toContainText('A');await expect(first).toContainText('D30GQN2D');await expect(first).toContainText('+1.44');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await card.screenshot({path:test.info().outputPath('rhee-live-sensors-level-phone.png')});
  await card.getByRole('button',{name:'Change since first reading'}).click();
  await card.getByRole('button',{name:'Raw counts'}).click();
  await expect(first).toContainText('+42.5');
  await card.screenshot({path:test.info().outputPath('rhee-live-sensors-change-phone.png')});
  // A timestamped note, then a refresh: the readings and the note are still there.
  await card.getByLabel('Note what you just did').fill('Poured 200 mL by hand on pot 1');
  await card.getByRole('button',{name:'Mark now'}).click();
  await expect(card.getByText('Poured 200 mL by hand on pot 1')).toBeVisible();
  await page.reload();
  await expect(card.getByText('Poured 200 mL by hand on pot 1')).toBeVisible();
  await expect(card.getByText('37 of 81 reporting',{exact:false})).toBeVisible();
  await card.getByRole('button',{name:'Stop live readings'}).click();
  await expect(page.getByText('Live readings stopped. No valve was opened. Your setup is saved.',{exact:false})).toBeVisible();
  await expect(card.getByRole('button',{name:'Start live readings again'})).toBeVisible();
  // The saved setup underneath is untouched, and nothing but read-only actions were sent.
  await expect(page.getByText('14 of 34 responded · D30GQN2D 0/20 · pot 4 unresolved')).toBeVisible();
  expect(actions).toEqual(['monitor','mark','stop']);
});
