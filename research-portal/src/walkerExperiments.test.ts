import { describe, expect, it } from "vitest";
import { scopeWalkerSnapshot, walkerReservationStudies, walkerSetupPairings, walkerStudyPlan, type WalkerPortalExperiment } from "./walkerExperiments";
import { emptyExperimentDraft } from "./experimentSpec";
import { experimentPotHolds } from "./experimentRegistry";
import { listedPots } from "../../supabase/functions/_shared/pot-availability.mjs";
import { walkerConnection, walkerDeviceId, walkerProjectId, type WalkerLiveSnapshot } from "./walkerObservation";

const experiment: WalkerPortalExperiment = { id: "study", name: "New study", project_id: walkerProjectId, device_id: walkerDeviceId, sensor_ids: [65], started_at: "2026-11-04T04:00:00Z", created_at: "2026-11-04T04:00:00Z" };
const source = {
  project_id: walkerProjectId, device_id: walkerDeviceId,
  range_start: "2026-11-01T04:00:00Z", range_end: "2026-11-04T04:10:00Z",
  expected_sensor_count: 100,
  sensors: [65, 66].map(id => ({ source_sensor_id: id, latest_reading_at: "2026-11-04T04:05:00Z", latest_calibrated_value: 30, live_point_count: 2 })),
  series: [65, 66].map(id => ({ source_sensor_id: id, points: [{ at: "2026-11-04T03:59:00Z", average: 20 }, { at: "2026-11-04T04:05:00Z", average: 30 }] })),
} as WalkerLiveSnapshot;

describe("Walker experiment isolation", () => {
  it("rejects a record or snapshot from Pan's project even when sensor numbers overlap", () => {
    expect(() => scopeWalkerSnapshot(source, { ...experiment, project_id: "22222222-2222-4222-8222-222222222222" })).toThrow("Walker Pi");
    expect(() => scopeWalkerSnapshot({ ...source, device_id: "pan-controller" }, experiment)).toThrow("Walker Pi");
  });
  it("keeps only selected Walker sensors and readings after the experiment started without mutating the source", () => {
    const result = scopeWalkerSnapshot(source, experiment);
    expect(result.sensors.map(sensor => sensor.source_sensor_id)).toEqual([65]);
    expect(result.series.map(series => series.source_sensor_id)).toEqual([65]);
    expect(result.series[0].points.map(point => point.average)).toEqual([30]);
    expect(result.expected_sensor_count).toBe(1);
    expect(source.series[0].points).toHaveLength(2);
    expect(source.sensors).toHaveLength(2);
  });
  it("does not present a reading predating the study as its latest value", () => {
    const result = scopeWalkerSnapshot({ ...source, sensors: [{ ...source.sensors[0], latest_reading_at: "2026-11-04T03:59:00Z" }] }, experiment);
    expect(result.sensors[0].latest_calibrated_value).toBeNull();
    expect(result.sensors[0].latest_reading_at).toBeNull();
    expect(result.current_sensor_count).toBe(0);
  });
});

it("shows the Pi online from a recent heartbeat across a partial or empty sensor scan", () => {
  const now = Date.parse("2026-12-02T03:40:00Z");
  const status = { current_sensor_count: 0, publisher: { last_success_at: new Date(now - 30000).toISOString() } } as WalkerLiveSnapshot;
  expect(walkerConnection(status, now).label).toBe("Online");
  expect(walkerConnection(status, now + 180000).label).toBe("Offline");
  expect(walkerConnection(null, now).tone).toBe("unknown");
});

it("uses the physical pot after the accepted pulse and keeps the native source intact", () => {
  const match = {source_sensor_id:65,pot_number:51,opened_at:"2026-11-04T04:04:00Z",closed_at:"2026-11-04T04:04:07Z",first_observed_at:"2026-11-04T04:04:42Z"};
  const native = {...source,sensors:[{...source.sensors[0],position_number:52,source_pairing_name:"52-X",latest_reading_at:"2026-11-04T04:06:00Z",latest_calibrated_value:9}]};
  const scoped = scopeWalkerSnapshot(native,{...experiment,walker_study_probe_matches:[match]});
  expect(scoped.sensors[0]).toMatchObject({position_number:51,source_pairing_name:"52-X",latest_calibrated_value:9});
  expect(scoped.series[0].points.map(p=>p.at)).toEqual(["2026-11-04T04:05:00Z","2026-11-04T04:06:00Z"]);
  expect(native.sensors[0].position_number).toBe(52);
  expect(native.series[0].points).toHaveLength(2);
  const later = {...match,opened_at:"2026-11-04T04:07:00Z"};
  expect(scopeWalkerSnapshot(native,{...experiment,walker_study_probe_matches:[later]}).sensors[0].latest_reading_at).toBeNull();
});

it("shows a fresh field measurement immediately while a native scan is between passes",()=>{
 const at="2026-11-04T04:07:00Z", m={source_sensor_id:65,pot_number:51,opened_at:"2026-11-04T04:06:10Z",closed_at:"2026-11-04T04:06:17Z",first_observed_at:at,
 field_samples:[{at,raw:2163.09,vwc:9.016,temperature:22.1,ec:90},{at:"2026-11-04T04:03:00Z",raw:1200,vwc:50,temperature:null,ec:null}]};
 const s=scopeWalkerSnapshot(source,{...experiment,walker_study_probe_matches:[m]});
 expect(s.sensors[0]).toMatchObject({position_number:51,latest_reading_at:at,latest_calibrated_value:9.016});
 expect(s.series[0].points).toEqual([{at,raw:2163.09,minimum:9.016,maximum:9.016,average:9.016,sample_count:1}]);
 expect(source.series[0].points).toHaveLength(2);
});

it("offers Walker's planned pots under their physical numbers and saves pending positions without sensor IDs", () => {
  const sensor = (id: number, board: string, address: string, pot: number) => ({
    source_sensor_id: id, board_serial_id: board, sensor_key: `${board}:${address}`, position_number: pot,
    source_pairing_name: `${pot}-${address}`, display_label: `${pot}-${address}`,
  });
  const reservations = [
    { study_id: "existing", study_name: "Existing study", pot_number: 51, sensor_key: "D30GQN2F:X" },
    { study_id: "existing", study_name: "Existing study", pot_number: 52, sensor_key: "D30GQN2F:W" },
    { study_id: "existing", study_name: "Existing study", pot_number: 61, sensor_key: null },
  ];
  const inventory = walkerSetupPairings([
    {...sensor(8, "D30GQN2S", "a", 1), quality_flags:{planning_probe:{board:"D30GQN2P",address:"a",serial:"T12-00163414"}}},
    sensor(9, "D30GQN2S", "H", 32),
    sensor(65, "D30GQN2F", "X", 52),
    sensor(66, "D30GQN2F", "W", 53),
  ], null, reservations);
  expect(inventory.map(pairing => pairing.pot_number)).toEqual(Array.from({length:100}, (_, index) => index + 1));
  expect(inventory[50]).toMatchObject({source_sensor_id:65, name:"52-X", pot_number:51});
  expect(inventory[51]).toMatchObject({source_sensor_id:66, name:"53-W", pot_number:52});
  const holders = walkerReservationStudies(reservations, inventory);
  expect(listedPots(inventory, experimentPotHolds([], null, holders)).filter(pot => !pot.free).map(pot => pot.pairing.pot_number))
    .toEqual([51, 52, 61]);
  expect(listedPots(inventory, experimentPotHolds([], "existing", holders)).every(pot => pot.free)).toBe(true);
  expect(inventory[0]).toMatchObject({pot_number:1,sensor_key:"",source_valve_id:null,planning_probe:{address:"a",serial:"T12-00163414"}});
  expect(inventory[31].planning_probe).toBeUndefined();
  expect(inventory[31].sensor_key).toBe("");
  const assignments = [inventory[50], inventory[99], inventory[0]].map(pairing => ({
    pairing_name: pairing.name, crop: null, treatment: "Control", block: null, substrate: null,
    watering_enabled: false, target_vwc_percent: 30, valve_open_seconds: null, measurement_interval_minutes: null, notes: null,
  }));
  const plan = walkerStudyPlan({...emptyExperimentDraft(), mode:"observation", assignments}, inventory, true);
  expect(plan.assignments).toEqual([expect.objectContaining({sensor_id:65,pot_number:51})]);
  expect(plan.pending_assignments).toEqual([expect.objectContaining({pot_number:100,treatment:"Control"}),expect.objectContaining({pot_number:1,treatment:"Control"})]);
  expect(plan.pending_assignments?.every(row => !("sensor_id" in row))).toBe(true);
});
