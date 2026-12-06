import test from 'node:test';
import assert from 'node:assert/strict';
import {scopedSync} from './scoped-sync.mjs';
const project='33333333-3333-4333-8333-333333333331',device='walker',token='a'.repeat(48),env={EXACTH2O_WALKER_READER_SYNC:token};
const db={from(){const f={};return {select(){return this},eq(k,v){f[k]=v;return this},async maybeSingle(){return {data:f.project_id===project&&f.device_id===device?{reader_secret:'EXACTH2O_WALKER_READER'}:null}}}}};
test('a device sync credential can refresh only the exact registered machine',async()=>{
  assert.equal(await scopedSync(db,{project_id:project,device_id:device},token,env),true);
  for (const r of [{},{project_id:project},{device_id:device},{project_id:project,device_id:'another'},{project_id:'33333333-3333-4333-8333-333333333333',device_id:device}])
    assert.equal(await scopedSync(db,r,token,env),false);
  for(const bad of [null,'',token+'x'])assert.equal(await scopedSync(db,{project_id:project,device_id:device},bad,env),false);
});
