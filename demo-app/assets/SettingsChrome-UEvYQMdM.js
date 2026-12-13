import{c as i,r as o,j as e}from"./demo-DrltuySA.js";import{ae as d,ac as u,af as p,k as h}from"./App-DBgOiyQY.js";import{C as f}from"./copy-CPMYvgY6.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const y=i("CircleCheck",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m9 12 2 2 4-4",key:"dzmm74"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const m=i("CircleX",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m15 9-6 6",key:"1uzhvr"}],["path",{d:"m9 9 6 6",key:"z0biqf"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const k=i("Info",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M12 16v-4",key:"1dtifu"}],["path",{d:"M12 8h.01",key:"e9boi3"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const x=i("WifiOff",[["path",{d:"M12 20h.01",key:"zekei9"}],["path",{d:"M8.5 16.429a5 5 0 0 1 7 0",key:"1bycff"}],["path",{d:"M5 12.859a10 10 0 0 1 5.17-2.69",key:"1dl1wf"}],["path",{d:"M19 12.859a10 10 0 0 0-2.007-1.523",key:"4k23kn"}],["path",{d:"M2 8.82a15 15 0 0 1 4.177-2.643",key:"1grhjp"}],["path",{d:"M22 8.82a15 15 0 0 0-11.288-3.764",key:"z3jwby"}],["path",{d:"m2 2 20 20",key:"1ooewy"}]]),g={ok:y,warning:h,bad:m,unknown:p,info:k};function b({tone:t,children:s}){const a=g[t];return e.jsxs("span",{className:`settings-chip is-${t}`,children:[e.jsx(a,{size:13,"aria-hidden":"true"}),e.jsx("span",{children:s})]})}function z({value:t,label:s,maxLength:a=22}){const[r,c]=o.useState(!1),n=o.useRef(null);if(o.useEffect(()=>()=>{n.current!=null&&window.clearTimeout(n.current)},[]),!t)return e.jsx("span",{className:"settings-empty-value",children:"Not reported"});async function l(){if(t)try{await navigator.clipboard.writeText(t),c(!0),n.current!=null&&window.clearTimeout(n.current),n.current=window.setTimeout(()=>c(!1),1800)}catch{c(!1)}}return e.jsxs("span",{className:"settings-copyable",children:[e.jsx("code",{title:t,children:d(t,a)}),e.jsx("button",{type:"button",onClick:()=>void l(),"aria-label":r?`${s} copied`:`Copy ${s}`,children:r?e.jsx(u,{size:13,"aria-hidden":"true"}):e.jsx(f,{size:13,"aria-hidden":"true"})}),e.jsx("span",{className:"settings-visually-hidden",role:"status",children:r?`${s} copied`:""})]})}function M({presence:t}){return t.status==="online"?null:e.jsxs("p",{className:"settings-queued-note",role:"note",children:[e.jsx(x,{size:15,"aria-hidden":"true"}),e.jsx("span",{children:t.status==="never"?"Waiting for the controller to connect before settings can change.":"Controller offline. Reconnect before changing settings."})]})}function N({title:t,children:s}){return e.jsxs("div",{className:"settings-empty-state",children:[e.jsx("strong",{children:t}),s?e.jsx("p",{children:s}):null]})}export{y as C,M as Q,N as S,z as a,b};
