import { createHash } from "node:crypto";
import type { ProjectInventory } from "../scanner/projectInventoryScanner.js";
import type { TaskFileSelection } from "../ollama/taskFileSelector.js";
import type { ContextComposerEngineView } from "../contextEngineV2/composer/composerTypes.js";
import { deriveContextComposerNegativeConstraints } from "../contextEngineV2/composer/composerCanonicalInput.js";
import { pathMatchesNegativeConstraints } from "../contextEngineV2/domain/negativeConstraintMatcher.js";
import { PROGRESSIVE_SOURCE_LIMITS, type ProgressiveDiscovery } from "../contextEngineV2/application/progressiveDependencies.js";

const identity = (path: string) => createHash("sha256").update(path).digest("hex");
const integrityLimits = new Set(["canonical_input_mismatch","repository_changed","v2_integrity_violation","v2_execution_error"]);

function witnesses(edge: ProgressiveDiscovery["edges"][number]) {
  return [edge.from, edge.to, edge.bindingDeclaration, edge.transportWitness].filter(point=>point!==undefined);
}

export function projectDependencyContext(input:{
  discovery: ProgressiveDiscovery;
  inventory: ProjectInventory;
  protectedScopes: readonly string[];
  selection: TaskFileSelection;
  view: ContextComposerEngineView;
  needsClarification: boolean;
  selectionLimit: number;
  runnerMs: number;
}) {
  const {discovery,view}=input;
  const byPath=new Map(input.inventory.files.map(file=>[file.path,file]));
  const constraints=deriveContextComposerNegativeConstraints(input.protectedScopes);
  const allowable=(name:string)=>byPath.get(name)?.canReadText===true&&!byPath.get(name)?.isLikelyGenerated&&
    !pathMatchesNegativeConstraints(name,constraints);
  const mayProject=!input.needsClarification&&view.effectiveSource==="v2"&&view.status!=="safety_blocked"&&
    !view.limitations.some(limit=>integrityLimits.has(limit))&&!constraints.some(item=>item.kind==="semantic");
  const structural=discovery.structuralWitnesses;
  const structuralEdge=(edge:ProgressiveDiscovery["edges"][number])=>witnesses(edge).some(point=>structural?.has(point.path));
  const proven=(edge:ProgressiveDiscovery["edges"][number])=>witnesses(edge).every(point=>
    allowable(point.path)&&(byPath.get(point.path)?.sourceContentSha256===point.sha256||structural?.get(point.path)===point.sha256));
  const allowedLeads = new Map(discovery.leads.filter(lead=>allowable(lead.path)&&byPath.get(lead.path)?.sourceContentSha256===lead.sha256)
    .map(lead=>[lead.path,lead]));
  const confirmed = new Map(input.selection.selectedFiles.filter(file=>allowable(file.path)&&!structural?.has(file.path)).map(file=>[file.path,file]));
  const hasResolvedAnchor=!discovery.exactTargets.length||discovery.exactTargets.some(path=>allowedLeads.has(path))||
    [...confirmed.values()].some(file=>file.usage==="inspect-and-edit"&&discovery.exactTargets.includes(file.path));
  const routePaths = new Set([...allowedLeads.values()].filter(lead=>lead.route).map(lead=>lead.path));
  const ranked = mayProject && hasResolvedAnchor ? discovery.relationships.filter(({edge})=>proven(edge)&&!structuralEdge(edge)&&
    (!routePaths.size||routePaths.has(edge.from.path)||routePaths.has(edge.to.path)||edge.kind==="http")) : [];
  const selected: TaskFileSelection["selectedFiles"]=[];
  const selectedPaths=new Set<string>();
  const additional: ContextComposerEngineView["files"]=[];
  function add(path:string) {
    if(selectedPaths.has(path)||selected.length>=input.selectionLimit)return;
    const file=byPath.get(path);
    if(!file)return;
    selectedPaths.add(path);
    selected.push(confirmed.get(path)??{path,kind:file.kind,usage:"inspect-only",reason:"Review the source evidence relevant to this task.",confidence:0});
    if(!view.files.some(item=>item.path===path))additional.push({
      path, role: "supporting", usage:"inspect-only", source:"v2", reviewRequired:true,
      reasonCode:"probable_review_only", reasonCodes:["probable_review_only"],
      findings:[], findingIds:[], evidence:[], evidenceIds:[],
    });
  }
  const selectedEdges: ProgressiveDiscovery["edges"]=[];
  if(mayProject) {
    for(const file of confirmed.values())if(file.usage==="inspect-and-edit")add(file.path);
    for(const target of discovery.exactTargets)if(allowedLeads.has(target))add(target);
    if(hasResolvedAnchor)for(const path of routePaths)add(path);
    const covered=new Set<string>();
    const directLeads=[...allowedLeads.values()].filter(lead=>lead.direct).sort((a,b)=>b.strength-a.strength||a.path.localeCompare(b.path));
    // Independent exact markers and protocol receivers are useful anchors.
    // A lexical match alone cannot displace an explicit repository target.
    if(!discovery.exactTargets.length) {
      const exactLeads=directLeads.filter(lead=>lead.exactCue);
      for(const lead of exactLeads.length?exactLeads:directLeads.slice(0,1))add(lead.path);
    }
    const available=[...ranked].sort((a,b)=>b.strength-a.strength||
      a.edge.from.path.localeCompare(b.edge.from.path)||a.edge.to.path.localeCompare(b.edge.to.path));
    for(const group of available)if(witnesses(group.edge).every(point=>selectedPaths.has(point.path))) {
      for(const cue of group.cues)covered.add(cue);
    }
    while(selected.length<input.selectionLimit) {
      let chosen: typeof available[number] | undefined;
      let best=0;
      for(const group of available) {
        const nodes=[...new Set(witnesses(group.edge).map(point=>point.path))];
        const missing=nodes.filter(path=>!selectedPaths.has(path));
        if(!missing.length||missing.length+selected.length>input.selectionLimit)continue;
        const growsFromSelection=missing.length<nodes.length;
        const newCues=group.cues.filter(cue=>!covered.has(cue)).length;
        const protocol=["http","electron_ipc","desktop_bridge","child_message"].includes(group.edge.kind);
        // Do not use remaining slots for unrelated imports. A connected,
        // proven obligation or a distinct query cue must justify expansion.
        if(selected.length&&!growsFromSelection&&!protocol)continue;
        if(!newCues&&!protocol&&(!growsFromSelection||group.strength<103))continue;
        const score=group.strength+newCues*24+(growsFromSelection?32:0)-missing.length*13;
        if(score>best){best=score;chosen=group;}
      }
      if(!chosen)break;
      for(const point of witnesses(chosen.edge))add(point.path);
      for(const cue of chosen.cues)covered.add(cue);
      selectedEdges.push(chosen.edge);
    }
    if(!selected.length && hasResolvedAnchor) {
      const strongest=[...allowedLeads.values()].filter(lead=>lead.strength>=61&&lead.cues.length>=2)
        .sort((a,b)=>b.strength-a.strength||a.path.localeCompare(b.path))[0];
      if(strongest)add(strongest.path);
    }
    // Keep a grounded runner lead when no parsed chain was selectable.
    if(!selected.length&&hasResolvedAnchor)for(const file of confirmed.values())if(allowedLeads.has(file.path))add(file.path);
  }
  const diagnostics = mayProject ? discovery.edges.filter(proven) : [];
  const transportEvidence = mayProject ? (discovery.transportEdges??[]).filter(proven) : [];
  const edgeKey=(edge:ProgressiveDiscovery["edges"][number])=>edge.kind+" "+edge.from.path+" "+edge.to.path;
  const allSelected=ranked.filter(({edge})=>witnesses(edge).every(point=>selectedPaths.has(point.path))).map(group=>group.edge);
  const published=new Map<string,ProgressiveDiscovery["edges"][number]>();
  for(const edge of [...selectedEdges,...transportEvidence,...allSelected,...diagnostics]) {
    const key=edgeKey(edge);
    if(!published.has(key))published.set(key,edge);
    if(published.size===24)break;
  }
  const obligations=discovery.required.map(kind=>({
    kind,
    // Local static evidence can narrow the question but cannot establish
    // runtime dispatch or certify that every behavior requirement was met.
    status:allSelected.some(edge=>kind==="transport"?
      ["http","electron_ipc","desktop_bridge","child_message"].includes(edge.kind):
      ["import","require","re_export"].includes(edge.kind))?"partial":"open",
  } as const));
  const context={
    scope:"static_read_only" as const,
    stats:discovery.stats,
    budget:PROGRESSIVE_SOURCE_LIMITS,
    runnerMs:Math.round(input.runnerMs*10)/10,
    obligations,
    edges:[...published.values()],
    structuralPaths:[...new Set([...published.values()].flatMap(edge=>witnesses(edge).filter(point=>structural?.has(point.path)).map(point=>point.path)))],
    omittedGraphEdges:Math.max(0,(discovery.stats.verifiedGraphEdges??published.size)-published.size),
    ...(mayProject && discovery.trace && { trace: {
      ...discovery.trace,
      limit: input.selectionLimit,
      runner: input.selection.selectedFiles.map(file=>identity(file.path)),
      recommended: selected.map(file=>identity(file.path)),
      qualifiedRelationships: ranked.length,
      selectedRelationships: allSelected.length,
    } }),
  };
  if (!mayProject) return {selection:{...input.selection,
    selectedFiles:input.selection.selectedFiles.filter(file=>!structural?.has(file.path)).slice(0,input.selectionLimit)},view,context};
  const partial=(obligations.length>0||discovery.exactTargets.some(path=>!selectedPaths.has(path)))&&view.status==="v2_ready";
  return {selection:{...input.selection,selectedFiles:selected},view:{
    ...view, status:partial?"v2_review_required" as const:view.status,
    files:[...view.files.filter(file=>selectedPaths.has(file.path)),...additional].sort((a,b)=>a.path.localeCompare(b.path)),
  },context};
}
