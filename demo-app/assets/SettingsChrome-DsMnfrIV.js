import{c as o,r as a,j as e}from"./demo-DrqKVpXc.js";import{ae as d,ac as p,af as u,k as m}from"./App-Brz_MoQD.js";import{C as y}from"./copy-CqMmgECe.js";/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const h=o("CircleCheck",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m9 12 2 2 4-4",key:"dzmm74"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const f=o("CircleX",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"m15 9-6 6",key:"1uzhvr"}],["path",{d:"m9 9 6 6",key:"z0biqf"}]]);/**
 * @license lucide-react v0.468.0 - ISC
 *
 * This source code is licensed under the ISC license.
 * See the LICENSE file in the root directory of this source tree.
 */const x=o("Info",[["circle",{cx:"12",cy:"12",r:"10",key:"1mglay"}],["path",{d:"M12 16v-4",key:"1dtifu"}],["path",{d:"M12 8h.01",key:"e9boi3"}]]),C={ok:h,warning:m,bad:f,unknown:u,info:x};function w({tone:t,children:s}){const r=C[t];return e.jsxs("span",{className:`settings-chip is-${t}`,children:[e.jsx(r,{size:13,"aria-hidden":"true"}),e.jsx("span",{children:s})]})}function b({value:t,label:s,maxLength:r=22}){const[n,c]=a.useState(!1),i=a.useRef(null);if(a.useEffect(()=>()=>{i.current!=null&&window.clearTimeout(i.current)},[]),!t)return e.jsx("span",{className:"settings-empty-value",children:"Not reported"});async function l(){if(t)try{await navigator.clipboard.writeText(t),c(!0),i.current!=null&&window.clearTimeout(i.current),i.current=window.setTimeout(()=>c(!1),1800)}catch{c(!1)}}return e.jsxs("span",{className:"settings-copyable",children:[e.jsx("code",{title:t,children:d(t,r)}),e.jsx("button",{type:"button",onClick:()=>void l(),"aria-label":n?`${s} copied`:`Copy ${s}`,children:n?e.jsx(p,{size:13,"aria-hidden":"true"}):e.jsx(y,{size:13,"aria-hidden":"true"})}),e.jsx("span",{className:"settings-visually-hidden",role:"status",children:n?`${s} copied`:""})]})}function z({title:t,children:s}){return e.jsxs("div",{className:"settings-empty-state",children:[e.jsx("strong",{children:t}),s?e.jsx("p",{children:s}):null]})}export{h as C,z as S,b as a,w as b};
