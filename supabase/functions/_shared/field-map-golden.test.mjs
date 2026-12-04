import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RHEE_MAP} from './fixtures/rhee-routes.mjs';
// Rhee's stored routes (production, 2026-12-04) still match the original November 1 field record.
test('all physical routes match the original November 1 field record',()=>{
 const reference=JSON.parse(readFileSync(new URL('../../tests/fixtures/confirmed-routes-2026-11-01.json',import.meta.url),'utf8'));
 for(const row of reference){const actual=RHEE_MAP.find(r=>r.pot===row.pot);assert.deepEqual([actual.relayAddress,actual.channel],[row.board==null?null:Number(row.board),row.channel]);}
 assert.deepEqual(RHEE_MAP.filter(r=>r.status==='unresolved').map(r=>r.pot),[63,87,88,89,90]);
 assert.deepEqual(RHEE_MAP.filter(r=>r.status==='protected').map(r=>r.pot),Array.from({length:12},(_,i)=>65+i));
 assert.equal(new Set(RHEE_MAP.filter(r=>r.relayAddress!==null).map(r=>`${r.relayAddress}:${r.channel}`)).size,95);
});
