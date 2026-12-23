import test from 'node:test';
import assert from 'node:assert/strict';
import {assertMachineRoutes,checkFieldCommands} from './field-command-policy.mjs';
import {RHEE_MAP,RHEE_PROJECT_ID as projectId,RHEE_DEVICE_ID as deviceId} from './fixtures/rhee-routes.mjs';
const p=(name,key)=>({name,valve_key:key,sensor_key:'board:A'});
// Rhee goes through the same check as every machine, with its own stored map.
const run=(command_type,payload,pairings=[p('unknown','32:15')],extra={})=>assertMachineRoutes({map:RHEE_MAP,commands:[{command_type,payload}],pairings,...extra});
test('unlabelled water cannot open unknown output in any accepted spelling',()=>{for(const key of ['32:15','0x20:15','032:015','0X20:15']) assert.throws(()=>run('manual_water',{pairing_names:['unknown']},[p('unknown',key)]),/confirmed/)});
test('unknown create, enable and restore fail closed',()=>{
 assert.throws(()=>run('create_pairing',{name:'new',valve_key:'32:15',target_vwc:20}),/confirmed/);
 assert.throws(()=>run('update_pairing',{pairing_name:'unknown',target_vwc:20}),/confirmed/);
 assert.throws(()=>run('restore_pairing_settings',{pairings:[{pairing_name:'unknown',target_vwc:20,valve_open_time_ms:2000,measurement_interval_ms:60000}]}),/confirmed/);
});
test('sensing-only disable and stop remain possible',()=>{
 run('update_pairing',{pairing_name:'unknown',disable_watering:true});
 run('restore_pairing_settings',{pairings:[{pairing_name:'unknown',target_vwc:null,valve_open_time_ms:2000,measurement_interval_ms:60000}]});
 // One watering rule: a 0 s opening is off whatever the target, so restoring it is sensing only.
 run('restore_pairing_settings',{pairings:[{pairing_name:'unknown',target_vwc:40,valve_open_time_ms:0,measurement_interval_ms:60000}]});
 run('update_system_state',{state:'stopped'});
});
test('ordinary Pan watering remains available',()=>run('update_pairing',{pairing_name:'Pan',target_vwc:30},[p('Pan','32:17')]));
test('corrected automatic route requires sensor binding; manual known route remains usable',()=>{
 const pairings=[p('corrected','32:35')];
 assert.throws(()=>run('update_pairing',{pairing_name:'corrected',target_vwc:30},pairings),/Pot 84 · sensor not confirmed on its valve\. AutoPair this pot first\.$/);
 run('update_pairing',{pairing_name:'corrected',target_vwc:30},pairings,{bindings:[{sensor_key:'board:A',valve_key:'0x20:35',physical_status:'researcher_confirmed'}]});
 run('manual_water',{pairing_names:['corrected']},pairings);
});
test('identity mismatch and contradictory valve aliases cannot bypass',async()=>{
 const rows={machine_installations:[{device_id:deviceId,label:'Rhee',calibration_enabled:true}],manual_valve_routes:[],device_config_state:{pairings:[p('Pan','32:17')]}};
 const admin={from:table=>{const q={select:()=>q,eq:()=>q,is:()=>q,maybeSingle:async()=>({data:rows[table]??null}),then:done=>done({data:rows[table]})};return q}};
 await assert.rejects(checkFieldCommands(admin,projectId,'replacement',[{command_type:'manual_water',payload:{pairing_names:['Pan']}}]),/controller changed/);
 assert.throws(()=>run('manual_water',{pairing_names:['x']},[{...p('x','32:17'),Valve:{relayAddress:'32',address:'15'}}]),/Ambiguous/);
});

const bench={map:[{pot:1,relayAddress:32,channel:1,status:'verified'},{pot:2,relayAddress:32,channel:2,status:'unresolved'}],
 pairings:[{name:'Sensor One',Valve:{relayAddress:'0x20',address:'1'}},{name:'Sensor Two',Valve:{relayAddress:'0x20',address:'2'}}]};
const onBench=(command_type,payload)=>assertMachineRoutes({...bench,commands:[{command_type,payload}]});
test('every machine waters only its own confirmed pots',()=>{
 onBench('manual_water',{pairing_names:['Sensor One'],duration_seconds:10});
 onBench('manual_water',{valve_keys:['0x20:1']});
 assert.throws(()=>onBench('manual_water',{pairing_names:['Sensor Two']}),/confirmed/);
 assert.throws(()=>onBench('manual_water',{valve_keys:['0x24:1']}),/confirmed/);
 assert.throws(()=>onBench('manual_water',{pairing_names:['Gone']}),/no longer exists/);
 assert.throws(()=>onBench('update_pairing',{pairing_name:'Sensor Two',target_vwc:20}),/confirmed/);
 assert.throws(()=>onBench('create_pairing',{valve_key:'0x20:2'}),/confirmed/);
 assert.throws(()=>onBench('remap_pairing_valves',{changes:[{pairing_name:'Sensor One',to_valve_key:'0x20:2'}]}),/confirmed/);
 onBench('update_pairing',{pairing_name:'Sensor Two',disable_watering:true});
 onBench('update_system_state',{state:'stopped'});
});
test('a machine with no confirmed valves refuses water but can always be stopped',async()=>{
 const rows={machine_installations:[{device_id:'balena:walkertest',label:'Walker Pi'}],manual_valve_routes:[],device_config_state:{pairings:[{name:'1-a',Valve:{relayAddress:'0x20',address:'1'}}]}};
 const admin={from:table=>{const q={select:()=>q,eq:()=>q,is:()=>q,maybeSingle:async()=>({data:rows[table]??null}),then:done=>done({data:rows[table]})};return q}};
 const ask=(command_type,payload)=>checkFieldCommands(admin,'33333333-3333-4333-8333-333333333331','balena:walkertest',[{command_type,payload}]);
 await assert.rejects(ask('manual_water',{pairing_names:['1-a']}),/confirmed/);
 await ask('update_system_state',{state:'stopped'});
});
