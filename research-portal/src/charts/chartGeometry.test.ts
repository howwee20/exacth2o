import { expect, it } from "vitest";
import type { ChartSeries } from "../portalTypes";
import { chartBounds } from "./chartGeometry";

it("fits captured endpoints when zoomed entirely inside a calibration sampling gap", () => {
  const points = [{timestampMs:1000,value:1900}, {timestampMs:9000,value:2010}];
  const series: ChartSeries = {
    name:"D30GQN2D:E", kind:"sensor", potNumber:0, zone:0, plantGroup:"unknown", treatment:"unknown",
    color:"#563a94", points, rawPointCount:2, expectedIntervalMs:null, invalidCount:0, duplicateCount:0, conflictingDuplicateCount:0,
  };
  const bounds = chartBounds([series], 900, 400, {startMs:4000,endMs:6000});
  expect(bounds.yMin).toBeLessThanOrEqual(1900);
  expect(bounds.yMax).toBeGreaterThanOrEqual(2010);
  expect(points).toHaveLength(2);
});
