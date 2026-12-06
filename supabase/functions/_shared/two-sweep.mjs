/// <reference types="./two-sweep.d.mts" />
// All times are acquisition times on the same clock. An early observation is chart-only.
export function twoSweep(keys, before, after, opened, due) {
  const risers=[[],[]], comparisons=[], missing=[];
  const reached=d=>d>=0.30-1e-9;
  if(!keys.length || new Set(keys).size!==keys.length || !Number.isFinite(opened)||!Number.isFinite(due)||due<=opened)
    return {winner:null,reason:"Invalid fleet or pulse window",missing:[...keys],risers,comparisons};
  for(const key of keys){
    const b=before[key]??[], a=after[key]??[];
    if(b.length!==2||a.length!==2||![...b,...a].every(s=>Number.isFinite(s.v)&&Number.isFinite(s.c))||
      !(b[0].c<b[1].c&&b[1].c<opened&&due<=a[0].c&&a[0].c<a[1].c)){missing.push(key);continue}
    const mean=(b[0].v+b[1].v)/2,deltas=a.map(s=>s.v-mean);
    for(let n=0;n<2;n++)if(reached(deltas[n]))risers[n].push(key);
    comparisons.push({key,mean,deltas});
  }
  const winner=!missing.length&&risers[0].length===1&&risers[1].length===1&&risers[0][0]===risers[1][0]?risers[0][0]:null;
  return {winner,reason:missing.length?"Missing reading":winner?"Matched":risers.some(r=>r.length>1)?"Multiple probes rose":"No unique repeat rise",missing,risers,comparisons};
}
