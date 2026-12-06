import assert from 'node:assert/strict';
import test from 'node:test';
import {twoSweep} from '../supabase/functions/_shared/two-sweep.mjs';
const data=v=>({c:1,v});const before=Object.fromEntries(['X','x'].map(k=>[k,[data(9),{v:11,c:2}]]));
function run(a,b,times=[65,66]){return twoSweep(['X','x'],before,Object.fromEntries([a,b].map((p,i)=>[['X','x'][i],p.map((v,j)=>({v,c:times[j]}))])),3,65)}
test('mean baseline; exactly the same unique riser in each sweep including the threshold',()=>{assert.equal(run([10.30,10.30],[10,10]).winner,'X');for(const cases of [
 [[10.2999,10.30],[10,10]],[[10.3,10.1],[10.1,10.3]],[[11,11],[11,10]],[[11,11],[]],[[11,11],[10,10],[64,66]],[[11,11],[10,10],[65,65]]])assert.equal(run(...cases).winner,null)});
