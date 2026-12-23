import { expect, test, type Page } from '@playwright/test';

// A second system gets the same calibration screens as Rhee, from its own record: its own valve
// map, its own pulse lengths, its own Autopair run. Nothing here is Rhee's.
const rhee='22222222-2222-4222-8222-222222222222';
const bench={project:'ef09cfa5-2efe-49bb-b628-3272300092f7',device:'a3aff410ae08406cbf6a3545df4c7472',name:'4 Pot Testbed'};
const user={id:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',email:'field@example.invalid',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const curve='bench soil',now=new Date().toISOString();
type Machine={projectId:string;deviceId:string;label:string;calibration:boolean;reason:string|null;map:unknown[];pulseSeconds:number;singlePulseSeconds:number;singleProbe:boolean;defaultCurve:string|null};
const benchMachine:Machine={projectId:bench.project,deviceId:bench.device,label:bench.name,calibration:true,reason:null,pulseSeconds:3,singlePulseSeconds:5,singleProbe:true,defaultCurve:null,
  map:[1,2,3,4].map(pot=>({pot,output:pot,relayAddress:32,channel:pot,status:'verified'}))};

async function open(page:Page,machine:Machine|null,role="researcher") {
  const exp=Math.floor(Date.now()/1000)+3600;
  const token=`eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({sub:user.id,role:'authenticated',aud:'authenticated',exp})).toString('base64url')}.test`;
  await page.addInitScript(({token,user,exp})=>localStorage.setItem('sb-zmhdclcjrkntrpynozvo-auth-token',JSON.stringify({access_token:token,refresh_token:'test',token_type:'bearer',expires_in:3600,expires_at:exp,user})),{token,user,exp});
  const sensors=['1','2','3','4'].map((address,i)=>({id:i+1,boardSerialId:'D30GQN2Q',address}));
  const config={project_id:bench.project,device_id:bench.device,pairings:[],sensors,calibrations:[{name:curve,polynomialCoefficientsCommaDelimited:'100.68,-0.1289,0.00004'}],groups:[],observed_at:now,updated_at:now,config_hash:'preview'};
  const seen:{action:string;projectId?:string;deviceId?:string}[]=[];
  let saved:Record<string,unknown>|null=null;
  await page.route('https://*.supabase.co/**',async route=>{
    const req=route.request(),url=new URL(req.url()),endpoint=url.pathname.split('/').pop();let data:unknown=[];
    switch(endpoint){
      case 'user':data=user;break;
      case 'portal_access':data=[{project_id:bench.project,role,access_scope:'project',email:user.email,created_at:now}];break;
      case 'projects':data=[{id:bench.project,name:bench.name}];break;
      case 'devices':data=[{id:bench.device}];break;
      case 'device_config_state':data=url.searchParams.has('device_id')?config:[config];break;
      case 'rhee-discovery':{
        const body=req.postDataJSON();seen.push({action:body.action,projectId:body.projectId,deviceId:body.deviceId});
        if(body.action==='readiness'){data={readiness:{ready:machine?.singleProbe===true,reasons:machine?.singleProbe?[]:['No reader connected.']}};break;}
        if(body.action==='machine'){data={machine};break;}
        if(body.action==='trace'){data={trace:null};break;}
        // The Traces chart asks for its own system's history.
        if(body.action==='graph'){expect(body).toMatchObject({projectId:bench.project,deviceId:bench.device});data={asOf:Date.now(),keys:[],samples:{},coefficients:[0,1],events:[]};break;}
        if(body.action==='start')saved={id:'bench-run',projectId:bench.project,deviceId:bench.device,system:bench.name,pulse:{seconds:3,single:5},owner:true,status:'running',phase:'baseline',finished:0,matches:[],missing:[],updatedAt:now,workerVersion:2,setup:body.setup,message:'Reading unused probes before the first pulse.'};
        data={run:saved};break;}
      case 'device_runtime_state':case 'latest_device_state':case 'commissioning_sessions':data=null;break;
      default:if(req.method()==='POST' && /control-command|manual-hold/.test(url.pathname))throw Error('Unexpected controller write');
    }
    await route.fulfill({json:data,headers:{'content-range':'*/0'}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/portal');
  return {seen,run:()=>saved};
}

for(const role of ['researcher','admin'])test(role+' runs Autopair from New experiment at 390 px', async ({ page }) => {
  const {seen,run}=await open(page,benchMachine,role);
  const tile=page.getByRole('group',{name:bench.name,exact:true});
  await tile.getByRole('link',{name:`New experiment on ${bench.name}`}).click();
  await page.getByLabel('Experiment name',{exact:true}).fill('Bench pots');
  await page.getByRole('button',{name:'Calibration',exact:true}).click();
  // Its map has four pots. Rhee's hundred are not offered.
  await expect(page.getByRole('button',{name:/^Pot 4,/})).toBeVisible();
  await expect(page.getByRole('button',{name:/^Pot 5,/})).toHaveCount(0);
  // The map retains each pot’s own group, including pots waiting for AutoPair.
  const first = page.locator('.ac-map-pot[data-pot="1"]');
  await first.click();
  await expect(first).toHaveCSS('border-top-color','rgb(26, 107, 74)');
  await page.getByRole('radio',{name:'Drought',exact:true}).check();
  await first.click();
  await expect(first).toHaveAttribute('data-group','Drought');
  await expect(first).toHaveCSS('border-top-color','rgb(183, 121, 31)');
  await first.click();
  await expect(first).not.toHaveAttribute('data-group',/.+/);
  await page.getByRole('radio',{name:'Control',exact:true}).check();
  for(let n=1;n<=4;n++)await page.getByRole('button',{name:new RegExp(`^Pot ${n},`)}).click();
  await expect(page.getByText(/Pots 1–4 · 3 s per tested outlet/)).toBeVisible();
  expect(seen.some(s=>s.action==='start')).toBe(false);
  await page.getByRole('button',{name:'AutoPair, then create'}).click();
  // The run opens on its Traces chart; the pairing status sits behind its own control.
  await page.getByText('More',{exact:true}).click();await page.getByRole('button',{name:'Pairing',exact:true}).click();
  await expect(page.getByText('Reading unused probes before the first pulse.')).toBeVisible();
  const start=run()!.setup as {curve:string;pots:{pot:number}[]};
  expect(start.curve).toBe(curve);
  expect(start.pots.map(p=>p.pot)).toEqual([1,2,3,4]);
  // Every request named this system and its controller. None was sent for Rhee or unscoped.
  expect(seen.length).toBeGreaterThan(2);
  for(const s of seen){expect(s.projectId).toBe(bench.project);expect(s.projectId).not.toBe(rhee);}
  expect(seen.find(s=>s.action==='start')?.deviceId).toBe(bench.device);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  await page.screenshot({path:test.info().outputPath('second-system-autopair-phone.png'),fullPage:true});
  // Its home tile shows its own setup.
  await page.goto('/portal');
  await expect(page.getByRole('group',{name:bench.name,exact:true}).getByRole('link',{name:/Autopair setup.*Bench pots/})).toBeVisible();
});

test('a system with calibration off offers no Autopair and sends no start', async ({ page }) => {
  const off:Machine={...benchMachine,calibration:false,reason:'This Pi records sensors only.',map:[],singleProbe:false};
  const {seen}=await open(page,off);
  await page.getByRole('group',{name:bench.name,exact:true}).getByRole('link',{name:`New experiment on ${bench.name}`}).click();
  await page.getByLabel('Experiment name',{exact:true}).fill('Sensing only');
  await expect(page.getByRole('button',{name:/^Pot 1,/})).toHaveCount(0);
  await expect(page.getByRole('button',{name:/View AutoPair|AutoPair, then create/})).toHaveCount(0);
  expect(seen.some(s=>s.action==='start')).toBe(false);
});

test('unpaired pots explain a missing reader before a trial can start', async ({page}) => {
  const {seen} = await open(page, {...benchMachine, singleProbe:false});
  await page.getByRole('link', {name:'New experiment on ' + bench.name}).click();
  await page.getByLabel('Experiment name', {exact:true}).fill('Reader check');
  await page.getByRole('button', {name:'Calibration', exact:true}).click();
  await page.getByRole('button', {name:/^Pot 1,/}).click();
  await page.getByRole('button', {name:/View AutoPair|AutoPair, then create/}).click();
  await expect(page.getByRole('button',{name:'AutoPair, then create'})).toBeDisabled();
  expect(seen.some(request => request.action === 'start')).toBe(false);
});

test("a reply about another system is never shown under this one", async ({ page }) => {
  // An older worker ignores the system it is asked about and answers for Rhee.
  const {seen}=await open(page,null);
  await page.route('https://*.supabase.co/functions/v1/rhee-discovery',async route=>{
    const body=route.request().postDataJSON();seen.push({action:body.action,projectId:body.projectId});
    await route.fulfill({json:body.action==='machine'?{error:'This run has ended.'}:{run:{id:'rhee-run',owner:false,status:'review',phase:'review',finished:0,matches:[],missing:[1],workerVersion:2,setup:{name:'Rhee calibration',mode:'calibration',curve:'c',pots:[{pot:1,group:'g',target:null}]},message:'Rhee only'}},status:body.action==='machine'?409:200});
  });
  await page.goto('/portal');
  const tile=page.getByRole('group',{name:bench.name,exact:true});
  await expect(tile).toBeVisible();
  await expect.poll(()=>seen.filter(s=>s.action==='status').length).toBeGreaterThan(0);
  await expect(tile.getByRole('link',{name:/Autopair setup/})).toHaveCount(0);
  await expect(page.getByText('Rhee calibration')).toHaveCount(0);
});

test("Rhee shows all 100 inventoried probes and charts an unpaired measurement",async({page})=>{
 const file=process.env.RHEE_PROBE_FIXTURE;
 test.skip(!file,"Private read-only Rhee snapshot required");
 const fs=await import("node:fs/promises"), snapshot=JSON.parse(await fs.readFile(file!,"utf8"));
 // The live chart starts at the last six hours. Replay at capture time even
 // when the fixture is older than the chart window. Leave all readings intact.
 const captured=snapshot.independent.reduce((last:number,row:{points:number[][]})=>
   row.points.reduce((at,p)=>Math.max(at,p[0]),last),0);
 if(captured) await page.clock.setFixedTime(new Date(captured+1000));
 await page.addInitScript(()=>{
   const draw=CanvasRenderingContext2D.prototype.fillText;
   CanvasRenderingContext2D.prototype.fillText=function(...args:Parameters<typeof draw>){
     if(this.canvas.closest(".px-probes-tab")&&/^-\d/.test(args[0]))this.canvas.dataset.hasNegativeTick="true";
     return draw.apply(this,args);
   };
 });
 await open(page,null);
 const config=snapshot.config;
 await page.route("**/rest/v1/portal_access?*",r=>r.fulfill({json:[{project_id:config.project_id,role:"researcher",email:user.email,access_scope:"project"}]}));
 await page.route("**/rest/v1/projects?*",r=>r.fulfill({json:[{id:config.project_id,name:"Rhee Lab"}]}));
 await page.route("**/rest/v1/device_config_state?*",r=>r.fulfill({json:config}));
 await page.route("**/rest/v1/sensor_readings?*",r=>r.fulfill({json:snapshot.readings}));
 await page.route("**/rest/v1/rpc/machine_probe_history",r=>{
   expect(r.request().postDataJSON()).toMatchObject({p:config.project_id,d:config.device_id});
   return r.fulfill({json:snapshot.independent});
 });
 await page.goto("/portal?view=machine-traces&project="+config.project_id);
 await page.locator(".px-probe-list summary").click();
 const counts=page.getByLabel("Sensor counts",{exact:true}),table=page.getByRole("table",{name:"Sensor status and latest measurements"});
 await expect(page.locator(".px-probe-list summary")).toContainText("100 sensors");
 await expect(counts).toContainText("57 paired · 43 unpaired");
 await expect(table.locator("tbody tr")).toHaveCount(100);
 if(snapshot.independent.some((p:{points:[number,number,number|null][]})=>p.points.some((v)=>v[2]!==null&&v[2]<0))) {
   await expect(page.locator(".px-probes-tab canvas")).toHaveAttribute("data-has-negative-tick","true");
 }
 await page.getByLabel("Sensor status filter").selectOption("unpaired");
 await expect(table.locator("tbody tr")).toHaveCount(43);
 const first=snapshot.independent.find((s:{latest:unknown})=>s.latest);
 expect(first).toBeTruthy();
 const row=table.locator("tbody tr").filter({has:page.getByText(first.key,{exact:true})});
 await expect(row.locator("time")).toHaveAttribute("datetime",new Date(first.latest[0]).toISOString());
 await page.getByLabel("Measurement",{exact:true}).selectOption("raw");await expect(row).toContainText(String(first.latest[1]));
 const output=process.env.RHEE_TRACE_SCREENSHOT;
 if(output){await page.setViewportSize({width:1320,height:860});await page.getByLabel("Measurement",{exact:true}).selectOption("vwc");await page.screenshot({path:output});}
});

test("an irrigation admin cannot see Chamber on Home or in Admin or open either direct route",async({page})=>{
  await open(page,benchMachine,"admin");
  const chamber="44444444-4444-4444-8444-444444444441", calls:string[]=[];
  await page.route("**/rest/v1/portal_access?*",r=>r.fulfill({json:[bench.project,chamber].map(project_id=>({project_id,role:"admin",email:user.email,access_scope:"project"}))}));
  await page.route("**/rest/v1/projects?*",r=>r.fulfill({json:[{id:bench.project,name:bench.name},{id:chamber,name:"Chamber Control"}]}));
  await page.on("request",r=>{if(/gas_mixer_native_status|gas_mixer_remote_status|lighting_native_status|chamber_schedule_overview/.test(r.url()))calls.push(r.url());});
  await page.goto("/portal?project="+bench.project);
  await expect(page.getByRole("group",{name:bench.name,exact:true})).toBeVisible();
  await expect(page.getByText(/^(Chamber|Chamber Control)$/)).toHaveCount(0);
  await page.getByRole("button",{name:"Admin",exact:true}).click();
  await expect(page.getByRole("button",{name:"Admin",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(page.getByText(/^(Chamber|Chamber Control)$/)).toHaveCount(0);
  for(const route of ["view=chamber","view=chamber-health","project="+chamber]){
    await page.goto("/portal?"+route);
    await expect(page.getByRole("alert")).toHaveText("You do not have access to this system.");
  }
  expect(calls).toEqual([]);
});

test("machine archives show counts, place completed studies first, and omit empty archives",async({page})=>{
  await open(page,benchMachine,"admin");
  const sample=[{id:"a",slug:"qa",name:"QA archived",status:"archived",ended_at:"2026-12-02",pot_count:1},{id:"c",slug:"study",name:"Finished study",status:"completed",ended_at:"2026-11-28",pot_count:3}];
  let empty=false,reads=0;
  await page.route("**/rest/v1/portal_experiment_lifecycle?*",async r=>{
    if(new URL(r.request().url()).searchParams.has("watering_paused_at"))return r.fulfill({json:[]});
    if(r.request().method()==="HEAD")return r.fulfill({status:200,headers:{"access-control-expose-headers":"Content-Range","content-range":empty?"*/0":"0-1/2"}});
    reads++;return r.fulfill({json:empty?[]:sample});
  });
  await page.goto("/portal?project="+bench.project);
  const card=page.getByRole("group",{name:bench.name,exact:true});
  // A card lists only what is running. Finished experiments are in one Archive under the cards, by system.
  await expect(card.locator("details")).toHaveCount(0);
  const toggle=page.locator(".px-home-archive > summary");
  await expect(toggle).toHaveText(/^Archive · \d+$/);
  expect(reads).toBe(0);
  await toggle.click();
  const archive=page.getByRole("region",{name:bench.name+" archive",exact:true});
  await expect(archive.locator("a strong")).toHaveText(["Finished study","QA archived"]);
  empty=true;await page.reload();await expect(card).toBeVisible();
  await expect(page.locator(".px-home-archive")).toBeHidden();
});
