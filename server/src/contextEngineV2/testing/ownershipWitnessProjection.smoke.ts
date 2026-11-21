import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanProjectInventory } from "../../scanner/projectInventoryScanner.js";
import { createLegacyTaskFileSelectionProjection } from "../adapters/legacySelection/index.js";
import { createContextProjectionService } from "../application/contextProjectionService.js";
import type { InvestigationRunnerResult } from "../application/investigationRunnerTypes.js";
import { evaluateProjectionEvidenceForEntity } from "../application/projectionEvidenceTraceability.js";
import { inspectRequestPurpose } from "../application/requestPurpose.js";
import { isNamedRuntimeExport, matchesNamedRuntimeExport } from "../application/routeCallbackEvidence.js";
import { deriveAuthenticatedRouteOwner } from "../application/routeCallbackOwner.js";
import type { FactRecord, SnapshotId } from "../contracts/index.js";
import { evaluateGroundedPrimarySelection } from "../retirement/groundedSelectionProof.js";
import { createTaskPackPrimaryService, executeLiveTaskPackPrimaryInvestigation } from "../retirement/taskPackPrimaryService.js";
import { createContextEngineShadowExecutionBasis, prepareContextEngineShadowInput } from "../shadow/index.js";
import { createContextEngineShadowExecutionTracker } from "../shadow/shadowDeadline.js";

const task = "Gasket-status endpoint: locate the implementation that reports chamber state.";
const route = "api/status.ts";
const target = "lib/chamber.ts";
const registration = [
  'import { reportChamber } from "../lib/chamber";',
  "declare const router: { get(path: string, callback: () => string): void };",
  'router.get("/gasket-status", reportChamber);',
].join("\n");
async function investigate(name: string, files: Record<string, string>) {
  const temp = await realpath(os.tmpdir());
  const root = await mkdtemp(path.join(temp, "ce2-witness-projection-"));
  const tracker = createContextEngineShadowExecutionTracker({ maximumActiveExecutions: 1 });
  try {
    for (const [relative, text] of Object.entries(files)) {
      const file = path.join(root, relative);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text, "utf8");
    }
    const inventory = await scanProjectInventory(root);
    const basis = createContextEngineShadowExecutionBasis({
      requestedTaskType: "general", effectiveTaskArea: "backend", plannerMode: "deterministic",
    });
    const canonical = prepareContextEngineShadowInput({
      projectId: name.replaceAll(" ", "-"), projectRoot: root, inventory, normalizedTask: task,
      structuredTargets: [], protectedScopes: [], executionBasis: basis, createdAt: "2026-01-01T00:00:00.000Z",
    });
    const monotonicMs = () => Math.floor(performance.now());
    let result: InvestigationRunnerResult | undefined;
    let executionError: unknown;
    let invocations = 0;
    let downstreamReached = false;
    const primary = createTaskPackPrimaryService({
      tracker, nowIso: () => new Date().toISOString(), monotonicMs,
      async execute(input) {
        invocations++;
        try {
          result = await executeLiveTaskPackPrimaryInvestigation(input);
          return result;
        } catch (error) {
          executionError = error;
          throw error;
        }
      },
    });
    const started = monotonicMs();
    const native = await primary({
      canonical, requestStartedMonotonicMs: started, requestDeadlineMonotonicMs: started + basis.policy.timeoutMs,
      validateDownstream() {
        downstreamReached = true;
        return {
          validatedFiles: [],
          validation: {
            passed: false, qualityStatus: "blocked", explicitTargetStatus: "not-applicable",
            authorizationPreserved: false, contextAssemblyEligible: false, reasonCodes: ["downstream_context_ineligible"],
          },
        };
      },
    });
    if (executionError) throw executionError;
    assert.equal(invocations, 1);
    assert.ok(result);
    const audit = inspectRequestPurpose(result);
    assert.ok(audit);
    assert.equal(audit.state, "settled");
    assert.equal(audit.retainedTickets + audit.retainedSources + audit.retainedContributors, 0);
    assert.equal(tracker.state().active, 0);
    for (const [relative, text] of Object.entries(files)) {
      assert.equal(await readFile(path.join(root, relative), "utf8"), text);
    }
    return { canonical, result, native, downstreamReached };
  } finally {
    assert.equal(await tracker.close(250), true);
    assert.equal(path.dirname(await realpath(root)), temp);
    await rm(root, { recursive: true, force: true });
  }
}

const project = (run: Awaited<ReturnType<typeof investigate>>) => {
  const { canonical, result } = run;
  const projection = createContextProjectionService().project({
    result, snapshot: canonical.snapshot, purpose: "legacy_selection", explicitTargets: canonical.explicitTargets,
    negativeConstraints: canonical.negativeConstraints,
  });
  const mapped = createLegacyTaskFileSelectionProjection().project(projection, canonical.snapshot, {
    effectiveTaskArea: "backend", requestedTaskType: "general", negativeConstraints: canonical.negativeConstraints,
  });
  return { projection, mapped };
};

async function positive(name: string, body: string, callCount: number) {
  const run = await investigate(name, {
    [route]: registration,
    [target]: "export function reportChamber() { " + body + " }",
  });
  const { canonical, result, native } = run;
  assert.equal(result.stop.reason, "sufficient_evidence");
  assert.equal(result.safeToProject, true);
  assert.equal(native.status, "safe_fail");
  assert.equal(native.adoptedFiles, null);
  assert.equal(run.downstreamReached, true);
  const { projection, mapped } = project(run);
  const grounded = evaluateGroundedPrimarySelection({ ...run, projection, mapped });
  assert.deepEqual(grounded.reasons, []);
  assert.deepEqual(grounded.proofs.map(({ path, proofKind }) => [path, proofKind]), [[target, "exact_relationship_chain"]]);
  const owner = deriveAuthenticatedRouteOwner({
    task, snapshot: canonical.snapshot, negativeConstraints: canonical.negativeConstraints, operationRecords: result.operationRecords,
    allFacts: result.facts, groundedFacts: result.facts,
  });
  assert.ok(owner);
  const witness = result.facts.find(fact => isNamedRuntimeExport(fact) && owner.factIds.includes(fact.id));
  assert.ok(witness);
  const exported = result.facts.find(fact => fact.id === witness.attributes.exportFactId);
  assert.ok(exported && matchesNamedRuntimeExport(witness, owner.definition, exported));
  const committedCalls = result.facts.filter(fact => fact.predicate === "calls" && fact.subject.id === owner.definition.object.id);
  assert.equal(committedCalls.length, callCount);
  assert.ok(committedCalls.every(fact => !owner.factIds.includes(fact.id)));
  const evidenceById = new Map(result.evidence.map(evidence => [evidence.id, evidence]));
  const finding = result.findings.find(f => f.type === "implementation_target" && f.entityIds.includes(owner.definition.object.id));
  assert.ok(finding);
  assert.ok(committedCalls.some(fact => finding.evidenceIds.some(id => evidenceById.get(id)?.factIds.includes(fact.id))));
  const projectedIds = mapped.files[target]!.evidenceIds.flatMap(id => evidenceById.get(id as typeof finding.evidenceIds[number])?.factIds ?? []);
  assert.ok(owner.factIds.every(id => projectedIds.includes(id)));
  for (const factId of owner.factIds) {
    const fact = result.facts.find(fact => fact.id === factId);
    assert.ok(fact?.source.kind === "source_span");
    const span = fact.source;
    const source = canonical.snapshot.files.find(file => file.id === span.fileId);
    assert.equal(source?.contentFingerprint, span.contentFingerprint);
    assert.equal(source?.snapshotId, fact.snapshotId);
    assert.ok(result.operationRecords.some(record =>
      record.operation.id === fact.provenance.operationId && record.status === "completed" &&
      record.producedFactIds.includes(factId)));
  }
  console.log("PASS " + name);
  return { ...run, projection, mapped, finding, owner, witness, committedCalls };
}

const single = await positive("single ordinary call preserves exact witness", "return String(9);", 1);
await positive("multiple ordinary calls preserve exact witness", "return String(9) + Number(2);", 2);

for (const [name, origin, implementation, extra] of [
  ["unbound inline callback", registration.replace(", reportChamber);", ', () => "ready");'), "export function reportChamber() { return String(9); }", {}],
  ["ambiguous duplicate definitions", registration, "export function reportChamber() { return String(1); }\nexport function reportChamber() { return String(2); }", {}],
  ["local export clause without named runtime witness", registration, "function reportChamber() { return String(9); }\nexport { reportChamber };", {}],
  ["same name in wrong module", registration, "export function anotherReport() { return String(9); }", { "other/report.ts": "export function reportChamber() { return String(3); }" }],
  ["disconnected re-export", registration, 'export { reportChamber } from "./missing";', {}],
] as const) {
  const run = await investigate(name, { [route]: origin, [target]: implementation, ...extra });
  assert.equal(run.result.safeToProject, false);
  assert.equal(run.downstreamReached, false);
  assert.equal(run.native.adoptedFiles, null);
  assert.equal(run.native.groundedProofs.length, 0);
  const grounded = evaluateGroundedPrimarySelection({ ...run, ...project(run) });
  assert.equal(grounded.proofs.length, 0);
  console.log("PASS " + name);
}

// Tamper only with cloned, recorded evidence to test projection and independent
// final verification. These cases do not run Primary or issue new evidence.
const witnessId = single.witness.id;
const witnessEvidenceId = single.result.evidence.find(e => e.factIds.includes(witnessId))!.id;
const mutateWitness = (result: InvestigationRunnerResult, mutate: (fact: FactRecord) => void) => {
  mutate(result.facts.find(f => f.id === witnessId)!);
};
const mutations: [string, (result: InvestigationRunnerResult) => void][] = [
  ["absent witness", r => { r.facts = r.facts.filter(f => f.id !== witnessId); }],
  ["foreign witness snapshot", r => mutateWitness(r, f => { f.snapshotId = "snapshot_foreign" as SnapshotId; })],
  ["wrong definition binding", r => mutateWitness(r, f => { f.attributes.definitionFactId = single.committedCalls[0]!.id; })],
  ["ordinary call substituted for witness", r => {
    r.evidence.find(e => e.id === witnessEvidenceId)!.factIds = [single.committedCalls[0]!.id];
  }],
  ["missing legacy export", r => { r.facts = r.facts.filter(f => f.id !== single.witness.attributes.exportFactId); }],
  ["missing committed producer", r => {
    const producer = r.operationRecords.find(o => o.operation.id === single.witness.provenance.operationId)!;
    producer.producedFactIds = producer.producedFactIds.filter(id => id !== witnessId);
  }],
  ["missing completed traversal", r => { r.operationRecords = r.operationRecords.filter(o => o.operation.type !== "follow_relationship"); }],
  ["changed source fingerprint", r => mutateWitness(r, f => {
    assert.ok(f.source.kind === "source_span");
    f.source.contentFingerprint = "stale-source-fingerprint";
  })],
];
for (const [name, mutate] of mutations) {
  const result = structuredClone(single.result);
  mutate(result);
  const { canonical, finding, owner } = single;
  const trace = evaluateProjectionEvidenceForEntity({
    finding, entity: owner.definition.object, evidence: result.evidence, factsById: new Map(result.facts.map(f => [f.id, f])),
    snapshot: canonical.snapshot, explicitTargets: canonical.explicitTargets,
    routeOwnerContext: { operationRecords: result.operationRecords, negativeConstraints: canonical.negativeConstraints },
  });
  assert.ok(!trace.evidence.some(e => e.factIds.includes(witnessId)));
  const grounded = evaluateGroundedPrimarySelection({ ...single, result });
  assert.equal(grounded.proofs.length, 0);
  console.log("PASS " + name);
}

console.log("Ownership witness projection smoke passed: 15 checks.");
