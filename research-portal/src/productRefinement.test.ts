import { describe, expect, it } from "vitest";
import { portalBasePath, parsePortalRoute, portalRouteSearch } from "./portalRoute";
import { portalExperimentById, type PortalExperiment } from "./experimentRegistry";
import { experimentBriefHtml, experimentReadingsCsv, reportReadings, type ExperimentReportInput } from "./experimentReport";
import { latestQualityIssues, vwcQuality, vwcText } from "./readingQuality";
import type { SensorReading } from "./types";

const day=86_400_000;
const end=Date.parse("2026-10-05T00:00:00Z");
const experiment:PortalExperiment={id:"completed",name:"<Trial & review>",shortDescription:"<script>alert(1)</script>",mode:"observation",status:"completed",wateringState:"off",groupNames:[],pairingNames:["Pot1"],startedAt:new Date(end-day).toISOString(),endedAt:new Date(end).toISOString(),assignments:[{pot_id:null,pairing_name:"Pot1",zone:1,pot_number:1,crop:"sorghum",treatment:"observation",block:null,substrate:null,target_vwc_percent:null,measurement_interval_minutes:10}]};
const reading=(at:number,name="Pot1",value=-1.2):SensorReading=>({id:at,event_id:`event:${at}`,pairing_name:name,sensor_key:"sensor:1",raw_value:1200,calibrated_value:value,temperature:22,electrical_conductivity:null,device_recorded_at:new Date(at).toISOString(),server_received_at:new Date(at+1000).toISOString()});
const input:ExperimentReportInput={experiment,pairings:[],readings:[reading(end-day-1),reading(end-day),reading(end-1),reading(end),reading(end-1000,"Other")],events:[],problems:[],startMs:end-day,endMs:end,generatedAt:end+day,source:"Stored readings"};

describe("assembled public route contexts",()=>{
 it("keeps sample links and copied routes in the demo on the production hostname",()=>{
  for(const host of ["exacth2o.com","www.exacth2o.com","127.0.0.1"]){
   for(const path of ["/demo","/demo.html","/demo/"])expect(portalBasePath(path,host)).toBe("/demo");
  }
  const route=parsePortalRoute("?experiment=experiment-1&pot=Pot1");
  expect(parsePortalRoute(portalRouteSearch(route))).toEqual(route);
  expect(portalBasePath("/applications-demo-app/index.html","exacth2o.com")).toBe("/applications-demo-app/index.html");
  expect(portalBasePath("/portal.html","exacth2o.com")).toBe("/portal");
 });
 it("does not silently select a different experiment for global settings",()=>{
  expect(portalExperimentById("",[experiment]).id).toBe("unavailable");
  expect(portalExperimentById("missing",[experiment]).id).toBe("unavailable");
  expect(portalExperimentById("completed",[experiment])).toBe(experiment);
 });
});
describe("experiment exports",()=>{
 it("preserves former sensor measurements and retired plan labels in full exports",()=>{
  const scope={...experiment,pairingNames:["Pot1","Retired pot"],assignments:experiment.assignments?.map(a=>({...a,sensor_key_snapshot:"replacement:sensor"}))};
  const original=[reading(end-10),reading(end-5,"Retired pot"),reading(end-1,"Unrelated"),reading(end)];
  expect(reportReadings({...input,experiment:scope,readings:original,preserveRecordedLabels:true}).map(r=>r.pairing_name)).toEqual(["Pot1","Retired pot"]);
 });
 it("exports earlier measurements under the corrected label while retaining the recorded label",()=>{
  const renamed={...experiment,pairingNames:["Zone3-Pot16"],assignments:experiment.assignments?.map(a=>({...a,pairing_name:"Zone3-Pot16",sensor_key_snapshot:"sensor:1"}))};
  const csv=experimentReadingsCsv({...input,experiment:renamed,readings:[reading(end-1,"Zone1-Pot16",20.7)]});
  expect(csv).toContain("recorded_pairing_name");
  expect(csv).toContain("Zone3-Pot16");expect(csv).toContain("Zone1-Pot16");expect(csv).toContain(",20.7,1200,22,");
 });
 it("limits completed exports to their own pots and lifetime, with an exclusive end",()=>{
  expect(reportReadings(input).map(r=>r.id)).toEqual([end-day,end-1]);
 });
 it("retains implausible measurements and consistent factors in the CSV",()=>{
  const csv=experimentReadingsCsv(input);
  expect(csv).toContain("sorghum,observation");expect(csv).toContain(",-1.2,1200,22,");
  expect(csv).toContain("plan_snapshot_revision");expect(csv).not.toContain("Other");
 });
 it("escapes report markup and spreadsheet formulas without hiding numeric negatives",()=>{
  const brief=experimentBriefHtml(input);expect(brief).not.toContain("<script>");expect(brief).toContain("&lt;script&gt;");
  const csv=experimentReadingsCsv({...input,experiment:{...experiment,name:"=SUM(1,1)"}});
  expect(csv).toContain("'=SUM(1,1)");expect(csv).toContain(",-1.2,");
 });
 it("counts current pots separately while retaining historical measurements",()=>{
  const scope={...experiment,pairingNames:["Pot1","Retired pot"]};
  const report={...input,experiment:scope,currentExperiment:experiment,readings:[reading(end-10),reading(end-5,"Retired pot")],preserveRecordedLabels:true};
  const brief=experimentBriefHtml(report);
  expect(brief).toContain("<span>1 pot</span>");
  expect(brief).toContain("1 earlier label: Retired pot");
  expect(brief).not.toMatch(/\b1 (pots|readings|labels)\b/);
  expect(experimentReadingsCsv(report)).toContain("Retired pot");
 });
 it("counts flagged readings in the singular and plural and names the pots once",()=>{
  const pairing={id:12,name:"Pot1",zone:1,pot_number:12,source_sensor_id:1,sensor_key:"sensor:1",source_valve_id:1,valve_key:"0x20:1",wtc_percent_limit:-1000,valve_open_time_ms:2000,measurement_interval_ms:600000} as ExperimentReportInput["pairings"][number];
  const one=experimentBriefHtml({...input,pairings:[pairing],readings:[reading(end-20,"Pot1",31),reading(end-10,"Pot1",-0.04)]});
  expect(one).toContain('<p class="notice">1 reading outside 0–100% VWC · pot 12</p>');
  expect(one).toContain("<p class=\"muted\">2 readings · Stored readings</p>");
  expect(one).not.toContain("readings need review");
  const two=experimentBriefHtml({...input,pairings:[pairing],readings:[reading(end-20,"Pot1",-3),reading(end-10,"Pot1",104)]});
  expect(two).toContain("2 readings outside 0–100% VWC · pot 12");
  const acknowledged=experimentBriefHtml({...input,pairings:[pairing],readings:[{...reading(end-10,"Pot1",40),sensor_frame:"sdi12_acknowledgement"} as SensorReading]});
  expect(acknowledged).toContain("1 reading flagged in CSV quality_note · pot 12");
  expect(experimentBriefHtml({...input,readings:[reading(end-10,"Pot1",40)]})).not.toContain('class="notice">1 reading');
 });
 it("never prints negative zero, and an out-of-range value still reads as out of range",()=>{
  const pairing={id:12,name:"Pot1",zone:1,pot_number:12,source_sensor_id:1,sensor_key:"sensor:1",source_valve_id:1,valve_key:"0x20:1",wtc_percent_limit:-1000,valve_open_time_ms:2000,measurement_interval_ms:600000} as ExperimentReportInput["pairings"][number];
  const brief=experimentBriefHtml({...input,pairings:[pairing],readings:[reading(end-20,"Pot1",0.02),reading(end-10,"Pot1",-0.04)]});
  expect(brief).not.toContain("-0.0%");expect(brief).not.toMatch(/>-0\.0</);
  expect(brief).toContain("<td>-0.04%<br><span class=\"quality\">Review calibration</span></td>");
  expect(vwcText(-0.04)).toBe("-0.04");expect(vwcText(-0.004)).toBe("-0.004");expect(vwcText(0.04)).toBe("0.0");expect(vwcText(-0)).toBe("0.0");
  expect(vwcText(-1.26)).toBe("-1.3");expect(vwcText(100.04)).toBe("100.04");expect(vwcText(31.25,2)).toBe((31.25).toFixed(2));expect(vwcText(-0.000001)).toBe("0.0");
 });
 it("shows plan watering once, as its own column",()=>{
  const off={...experiment,currentVersion:2,currentSpec:{assignments:[{pairing_name:"Pot1",watering_enabled:false}]}} as unknown as PortalExperiment;
  const brief=experimentBriefHtml({...input,experiment:off});
  expect(brief).toContain("<th>Plan target</th><th>Plan watering</th><th>Controller now</th>");
  expect(brief).toContain("<td>—</td><td>Off</td><td>Not available</td>");
  expect(brief).not.toContain("Plan watering off");
  expect(brief).toContain("Plan revision 2 · controller values as of export");
  expect(experimentBriefHtml(input)).not.toContain("Plan watering");
 });
 it("states unavailable sources, reporting scope and historical plan boundaries",()=>{
  const brief=experimentBriefHtml({...input,problems:["Notes unavailable"]});
  expect(brief).toContain("Notes unavailable");expect(brief).toContain("UTC");expect(brief).toContain("2 readings · Stored readings");expect(brief).toContain("Plan revision not recorded · controller values as of export");
  // The brief is a record: labels and numbers. The removed paragraphs do not return.
  for(const removed of ["not necessarily the complete experiment","Each line is one pot","All timestamps use UTC","Valve openings are controller records","check the CSV quality_note column"])expect(brief).not.toContain(removed);
  expect(brief).toContain("<footer><p>Generated 2026-10-06 00:00:00 UTC</p></footer>");
 });
});
describe("measurement quality",()=>{
 it("flags range problems independently of freshness while preserving valid extremes",()=>{
  expect(vwcQuality(-1.2)).toBeTruthy();expect(vwcQuality(101)).toBeTruthy();expect(vwcQuality(0)).toBeNull();expect(vwcQuality(100)).toBeNull();expect(vwcQuality(null)).toBeNull();
 });
 it("clears a pot's quality exception when its latest reading is plausible",()=>{
  expect(latestQualityIssues([reading(end-10),reading(end,"Pot1",20)]).length).toBe(0);
 });
});

it("counts a hardware sample once under its current pot and retains alias provenance and conflicting values", () => {
  const scoped = { ...experiment, pairingNames: ["Pot1", "old Pot1"] };
  const old = reading(end-1000, "old Pot1", 23);
  const current = { ...old, id: 99, event_id: "current", pairing_name: "Pot1" };
  const conflict = { ...old, id: 98, calibrated_value: 24 };
  const report = { ...input, experiment: scoped, preserveRecordedLabels: true, readings: [old, current, conflict] };
  const rows = reportReadings(report);
  expect(rows).toHaveLength(2);
  expect(rows.find(row => row.calibrated_value === 23)).toMatchObject({pairing_name: "Pot1", also_recorded_as: ["old Pot1"]});
  expect(experimentReadingsCsv(report)).toContain("also_recorded_as");
});
