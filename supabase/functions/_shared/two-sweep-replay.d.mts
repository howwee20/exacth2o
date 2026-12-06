import type {FieldTrial} from './autopair-scenario.mjs';
type Point={base:number|null;at:number|null;v:number|null;d:number|null};
export function fieldComparison(t:FieldTrial,asOf?:number): Point & {pot:number;key:string;windowAfterClose:number;peer:(Point&{key:string})|null;allPeer:(Point&{key:string})|null;peers:number;allPeers:number;peerTotal:number;complete:number;n:number;verdict:string;reason:string};
export function modeledTrial(t:FieldTrial,initialCount:number):FieldTrial;
