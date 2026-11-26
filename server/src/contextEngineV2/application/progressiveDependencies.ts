import { createHash } from "node:crypto";
import { posix as path } from "node:path";
import { selectExactTaskSearchCues } from "./deterministicTaskTerms.js";
import type { ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";
import { createDependencySyntaxReader, type SourceSyntax } from "./dependencySyntax.js";

export const PROGRESSIVE_SOURCE_LIMITS = Object.freeze({
  files: 36, seedFiles: 8, bytes: 1_600_000, perFile: 384_000, wallTimeMs: 1750, hops: 3,
});
const extensions = [".ts",".tsx",".js",".jsx",".mts",".cts",".mjs",".cjs"];
const aliasesName = /(?:^|\/)tsconfig(?:\.[a-z]+)?\.json$/u;
const dash = (value: string) => value.replace(/([a-z0-9])([A-Z])/gu,"$1 $2").toLowerCase()
  .split(/[^\p{L}\p{N}]+/u).filter(word=>word.length>=3);
const stop = new Set(["the","and","with","from","for","that","how","why","review","explain","this","find","actual","source","where","change","through","inspect","current","preserve","existing","update","read","write",
  "task","pack","file","module","code","import","require","dependencies","dependency"]);
const sha = (text:string) => createHash("sha256").update(text,"utf8").digest("hex");
type Point = {path:string; sha256:string; line:number};
export type DependencyKind = "import"|"require"|"re_export"|"http"|"electron_ipc"|"desktop_bridge"|"child_message";
export interface DependencyEdge {
  kind: DependencyKind;
  from: Point;
  to: Point;
  bindingVerified?: string;
  bindingDeclaration?: Point;
  transportWitness?: Point;
  typeOnly?: true;
}
export type SourceProbe =
  | string
  | { status: "credential_like"; text: string }
  | { status: "invalid_encoding" };
type ProbeReason = "target" | "import" | "consumer" | "transport" | "configuration" | "lexical";
export interface ProgressiveDiscovery {
  edges: DependencyEdge[];
  exactTargets: string[];
  leads: Array<{ path: string; sha256: string; strength: number; route: boolean; direct: boolean; exactCue?: boolean; cues: readonly string[] }>;
  relationships: Array<{ edge: DependencyEdge; strength: number; cues: string[] }>;
  structuralWitnesses?: ReadonlyMap<string, string>;
  transportEdges?: DependencyEdge[];
  required: Array<"dependency"|"transport">;
  trace?: {
    explicit: string[];
    probes: Array<{ path: string; reason: ProbeReason; outcome: "denied" | "invalid_encoding" | "credential_like" | "configuration" | "unparsed" | "parsed" | "structure_only" }>;
  };
  stats: {
    considered: number; attempted: number; acquired: number; bytes: number; parsed: number;
    outsideSeedFiles: number; denied: number; unsupported: number; unresolved: number;
    ambiguous: number; traversalLimited: boolean; elapsedMs: number;
    acquisitionMs: number; syntaxMs: number; rankingMs: number;
    candidateSearchMs?: number; graphMs?: number; verifiedGraphEdges?: number;
  };
}
type Entry = {sha256:string; syntax:SourceSyntax; file:ProjectInventoryFile};
type AliasConfig = NonNullable<ReturnType<ReturnType<typeof createDependencySyntaxReader>["readAliases"]>>;
type Edge = DependencyEdge & {signal:number};

function localName(value:string) {
  return Boolean(value && value.length<=240 && /^[\p{L}\p{N}_@./-]+$/u.test(value) &&
    !value.startsWith("/") && value.split("/").every(part=>part.length>0));
}

function alternatives(base:string, names:ReadonlySet<string>) {
  if (!localName(base) || base===".." || base.startsWith("../")) return [];
  const ext=path.extname(base);
  if (!ext) return extensions.flatMap(suffix=>[base+suffix,base+"/index"+suffix]).filter(candidate=>names.has(candidate));
  if (names.has(base)) return [base]; // An explicitly present runtime path is not remapped.
  const sourceExt=ext===".js"?[".ts",".tsx"]:ext===".mjs"?[".mts"]:ext===".cjs"?[".cts"]:[];
  return sourceExt.map(suffix=>base.slice(0,-ext.length)+suffix).filter(candidate=>names.has(candidate));
}

function wildcard(pattern:string,value:string) {
  const parts=pattern.split("*");
  if (parts.length===1) return pattern===value ? "" : undefined;
  if (parts.length!==2 || !value.startsWith(parts[0]!) || !value.endsWith(parts[1]!) ||
      value.length<parts[0]!.length+parts[1]!.length) return undefined;
  return value.slice(parts[0]!.length,value.length-parts[1]!.length);
}

function resolveModule(from:string,specifier:string,names:ReadonlySet<string>,configs:ReadonlyMap<string,AliasConfig|null>) {
  if (!localName(specifier)) return [];
  const dir=path.dirname(from);
  if (specifier.startsWith("./")||specifier.startsWith("../")) return alternatives(path.normalize(path.join(dir,specifier)),names);
  let nearest=dir;
  for (;;) {
    const key=path.join(nearest,"tsconfig.json");
    if (configs.has(key)) {
      const cfg=configs.get(key);
      if (!cfg) return [];
      const matched=[...cfg.aliases].flatMap(([pattern,targets])=>{
        const capture=wildcard(pattern,specifier);
        return capture===undefined?[]:[{pattern,targets,capture}];
      }).sort((a,b)=>Number(b.pattern===specifier)-Number(a.pattern===specifier)||b.pattern.length-a.pattern.length);
      const best=matched[0];
      if (!best || (matched[1]&&matched[1].pattern.length===best.pattern.length&&best.pattern!==specifier)) return [];
      const resolved=best.targets.flatMap(target=>{
        const replacement=target.replace("*",best.capture);
        if (!localName(replacement)||!localName(cfg.baseUrl)) return [];
        return alternatives(path.normalize(path.join(nearest,cfg.baseUrl,replacement)),names);
      });
      return [...new Set(resolved)];
    }
    if (nearest===".") break;
    nearest=path.dirname(nearest);
  }
  return [];
}

function tokenOverlap(s:string,words:Set<string>) {
  return new Set(dash(s).map(stem).filter(term=>words.has(term)||(term.length>=6&&words.has(term.slice(0,6)+"…")))).size;
}
function taskWords(text:string,ignore:ReadonlySet<string>) {
  const tokens=dash(text).filter(word=>!ignore.has(word)).map(stem);
  return new Set(tokens.flatMap(token=>token.length>=6?[token,token.slice(0,6)+"…"]:[token]));
}
function stem(value:string) {
  if(value.length<5)return value;
  return value.replace(/(?:ations?|ized|izing|ions?|ed|ing|es|s)$/u,"");
}

export async function discoverProgressiveDependencies(options:{
  files: readonly ProjectInventoryFile[];
  task:string;
  taskType?:string;
  explicitPaths: readonly string[];
  prioritize(file:ProjectInventoryFile):number;
  acquire(file:ProjectInventoryFile):Promise<SourceProbe|null>;
  checkActive():void;
}):Promise<ProgressiveDiscovery> {
  const start=performance.now(), deadline=start+PROGRESSIVE_SOURCE_LIMITS.wallTimeMs;
  const limits=PROGRESSIVE_SOURCE_LIMITS;
  const norm=(name:string)=>name.replace(/\\/gu,"/").replace(/^\.\//u,"").toLowerCase();
  const catalog=new Map(options.files.filter(file=>file.canReadText&&!file.isLikelyGenerated&&file.sizeBytes>0&&
    (extensions.includes(path.extname(file.path))||aliasesName.test(file.path))).map(file=>[file.path,file]));
  const names=new Set(catalog.keys());
  const explicitlyNamed=new Set(options.explicitPaths.flatMap(name=>{
    const full=[...names].filter(p=>norm(p)===norm(name));
    const eligible=full.length?full:[...names].filter(p=>norm(p).endsWith("/"+norm(name)));
    return eligible.length===1?eligible:[];
  }));
  const words=taskWords(options.task,stop);
  const explicitCues = explicitlyNamed.size ? [] : selectExactTaskSearchCues(options.task);
  const wireWords=taskWords(options.task,new Set());
  const exactToken=new Set((options.task.match(/\b[A-Za-z0-9]+(?:[_-][A-Za-z0-9]+){1,6}\b/gu)??[]).map(x=>x.toLowerCase()));
  const route=/\b(?:GET|POST|PATCH|PUT|DELETE|HEAD)\s+\/[\w/:-]+/u.exec(options.task)?.[0];
  const transport=/\b(?:ipc|preload|renderer.*backend|frontend.*backend|http|api|endpoint)\b|связь.+сервер/iu.test(options.task)||Boolean(route);
  const reverse=/\b(?:consumers?|callers?|called|used by|usage|references?)\b|потребител|вызыва|использу/iu.test(options.task);
  const requiresDependency=explicitlyNamed.size>1||reverse||/\b(?:trace|relationship|dependenc\w*|across|contract|route from)\b|прослед|зависимост/iu.test(options.task);
  const required:ProgressiveDiscovery["required"]=[...(requiresDependency?["dependency" as const]:[]),...(transport?["transport" as const]:[])];
  const preferenceTask=/\b(?:settings|preferences?|configured|defaults?)\b|настройк/iu.test(options.task);
  const pipelineTask=/\b(?:lifecycle|startup|restart|initialize|publication|storage|pending|lease)\b/iu.test(options.task);
  const specs=[...catalog.values()].map(file=>({file,name:dash(file.name),rank:options.prioritize(file)+
    (transport&&/^(?:api-route|client-api|server-entry)$/u.test(file.role)?35:0)+
    (transport&&/\b(?:preload|bridge|ipc|backend|server|client|routes?|transport|contracts?|child)\b/iu.test(
      file.name.replace(/([a-z0-9])([A-Z])/gu,"$1 $2"))?50:0)+
    (preferenceTask&&/\b(?:settings|preferences?|config|controller)\b/iu.test(file.name.replace(/([a-z0-9])([A-Z])/gu,"$1 $2"))?64:0)+
    (pipelineTask&&/\b(?:writer|queue|storage|adapter|server|backend)\b/iu.test(file.name.replace(/([a-z0-9])([A-Z])/gu,"$1 $2"))?32:0)+
    (options.taskType==="backend"&&(/\.(?:[mc]?ts|[mc]?js)$/u.test(file.path)&&!file.path.includes("/renderer/"))?48:0)-
    (file.kind==="test"?70:0)-
    (file.sizeBytes>limits.perFile?1000:0)})).sort((a,b)=>b.rank-a.rank||a.file.path.localeCompare(b.file.path));
  const stats:ProgressiveDiscovery["stats"]={considered:catalog.size,attempted:0,acquired:0,bytes:0,parsed:0,
    outsideSeedFiles:0,denied:0,unsupported:0,unresolved:0,ambiguous:0,traversalLimited:false,
    elapsedMs:0,acquisitionMs:0,syntaxMs:0,rankingMs:0,candidateSearchMs:0,graphMs:0,verifiedGraphEdges:0};
  const occupied=new Set<string>();
  const probesTrace: NonNullable<ProgressiveDiscovery["trace"]>["probes"] = [];
  const bodies=new Map<string,Entry>(), configs=new Map<string,AliasConfig|null>(), depth=new Map<string,number>();
  const structuralWitnesses=new Map<string,string>();
  const frontier=new Map<string,{score:number;reason:ProbeReason}>();
  const seenRoles=new Set<string>();
  const channelsOpened=new Map<string,Set<"send"|"receive">>();
  const hostDirectories=new Set<string>();
  const moduleCache=new Map<string,string[]>();
  function moduleCandidates(from:string,specifier:string) {
    const key=from+"\0"+specifier;
    const previous=moduleCache.get(key);
    if(previous)return previous;
    const resolved=resolveModule(from,specifier,names,configs);
    moduleCache.set(key,resolved);
    return resolved;
  }
  const clock=()=>Math.round(performance.now()*10)/10;
  const ranked=new Map(specs.map(s=>[s.file.path,s.rank]));
  const entryLeads=new Set<string>();
  const offerLead=(candidate:typeof specs[number]|undefined)=>{if(candidate)entryLeads.add(candidate.file.path);};
  if(preferenceTask) {
    offerLead(specs.find(candidate=>candidate.file.role==="page"&&/settings|prefere/iu.test(candidate.file.name)));
    offerLead(specs.find(candidate=>candidate.file.role==="service"&&/settings|prefere/iu.test(candidate.file.name)));
    offerLead(specs.find(candidate=>candidate.file.role==="hook"&&/settings|prefere|controller/iu.test(candidate.file.name)));
  }
  if(transport) {
    offerLead(specs.find(candidate=>/\bpreload\b/iu.test(candidate.file.name)));
    offerLead(specs.find(candidate=>candidate.file.role==="api-route"||candidate.file.role==="server-entry"));
    if(/\b(?:editor|workspace)\b/iu.test(options.task))
      offerLead(specs.find(candidate=>candidate.file.role==="page"&&tokenOverlap(candidate.file.name,wireWords)>=2));
    if(/\b(?:ipc|preload|desktop)\b/iu.test(options.task))
      offerLead(specs.find(({file})=>/^[cm]?js$/u.test(path.extname(file.name).slice(1))&&/^main\./iu.test(file.name)));
    if(route) {
      const servers=specs.filter(({file,name})=>file.kind!=="test"&&name.includes("server"));
      for(const candidate of servers.slice(0,3))offerLead(candidate);
      offerLead(specs.find(({file,name})=>file.role==="client-api"&&name.includes("client")));
    }
  }
  if(exactToken.size&&/\b(?:investigate|explain|trace|diagnos\w*)\b/iu.test(options.task)) {
    const interpreters=specs.filter(({file,name})=>file.kind!=="test"&&
      name.some(term=>["analysis","validation","policy","review","guard"].includes(term))&&
      tokenOverlap(file.name,wireWords)>=2);
    for(const candidate of interpreters.slice(0,2))offerLead(candidate);
  }
  // Retain the old seed count as a diagnostic cohort only.
  const seeds=new Set(specs.slice(0,limits.seedFiles).map(candidate=>candidate.file.path));
  function boost(name:string,score:number,hop:number,reason:ProbeReason) {
    if (!occupied.has(name)&&names.has(name)&&hop<=limits.hops&&score>(frontier.get(name)?.score??0)) {
      frontier.set(name,{score,reason});
      depth.set(name,Math.min(hop,depth.get(name)??hop));
    }
  }
  function nearestConfig(from:string) {
    for(let base=path.dirname(from);;base=path.dirname(base)) {
      const candidate=path.join(base,"tsconfig.json");
      if (names.has(candidate)) return candidate;
      if (base===".") return undefined;
    }
  }
  function schedule(entry:Entry) {
    const level=depth.get(entry.file.path)??0;
    const exactMarker=[...entry.syntax.tokens.keys()].some(term=>exactToken.has(term.toLowerCase()));
    const hasMatchingWire=entry.syntax.protocols.some(signal=>signal.key===route||transport&&tokenOverlap(signal.key,wireWords)>=3);
    const parentSignal=(explicitlyNamed.has(entry.file.path)||exactMarker||hasMatchingWire?62:0)+
      Math.min(45,Math.max(0,ranked.get(entry.file.path)??0));
    for(const item of entry.syntax.imports) {
      const resolved=moduleCandidates(entry.file.path,item.specifier);
      if (resolved.length===1) {
        const target=resolved[0]!;
        const relevance=Math.max(tokenOverlap(path.basename(target,path.extname(target)),words),tokenOverlap(item.binding??"",words));
        const runtime=item.typeOnly?0:item.usedBinding?42:24;
        const reExport=item.kind==="re_export"?62:0;
        boost(target,parentSignal+Math.min(120,relevance*40)+runtime+reExport+24-level*20,level+1,"import");
      } else if (!resolved.length&&!item.specifier.startsWith(".")) {
        const cfg=nearestConfig(entry.file.path);
        if(cfg && !configs.has(cfg)) boost(cfg,65+parentSignal,level+1,"configuration");
      }
    }
    if (explicitlyNamed.has(entry.file.path)||exactMarker||hasMatchingWire) {
      const directory=path.dirname(entry.file.path);
      const siblings=specs.filter(candidate=>candidate.file.path!==entry.file.path&&
        (candidate.file.path.startsWith(directory+"/")||/^(?:page|component|client-api|api-route|hook|service)$/u.test(candidate.file.role)));
      for(const {file,rank} of siblings.slice(0,10)) {
        const locality=path.dirname(file.path)===directory?18:0;
        boost(file.path,Math.min(85,Math.max(0,rank))+locality+(reverse?43:9),level+1,"consumer");
      }
    }
  }
  const syntax=createDependencySyntaxReader();
  let stalled=0;
  try {
    while(stats.attempted<limits.files&&performance.now()<deadline) {
      options.checkActive();
      const startedSearch=clock();
      let choice:{file:ProjectInventoryFile;score:number;reason:ProbeReason}|undefined;
      const awaitingChild=[...channelsOpened].some(([key,sides])=>key.startsWith("child_message\0")&&sides.size===1);
      const awaitingHttp=[...channelsOpened].filter(([key,sides])=>key.startsWith("http\0")&&sides.size===1);
      const awaitingHttpClient=awaitingHttp.some(([,sides])=>sides.has("receive"));
      const awaitingHttpServer=awaitingHttp.some(([,sides])=>sides.has("send"));
      for(const {file,rank,name} of specs) {
        if(occupied.has(file.path)||file.sizeBytes>limits.perFile||stats.bytes+file.sizeBytes>limits.bytes)continue;
        const lead=frontier.get(file.path);
        const wireHint=(awaitingChild&&(name.includes("worker")||name.includes("child")||name.includes("entry")))||
          (awaitingHttpServer&&(file.role==="api-route"||file.role==="server-entry"||name.includes("server")))||
          (awaitingHttpClient&&file.role==="client-api");
        const compositionHint=hostDirectories.has(path.dirname(file.path))&&
          /\.[cm]?js$/u.test(file.path)&&name.some(word=>["main","runtime","entry"].includes(word));
        const lexical=Math.min(180,rank)+(entryLeads.has(file.path)?60:0)+(!seenRoles.has(file.role)?28:0)
          +(wireHint?78:0)+(compositionHint?144:0);
        const directed=lead?lead.score+Math.max(0,Math.min(70,rank/2))-(stalled>=3?92:0):0;
        const decision=explicitlyNamed.has(file.path)?{score:2000+rank,reason:"target" as const}:
          lead&&directed>lexical?{score:directed,reason:lead.reason}:{score:lexical,reason:wireHint||compositionHint?"transport" as const:"lexical" as const};
        if(!choice||decision.score>choice.score)choice={file,...decision};
      }
      stats.candidateSearchMs!+=clock()-startedSearch;
      if(!choice)break;
      const {file,reason}=choice;
      seenRoles.add(file.role);
      occupied.add(file.path);
      stats.attempted++;
      if(!seeds.has(file.path))stats.outsideSeedFiles++;
      stats.bytes+=file.sizeBytes; // failed probes also consume the request budget
      const acquisition=clock();
      const result=await options.acquire(file);
      stats.acquisitionMs+=clock()-acquisition;
      options.checkActive();
      const probe: typeof probesTrace[number] = {path:sha(file.path), reason, outcome:"denied"};
      probesTrace.push(probe);
      if(result===null||typeof result!=="string"&&result.status==="invalid_encoding") {
        probe.outcome=result?"invalid_encoding":"denied";
        stats.denied++; stalled++; continue;
      }
      const restricted=typeof result!=="string";
      const text=typeof result==="string"?result:result.text;
      if(Buffer.byteLength(text,"utf8")!==file.sizeBytes){stats.denied++;stalled++;continue;}
      const parsing=clock();
      if(aliasesName.test(file.path)&&!restricted) {
        stats.acquired++;
        probe.outcome="configuration";
        configs.set(file.path,syntax.readAliases(file.path,text));
        moduleCache.clear();
        stats.syntaxMs+=clock()-parsing;
        for(const entry of bodies.values()) schedule(entry);
        continue;
      }
      const parsed=syntax.read(file.path,text,restricted);
      probe.outcome=restricted?(parsed?"structure_only":"credential_like"):(parsed?"parsed":"unparsed");
      stats.syntaxMs+=clock()-parsing;
      if(!parsed){if(restricted)stats.denied++;else stats.unsupported++;stalled++;continue;}
      stats.acquired++;
      stats.parsed++;
      const entry={sha256:sha(text),syntax:parsed,file};
      if(restricted)structuralWitnesses.set(file.path,entry.sha256);
      bodies.set(file.path,entry);
      const ranking=clock();
      schedule(entry);
      let wireProgress=false;
      for(const item of entry.syntax.protocols) {
        if(!transport||!(item.key===route||tokenOverlap(item.key,wireWords)>=3))continue;
        const key=item.protocol+"\0"+item.key;
        const sides=channelsOpened.get(key)??new Set<"send"|"receive">();
        if(!sides.has(item.direction))wireProgress=true;
        if(item.protocol==="electron_ipc"&&item.direction==="receive"||item.protocol==="child_message"&&item.direction==="send")
          hostDirectories.add(path.dirname(file.path));
        sides.add(item.direction);
        channelsOpened.set(key,sides);
      }
      const timelyExport=[...entry.syntax.exports.keys()].some(name=>tokenOverlap(name,words)>=2);
      const followsBarrel=entry.syntax.imports.some(item=>item.kind==="re_export");
      const motivated=reason==="target"||wireProgress||reason==="import"&&(timelyExport||followsBarrel||tokenOverlap(file.name,words)>=2);
      stalled=motivated?0:reason==="lexical"||reason==="transport"?Math.max(0,stalled-2):stalled+1;
      stats.rankingMs+=clock()-ranking;
    }
  } finally { syntax.close(); }
  const startedGraph=clock();
  stats.traversalLimited=occupied.size<catalog.size;
  const point=(file:Entry,line:number):Point=>({path:file.file.path,sha256:file.sha256,line});
  const exactAnchors=new Set(explicitlyNamed);
  const observedRanks=new Map<string,number>();
  for(const entry of bodies.values()) {
    const tokens=[...entry.syntax.tokens.keys()];
    const exact=tokens.some(t=>exactToken.has(t.toLowerCase()));
    if(exact) exactAnchors.add(entry.file.path);
    if(route&&entry.syntax.protocols.some(signal=>signal.protocol==="http"&&signal.key===route))exactAnchors.add(entry.file.path);
    const symbolStrength=Math.max(0,...tokens.map(token=>tokenOverlap(token,words)));
    observedRanks.set(entry.file.path,symbolStrength*16+(exact?55:0));
  }
  function exported(entry:Entry,binding:string,seen:Set<string>): Point|undefined {
    const line=entry.syntax.exports.get(binding);
    if(line!==undefined)return point(entry,line);
    if(seen.has(entry.file.path)||seen.size>=limits.hops)return undefined;
    const forwarding=entry.syntax.imports.filter(item=>item.kind==="re_export"&&item.exportedAs===binding&&item.binding);
    if(forwarding.length!==1)return undefined;
    const forward=forwarding[0]!;
    const paths=moduleCandidates(entry.file.path,forward.specifier);
    const target=paths.length===1?bodies.get(paths[0]!):undefined;
    return target?exported(target,forward.binding!,new Set([...seen,entry.file.path])):undefined;
  }
  const edges:Edge[]=[];
  for(const entry of bodies.values()) for(const item of entry.syntax.imports) {
    const paths=moduleCandidates(entry.file.path,item.specifier);
    if(paths.length!==1) {
      if (paths.length>1) stats.ambiguous++;
      else if(item.specifier.startsWith(".")||nearestConfig(entry.file.path)) stats.unresolved++;
      continue;
    }
    const target=bodies.get(paths[0]!);
    if(!target){stats.unresolved++;continue;}
    const declaration=item.binding?exported(target,item.binding,new Set()):undefined;
    const signal=(exactAnchors.has(entry.file.path)?45:0)+(exactAnchors.has(target.file.path)?55:0)+
      (tokenOverlap(item.binding??"",words)*27+tokenOverlap(target.file.path,words)*13)+
      (observedRanks.get(entry.file.path)??0)/3+(observedRanks.get(target.file.path)??0)/3;
    edges.push({kind:item.kind,from:point(entry,item.line),
      to:point(target,target.syntax.exports.get(item.binding??"")??target.syntax.imports[0]?.line??1),
      ...(declaration&&{bindingVerified:item.binding,bindingDeclaration:declaration}),...(item.typeOnly&&{typeOnly:true}),signal});
  }
  const channels=new Map<string,{kind:DependencyKind;sent:Point[];received:Point[];key:string}>();
  const prefixes=new Map<string,Point[]>();
  for(const entry of bodies.values()) for(const signal of entry.syntax.protocols) {
    if(signal.protocol==="http_prefix") {
      prefixes.set(signal.key,[...(prefixes.get(signal.key)??[]),point(entry,signal.line)]);
      continue;
    }
    const key=signal.protocol+" "+signal.key;
    const group=channels.get(key)??{kind:signal.protocol,sent:[],received:[],key:signal.key};
    (signal.direction==="send"?group.sent:group.received).push(point(entry,signal.line));
    channels.set(key,group);
  }
  for(const group of channels.values()) {
    const relevance=tokenOverlap(group.key,wireWords);
    if(!transport||(route?(group.kind!=="http"||group.key!==route):relevance<2))continue;
    const receivers=new Map(group.received.map(p=>[p.path+":"+p.line,p]));
    let transportWitness:Point|undefined;
    if (!receivers.size&&group.kind==="http"&&group.sent.length) {
      const [method,resource]=group.key.split(" ");
      const alternatives=[...prefixes].flatMap(([prefix,witnesses])=>{
        const routes=channels.get("http "+method+" "+prefix+resource)?.received??[];
        return routes.flatMap(route=>witnesses.map(witness=>({route,witness})));
      });
      if(alternatives.length===1) {
        const {route,witness}=alternatives[0]!;
        receivers.set(route.path+":"+route.line,route);
        transportWitness=witness;
      } else if(alternatives.length>1)stats.ambiguous++;
    }
    if(receivers.size!==1){if(receivers.size>1)stats.ambiguous++;continue;}
    const to=[...receivers.values()][0]!;
    for(const from of new Map(group.sent.map(p=>[p.path,p])).values()) {
      if(from.path===to.path)continue;
      edges.push({kind:group.kind,from,to,...(transportWitness&&{transportWitness}),signal:130+relevance*35});
    }
  }
  const protocolPaths=new Set(edges.filter(edge=>["http","electron_ipc","desktop_bridge","child_message"].includes(edge.kind))
    .flatMap(edge=>[edge.from.path,edge.to.path]));
  const wireEdges=edges.filter(edge=>["http","electron_ipc","desktop_bridge","child_message"].includes(edge.kind));
  const transportEdges=new Map<string,DependencyEdge>();
  const edgeIdentity=(edge:DependencyEdge)=>edge.kind+" "+edge.from.path+" "+edge.to.path;
  function retain(edge:Edge) {
    if(transportEdges.size>=14)return;
    const {signal:_,...e}=edge;
    transportEdges.set(edgeIdentity(e),e);
  }
  for(const edge of [...wireEdges].sort((a,b)=>b.signal-a.signal))retain(edge);
  if(protocolPaths.size>1) {
    // Module links connect static observations across composition files.
    // Even a unique path here describes imports, not runtime dispatch.
    const adjacent=new Map<string,Array<{path:string;edge:Edge}>>();
    for(const edge of edges) {
      if(edge.typeOnly||!["import","require","re_export"].includes(edge.kind))continue;
      for(const [from,to] of [[edge.from.path,edge.to.path],[edge.to.path,edge.from.path]] as const) {
        const links=adjacent.get(from)??[];
        links.push({path:to,edge});
        adjacent.set(from,links);
      }
    }
    const visitedPairs=new Set<string>();
    for(const start of protocolPaths) {
      const known=new Set([start]);
      let wave=[{path:start,chain:[] as Edge[]}];
      for(let step=0;step<limits.hops&&wave.length;step++) {
        const next:typeof wave=[];
        for(const item of wave)for(const link of adjacent.get(item.path)??[]) {
          if(known.has(link.path))continue;
          known.add(link.path);
          const chain=[...item.chain,link.edge];
          const pair=[start,link.path].sort().join("\0");
          if(protocolPaths.has(link.path)&&!visitedPairs.has(pair)) {
            visitedPairs.add(pair);
            const additions=new Set(chain.map(edgeIdentity).filter(key=>!transportEdges.has(key)));
            if(transportEdges.size+additions.size<=14)for(const member of chain)retain(member);
          }
          next.push({path:link.path,chain});
        }
        wave=next;
      }
    }
  }
  const reached=new Set([...exactAnchors,...protocolPaths]);
  for(let hop=0;hop<limits.hops;hop++) {
    const additions=new Set<string>();
    for(const edge of edges) {
      if(reached.has(edge.from.path)) {
        additions.add(edge.to.path);
        edge.signal=Math.max(edge.signal,42-hop*9);
      }
      if(protocolPaths.has(edge.from.path)&&protocolPaths.has(edge.to.path))edge.signal=Math.max(edge.signal,120);
    }
    for(const file of additions)reached.add(file);
  }
  const ordered=edges.filter(edge=>edge.signal>0)
    .sort((a,b)=>b.signal-a.signal||a.from.path.localeCompare(b.from.path)||a.from.line-b.from.line);
  const unique=new Map<string,Edge>();
  const neutral = new Set(["application","app","client","backend","frontend","render","server","local","desktop","status","active","saved","result","context","project","service"]);
  function concept(term: string) {
    if (/^(?:read|readonly|grant|revok\w*|revocation|authoriz\w*|permission)$/u.test(term)) return "read-authority";
    if (/^registr|^registered$/u.test(term)) return "registration";
    if (/^preferenc/u.test(term)) return "preference";
    return term;
  }
  const taskWithoutPaths=options.task.replace(/[\p{L}\p{N}_@./\\-]+\.(?:[cm]?[jt]sx?|json)\b/giu," ");
  const demand=new Set([...taskWords(taskWithoutPaths,stop)].map(concept));
  const significant = (value: string) => [...new Set(dash(value).map(stem).filter(term=>term!=="read").map(concept).filter(term=>
    demand.has(term)&&!stop.has(term)&&!neutral.has(term)))];
  const routeInFile = (entry: Entry) => route && entry.syntax.protocols.some(signal=>{
    if(signal.protocol!=="http")return false;
    if(signal.key===route)return true;
    const [verb, resource]=route.split(" ");
    const [candidateVerb, candidateResource]=signal.key.split(" ");
    // A prefixed registration is a lead. Only the paired transport evidence
    // can establish that it serves the requested URL.
    return signal.direction==="receive"&&verb===candidateVerb&&candidateResource?.replace(/^\/[^/]+(?=\/)/u,"")===resource;
  });
  const nodes = new Map([...bodies.entries()].filter(([name, entry])=>entry.file.kind!=="test"||explicitlyNamed.has(name))
    .map(([name, entry])=>{
      const names=significant(path.basename(entry.file.name,path.extname(entry.file.name)));
      const cues=new Set(names);
      const identifiers=[...entry.syntax.tokens.keys()].map(significant);
      const matched=identifiers.reduce((best,terms)=>terms.length>best.length?terms:best,[] as string[]);
      if(matched.length>=2)for(const term of matched)cues.add(term);
      if(demand.has("read-authority")&&identifiers.some(terms=>terms.includes("read-authority"))) cues.add("read-authority");
      const askedRoute=Boolean(routeInFile(entry));
      const marker=[...exactToken].some(t=>[...entry.syntax.tokens.keys()].some(label=>label.toLowerCase()===t));
      const operation=transport&&entry.syntax.protocols.some(item=>item.protocol==="child_message"&&item.direction==="receive"&&
        tokenOverlap(item.key,wireWords)>=3&&significant(item.key).length>0);
      if(operation)for(const item of entry.syntax.protocols.filter(item=>item.protocol==="child_message"&&item.direction==="receive"))
        for(const term of significant(item.key))cues.add(term);
      const exactCue = !structuralWitnesses.has(name) && explicitCues.some(cue =>
        cue.type === "search_symbols" ? entry.syntax.tokens.has(cue.query) :
          entry.file.semanticFacts?.stringLiterals?.some(value => value.trim() === cue.query) === true);
      const direct=exactCue||marker||operation||matched.length>=3;
      return [name,{path:name, sha256:entry.sha256, cues:[...cues], route:askedRoute,direct,exactCue,
        strength:(exactCue?160:0)+names.length*27+matched.length*12+(marker?95:0)+(askedRoute?130:0)+(operation?100:0)}] as const;
    }));
  const relationships: ProgressiveDiscovery["relationships"]=[];
  const nameTerms=(file:string)=>significant(path.basename(file,path.extname(file)));
  for(const ranked of ordered) {
    const {signal, ...edge}=ranked;
    const left=nodes.get(edge.from.path),right=nodes.get(edge.to.path);
    if(!left||!right)continue;
    const sourceNamed=explicitlyNamed.has(left.path),targetNamed=explicitlyNamed.has(right.path);
    const pairedProtocol=signal>=130&&protocolPaths.has(left.path)&&protocolPaths.has(right.path)&&
      ["http","electron_ipc","desktop_bridge","child_message"].includes(edge.kind);
    const binding=edge.bindingVerified??"";
    const bindingTerms=significant(binding);
    const overlap=left.cues.filter(term=>right.cues.includes(term));
    const relatedNames=nameTerms(left.path).some(term=>nameTerms(right.path).includes(term));
    const directlyRelevant = bindingTerms.length>0||overlap.length>0;
    const betweenNamed=sourceNamed&&targetNamed;
    const proofBridge=edge.kind==="re_export"&&Boolean(edge.bindingDeclaration);
    const functional = Boolean((!edge.typeOnly||betweenNamed) && (betweenNamed||pairedProtocol||
      (targetNamed&&reverse&&binding)||
      (sourceNamed&&(bindingTerms.length>0||relatedNames||right.cues.includes("read-authority")||
        required.includes("dependency")&&right.strength>=47))||
      (left.route||right.route)&&(directlyRelevant||left.strength>=60&&right.strength>=60)||
      ((!targetNamed||reverse)&&left.strength>=55&&right.strength>=47&&directlyRelevant)||
      (relatedNames&&Boolean(binding)&&left.strength>=24&&right.strength>=24)||
      (proofBridge&&directlyRelevant)));
    const weight = pairedProtocol?200:betweenNamed?178:0;
    if(functional)relationships.push({
      edge,cues:[...new Set([...bindingTerms,...(sourceNamed&&!targetNamed?[]:left.cues),...(targetNamed&&!sourceNamed?[]:right.cues)])],
      strength:weight+Math.min(left.strength,125)/3+Math.min(right.strength,125)/3+
        (sourceNamed||targetNamed?52:0)+bindingTerms.length*25+overlap.length*12+(relatedNames?16:0)+
        (sourceNamed&&right.cues.includes("read-authority")?55:0)+(relatedNames&&binding?54:0),
    });
    const key=edge.kind+" "+edge.from.path+" "+edge.to.path;
    if(unique.size<24&&!unique.has(key))unique.set(key,ranked);
  }
  const best=new Map<string, ProgressiveDiscovery["relationships"][number]>();
  for(const relationship of relationships) {
    const edge=relationship.edge;
    const key=edge.kind+" "+edge.from.path+" "+edge.to.path;
    if(relationship.strength>(best.get(key)?.strength??0))best.set(key,relationship);
  }
  stats.graphMs=clock()-startedGraph;
  stats.verifiedGraphEdges=new Set(edges.map(edgeIdentity)).size;
  stats.elapsedMs=clock()-start;
  return {edges:[...unique.values()].map(({signal:_,...edge})=>edge),
    exactTargets:[...explicitlyNamed], leads:[...nodes.values()], relationships:[...best.values()],
    structuralWitnesses, transportEdges:[...transportEdges.values()], required,stats,
    trace:{explicit:[...explicitlyNamed].map(sha),probes:probesTrace}};
}
