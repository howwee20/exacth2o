import fs from 'node:fs';
import {fieldComparison} from '../supabase/functions/_shared/two-sweep-replay.mjs';
for(const t of JSON.parse(fs.readFileSync(process.argv[2],'utf8')))
 console.log(JSON.stringify({...fieldComparison(t),seconds:t.accepted_match.duration_seconds,fieldRise:t.accepted_match.delta_vwc_points}));
