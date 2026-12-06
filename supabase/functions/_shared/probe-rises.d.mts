export type Reading = {v:number;raw?:number;t:number;c?:number};
export type Ranked = {key:string;delta:number;rawDelta:number;sustained:boolean;strong:boolean};
export function rankResponses(before:Record<string,Reading[]>,after:Record<string,Reading[]>,keys:string[]): Ranked[];
export function clearResponse(rises:Ranked[],complete:boolean):Ranked|null;
