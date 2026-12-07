import type {FieldTrial} from './autopair-scenario.mjs';
export type Scenario="match"|"none"|"two"|"missing";
type Point={base:number|null;at:number|null;v:number|null;d:number|null};
export function fieldComparison(t:FieldTrial,asOf?:number): Point & {pot:number;key:string;windowAfterClose:number;peer:(Point&{key:string})|null;allPeer:(Point&{key:string})|null;peers:number;allPeers:number;peerTotal:number;complete:number;n:number;verdict:string;reason:string;missing:string[];risers:string[][];comparisons:{key:string;mean:number;deltas:number[]}[]};
export function modeledTrial(t:FieldTrial,initialCount:number,scenario?:Scenario,peerKey?:string):FieldTrial;
