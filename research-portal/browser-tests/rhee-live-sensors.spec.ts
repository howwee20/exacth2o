import { rheeShownMachine } from './rhee-machine';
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
  let includeAfternoon = false;
  const afternoonCapture = [Date.parse('2026-12-01T22:37:17.210Z'), 2046.5, 1];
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
        if(body.action==='machine'){data={machine:rheeShownMachine};break;}
        if(body.action==='graph'){
          const samples = includeAfternoon
            ? {...live.samples,'D30GQN2D:D':[...live.samples['D30GQN2D:D'],afternoonCapture]}
            : live.samples;
          data={asOf:Math.max(...Object.values(samples).flatMap(list=>(list as number[][]).map(p=>p[0]))),keys:[...keys,...Object.keys(live.quiet)],samples:{...samples,'ACTIVE-PAN:A':[[opened,100,1]]},
            coefficients:[100.68,-0.1289,0.00004],events:[{id:'pot-1',pot:1,at:opened,end:opened+5000,source:'Manual hold'}]};break;
        }
        if(body.action==='readiness'){data={readiness:{ready:true,reasons:[]}};break;}
        if(!['status','record','trace'].includes(body.action))actions.push(body.action);
        if(body.action==='trace'){data=saved.traces[body.pot]??{trace:null,coverage:null};break;}
        if(body.action==='monitor')state='live';
        else if(body.action==='stop')state='stopped';
        else if(body.action==='mark')notes.push({t:opened+240000,by:user.id,text:body.text});
        else expect(body.action).toMatch(/^(status|record)$/);
        data={run:run()};break;}
      case 'device_runtime_state':case 'latest_device_state':case 'commissioning_sessions':data=null;break;
      default:if(req.method()==='POST' && /control-command|manual-hold/.test(url.pathname))throw Error('Unexpected controller write');
    }
    // A run always names its own machine; the portal shows no run from another one.
    const shown=data as {run?:Record<string,unknown>|null};
    if(shown&&typeof shown==='object'&&shown.run)data={...shown,run:{projectId:project,deviceId:device,...shown.run}};
    await route.fulfill({json:data,headers:{'content-range':'*/0'}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto(`/portal?view=new-experiment&discovery=${base.id}`);
  const card=page.getByRole('region',{name:'Calibration traces'});
  // Everything outside the chart toolbar sits in the More menu, as on an experiment page.
  const more=card.getByText('More',{exact:true});
  const choose=async(name:string)=>{await more.click();await card.getByRole('button',{name,exact:true}).click();};
  await more.click();
  await expect(card.getByRole('button',{name:'Stop live readings'})).toBeVisible();
  await expect(card.getByRole('button',{name:'Pairing',exact:true})).toHaveAttribute('aria-expanded','false');
  await more.click();
  await expect(card.getByRole('group',{name:/Change in VWC \(points\) for 37 sensors/})).toBeVisible();
  await expect(card.locator('canvas')).toBeVisible();
  await expect(card.getByRole('button',{name:'Overlay',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(card.getByRole('button',{name:/Pot 1 .*Manual hold/})).toBeVisible();
  await expect(card.locator('.trace-time-mark:not(.is-note)')).toHaveCount(1);
  await expect(card.locator('.trace-time-mark.is-note')).toHaveCount(1);
  const pots=card.getByRole('button',{name:'Pots',exact:true});
  await pots.click();
  const colors=await card.locator('.pot-toggle .color-dot').evaluateAll(els=>els.map(e=>getComputedStyle(e).backgroundColor));
  expect(colors.length).toBe(38);
  expect(new Set(colors).size).toBe(38);
  await expect(card.getByText('ACTIVE-PAN:A')).toHaveCount(0);
  await card.getByRole('button',{name:'Hide all',exact:true}).click();
  await card.getByRole('button',{name:/^D30GQN2D:A,/}).click();
  await pots.click();
  await choose('Raw counts');
  await expect(card.getByRole('group',{name:/Change in raw counts for 1 sensor/})).toBeVisible();
  await pots.click();
  await card.getByRole('button',{name:'Show all',exact:true}).click();
  await pots.click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await card.screenshot({path:test.info().outputPath('rhee-calibration-traces-phone.png')});
  await card.getByRole('button',{name:'Watering',exact:true}).click();
  await card.getByLabel('Note',{exact:true}).fill('Poured 200 mL by hand on pot 1');
  await card.getByRole('button',{name:'Add note',exact:true}).click();
  await expect(card.getByRole('button',{name:/Poured 200 mL/}).last()).toBeVisible();
  await page.reload();
  await expect(card.locator('.trace-time-mark.is-note')).toHaveCount(2);
  await choose('Stop live readings');
  await more.click();
  await expect(card.getByRole('button',{name:'Resume live readings'})).toBeVisible();
  await page.reload();
  await more.click();
  await expect(card.getByRole('button',{name:'Resume live readings'})).toBeVisible();
  await more.click();
  // Replay a morning and afternoon capture with the intervening samples absent.
  includeAfternoon = true;
  await page.reload();
  await pots.click();
  await card.getByRole('button',{name:'Hide all',exact:true}).click();
  await card.getByRole('button',{name:/^D30GQN2D:D,/}).click();
  await pots.click();
  await card.getByRole('button',{name:'24h',exact:true}).click();
  await expect(card.getByText('Dashed = gap between readings')).toBeVisible();
  // The center of this window lies hours from either measured endpoint. Both ink
  // and whitespace must be visible there on the isolated green trace.
  await expect.poll(async () => card.locator('canvas').evaluate(canvas => {
    const ctx = canvas.getContext('2d')!;
    const {width,height}=canvas, start=Math.floor(width*0.45), end=Math.floor(width*0.65);
    const top=Math.ceil(height*0.1), bottom=Math.floor(height*0.84);
    const pixels=ctx.getImageData(start,top,end-start,bottom-top).data;
    let inkColumns=0;
    for(let x=0;x<end-start;x++) {
      for(let y=0;y<bottom-top;y++) {
        const i=4*(y*(end-start)+x);
        if(pixels[i+1]-Math.max(pixels[i],pixels[i+2])>20) {inkColumns++;break;}
      }
    }
    const fraction=inkColumns/(end-start);
    return fraction>0.15 && fraction<0.95;
  })).toBe(true);
  expect(actions).toEqual(['monitor','mark','stop']);
});
