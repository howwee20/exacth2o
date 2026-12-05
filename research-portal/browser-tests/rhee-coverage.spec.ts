import { rheeShownMachine } from './rhee-machine';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

// The saved pot 4 run from 2026-11-25, as the worker reports it: 34 eligible addresses, one board silent.
// The fixture is the worker's own status and trace replies for that run; this page must not write anything.
const saved=JSON.parse(readFileSync(new URL('./fixtures/rhee-pot4-saved-run.json',import.meta.url),'utf8'));
async function setup(page: import('@playwright/test').Page, sequence=false) {
  const project='22222222-2222-4222-8222-222222222222', device='3100e37ee3205651fe3dd86dafd4dc0c';
  const user={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',email:'field@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
  const exp=Math.floor(Date.now()/1000)+3600;
  const token=`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({sub:user.id,role:'authenticated',aud:'authenticated',exp})).toString('base64url')}.test`;
  await page.addInitScript(({token,user,exp})=>localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token',JSON.stringify({access_token:token,refresh_token:'test',token_type:'bearer',expires_in:3600,expires_at:exp,user})),{token,user,exp});
  const now=new Date().toISOString(), run=saved.status.run;
  await page.addInitScript(id=>sessionStorage.setItem('calibration-traces-paused:'+id,'1'),run.id);
  const config={project_id:project,device_id:device,pairings:[],sensors:[],calibrations:[{name:run.setup.curve,polynomialCoefficientsCommaDelimited:'100.68,-0.1289,0.00004'}],groups:[],observed_at:now,updated_at:now,config_hash:'preview'};
  const actions:string[]=[];
  let started=false;
  const continuation={pots:[4,5,6,7,8,9,10,11,12],field:[{pot:1,key:'D30GQN2D:A'},{pot:2,key:'D30GQN2D:B'},{pot:3,key:'D30GQN2D:C'}]};
  const nowMs=Date.now();
  const seriesRun=()=>({...run,singlePot:undefined,updatedAt:now,status:started?'running':'review',phase:started?'observe':'review',
    continuation:{...continuation,startedAt:started?nowMs:undefined,canStart:!started},
    preview:started?[{key:'B:z',delta:0.77,rawDelta:24}]:[],trace:started?{...saved.traces[4].trace,comparisonPasses:2}:run.trace,
    message:started?'Watching moisture for pot 4':'Ready'});
  await page.route('https://*.supabase.co/**',async route=>{
    const req=route.request(),url=new URL(req.url()),endpoint=url.pathname.split('/').pop();let data:unknown=[];
    switch(endpoint){
      case 'user':data=user;break;
      case 'portal_access':data=[{project_id:project,role:'researcher',access_scope:'project',email:user.email,created_at:now}];break;
      case 'projects':data=[{id:project,name:'Matt Greenhouse'}];break;
      case 'devices':data=[{id:device}];break;
      case 'device_config_state':data=url.searchParams.has('device_id')?config:[config];break;
      case 'rhee-discovery':{
        const body=req.postDataJSON();
        // A worker that predates per-system records does not know this action. Rhee still works.
        if(body.action==='machine'){data={machine:rheeShownMachine};break;}
        if(body.action==='readiness'){data={readiness:{ready:true,reasons:[]}};break;}
        // Reading one saved run ('record') is a read like 'status'.
        actions.push(body.action==='record'?'status':body.action);
        if(body.action==='graph')data={asOf:Date.now(),keys:[],samples:{},coefficients:[0,1],events:[]};
        else if(body.action==='trace')data=saved.traces[body.pot]??{trace:null,coverage:null};
        else if(sequence){if(body.action==='series')started=true;else expect(body.action).toMatch(/^(status|record)$/);data={run:seriesRun()};}
        else{expect(body.action).toMatch(/^(status|record)$/);data=saved.status;}
        break;}
      case 'device_runtime_state':case 'latest_device_state':case 'commissioning_sessions':data=null;break;
      default:if(req.method()==='POST' && /control-command|manual-hold/.test(url.pathname))throw Error('Unexpected controller write');
    }
    // A run always names its own machine; the portal shows no run from another one.
    const shown=data as {run?:Record<string,unknown>|null};
    if(shown&&typeof shown==='object'&&shown.run)data={...shown,run:{projectId:project,deviceId:device,...shown.run}};
    await route.fulfill({json:data,headers:{'content-range':'*/0'}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(`/portal?view=new-experiment&discovery=${run.id}`);
  await page.getByText('More',{exact:true}).click();await page.getByRole('button',{name:'Pairing',exact:true}).click();
  return actions;
}
test('Rhee phone replay shows the silent board on the saved pot 4 run', async ({ page }) => {
  const actions=await setup(page);
  // The operator's next decision in one line: what answered, what did not, where the pot stands.
  await expect(page.getByText('14 of 34 responded · D30GQN2D 0/20 · pot 4 unresolved')).toBeVisible();
  await expect(page.getByRole('heading',{name:'D30GQN2D did not answer'})).toBeVisible();
  await expect(page.getByText('D30GQN2D · 0 of 20 answered')).toBeVisible();
  await expect(page.getByText('14 of 34 responding')).toBeVisible();
  await expect(page.getByText('No reading from A B C D E F G H I J K L M N O P Q S U W')).toBeVisible();
  // Historic fields that were never saved are named, not guessed.
  await expect(page.getByText('20 reason not recorded')).toBeVisible();
  await expect(page.getByText(/server receipt times/)).toBeVisible();
  await expect(page.getByText(/nominal 10 s/)).toBeVisible();
  await expect(page.getByText(/4 readings per probe · first 2[0-9]–9[0-9] s after opening/)).toBeVisible();
  await expect(page.getByRole('button',{name:'D30GQN2D is unused · continue without it'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:test.info().outputPath('rhee-pot4-silent-board-phone.png'),fullPage:true});
  // An earlier pot from the 84-probe pass kept no eligible list: say so instead of implying full coverage.
  await page.getByRole('button',{name:'Pot 1, unresolved'}).click();
  await expect(page.getByText(/pot 1 unresolved/)).toBeVisible();
  // A reload returns to the same saved state, and nothing but reads was sent.
  await page.reload();
  await page.getByText('More',{exact:true}).click();await page.getByRole('button',{name:'Pairing',exact:true}).click();
  await expect(page.getByText('14 of 34 responded · D30GQN2D 0/20 · pot 4 unresolved')).toBeVisible();
  expect(new Set(actions)).toEqual(new Set(['status','trace','graph']));
});

test('field continuation starts once and follows the live VWC leader after a reload', async ({page})=>{
  const actions=await setup(page,true);
  const card=page.getByRole('region',{name:'Remaining pot sequence'});
  await expect(card.getByText(/Pot 1 = D30GQN2D:A/)).toBeVisible();
  await card.getByRole('button',{name:'Start pots 4–12 · 10 seconds each'}).click();
  await expect(card.getByText(/0.77 VWC points/)).toBeVisible();
  await expect(page.getByRole('button',{name:'VWC points',exact:true})).toHaveAttribute('aria-pressed','true');
  await page.reload();
  await page.getByText('More',{exact:true}).click();await page.getByRole('button',{name:'Pairing',exact:true}).click();
  await expect(card.getByText(/0.77 VWC points/)).toBeVisible();
  await expect(page.getByRole('button',{name:'Stop Autopair'})).toBeVisible();
  expect(actions.filter(a=>a==='series')).toHaveLength(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
