import assert from 'node:assert/strict';
import test from 'node:test';
import {adaptiveSweep} from '../supabase/functions/_shared/adaptive-sweep.mjs';
import {twoSweep} from '../supabase/functions/_shared/two-sweep.mjs';

function compare(deltas, mutate=()=>{}, drift={}) {
  const keys=Object.keys(deltas);
  const sample=(v,c)=>({v,raw:1800+v*50,c});
  const before={},after={};
  for(const key of keys){
    const d=drift[key]??0;
    before[key]=[sample(-1-d/2,1),sample(-1+d/2,2)];
    after[key]=deltas[key].map((v,i)=>sample(-1+v,67003+i));
  }
  mutate(before,after);
  return adaptiveSweep(keys,before,after,3,67003);
}

test('two complete sweeps distinguish small sustained responses even below zero VWC',()=>{
  const d={x:[.012,.011],X:[.233,.227],q:[-.002,.001]};
  const result=compare(d);
  assert.equal(result.winner,'X');
  assert.ok(result.adaptive.review);
  assert.equal(result.adaptive.falling,false);
  assert.equal(compare({X:d.x,x:d.X,q:d.q}).winner,'x');
  assert.equal(compare({...d,X:[.1,.1]}).winner,'X');
  assert.equal(compare({...d,X:[.099,.099]}).winner,null);
  assert.equal(compare({X:[.227,.227]}).winner,null);
  assert.equal(compare({X:[.31,.32]}).winner,'X');
  assert.equal(compare(d,(b,a)=>assert.equal(twoSweep(Object.keys(d),b,a,3,67003).winner,null)).winner,'X');
});
test('thresholds account for baseline drift, peer noise, and raw signal direction',()=>{
  const d={x:[.21,.21],y:[.01,.01],z:[.01,.01]};
  assert.equal(compare(d,undefined,{x:.08}).winner,null);
  assert.equal(compare(d,undefined,{z:-.06,y:.06}).winner,null);
  assert.equal(compare(d,undefined,{y:.15}).winner,null);
  assert.equal(compare(d,(_,a)=>{a.y[1].raw=a.x[1].raw}).winner,null);
  assert.equal(compare(d,(_,a)=>{a.x[1].raw=0}).winner,null);
  assert.equal(compare(d,(_,a)=>{a.x[0].raw=1700}).winner,null);
});
test('both passes must separate the leader, with no second sustained response',()=>{
  const lead=[.20,.20];
  for(const rival of [[.051,.012],[.01,.051],[.3,.3],[.21,0],[.20,.20]]) {
    assert.equal(compare({X:lead,Y:rival}).winner,null);
  }
  assert.equal(compare({X:[3,3],Y:[.12,.12]}).winner,null);
  assert.equal(compare({X:[.19,0],Y:[0,.19]}).winner,null);
  assert.equal(compare({X:[0,0],Y:[0,0]}).winner,null);
});
test('only a dominant, gently decaying wet probe can skip settling',()=>{
  const run=(a,b)=>compare({a:[a,b],b:[.01,.01]});
  assert.equal(run(3.6,2.7).adaptive.falling,true);
  assert.equal(run(3.6,2.7).adaptive.review,true);
  assert.equal(run(3.6,.35).adaptive.falling,false);
  assert.equal(run(.35,1.5).adaptive.falling,false);
  assert.equal(run(.35,.33).adaptive.review,false);
});
test('no early, stale, missing or repeated acquisitions',()=>{
  const d={x:[.22,.21],y:[0,0]};
  for(const f of [
    (b,a)=>{a.y.pop()},(b,a)=>{delete a.x},(b,a)=>{a.x[0].c=67002},
    (b,a)=>{a.y[1].c=a.y[0].c},b=>{b.x[1].c=3},b=>{delete b.y[0].raw},
  ]) assert.equal(compare(d,f).winner,null);
  assert.equal(adaptiveSweep([],{}, {},3,67003).winner,null);
});
