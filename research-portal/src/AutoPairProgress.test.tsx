import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AutoPairProgress } from "./AutoPairProgress";
import type { DiscoveryRun } from "./RheeDiscovery";

it("separates matched responses from weak signals and pending observations", () => {
  const run: DiscoveryRun = {
    id:"trial", owner:true, canClose:true, status:"running", phase:"baseline", pot:5, message:"",
    setup:{name:"Soil", mode:"controlled", curve:"curve",
      pots:[1,2,3,4,5].map(pot => ({pot,group:"A",target:25}))},
    finished:4, continueOnMiss:true, reviewPots:[2], pendingPots:[4],
    matches:[{pot:2, name:"Two", sensorKey:"X:a", valveKey:"0x20:2", delta:0.52}],
    missing:[1,3,4], evidence:{
      1:{reason:"No VWC rise",rises:[]},
      2:{reason:"Matched",rises:[],isolated:true},
      3:{reason:"No VWC rise",rises:[],weak:{key:"X:A",peak:0.0557,median:0.05,readings:6,sustained:true}},
      4:{reason:"Inconsistent rise",rises:[]},
    },
  };
  const render = () => renderToStaticMarkup(<AutoPairProgress run={run} busy={false} onAction={()=>{}} onPot={()=>{}}/>);
  const active = render();
  expect(active).toContain("1/5 matched");
  expect(active).toContain("proposed match to X:a");
  expect(active).not.toContain("1/5 paired");
  run.setup.pots.pop();
  run.status="review";
  const review = render();
  expect(review).toContain("Sustained low rise on X:A · peak +0.056 VWC points");
  expect(review).toContain("Confirm and continue with 1 pot");
  expect(review).toContain("Waiting for an earlier pot");
  expect(review).toContain("Retry 2 pots");
});
