type S={v:number;c?:number};
export function twoSweep(keys:string[],before:Record<string,S[]>,after:Record<string,S[]>,opened:number,due:number):{winner:string|null;reason:string;missing:string[];risers:string[][];comparisons:{key:string;mean:number;deltas:number[]}[]};
