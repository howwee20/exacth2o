export const autoPairPolicy: Readonly<{rule:2;pulseSeconds:7;waitAfterCloseMs:60000;baselineSweeps:2;confirmationSweeps:2;minRiseVwcPoints:0.30}>;
type S={v:number;c?:number};
export function twoSweep(keys:string[],before:Record<string,S[]>,after:Record<string,S[]>,opened:number,due:number):{winner:string|null;reason:string;missing:string[];risers:string[][];comparisons:{key:string;mean:number;deltas:number[]}[]};
