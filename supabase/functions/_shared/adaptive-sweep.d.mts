import type {twoSweep} from "./two-sweep.mjs";
export const adaptivePolicy: Readonly<{
  version: 1; minimum: number; noiseFactor: number; driftFactor: number; separation: number;
}>;
export type AdaptiveEvidence = {
  required: number; noise: number; runnerUp: number | null; falling: boolean; review: boolean;
  verification?: {key: string; asked: number; t: number; c: number; raw: number; v: number};
};
type Sample = {v: number; c?: number; raw?: number};
export function adaptiveSweep(keys: string[], before: Record<string, Sample[]>, after: Record<string, Sample[]>,
  opened: number, due: number): ReturnType<typeof twoSweep> & {adaptive: AdaptiveEvidence | null};
