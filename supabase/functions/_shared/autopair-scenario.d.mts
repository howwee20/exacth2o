import type {Trial} from "./autopair-replay.mjs";
export type FieldTrial=Trial & {accepted_match:{probe:string;first_observed_at:string;baseline_vwc:number;first_observed_vwc:number}};
export function completeScenario(trial:FieldTrial):FieldTrial;
