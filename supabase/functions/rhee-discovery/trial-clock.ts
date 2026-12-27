// Capture readings before the command is issued. Once the controller reports the
// real opening, retain only separate acquisitions started after that opening.
import type {Sample} from "./model.ts";
import {autoPairPolicy} from "../_shared/two-sweep.mjs";
export const RECHECK_MS = autoPairPolicy.waitAfterCloseMs;
export const DEFAULT_PULSE_SECONDS = autoPairPolicy.pulseSeconds;
export type OpeningWatch = {
  command: string; cursor: number; samples: Record<string, (Sample & {asked:number;c:number})[]>;
  verification?: (Sample & {key: string; asked: number; c: number; raw: number}) | null;
  localId?:string; due?: number; closedAt?: number; initialized?: boolean; nextPass?:number;
};
export function openingSamples(w: OpeningWatch | undefined, open: number | undefined) {
  const out: Record<string, Sample[]> = {};
  if (!w || !Number.isFinite(open)) return out;
  for (const [key, points] of Object.entries(w.samples)) {
    const valid = points.filter(p => p.asked >= open! && p.c >= open! && (!w.due || p.c < w.due));
    if (valid.length) out[key] = valid;
  }
  return out;
}
export function appendCapture(w: OpeningWatch,key:string,s:Sample & {asked:number;c:number}) {
  if (!Number.isFinite(s.c) || !Number.isFinite(s.v) || !(Number.isFinite(s.raw) && s.raw! > 0) ||
      s.c < s.asked-1000 || s.c > s.t+1000) return;
  const list=w.samples[key]??=[];
  if (list.length && s.c<=list[list.length-1].c) return;
  list.push(s);
  // Retain the earliest observations as well as the latest; command pickup can be delayed.
  if (list.length>32) list.splice(1,1);
}
export function sinceRecheck(after:Record<string,Sample[]>,keys:string[],due:number) {
  return keys.length>0 && keys.every(k=>after[k]?.some(s=>s.c !== undefined && s.c>=due));
}
export function latestThree(after:Record<string,Sample[]>) {
  return Object.fromEntries(Object.entries(after).map(([k,rows])=>[k,rows.slice(-3)]));
}
