import {ProbeSweeps} from '../services/ProbeSweep';
test('boards overlap, reads on a board serialize, retries share a receipt, missing stays missing',async()=>{
 let active=0,max=0;const lanes=new Set<string>();const calls:string[]=[];
 const queue=new ProbeSweeps(async key=>{
  const lane=key.split(':')[0];expect(lanes.has(lane)).toBe(false);
  lanes.add(lane);max=Math.max(max,++active);calls.push(key);
  await new Promise(ok=>setTimeout(ok,5));lanes.delete(lane);active--;
  if(key==='B:x')throw Error('silent');
  return {key,raw:1900,queued:1,began:2,ack:3,c:4};
 });
 const keys=['A:X','A:x','B:x','B:X']; const j=queue.request('trial',keys);
 expect(queue.request('trial',keys,true)).toBe(j);
 expect(()=>queue.request('trial',['A:X'],true)).toThrow();
 expect(()=>queue.request('other',keys)).toThrow();
 for(let i=0;!j.end&&i<100;i++)await new Promise(ok=>setTimeout(ok,2));
 expect(max).toBe(2);expect(j.rows).toHaveLength(3);expect(j.missing).toEqual(['B:x']);
 expect(calls.filter(k=>k.startsWith('A:'))).toEqual(['A:X','A:x']);
 expect(()=>queue.request('absent',keys,true)).toThrow();expect(()=>queue.request('duplicate',['A:X','A:X'])).toThrow();
});
