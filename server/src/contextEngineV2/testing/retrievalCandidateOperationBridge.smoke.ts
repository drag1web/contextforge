import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { prepareRetrievalCandidateOperations as bridge, RETRIEVAL_OPERATION_BRIDGE_LIMITS as limits } from "../application/retrievalCandidateOperationBridge.js";
import { prepareContextEngineShadowInput as prepare, type PrepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { validateOperation, operationIdentity } from "../application/operationIdentity.js";
import { estimateCanonicalOperationCost, ZERO_OPERATION_COST } from "../application/operationCost.js";
import { createInvestigationBudgetState, applyOperationCost } from "../domain/investigationBudget.js";
import { createDeterministicInvestigationPlanner, deriveGroundedOperationCandidates } from "../application/deterministicInvestigationPlanner.js";
import { createDeterministicInvestigationInterpreter } from "../application/deterministicInvestigationInterpreter.js";
import { calculateInvestigationCoverage } from "../domain/investigationCoverage.js";
import type { ContextEngineShadowCanonicalInput } from "../shadow/shadowTypes.js";
import type { DeterministicPlannerState } from "../application/investigationRunnerTypes.js";
import type { InvestigationBudget, InvestigationRequest } from "../contracts/investigation.js";
import type { TaskIntentAnalysis } from "../../ollama/taskIntentAnalyzer.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";

// All 25 cases NOT_RUN. Inert metadata/producer-shaped inputs only. Planner
// selection is not execution. No service/runtime facade is imported here.
function file(relative: string, fields: Partial<ProjectInventoryFile> = {}): ProjectInventoryFile {
  return { path: relative, name: path.posix.basename(relative), extension: path.posix.extname(relative), kind: "source",
    role: "utility", imports: [], exports: [], symbols: [], textHints: ["ledger"], contentPreview: "/* inert fixture */",
    sizeBytes: 19, depth: relative.split("/").length - 1, canReadText: true, isLikelyGenerated: false, ...fields };
}
function fixture(files = [file("lib/start.ts")], budget: Partial<InvestigationBudget> = {}) {
  const intent: TaskIntentAnalysis = { taskArea: "backend", intentTags: [], domainTerms: [], mentionedEntities: [],
    fileRoleHints: [], recommendedSearchTerms: ["ledger"], riskLevel: "low", confidence: 0.8, notes: [],
    structuredIntent: { schemaVersion: 1, primaryTargets: [], positiveActions: [], protectedScopes: [], allowedEditScope: "unknown",
      needsStyles: null, needsBackend: null, ambiguities: [], modelNotes: [] },
    taskUnderstanding: { schemaVersion: 1, goal: "Review ledger flow.", action: "unknown", targetHints: [],
      requestedChanges: ["Review ledger flow."], constraints: [], interpretationRisk: "objective", changeDefinition: "bounded",
      explicitValues: [], missingInformation: [], readiness: "ready", canProceed: true, clarificationQuestion: null,
      confidence: 0.8, source: "fallback", reviewStatus: "not_required", reasons: [] }, source: "fallback", durationMs: 0 };
  const inventory: ProjectInventory = { rootPath: path.resolve("/__inert_operation_bridge__"), files,
    totalFiles: files.length, scannedFiles: files.length, truncated: false, notes: [] };
  const input: PrepareContextEngineShadowInput = { projectId: "inert-bridge", projectRoot: inventory.rootPath, inventory,
    normalizedTask: "Review ledger flow.", clarificationBasis: [], structuredTargets: [], protectedScopes: [], retrievalIntent: intent,
    executionBasis: createContextEngineShadowExecutionBasis({ policy: { ...DEFAULT_TASK_PACK_PRIMARY_POLICY,
      budget: { ...DEFAULT_TASK_PACK_PRIMARY_POLICY.budget, ...budget } }, requestedTaskType: "review",
      effectiveTaskArea: "backend", plannerMode: "deterministic" }), createdAt: "2026-01-01T00:00:00.000Z" };
  return { intent, inventory, input, canonical: () => prepare(input) };
}
function stateFor(c: ContextEngineShadowCanonicalInput, includeBridge: boolean): DeterministicPlannerState {
  const request: InvestigationRequest = { requestId: "request-inert-bridge" as InvestigationRequest["requestId"],
    projectId: c.projectId, task: { normalizedTask: c.normalizedTask }, snapshot: c.snapshot,
    explicitTargets: c.explicitTargets, negativeConstraints: c.negativeConstraints,
    budget: c.executionBasis.policy.budget, purpose: "implementation_context" };
  const seed = createDeterministicInvestigationInterpreter().interpret(request);
  return { snapshotId: c.snapshot.id, snapshot: c.snapshot, taskUnderstanding: request.task,
    explicitTargets: request.explicitTargets, negativeConstraints: request.negativeConstraints,
    questions: seed.questions, claims: seed.claims, hypotheses: seed.hypotheses, knowledgeGaps: seed.knowledgeGaps,
    evidence: [], facts: [], contradictions: [], findings: [], entities: [],
    coverage: calculateInvestigationCoverage({ snapshotId: c.snapshot.id, questions: seed.questions, hypotheses: seed.hypotheses,
      evidence: [], filesConsidered: [], filesRead: [], filesParsed: [], relationshipHops: 0,
      snapshotTruncated: c.snapshot.truncation.truncated, blockedScopes: [] }),
    budgetState: createInvestigationBudgetState(request.budget),
    operationCandidates: [...seed.operationCandidates, ...(includeBridge ? bridge(c).operations : [])],
    operationRecords: [], policy: c.executionBasis.plannerPolicy, repositoryChanged: false };
}
function dataOnly(value: unknown): void {
  assert.notEqual(typeof value, "function");
  if (!value || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value));
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!["facts", "evidence", "findings", "ownerProof", "sourceSpan", "explicitTargets", "editableTargets",
      "reader", "search", "parser", "run", "execute", "executionPermit", "actualCost", "operationRecords"].includes(key));
    dataOnly(child);
  }
}
function main(): void {
  const cases: Array<[string, () => void]> = [
    ["01 current canonical input produces bounded read proposals", () => {
      const c = fixture().canonical(), r = bridge(c); assert.equal(r.status, "proposed");
      assert.equal(r.operations.length, 1); assert.ok(r.operations.length <= limits.proposals);
      assert.equal(r.basisIdentity, c.retrievalBasis!.basisIdentity); assert.equal(r.snapshotId, c.snapshot.id);
    }],
    ["02 absent basis preserves empty operation candidates", () => {
      const f = fixture(); delete f.input.retrievalIntent;
      const r = bridge(f.canonical()); assert.deepEqual(r.operations, []); assert.equal(r.discoveryReason, "basis_absent");
    }],
    ["03 explicitly nonactivated basis remains empty", () => {
      const f = fixture(); f.intent.recommendedSearchTerms = ["a".repeat(161)];
      const r = bridge(f.canonical()); assert.equal(r.discoveryReason, "basis_not_activated"); assert.deepEqual(r.operations, []);
    }],
    ["04 foreign stale and copied canonical inputs fail closed", () => {
      const f = fixture(), c = f.canonical(); assert.throws(() => bridge({ ...c }));
      assert.throws(() => bridge(structuredClone(c))); f.intent.domainTerms.push("changed"); assert.throws(() => bridge(c));
    }],
    ["05 descriptor path ID fingerprint and snapshot association are exact", () => {
      const c = fixture().canonical(), r = bridge(c), a = r.associations[0]!, d = c.snapshot.files[0]!;
      assert.equal(a.fileId, d.id); assert.equal(a.normalizedPath, d.normalizedPath);
      assert.equal(a.descriptorFingerprint, d.contentFingerprint); assert.equal(r.operations[0]!.path, d.normalizedPath);
      d.id = "foreign-file" as typeof d.id; assert.throws(() => bridge(c));
    }],
    ["06 direct before expanded origins survive conversion", () => {
      const c = fixture([file("lib/start.ts", { imports: ["./child.ts"] }), file("lib/child.ts", { textHints: [] })]).canonical();
      const r = bridge(c); assert.deepEqual(r.associations.map((a) => a.discovery), ["direct", "expanded"]);
      assert.ok(r.operations[0]!.priority > r.operations[1]!.priority);
      assert.equal(r.accounting.directConsidered, 1); assert.equal(r.accounting.expandedConsidered, 1);
    }],
    ["07 original suggestion identities and conservative provenance remain intact", () => {
      const f = fixture(); f.intent.source = "ollama"; const c = f.canonical(), r = bridge(c);
      for (const ref of r.associations[0]!.suggestions) {
        const original = c.retrievalBasis!.suggestions.find((s) => s.id === ref.id)!;
        assert.equal(ref.provenance, "model_inferred"); assert.equal(ref.parentIdentity, original.parentIdentity);
        assert.equal(ref.kind, original.kind); assert.equal(ref.transformation, original.transformation);
      }
    }],
    ["08 only read_file is proposed with no fabricated execution", () => {
      const r = bridge(fixture().canonical()); assert.ok(r.operations.every((o) => o.type === "read_file")); dataOnly(r);
    }],
    ["09 existing deterministic operation identity and validation apply", () => {
      const c = fixture().canonical(), op = bridge(c).operations[0]!;
      assert.deepEqual(validateOperation(op, c.snapshot.id), op);
      const id = operationIdentity(c.snapshot.id, op); assert.equal(op.id, id.id); assert.equal(op.deduplicationKey, id.deduplicationKey);
    }],
    ["10 canonical read cost uses the actual current descriptor size", () => {
      const c = fixture([file("lib/a.ts", { sizeBytes: 321 })]).canonical(), op = bridge(c).operations[0]!;
      assert.equal(op.estimatedCost.fileBytes, 321); assert.equal(op.estimatedCost.fileReads, 1);
      assert.deepEqual(op.estimatedCost, estimateCanonicalOperationCost({ operation: op, snapshot: c.snapshot }));
      assert.equal(op.estimatedCost.parsedFiles, 0);
    }],
    ["11 too-large files cannot exceed the initial byte envelope", () => {
      const r = bridge(fixture([file("lib/a.ts", { sizeBytes: 100 })], { maxFileBytes: 99 }).canonical());
      assert.deepEqual(r.operations, []); assert.equal(r.accounting.omittedBudget, 1);
    }],
    ["12 existing operation and file-read limits are never increased", () => {
      for (const budget of [{ maxOperations: 1 }, { maxFileReads: 1 }, { maxOperations: 0 }, { maxFileReads: 0 }]) {
        const c = fixture([file("lib/a.ts"), file("lib/b.ts")], budget).canonical(), before = JSON.stringify(c.executionBasis);
        const r = bridge(c); assert.ok(r.operations.length <= c.executionBasis.policy.budget.maxOperations);
        assert.ok(r.operations.length <= c.executionBasis.policy.budget.maxFileReads); assert.equal(JSON.stringify(c.executionBasis), before);
      }
    }],
    ["13 proposals carry no source ports cancellation callbacks or permits", () => {
      const r = bridge(fixture().canonical()); dataOnly(r);
      assert.ok(r.operations.every((o) => o.safetyClassification === "safe" && o.estimatedCost.fileReads === 1));
      // Actual cancellation/read admission remains in unchanged Runner/adapter.
      // This test does not execute or pretend to test those ports.
    }],
    ["14 path and unresolved semantic restrictions remain conservative", () => {
      const f = fixture(); f.input.protectedScopes = ["lib/start.ts"];
      assert.deepEqual(bridge(f.canonical()).operations, []);
      const g = fixture(); g.input.protectedScopes = ["preserve storage behavior"];
      const r = bridge(g.canonical()); assert.deepEqual(r.operations, []); assert.equal(r.discoveryReason, "semantic_constraint_unresolved");
    }],
    ["15 unreadable generated and secret paths never become reads", () => {
      const r = bridge(fixture([file("lib/a.ts", { canReadText: false }), file("lib/b.ts", { isLikelyGenerated: true }),
        file("secrets/record.ts"), file("lib/safe.ts")]).canonical());
      assert.deepEqual(r.operations.map((o) => o.path), ["lib/safe.ts"]);
      assert.equal(r.accounting.discoveryRejectedFiles, 3);
    }],
    ["16 repeated suggestions and structural links do not duplicate file proposals", () => {
      const f = fixture([file("lib/start.ts", { imports: ["./other.ts", "./other.ts"] }), file("lib/other.ts")]);
      f.intent.domainTerms = ["ledger"]; const r = bridge(f.canonical());
      assert.equal(new Set(r.operations.map((o) => o.path)).size, r.operations.length);
      assert.equal(new Set(r.operations.map((o) => o.id)).size, r.operations.length);
    }],
    ["17 inferred candidates never gain explicit target or purpose priority", () => {
      const c = fixture().canonical(), r = bridge(c); assert.deepEqual(c.explicitTargets, []);
      for (const o of r.operations) { assert.deepEqual(o.questionIds, []); assert.deepEqual(o.hypothesisIds, []); assert.ok(o.priority < 60); }
      const f = fixture(); f.input.structuredTargets = [{ kind: "file", value: "lib/start.ts", path: "lib/start.ts", provenance: "user_confirmed" }];
      const explicit = f.canonical(), inferred = bridge(explicit);
      assert.equal(inferred.operations[0]!.priority, 20); assert.deepEqual(inferred.operations[0]!.questionIds, []);
      const plan = createDeterministicInvestigationPlanner().proposeNextOperations(stateFor(explicit, true));
      assert.equal(plan.operations[0]!.priority, 100); assert.equal(plan.synthesizedOperationSources[0]!.source, "explicit_path");
    }],
    ["18 bridge accounting is not facts evidence or owner approval", () => {
      const r = bridge(fixture().canonical()); dataOnly(r);
      assert.equal(r.accounting.admitted, r.operations.length); assert.equal(r.accounting.rejectedIdentity, 0);
    }],
    ["19 deterministic ordering caps and omissions are explicit", () => {
      const c = fixture(Array.from({ length: 20 }, (_, i) => file("lib/unit-" + String(i).padStart(2, "0") + ".ts"))).canonical();
      const r = bridge(c); assert.deepEqual(bridge(c), r); assert.equal(r.operations.length, limits.proposals);
      assert.equal(r.accounting.directConsidered, 16); assert.equal(r.accounting.discoveryOmitted, 4);
      assert.equal(r.accounting.omittedCap, 12); assert.equal(r.accounting.omittedBudget, 0);
    }],
    ["20 caller data is unchanged and returned data is independently frozen", () => {
      const f = fixture(), c = f.canonical(), before = JSON.stringify(f.input), r = bridge(c), old = JSON.stringify(r);
      assert.equal(JSON.stringify(f.input), before); dataOnly(r);
      assert.throws(() => { (r.operations as unknown as unknown[]).push({}); });
      f.inventory.files[0]!.textHints.push("changed"); assert.equal(JSON.stringify(r), old); assert.throws(() => bridge(c));
    }],
    ["21 real planner accepts bridge operations as caller seeds not explicit targets", () => {
      const c = fixture().canonical(), r = bridge(c), state = stateFor(c, true);
      const grounded = deriveGroundedOperationCandidates(state);
      for (const op of r.operations) {
        const item = grounded.find((g) => g.operation.id === op.id)!;
        assert.ok(item); assert.equal(item.source, "caller_seed"); assert.deepEqual(item.operation.questionIds, []);
      }
      assert.deepEqual(state.operationRecords, []);
    }],
    ["22 normal policy can select a read after higher-priority failures are exhausted", () => {
      const c = fixture().canonical(), r = bridge(c), state = stateFor(c, true), planner = createDeterministicInvestigationPlanner();
      const first = planner.proposeNextOperations(state); assert.equal(state.policy.maxOperationsPerRound, 1);
      assert.equal(first.operations[0]!.type, "search_text"); // Preserve actual critical priority.
      let selected = false;
      for (let i = 0; i < 4; i += 1) {
        const plan = planner.proposeNextOperations(state);
        if (plan.operations.some((op) => r.operations.some((read) => read.id === op.id))) { selected = true; break; }
        assert.ok(plan.operations.length > 0);
        for (const operation of plan.operations) {
          assert.equal(operation.type, "search_text");
          // EXPLICIT hypothetical failure-state fixture, not observed execution.
          // Never invent a completed/PASS record. This is the Runner's genuine
          // operation_failed/nonretryable representation for a port exception.
          state.operationRecords = [...state.operationRecords, { operation, status: "failed", actualCost: { ...operation.estimatedCost },
            producedEntityIds: [], producedFactIds: [], producedEvidenceIds: [],
            error: { code: "operation_failed", message: "Inert simulated search-port failure.", retryable: false } }];
          state.budgetState = applyOperationCost(state.budgetState, operation.estimatedCost);
        }
        state.budgetState = applyOperationCost(state.budgetState, { ...ZERO_OPERATION_COST, plannerRounds: 1 });
      }
      assert.ok(selected); assert.equal(state.budgetState.budget.maxOperations, DEFAULT_TASK_PACK_PRIMARY_POLICY.budget.maxOperations);
      assert.ok(state.operationRecords.every((record) => record.status === "failed"));
      assert.deepEqual(state.facts, []); assert.deepEqual(state.evidence, []);
    }],
    ["23 no-basis planner profile remains exactly unchanged", () => {
      const f = fixture(); delete f.input.retrievalIntent; const c = f.canonical();
      const old = stateFor(c, false), current = stateFor(c, true), planner = createDeterministicInvestigationPlanner();
      assert.deepEqual(current, old); assert.deepEqual(planner.proposeNextOperations(current), planner.proposeNextOperations(old));
    }],
    ["24 isolated pure imports and unowned inputs grant no runtime authority", () => {
      let calls = 0; const fake = { get snapshot() { calls += 1; throw new Error("callback"); } };
      assert.throws(() => bridge(fake as never)); assert.equal(calls, 0);
      dataOnly(bridge(fixture().canonical()));
      // Service import/runtime activation is deliberately not tested here.
      // Transitive startup/provider/storage absence is reviewed statically.
    }],
    ["25 aggregate read bytes fit while later small candidates remain eligible", () => {
      const r = bridge(fixture([file("lib/a.ts", { sizeBytes: 25 }), file("lib/b.ts", { sizeBytes: 25 }),
        file("lib/c.ts", { sizeBytes: 10 })], { maxFileBytes: 45 }).canonical());
      assert.deepEqual(r.operations.map((o) => o.path), ["lib/a.ts", "lib/c.ts"]);
      assert.equal(r.operations.reduce((n, o) => n + o.estimatedCost.fileBytes, 0), 35);
      assert.equal(r.accounting.omittedBudget, 1);
    }],
  ];
  assert.equal(cases.length, 25);
  for (const [name, check] of cases) {
    try { check(); } catch { process.stderr.write("FAIL " + name + "\n"); process.exitCode = 1; return; }
    process.stdout.write("PASS " + name + "\n");
  }
  process.stdout.write("retrieval_candidate_operation_bridge_regression_complete 25/25\n");
}

// The entry guard is not owner authorization; importing runs no fixture/test.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-retrieval-candidate-operation-bridge-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else {
    try { main(); } catch { process.stderr.write("retrieval_candidate_operation_bridge_regression_failed\n"); process.exitCode = 1; }
  }
}
