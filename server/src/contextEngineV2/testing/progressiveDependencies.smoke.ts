import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { discoverProgressiveDependencies, PROGRESSIVE_SOURCE_LIMITS } from "../application/progressiveDependencies.js";
import type { ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import { createLiveShadowRepositoryAdapter } from "../adapters/liveShadow/liveRepositoryAdapter.js";
import { adaptLegacyInventoryToRepositorySnapshot } from "../adapters/legacyInventory/legacyInventorySnapshotAdapter.js";

const corpus:Record<string,string>={
  "screen/CommandPanel.ts": 'import {format} from "@mesh/public.js"; import control from "./controls"; export const draw = () => format(control());',
  "screen/controls/index.ts": 'export default function controls() { return "option"; }',
  "components/public.ts": 'export { encode as format } from "./encode.js";',
  "components/encode.ts": 'export function encode(value: string) { return value.trim(); }',
  "tests/Unrelated.ts": 'import {encode} from "../components/encode.js"; export function harness() { return encode("placeholder"); }',
  "tsconfig.json": '{ "compilerOptions": { "baseUrl": ".", "paths": { "@mesh/*": ["components/*"], "@dup/*": ["components/*","copies/*"] } } }',
  "host/bridge.cjs": 'const port = require("./control.cjs"); const handle = (key, fn) => { ipcMain.handle(key, fn); }; handle("packet:create", () => port.emit());',
  "host/control.cjs": 'const dispatch = (type, payload) => child.send({type,payload}); module.exports = { emit() { return dispatch("packet:create", {}); } };',
  "host/preload.cjs": 'const {ipcRenderer,contextBridge} = require("electron"); function invoke(key) { return ipcRenderer.invoke(key); } contextBridge.exposeInMainWorld("atlas", { packet: { create: () => invoke("packet:create") } });',
  "desktop/editor.ts": 'export function createPacket() { return window.atlas.packet.create(); }',
  "backend/worker.ts": 'process.on("message", msg => { if (msg.type === "packet:create") { consume(); } });',
  "http/client.ts": 'export const fetchCart = () => fetch("/v3/cart");',
  "http/handlers.ts": 'app.get("/v3/cart", () => renderCart());',
  "http/alternates.ts": 'app.get("/v3/cart", () => fallback());',
  "http/typedClient.ts": 'function request(url: string, options?: RequestInit) { return bridge.request({path:url,method:options?.method??"GET"}); } export const load = () => request("/catalog/entry");',
  "http/loopback.ts": 'export function http(port: number, resource: string) { return fetch(`http://127.0.0.1:${port}/internal${resource}`); }',
  "http/catalog.ts": 'router.get("/internal/catalog/entry", () => showEntry());',
  "unsafe/test.ts": 'import {stolen} from "../../../outside/key"; import {encode} from "@dup/encode.js";',
  "copies/encode.ts": 'export function encode(value: string) { return value; }',
};
for(let i=0;i<36;i++)corpus["noise/example-"+i+".ts"]='export const inert = 1;';

function file(path:string,content:string):ProjectInventoryFile {
  return {path,name:path.split("/").at(-1)!,extension:path.split(".").at(-1)!,kind:"source",role:"service",
    imports:[],exports:[],symbols:[],textHints:[],sizeBytes:Buffer.byteLength(content),depth:2,canReadText:true,isLikelyGenerated:false};
}
async function run(task:string,explicitPaths:string[],prefer:(file:string)=>number,include=(path:string)=>true) {
  const allowed=Object.entries(corpus).filter(([path])=>include(path));
  const requests:string[]=[];
  return {requests,result:await discoverProgressiveDependencies({
    files:allowed.map(([name,text])=>file(name,text)),task,explicitPaths,prioritize:item=>prefer(item.path),checkActive(){},
    async acquire(item){
      assert(allowed.some(([path])=>path===item.path)); requests.push(item.path);
      return corpus[item.path]!;
    },
  })};
}
const by=(from:string,to:string)=>({from,to});
const first=await run("Inspect CommandPanel.ts and its control imports and dependencies.",["CommandPanel.ts"],
  name=>name==="screen/CommandPanel.ts"?500:name.startsWith("noise/")?25:0);
assert.equal(first.requests[0],"screen/CommandPanel.ts");
for(const name of ["screen/controls/index.ts","components/public.ts","components/encode.ts"]) {
  assert(first.requests.includes(name),name);
  assert(first.requests.filter(path=>path.startsWith("noise/")).length<PROGRESSIVE_SOURCE_LIMITS.files-3);
}
assert(first.requests.indexOf("screen/controls/index.ts")<PROGRESSIVE_SOURCE_LIMITS.seedFiles);
const check=(edges:typeof first.result.edges, pair:{from:string;to:string},kind:string,binding?:string)=>{
  const edge=edges.find(e=>e.from.path===pair.from&&e.to.path===pair.to&&e.kind===kind);
  assert(edge,JSON.stringify([pair,kind]));
  assert.equal(edge.bindingVerified,binding);
  for(const witness of [edge.from,edge.to])assert.equal(witness.sha256,createHash("sha256").update(corpus[witness.path]!).digest("hex"));
};
check(first.result.edges,by("screen/CommandPanel.ts","screen/controls/index.ts"),"import","default");
check(first.result.edges,by("screen/CommandPanel.ts","components/public.ts"),"import","format");
check(first.result.edges,by("components/public.ts","components/encode.ts"),"re_export","encode");
assert(first.result.stats.outsideSeedFiles>0);
assert(first.result.stats.bytes<=PROGRESSIVE_SOURCE_LIMITS.bytes);

const ipc=await run("Trace packet create from the desktop editor through preload and IPC to the backend worker.",[],
  name=>/^(?:desktop|host|backend)\//u.test(name)?100:0);
check(ipc.result.edges,by("desktop/editor.ts","host/preload.cjs"),"desktop_bridge");
check(ipc.result.edges,by("host/preload.cjs","host/bridge.cjs"),"electron_ipc");
check(ipc.result.edges,by("host/control.cjs","backend/worker.ts"),"child_message");
check(ipc.result.edges,by("host/bridge.cjs","host/control.cjs"),"require");

const http=await run("Explain GET /v3/cart dependencies from the client to the handler.",[],
  name=>name.startsWith("http/")?100:0,name=>name!=="http/alternates.ts");
check(http.result.edges,by("http/client.ts","http/handlers.ts"),"http");
const ambiguous=await run("Explain GET /v3/cart.",[],name=>name.startsWith("http/")?100:0);
assert(!ambiguous.result.edges.some(e=>e.kind==="http"));
assert(ambiguous.result.stats.ambiguous>0);
const prefixed=await run("Explain GET /catalog/entry through the local API.",[],name=>name.startsWith("http/")?100:0);
check(prefixed.result.edges,by("http/typedClient.ts","http/catalog.ts"),"http");
assert.equal(prefixed.result.edges.find(e=>e.kind==="http")?.transportWitness?.path,"http/loopback.ts");
const outside=await run("Inspect unsafe/test.ts imports.",["unsafe/test.ts"],name=>name==="unsafe/test.ts"?100:0);
assert(!outside.result.edges.some(e=>e.from.path==="unsafe/test.ts"));
assert(!outside.requests.some(name=>name.includes("outside")));
await assert.rejects(discoverProgressiveDependencies({
  files:[file("safe.ts","export const safe = 1;")],task:"Examine safe.ts",explicitPaths:["safe.ts"],
  prioritize:()=>1,checkActive(){throw new Error("cancelled");},
  async acquire(){assert.fail("cancelled request acquired content");},
}),{message:"cancelled"});
const text="const resource = 10;";
const inventory={rootPath:new URL("file:///C:/synthetic-bound-receipt/").pathname.slice(1),files:[
  {...file("a.ts",text),contentPreview:"redacted representation",sourceContentSha256:createHash("sha256").update(text).digest("hex")},
],totalFiles:1,scannedFiles:1,truncated:false,notes:[]};
const snapshot=adaptLegacyInventoryToRepositorySnapshot({inventory,rootUri:"repository://m12-synthetic",
  projectId:"synthetic",createdAt:"2026-01-01T00:00:00.000Z"});
const descriptor=snapshot.files[0]!;
for(const [input,status] of [[text,"success"],[text.replace("10","20"),"failure"]] as const) {
  const {reader}=createLiveShadowRepositoryAdapter({inventory,snapshot,projectRoot:inventory.rootPath,negativeConstraints:[],
    cancellation:{isCancellationRequested:()=>false},readSnapshotFile:async()=>Buffer.from(input)});
  const result=await reader.readFile({snapshotId:snapshot.id,fileId:descriptor.id,path:"a.ts",
    expectedFingerprint:descriptor.contentFingerprint,maxBytes:1_000});
  assert.equal(result.status,status);
  if (result.status==="failure") assert.equal(result.reason,"fingerprint_mismatch");
}
console.log("Progressive dependency smoke passed: NodeNext, alias and barrel, index, require, bridge and IPC, child messages, HTTP, ambiguity, scope, cancellation.");
