import assert from "node:assert/strict";
import { selectDeterministicTaskTerms } from "../application/deterministicTaskTerms.js";
import { createDeterministicInvestigationInterpreter } from "../application/deterministicInvestigationInterpreter.js";
import { createDeterministicInvestigationPlanner, resolveExplicitRelativeImport } from "../application/deterministicInvestigationPlanner.js";
import { createDeterministicOperation } from "../application/operationIdentity.js";
import { createRequestPurposeInvestigation, RequestPurposeError } from "../application/requestPurpose.js";
import { createInvestigationBudgetState, applyOperationCost, canFitOperationCost } from "../domain/investigationBudget.js";
import { DEFAULT_CONTEXT_ENGINE_SHADOW_POLICY } from "../shadow/shadowExecutionBasis.js";
import { createTypeScriptJavaScriptFactExtractor } from "../adapters/extraction/typescriptJavaScriptFactExtractor.js";
import { createInMemoryKnowledgeGraphStore } from "../adapters/knowledge/inMemoryKnowledgeGraphStore.js";
import { createInvestigationRunner } from "../application/investigationRunner.js";
import { inspectRequestPurpose } from "../application/requestPurpose.js";
import { InMemoryRepositoryInvestigationAdapter } from "./inMemoryRepositoryInvestigationAdapter.js";
import type { InvestigationOperation, InvestigationOperationRecord, RepositorySnapshot } from "../contracts/index.js";
import type { DeterministicPlannerState, InvestigationRunnerDependencies, InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { RepositoryReadSuccess } from "../ports/repositoryReaderPort.js";

const zero = { operations: 0, fileReads: 0, fileBytes: 0, parsedFiles: 0, relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 };
const timestamp = "2026-01-01T00:00:00.000Z";
const bodies = ["export const alpha = 1;\n", "export const beta = 2;\n", "export const gamma = 3;\n", "export const delta = 4;\n"];
function input(task = "Why can widgets refresh?"): InvestigationRunnerInput {
  const snapshotId = "snapshot-open-progression" as RepositorySnapshot["id"];
  const snapshot: RepositorySnapshot = {
    id: snapshotId, projectId: "open-progression", rootUri: "repository://open-progression",
    rootFingerprint: "open-root", createdAt: timestamp, source: "test_fixture", metadata: {},
    limits: { excludedPatterns: [] }, truncation: { truncated: false, reasons: [] },
    files: bodies.map((body, index) => ({ id: `file-open-${index}` as RepositorySnapshot["files"][number]["id"],
      snapshotId, path: `src/unit${index}.ts`, normalizedPath: `src/unit${index}.ts`, extension: ".ts",
      language: "typescript", kind: "source", sizeBytes: Buffer.byteLength(body), contentFingerprint: `open-content-${index}`,
      readable: true, generated: false, secretRisk: "none", attributes: {} })),
  };
  const budget = { ...DEFAULT_CONTEXT_ENGINE_SHADOW_POLICY.budget };
  return { investigationId: "investigation-open-progression" as InvestigationRunnerInput["investigationId"], snapshot,
    purpose: "implementation_context", request: { requestId: "request-open-progression" as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
      projectId: snapshot.projectId, snapshot, purpose: "implementation_context", task: { normalizedTask: task },
      explicitTargets: [], negativeConstraints: [], budget },
    questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [], contradictions: [],
    knowledgeGaps: [], operationCandidates: [], budget,
    plannerPolicy: { maxOperationsPerRound: 1, searchResultLimit: 20, maxFailedOperationRetries: 0 },
  };
}
function record(operation: InvestigationOperation, status: InvestigationOperationRecord["status"] = "completed"): InvestigationOperationRecord {
  return { operation, status, producedEntityIds: [], producedFactIds: [], producedEvidenceIds: [],
    startedAt: timestamp, completedAt: timestamp };
}
function fixture() {
  const runnerInput = input();
  const { seed, scope } = createRequestPurposeInvestigation(runnerInput, { cancelled: () => false, now: () => 0 });
  const root = seed.operationCandidates.find(op => op.type === "search_text" && op.query === "widgets")!;
  assert.ok(root);
  const children = runnerInput.snapshot.files.map(file => createDeterministicOperation(runnerInput.snapshot.id, {
    type: "read_file", path: file.normalizedPath, questionIds: root.questionIds, hypothesisIds: root.hypothesisIds,
    priority: root.priority, reason: "Verify a snapshot-grounded repository search lead.",
    estimatedCost: { ...zero, operations: 1, fileReads: 1, fileBytes: file.sizeBytes }, safetyClassification: "safe",
  }));
  const rootTicket = scope.start(root);
  scope.stageSearchSelection(rootTicket, runnerInput.snapshot.files.map(file => ({ kind: "lead", snapshotId: runnerInput.snapshot.id,
    entityId: file.id, path: file.normalizedPath })));
  scope.finish(rootTicket, record(root), children, []);
  const records = [record(root)];
  const candidates = [...children];
  const reads = new Map<string, RepositoryReadSuccess>();
  const state = (): DeterministicPlannerState => ({ snapshotId: runnerInput.snapshot.id, snapshot: runnerInput.snapshot,
    taskUnderstanding: runnerInput.request!.task, explicitTargets: [], negativeConstraints: [], questions: seed.questions,
    claims: seed.claims, hypotheses: seed.hypotheses, knowledgeGaps: seed.knowledgeGaps, evidence: [], facts: [],
    contradictions: [], findings: [], entities: [], repositoryChanged: false,
    coverage: { criticalQuestionsTotal: 1, criticalQuestionsAnswered: 0, questionsTotal: 2, questionsAnswered: 0,
      hypothesesTotal: 2, hypothesesSupported: 0, hypothesesRejected: 0, hypothesesUnresolved: 2,
      filesConsidered: 4, filesRead: reads.size, filesParsed: 0, relationshipHops: 0, evidenceIndependentGroups: 0,
      snapshotTruncated: false, blockedScopes: [] },
    operationCandidates: candidates, operationRecords: records, budgetState: createInvestigationBudgetState(runnerInput.budget),
    policy: runnerInput.plannerPolicy,
  });
  function completeRead(index: number) {
    const operation = children[index], file = runnerInput.snapshot.files[index];
    const ticket = scope.start(operation);
    const read: RepositoryReadSuccess = { status: "success", snapshotId: runnerInput.snapshot.id, fileId: file.id,
      path: file.normalizedPath, content: bodies[index], contentFingerprint: file.contentFingerprint,
      bytesRead: file.sizeBytes, startLine: 1, endLine: 2 };
    scope.stageRead(ticket, read);
    const parse = createDeterministicOperation(runnerInput.snapshot.id, { type: "parse_file", path: file.normalizedPath,
      questionIds: operation.questionIds, hypothesisIds: operation.hypothesisIds, priority: operation.priority,
      reason: "Extract deterministic facts from snapshot-verified content.", estimatedCost: { ...zero, operations: 1, parsedFiles: 1 },
      safetyClassification: "safe" });
    const completed = record(operation);
    scope.finish(ticket, completed, [parse], []);
    records.push(completed); candidates.push(parse); reads.set(file.normalizedPath, read);
    return parse;
  }
  function completeParse(operation: InvestigationOperation) {
    assert.equal(operation.type, "parse_file");
    const ticket = scope.start(operation);
    scope.validateParse(ticket, reads.get((operation as Extract<InvestigationOperation, { type: "parse_file" }>).path));
    const completed = record(operation);
    scope.finish(ticket, completed, [], []); records.push(completed);
  }
  const planner = createDeterministicInvestigationPlanner(undefined, operation => scope.canPlan(operation));
  return { runnerInput, scope, seed, root, children, records, candidates, reads, state, completeRead, completeParse, planner };
}
const checks: string[] = [];
function check(name: string, run: () => void) { run(); checks.push(name); console.log(`PASS ${name}`); }
const reason = (expected: string) => (error: unknown) => error instanceof RequestPurposeError && error.reason === expected;

check("grammatical prefixes yield literal meaningful concepts across phrasings", () => {
  const cases: Array<[string, string[]]> = [
    ["Why can a customer reservation be refused?", ["customer", "reservation", "refused"]],
    ["How does opening a customer invoice queue email?", ["opening", "customer", "invoice"]],
    ["How are expired inventory reservations released?", ["expired", "inventory", "reservations"]],
    ["Could you explain widgetCache retryPolicy requestFlow?", ["widgetCache", "retryPolicy", "requestFlow"]],
    ["What were these workers doing with the scheduler?", ["workers", "doing", "scheduler"]],
    ["Почему может обработчик терять события?", ["обработчик", "терять", "события"]],
  ];
  for (const [text, terms] of cases) {
    assert.deepEqual(selectDeterministicTaskTerms(text), terms);
    assert.ok(terms.every(term => text.includes(term)));
    const seed = createDeterministicInvestigationInterpreter().interpret(input(text).request!);
    assert.deepEqual(seed.operationCandidates.flatMap(op => op.type === "search_text" ? [op.query] : []).sort(), terms.slice(0, 2).sort());
  }
});
check("punctuation case duplicates and Unicode retain source spelling and bound", () => {
  assert.deepEqual(selectDeterministicTaskTerms("WHY? Résumé... RÉSUMÉ, cafe\u0301; модуль--- fourth"), ["Résumé", "cafe\u0301", "модуль"]);
  assert.deepEqual(selectDeterministicTaskTerms("How $cache $CACHE foo.bar retry-policy..."), ["$cache", "foo.bar", "retry-policy"]);
});
check("no-content and sensitive tasks invent no fallback query", () => {
  for (const task of ["Why, how, can you please explain this?", "Почему можно это?", "", ".. --", "password=fictional-fixture-value widgets", "Bearer fictional_fixture_123 widgets"]) {
    assert.deepEqual(selectDeterministicTaskTerms(task), []);
    if (task && !task.includes("fictional")) assert.equal(createDeterministicInvestigationInterpreter().interpret(input(task).request!).operationCandidates.length, 0);
  }
});
check("positive explicit targets and path negatives keep their original authority", () => {
  const request = input("How does widgets refresh?").request!;
  request.explicitTargets = [{ kind: "path", path: "src/unit0.ts" }];
  assert.ok(createDeterministicInvestigationInterpreter().interpret(request).operationCandidates.some(op => op.type === "read_file"));
  request.negativeConstraints = [{ kind: "path", pattern: "src/unit0.ts" }];
  assert.ok(!createDeterministicInvestigationInterpreter().interpret(request).operationCandidates.some(op => op.type === "read_file"));
  request.explicitTargets = [{ kind: "symbol", symbol: "refreshWidgets" }];
  assert.ok(createDeterministicInvestigationInterpreter().interpret(request).operationCandidates.some(op => op.type === "search_symbols"));
  request.explicitTargets = [{ kind: "path", path: "../outside.ts" }];
  assert.throws(() => createDeterministicInvestigationInterpreter().interpret(request));
  const unsafe = createDeterministicInvestigationInterpreter().interpret(input("Why ../../outside.ts?").request!);
  assert.ok(unsafe.operationCandidates.every(op => op.type === "search_text"));
});
check("native search grant admits reads and verified read delegates parse", () => {
  const f = fixture();
  try {
    assert.ok(f.children.every(op => f.scope.canPlan(op)));
    const parse = f.completeRead(0);
    assert.ok(f.scope.canPlan(parse));
    assert.equal(f.scope.audit().events.filter(e => e.type === "read_verified").length, 1);
    assert.ok(f.scope.audit().events.some(e => e.type === "purpose_delegated" && e.operationId === parse.id));
    assert.equal(f.planner.proposeNextOperations(f.state()).operations[0]?.id, parse.id);
  } finally { f.scope.close(); }
});
check("multiple eligible parses and reads alternate bounded turns even with batched policy", () => {
  const f = fixture();
  try {
    f.runnerInput.plannerPolicy.maxOperationsPerRound = 3;
    const first = f.completeRead(0), second = f.completeRead(1);
    const plan = f.planner.proposeNextOperations(f.state());
    assert.deepEqual(plan.operations.map(op => op.id), [first.id]);
    f.completeParse(first);
    const next = f.planner.proposeNextOperations(f.state());
    assert.deepEqual(next.operations.map(op => op.id), [f.children[2].id]);
    f.completeRead(2);
    assert.equal(f.planner.proposeNextOperations(f.state()).operations[0]?.id, second.id);
    assert.ok(!f.planner.proposeNextOperations(f.state()).operations.some(op => op.id === first.id));
    assert.throws(() => f.scope.start(first), reason("purpose_replayed"));
  } finally { f.scope.close(); }
});
check("higher semantic tier and higher priority are never displaced by parse fairness", () => {
  const f = fixture();
  try {
    const parse = f.completeRead(0);
    const state = f.state();
    // A real still-authorized search for the second semantic question wins at
    // higher priority. This changes only inert planning priority, never grants.
    const root = f.seed.operationCandidates.find(op => op.type === "search_text" && op.query === "refresh")!;
    state.operationCandidates = [...state.operationCandidates, { ...root, priority: 100 }];
    state.questions = state.questions.map(question => ({ ...question, priority: "high" }));
    assert.equal(f.planner.proposeNextOperations(state).operations[0]?.id, root.id);
    state.questions = f.seed.questions;
    assert.equal(f.planner.proposeNextOperations(state).operations[0]?.id, parse.id);
    state.operationCandidates = state.operationCandidates.filter(op => op.id !== root.id);
    state.explicitTargets = [{ kind: "path", path: "src/unit3.ts" }];
    // Explicit candidate acquires extra unissued purpose during synthesis and
    // is correctly filtered; a fairness rule must not loosen canPlan to admit it.
    assert.ok(f.planner.proposeNextOperations(state).operations.every(op => f.scope.canPlan(op)));
  } finally { f.scope.close(); }
});
check("unissued foreign and substituted parse operations remain rejected", () => {
  const f = fixture(), foreign = fixture();
  try {
    const parse = f.completeRead(0);
    assert.throws(() => foreign.scope.start(parse), reason("missing_causal_issuance"));
    const foreignParse = foreign.completeRead(0), foreignTicket = foreign.scope.start(foreignParse);
    assert.throws(() => f.scope.validateParse(foreignTicket, f.reads.get("src/unit0.ts")), reason("unissued_or_foreign_purpose"));
    const unissued = createDeterministicOperation(f.runnerInput.snapshot.id, { ...parse, type: "parse_file", path: "src/unit3.ts" } as Parameters<typeof createDeterministicOperation>[1]);
    assert.throws(() => f.scope.start(unissued), reason("missing_causal_issuance"));
  } finally { f.scope.close(); foreign.scope.close(); }
});
for (const fault of ["snapshot", "fingerprint", "file", "digest"] as const) check(`parse ${fault} mismatch is rejected by existing custody`, () => {
  const f = fixture();
  try {
    const parse = f.completeRead(0), ticket = f.scope.start(parse);
    const read = { ...f.reads.get("src/unit0.ts")! };
    if (fault === "snapshot") read.snapshotId = "foreign-snapshot" as typeof read.snapshotId;
    if (fault === "fingerprint") read.contentFingerprint = "foreign-content";
    if (fault === "file") read.fileId = f.runnerInput.snapshot.files[1].id;
    if (fault === "digest") read.content = read.content.replace("1", "9");
    assert.throws(() => f.scope.validateParse(ticket, read), reason("parse_read_ancestry_mismatch"));
  } finally { f.scope.close(); }
});
check("filter rejection and missing completed read never gain scheduling preference", () => {
  const f = fixture();
  try {
    const parse = f.completeRead(0);
    const deny = createDeterministicInvestigationPlanner(undefined, op => op.id !== parse.id && f.scope.canPlan(op));
    assert.equal(deny.proposeNextOperations(f.state()).operations[0]?.type, "read_file");
    const state = f.state(); state.operationRecords = state.operationRecords.filter(r => r.operation.type !== "read_file");
    assert.equal(f.planner.proposeNextOperations(state).operations[0]?.type, "read_file");
  } finally { f.scope.close(); }
});
check("cached parse fits before read exhaustion and budget ceilings remain unchanged", () => {
  const f = fixture();
  try {
    f.completeRead(0);
    const state = f.state();
    state.budgetState = applyOperationCost(state.budgetState, { ...zero, operations: 8, fileReads: 7 });
    const operation = f.planner.proposeNextOperations(state).operations[0];
    assert.equal(operation.type, "parse_file");
    assert.equal(operation.estimatedCost.fileReads, 0); assert.equal(operation.estimatedCost.parsedFiles, 1);
    assert.ok(canFitOperationCost(state.budgetState, operation.estimatedCost));
    const exhausted = applyOperationCost(state.budgetState, { ...zero, operations: 1, fileReads: 1 });
    assert.ok(exhausted.exhausted.includes("file_reads"));
    assert.deepEqual(exhausted.budget, DEFAULT_CONTEXT_ENGINE_SHADOW_POLICY.budget);
  } finally { f.scope.close(); }
});
check("request binding safety and scope settlement remain intact", () => {
  const wrong = input(); wrong.request!.snapshot = { ...wrong.snapshot, id: "foreign-snapshot" as typeof wrong.snapshot.id };
  assert.throws(() => createRequestPurposeInvestigation(wrong, { cancelled: () => false, now: () => 0 }), reason("request_binding_mismatch"));
  const f = fixture(); f.completeRead(0); f.scope.settle();
  const audit = f.scope.audit();
  assert.equal(audit.state, "settled"); assert.equal(audit.retainedSources, 0);
  assert.equal(audit.retainedTickets, 0); assert.equal(audit.retainedContributors, 0);
  assert.throws(() => f.scope.start(f.children[1]), reason("request_settled"));
});
async function navigationCheck(name: string, run: () => void | Promise<void>) {
  await run(); checks.push(name); console.log(`PASS ${name}`);
}
function navigationInput(specifiers = ["./unit1"], excluded = false) {
  const value = input("items");
  const texts = [specifiers.map((specifier, index) => `import { handler as handler${index} } from ${JSON.stringify(specifier)};`).join("\n") +
    '\nrouter.get("/items", handler0);\n', 'export function handler() { return "ok"; }\n'];
  value.snapshot.files = value.snapshot.files.slice(0, 2).map((file, index) => ({ ...file, sizeBytes: Buffer.byteLength(texts[index]) }));
  if (excluded) value.request!.negativeConstraints = [{ kind: "path", pattern: "src/unit1.ts" }];
  return { value, texts };
}
async function navigationFixture(options: { specifiers?: string[]; excluded?: boolean; validate?: boolean } = {}) {
  const { value, texts } = navigationInput(options.specifiers, options.excluded);
  const { seed, scope } = createRequestPurposeInvestigation(value, { cancelled: () => false, now: () => 0 });
  const root = seed.operationCandidates[0];
  const file = value.snapshot.files[0];
  const readOperation = createDeterministicOperation(value.snapshot.id, { type: "read_file", path: file.normalizedPath,
    questionIds: root.questionIds, hypothesisIds: root.hypothesisIds, priority: root.priority,
    reason: "Verify a snapshot-grounded repository search lead.", safetyClassification: "safe",
    estimatedCost: { ...zero, operations: 1, fileReads: 1, fileBytes: file.sizeBytes } });
  const searchTicket = scope.start(root);
  scope.stageSearchSelection(searchTicket, [{ kind: "lead", snapshotId: value.snapshot.id, entityId: file.id,
    path: file.normalizedPath }]);
  scope.finish(searchTicket, record(root), [readOperation], []);
  const readTicket = scope.start(readOperation);
  const read: RepositoryReadSuccess = { status: "success", snapshotId: value.snapshot.id, fileId: file.id,
    path: file.normalizedPath, contentFingerprint: file.contentFingerprint, content: texts[0],
    bytesRead: file.sizeBytes, startLine: 1, endLine: texts[0].split("\n").length };
  scope.stageRead(readTicket, read);
  const parse = createDeterministicOperation(value.snapshot.id, { type: "parse_file", path: file.normalizedPath,
    questionIds: root.questionIds, hypothesisIds: root.hypothesisIds, priority: root.priority,
    reason: "Extract deterministic facts from snapshot-verified content.", safetyClassification: "safe",
    estimatedCost: { ...zero, operations: 1, parsedFiles: 1 } });
  scope.finish(readTicket, record(readOperation), [parse], []);
  const parseTicket = scope.start(parse);
  if (options.validate !== false) scope.validateParse(parseTicket, read);
  const extractor = createTypeScriptJavaScriptFactExtractor({ nowIso: () => timestamp, monotonicMs: () => 0 });
  const extraction = await extractor.extract({ snapshotId: value.snapshot.id, fileId: file.id, path: file.normalizedPath,
    content: read.content, contentFingerprint: file.contentFingerprint, language: "typescript" });
  const facts = extraction.facts.map(fact => ({ ...fact, provenance: { ...fact.provenance, operationId: parse.id } }));
  const imported = facts.find(fact => fact.predicate === "imports")!;
  assert.ok(imported);
  const follow = createDeterministicOperation(value.snapshot.id, { type: "follow_relationship", fromEntityId: imported.subject.id,
    predicates: ["imports"], maxHops: 1, questionIds: parse.questionIds, hypothesisIds: parse.hypothesisIds, priority: 55,
    reason: "Follow an exact active relationship already present in the graph.", safetyClassification: "safe",
    estimatedCost: { ...zero, operations: 1, relationshipHops: 1 } });
  const graph = createInMemoryKnowledgeGraphStore();
  await graph.beginSnapshot(value.snapshot);
  const commit = async (handles: readonly object[]) => {
    await graph.putBatch({ snapshotId: value.snapshot.id, entities: extraction.entities, facts });
    const completed = { ...record(parse), producedFactIds: facts.map(fact => fact.id), producedEntityIds: extraction.entities.map(entity => entity.id) };
    scope.finish(parseTicket, completed, [], facts, handles);
  };
  return { value, texts, scope, parse, parseTicket, read, facts, imported, follow, graph, commit };
}

await navigationCheck("unique extensionless and literal explicit ts/tsx snapshot targets resolve", () => {
  const value = input(), files = value.snapshot.files;
  assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./unit1", files)?.id, files[1].id);
  assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./unit1.ts", files)?.id, files[1].id);
  const tsx = { ...files[1], id: "file-view" as typeof files[1]["id"], path: "src/view.tsx", normalizedPath: "src/view.tsx", extension: ".tsx" };
  assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./view.tsx", [...files, tsx])?.id, tsx.id);
  const index = { ...tsx, id: "file-index" as typeof tsx.id, path: "src/view/index.ts", normalizedPath: "src/view/index.ts", extension: ".ts" };
  assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./view", [...files, index])?.id, index.id);
});
await navigationCheck("ambiguous missing runtime package and outside-root imports stay unresolved", () => {
  const files = input().snapshot.files;
  const alternative = { ...files[1], id: "file-alternative" as typeof files[1]["id"], path: "src/unit1.tsx", normalizedPath: "src/unit1.tsx", extension: ".tsx" };
  assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./unit1", [...files, alternative]), undefined);
  for (const specifier of ["./missing", "package-name", "./unit1.json", "../../escape", "./unit1?raw", "./unit1.js", ".\\unit1"]) {
    assert.equal(resolveExplicitRelativeImport("src/unit0.ts", specifier, files), undefined);
  }
  const foreign = files.map((file, i) => i === 1 ? { ...file, snapshotId: "foreign" as typeof file.snapshotId } : file);
  assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./unit1", foreign), undefined);
  for (const flags of [{ readable: false }, { generated: true }, { secretRisk: "known" as const }]) {
    assert.equal(resolveExplicitRelativeImport("src/unit0.ts", "./unit1", files.map((file, i) => i === 1 ? { ...file, ...flags } : file)), undefined);
  }
});
await navigationCheck("real parser and atomic graph commitment precede exact private relationship grant", async () => {
  const f = await navigationFixture();
  try {
    assert.equal(f.scope.canPlan(f.follow), false);
    const handles = f.scope.stageParsedFacts(f.parseTicket, f.facts);
    assert.equal(handles.length, 1);
    assert.equal(f.scope.canPlan(f.follow), false);
    await f.commit(handles);
    assert.equal(f.scope.canPlan(f.follow), true);
    const ticket = f.scope.start(f.follow);
    const edges = await f.graph.getNeighbors({ snapshotId: f.value.snapshot.id, entityId: f.imported.subject.id,
      direction: "outgoing", predicate: "imports" });
    assert.deepEqual(edges.map(edge => edge.fact.id), [f.imported.id]);
    assert.equal(edges[0].fact.provenance.operationId, f.parse.id);
    f.scope.finish(ticket, record(f.follow), [], []);
    const audit = f.scope.audit();
    assert.ok(audit.events.some(event => event.type === "purpose_delegated" && event.parentOperationId === f.follow.id && event.operationType === "search_paths"));
    assert.throws(() => f.scope.start(f.follow), reason("purpose_replayed"));
    const unrelated = createDeterministicOperation(f.value.snapshot.id, { ...f.follow, type: "follow_relationship",
      fromEntityId: "unrelated-entity" as typeof f.imported.subject.id } as Parameters<typeof createDeterministicOperation>[1]);
    assert.equal(f.scope.canPlan(unrelated), false);
  } finally { f.scope.settle(); assert.equal(f.scope.audit().retainedContributors, 0); }
});
await navigationCheck("graph presence without an issued committed contributor grants no traversal", async () => {
  const f = await navigationFixture();
  try { await f.commit([]); assert.equal(f.scope.canPlan(f.follow), false); }
  finally { f.scope.close(); }
});
await navigationCheck("excluded targets and partially unsupported outgoing groups grant no traversal", async () => {
  for (const options of [{ excluded: true }, { specifiers: ["./unit1", "unresolved-package"] }]) {
    const f = await navigationFixture(options);
    try {
      const handles = f.scope.stageParsedFacts(f.parseTicket, f.facts);
      assert.equal(handles.length, 0);
      await f.commit(handles); assert.equal(f.scope.canPlan(f.follow), false);
    } finally { f.scope.close(); }
  }
});
await navigationCheck("relationship contributors require verified parse ancestry", async () => {
  const f = await navigationFixture({ validate: false });
  try { assert.throws(() => f.scope.stageParsedFacts(f.parseTicket, f.facts), reason("unverified_contributor_producer")); }
  finally { f.scope.close(); }
});
for (const fault of ["snapshot", "fingerprint"] as const) await navigationCheck(`relationship ${fault} substitution cannot stage a contributor`, async () => {
  const f = await navigationFixture();
  try {
    if (fault === "snapshot") f.imported.snapshotId = "foreign" as typeof f.imported.snapshotId;
    else if (f.imported.source.kind === "source_span") f.imported.source.contentFingerprint = "foreign-fingerprint";
    assert.throws(() => f.scope.stageParsedFacts(f.parseTicket, f.facts), reason("contributor_source_mismatch"));
  } finally { f.scope.close(); }
});
await navigationCheck("modified contributor digest cannot redeem a staged commit handle", async () => {
  const f = await navigationFixture();
  try {
    const handles = f.scope.stageParsedFacts(f.parseTicket, f.facts);
    f.imported.attributes.changedAfterStaging = true;
    await assert.rejects(() => f.commit(handles), reason("contributor_not_committed"));
    assert.equal(f.scope.canPlan(f.follow), false);
  } finally { f.scope.close(); }
});
await navigationCheck("relationship tickets and staged handles cannot cross request scopes", async () => {
  const first = await navigationFixture(), foreign = await navigationFixture();
  try {
    const handles = first.scope.stageParsedFacts(first.parseTicket, first.facts);
    await first.commit(handles);
    assert.throws(() => foreign.scope.start(first.follow), reason("missing_causal_issuance"));
    const ticket = first.scope.start(first.follow);
    assert.throws(() => foreign.scope.finish(ticket, record(first.follow), [], []), reason("unissued_or_foreign_purpose"));
    await assert.rejects(() => foreign.commit(handles), reason("unissued_or_foreign_contributor"));
  } finally { first.scope.close(); foreign.scope.close(); }
});
await navigationCheck("genuine Runner fulfills cross-module sufficiency with committed provenance and settlement", async () => {
  const { value, texts } = navigationInput();
  const adapter = new InMemoryRepositoryInvestigationAdapter(value.snapshot, value.snapshot.files.map((file, i) => ({
    fileId: file.id, path: file.normalizedPath, content: texts[i], contentFingerprint: file.contentFingerprint })));
  const clock = { nowIso: () => timestamp, monotonicMs: () => 0 };
  const runner = createInvestigationRunner({ clock, cancellation: { isCancellationRequested: () => false },
    repositoryReader: adapter, repositorySearch: adapter, factExtractor: createTypeScriptJavaScriptFactExtractor(clock),
    graphStore: createInMemoryKnowledgeGraphStore() });
  const result = await runner.run(value);
  assert.equal(result.stop.reason, "sufficient_evidence");
  assert.ok(result.operationRecords.some(r => r.operation.type === "follow_relationship" && r.status === "completed"));
  assert.ok(result.operationRecords.filter(r => r.operation.type === "parse_file" && r.status === "completed").length >= 2);
  assert.ok(result.facts.length > 0);
  assert.ok(result.facts.every(fact => fact.source.kind === "source_span" && fact.source.snapshotId === value.snapshot.id &&
    result.operationRecords.some(r => r.operation.id === fact.provenance.operationId && r.operation.type === "parse_file" && r.status === "completed")));
  const audit = inspectRequestPurpose(result)!;
  assert.equal(audit.state, "settled"); assert.equal(audit.retainedSources, 0); assert.equal(audit.retainedTickets, 0);
  assert.equal(audit.retainedContributors, 0);
});
function safetyFixture(knownSecret: boolean) {
  const { value, texts } = navigationInput();
  const file = value.snapshot.files[1];
  const blockedMarker = "R5_BLOCKED_SOURCE_TEST_MARKER";
  if (knownSecret) {
    file.secretRisk = "known";
    texts[1] = `export const probe = "${blockedMarker}";\n`;
    file.sizeBytes = Buffer.byteLength(texts[1]);
  }
  value.request!.explicitTargets = [{ kind: "path", path: file.normalizedPath }];
  const adapter = new InMemoryRepositoryInvestigationAdapter(value.snapshot, value.snapshot.files.map((descriptor, i) => ({
    fileId: descriptor.id, path: descriptor.normalizedPath, content: texts[i],
    contentFingerprint: descriptor.contentFingerprint,
  })));
  const clock = { nowIso: () => timestamp, monotonicMs: () => 0 };
  const extractor = createTypeScriptJavaScriptFactExtractor(clock);
  const graph = createInMemoryKnowledgeGraphStore();
  let parserCalls = 0;
  const run = (overrides: Partial<InvestigationRunnerDependencies> = {}) => createInvestigationRunner({
    clock, cancellation: { isCancellationRequested: () => false },
    repositoryReader: adapter, repositorySearch: adapter, graphStore: graph,
    factExtractor: {
      ...extractor,
      async extract(request) {
        parserCalls++;
        return extractor.extract(request);
      },
    },
    ...overrides,
  }).run(value);
  return { value, file, blockedMarker, adapter, graph, run, parserCalls: () => parserCalls };
}

await navigationCheck("known-secret read stops canonically without acquisition, parser work, or disclosure", async () => {
  const f = safetyFixture(true);
  const result = await f.run();
  assert.equal(result.stop.reason, "safety_blocked");
  assert.equal(result.safeToProject, false);
  assert.equal(f.adapter.callCounts.readFile + f.adapter.callCounts.readRange, 0);
  assert.equal(f.parserCalls(), 0);
  assert.equal(result.budgetState.usage.fileReads, 0);
  assert.equal(result.budgetState.usage.fileBytes, 0);
  assert.equal(result.operationRecords.length, 1);
  const denied = result.operationRecords[0];
  assert.equal(denied.operation.type, "read_file");
  assert.equal(denied.status, "blocked");
  assert.equal(denied.error?.code, "safety_blocked");
  assert.deepEqual(result.facts, []);
  assert.deepEqual(result.evidence, []);
  assert.deepEqual((await f.graph.exportTrace(f.value.snapshot.id)).facts, []);
  const audit = inspectRequestPurpose(result)!;
  assert.ok(audit.events.some(event => event.type === "purpose_rejected" && event.reason === "unauthorized_source_selection"));
  assert.ok(!audit.events.some(event => ["purpose_issued", "purpose_delegated", "contributor_committed"].includes(String(event.type))));
  assert.equal(audit.state, "settled");
  assert.equal(audit.retainedSources + audit.retainedTickets + audit.retainedContributors, 0);
  assert.ok(!JSON.stringify({ result, audit }).includes(f.blockedMarker));
  console.log(JSON.stringify({ profile: "r5_denied_source/1", stop: result.stop.reason, readerCalls: 0,
    parserCalls: f.parserCalls(), committedFacts: result.facts.length, safeToProject: result.safeToProject, scope: audit.state }));
});

await navigationCheck("an admissible explicit read still reaches the genuine reader and parser", async () => {
  const f = safetyFixture(false);
  const result = await f.run();
  assert.ok(f.adapter.callCounts.readFile > 0);
  assert.ok(f.parserCalls() > 0);
  assert.ok(result.facts.length > 0);
  assert.notEqual(result.stop.reason, "safety_blocked");
  console.log(JSON.stringify({ profile: "r5_admitted_source/1", readerCalls: f.adapter.callCounts.readFile,
    parserCalls: f.parserCalls(), committedFacts: result.facts.length, stop: result.stop.reason }));
});

await navigationCheck("a forged purpose for the same blocked target remains fatal", async () => {
  const f = safetyFixture(true);
  await assert.rejects(f.run({ actionPlanner: {
    async proposeNextOperations(state) {
      const plan = createDeterministicInvestigationPlanner().proposeNextOperations(state);
      const operation = plan.operations[0];
      assert.ok(operation && operation.type === "read_file" && operation.safetyClassification === "blocked");
      return { ...plan, operations: [{ ...operation, questionIds: [], hypothesisIds: [] }] };
    },
  } }), reason("missing_causal_issuance"));
  assert.equal(f.adapter.callCounts.readFile, 0);
  assert.equal(f.parserCalls(), 0);
});

await navigationCheck("a source denial without known-secret metadata retains its original error", async () => {
  const f = safetyFixture(false);
  f.file.readable = false;
  await assert.rejects(f.run(), reason("unauthorized_source_selection"));
  assert.equal(f.adapter.callCounts.readFile, 0);
  assert.equal(f.parserCalls(), 0);
});

await navigationCheck("foreign read identity and changed fingerprint retain repository_changed", async () => {
  for (const fault of ["snapshot", "file", "fingerprint"] as const) {
    const f = safetyFixture(false);
    if (fault === "fingerprint") f.adapter.setCurrentFingerprint(f.file.id, "changed-fingerprint");
    const result = await f.run({ repositoryReader: {
      async readFile(request) {
        const read = await f.adapter.readFile(request);
        if (read.status !== "success") return read;
        if (fault === "snapshot") return { ...read, snapshotId: "foreign-snapshot" as typeof read.snapshotId };
        if (fault === "file") return { ...read, fileId: "foreign-file" as typeof read.fileId };
        return read;
      },
      readRange: request => f.adapter.readRange(request),
    } });
    assert.equal(result.stop.reason, "repository_changed");
    assert.equal(f.parserCalls(), 0);
    assert.deepEqual(result.facts, []);
  }
});

await navigationCheck("invalid request binding and unrelated runtime errors stay visible", async () => {
  const invalid = safetyFixture(true);
  const request = invalid.value.request!;
  request.snapshot = { ...request.snapshot, id: "foreign-snapshot" as typeof request.snapshot.id };
  await assert.rejects(invalid.run(), { code: "invalid_input" });
  assert.equal(invalid.adapter.callCounts.readFile, 0);
  const f = safetyFixture(true);
  const defect = new Error("test planner defect");
  await assert.rejects(f.run({ actionPlanner: {
    async proposeNextOperations() { throw defect; },
  } }), error => error === defect);
  assert.equal(f.adapter.callCounts.readFile, 0);
  assert.equal(f.parserCalls(), 0);
});
console.log(JSON.stringify({ profile: "general_retrieval_progression_focused/1", passed: checks.length, checks }));
