import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDeterministicInvestigationInterpreter } from "../application/deterministicInvestigationInterpreter.js";
import { createDeterministicInvestigationPlanner, deriveGroundedOperationCandidates } from "../application/deterministicInvestigationPlanner.js";
import { selectDeterministicTaskTerms } from "../application/deterministicTaskTerms.js";
import { createDeterministicOperation } from "../application/operationIdentity.js";
import { createInvestigationBudgetState } from "../domain/investigationBudget.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import type { DeterministicPlannerState } from "../application/investigationRunnerTypes.js";
import type { InvestigationOperation, InvestigationRequest, RepositorySnapshot } from "../contracts/index.js";

// Declarative source-only regression preparation: all cases NOT_RUN in S5-P3.
// These are inert planning fixtures, not authenticated execution authorities or
// repository answers. No Runner, parser, repository port or real source is used.
const ORIGINAL_TASK = "Нужно добавить в формы заявок на сайте необязательное поле «Название компании», чтобы оно передавалось вместе с заявкой и отображалось в уведомлении для менеджера. Определи, какие части приложения потребуется изменить.";

function fixture(task = "Find widgetCache behavior"): InvestigationRequest {
  const snapshotId = "snapshot-planning-regression" as RepositorySnapshot["id"];
  const names = ["package.json", "packages/library/package.json", "packages/tools/PACKAGE.JSON", "src/feature.ts", "tsconfig.json"];
  const snapshot: RepositorySnapshot = {
    id: snapshotId, projectId: "planning-regression", rootUri: "repository://planning-regression",
    rootFingerprint: "planning-regression-root", createdAt: "2026-01-01T00:00:00.000Z",
    source: "test_fixture", limits: { excludedPatterns: [] },
    truncation: { truncated: false, reasons: [] }, metadata: {},
    files: names.map((name, index) => ({
      id: `file-planning-${index}` as RepositorySnapshot["files"][number]["id"], snapshotId,
      path: name, normalizedPath: name, extension: name.endsWith(".ts") ? ".ts" : ".json",
      language: name.endsWith(".ts") ? "typescript" : "json",
      kind: name.endsWith(".ts") ? "source" : "configuration", sizeBytes: 2,
      contentFingerprint: `planning-content-${index}`, readable: true, generated: false,
      secretRisk: "none", attributes: {},
    })),
  };
  return {
    requestId: "request-planning-regression" as InvestigationRequest["requestId"],
    projectId: snapshot.projectId, task: { normalizedTask: task }, snapshot,
    explicitTargets: [], negativeConstraints: [],
    budget: { ...DEFAULT_TASK_PACK_PRIMARY_POLICY.budget }, purpose: "implementation_context",
  };
}

function plannerState(request: InvestigationRequest, includeSeedOperations = false): DeterministicPlannerState {
  const seed = createDeterministicInvestigationInterpreter().interpret(request);
  return {
    snapshotId: request.snapshot.id, snapshot: request.snapshot, taskUnderstanding: request.task,
    explicitTargets: request.explicitTargets, negativeConstraints: request.negativeConstraints,
    questions: seed.questions, claims: seed.claims, hypotheses: seed.hypotheses,
    knowledgeGaps: seed.knowledgeGaps, evidence: [], facts: [], contradictions: [], findings: [], entities: [],
    coverage: {
      criticalQuestionsTotal: 0, criticalQuestionsAnswered: 0, questionsTotal: 0, questionsAnswered: 0,
      hypothesesTotal: 0, hypothesesSupported: 0, hypothesesRejected: 0, hypothesesUnresolved: 0,
      filesConsidered: 0, filesRead: 0, filesParsed: 0, relationshipHops: 0,
      evidenceIndependentGroups: 0, snapshotTruncated: false, blockedScopes: [],
    },
    budgetState: createInvestigationBudgetState(request.budget),
    operationCandidates: includeSeedOperations ? seed.operationCandidates : [], operationRecords: [],
    policy: { maxOperationsPerRound: 1, searchResultLimit: 20, maxFailedOperationRetries: 0 },
    repositoryChanged: false,
  };
}

function manifestPaths(state: DeterministicPlannerState): string[] {
  return deriveGroundedOperationCandidates(state).flatMap(({ operation }) =>
    operation.type === "inspect_manifest" ? [operation.path] : [],
  ).sort();
}

function searchQueries(operations: readonly InvestigationOperation[]): string[] {
  return operations.flatMap((operation) => operation.type === "search_text" ? [operation.query] : []);
}

function main(): void {
  const cases: Array<[string, () => void]> = [
    ["01 supported package manifests retain genuine extractor compatibility", () => {
      const request = fixture();
      const paths = manifestPaths(plannerState(request));
      assert.deepEqual(paths, ["package.json", "packages/library/package.json", "packages/tools/PACKAGE.JSON"]);
      const extractor = createManifestFactExtractor({ nowIso: () => request.snapshot.createdAt, monotonicMs: () => 0 });
      for (const file of request.snapshot.files) {
        assert.equal(extractor.supports({ snapshotId: request.snapshot.id, fileId: file.id,
          path: file.normalizedPath, content: "{}", contentFingerprint: file.contentFingerprint,
          language: file.language }), paths.includes(file.normalizedPath));
      }
    }],
    ["02 unsupported config is neither synthesized nor converted into facts", () => {
      const state = plannerState(fixture());
      const before = structuredClone(state);
      assert.ok(!manifestPaths(state).includes("tsconfig.json"));
      const plan = createDeterministicInvestigationPlanner().proposeNextOperations(state);
      assert.ok(!plan.operations.some((op) => op.type === "inspect_manifest" && op.path === "tsconfig.json"));
      assert.deepEqual(state, before); // Planning cannot fabricate extraction or completion records.
      assert.deepEqual(state.facts, []);
      assert.deepEqual(state.operationRecords, []);
    }],
    ["03 unsupported caller-seeded manifest is not proposed or disguised", () => {
      const state = plannerState(fixture());
      const unsupported = createDeterministicOperation(state.snapshotId, {
        type: "inspect_manifest", path: "tsconfig.json", reason: "Inspect a snapshot configuration.",
        questionIds: [], hypothesisIds: [], priority: 100,
        estimatedCost: { operations: 1, fileReads: 1, fileBytes: 2, parsedFiles: 1,
          relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 }, safetyClassification: "safe",
      });
      state.operationCandidates = [unsupported];
      assert.ok(!deriveGroundedOperationCandidates(state).some(({ operation }) => operation.id === unsupported.id));
      assert.ok(!createDeterministicInvestigationPlanner().proposeNextOperations(state).operations.some((op) => op.id === unsupported.id));
      assert.deepEqual(state.operationRecords, []);
    }],
    ["04 original Russian wording selects bounded meaningful source-order terms", () => {
      assert.deepEqual(selectDeterministicTaskTerms(ORIGINAL_TASK), ["формы", "заявок", "сайте"]);
      assert.deepEqual(selectDeterministicTaskTerms(ORIGINAL_TASK), selectDeterministicTaskTerms(ORIGINAL_TASK));
    }],
    ["05 unrelated Russian instructions use the same generic policy", () => {
      assert.deepEqual(selectDeterministicTaskTerms("Пожалуйста, исправь кэш запросов профиля."), ["кэш", "запросов", "профиля"]);
    }],
    ["06 ordinary English identifiers preserve language and source order", () => {
      assert.deepEqual(selectDeterministicTaskTerms("Please update widgetCache retryPolicy requestFlow behavior."),
        ["widgetCache", "retryPolicy", "requestFlow"]);
      assert.deepEqual(selectDeterministicTaskTerms("find feature implementation"), ["feature"]);
    }],
    ["07 duplicate case variants retain the first source spelling", () => {
      assert.deepEqual(selectDeterministicTaskTerms("widgetCache WIDGETCACHE widgetCache requestFlow."), ["widgetCache", "requestFlow"]);
    }],
    ["08 Unicode and trailing punctuation remain safe exact terms", () => {
      assert.deepEqual(selectDeterministicTaskTerms("Résumé... модуль--- cafe\u0301!!!"), ["Résumé", "модуль", "cafe\u0301"]);
      assert.deepEqual(selectDeterministicTaskTerms("$cache foo.bar retry-policy..."), ["$cache", "foo.bar", "retry-policy"]);
    }],
    ["09 empty short and instruction-only requests produce no queries", () => {
      for (const text of [undefined, "", ".. --", "ab", "Please find the task", "Нужно добавить. Определи, какие."]) {
        assert.deepEqual(selectDeterministicTaskTerms(text), []);
      }
    }],
    ["10 secret-like literals fail closed before credential fragments split", () => {
      for (const text of ["find password=fictional-fixture-value widgetCache", "Bearer fictional_fixture_123", "sk-abcdefghijklmnop"]) {
        assert.deepEqual(selectDeterministicTaskTerms(text), []);
      }
    }],
    ["11 interpreter and planner consume the same shared terms", () => {
      for (const task of [ORIGINAL_TASK, "Please update widgetCache retryPolicy requestFlow"]) {
        const request = fixture(task), terms = selectDeterministicTaskTerms(task);
        const seed = createDeterministicInvestigationInterpreter().interpret(request);
        const seededQueries = searchQueries(seed.operationCandidates);
        assert.deepEqual([...new Set(seededQueries)].sort(), terms.slice(0, 2).sort());
        const candidates = deriveGroundedOperationCandidates(plannerState(request)).map(({ operation }) => operation);
        const plannedQueries = searchQueries(candidates);
        assert.ok(plannedQueries.length > 0);
        assert.ok(plannedQueries.every((query) => query === terms[0]));
      }
    }],
    ["12 explicit config reads and explicit symbols stay authoritative", () => {
      const request = fixture(ORIGINAL_TASK);
      request.explicitTargets = [{ kind: "path", path: "tsconfig.json" }];
      const seed = createDeterministicInvestigationInterpreter().interpret(request);
      assert.ok(seed.operationCandidates.some((op) => op.type === "read_file" && op.path === "tsconfig.json"));
      const plan = createDeterministicInvestigationPlanner().proposeNextOperations(plannerState(request));
      assert.equal(plan.operations[0]?.type, "read_file");
      assert.ok(plan.operations.some((op) => op.type === "read_file" && op.path === "tsconfig.json"));
      request.explicitTargets = [{ kind: "symbol", symbol: "handleEvent" }];
      assert.ok(createDeterministicInvestigationInterpreter().interpret(request).operationCandidates.some(
        (op) => op.type === "search_symbols" && op.query === "handleEvent"));
    }],
    ["13 path negatives still override explicit reads and manifest synthesis", () => {
      const request = fixture();
      request.explicitTargets = [{ kind: "path", path: "package.json" }];
      request.negativeConstraints = [{ kind: "path", pattern: "package.json" }, { kind: "path", pattern: "packages" }];
      const seed = createDeterministicInvestigationInterpreter().interpret(request);
      assert.ok(!seed.operationCandidates.some((op) => op.type === "read_file"));
      const state = plannerState(request, true);
      assert.deepEqual(manifestPaths(state), []);
      assert.ok(!deriveGroundedOperationCandidates(state).some(({ operation }) => "path" in operation &&
        (operation.path === "package.json" || operation.path.startsWith("packages/"))));
    }],
    ["14 production budgets costs operation bounds and safety stay intact", () => {
      assert.deepEqual(DEFAULT_TASK_PACK_PRIMARY_POLICY.budget, { maxOperations: 20, maxFileReads: 8,
        maxFileBytes: 512000, maxParsedFiles: 7, maxRelationshipHops: 12, maxWallTimeMs: 1500,
        maxPlannerRounds: 10, maxConcurrentOperations: 1 });
      assert.equal(DEFAULT_TASK_PACK_PRIMARY_POLICY.timeoutMs, 1750);
      const request = fixture();
      request.snapshot.files.find((file) => file.normalizedPath === "package.json")!.secretRisk = "known";
      const state = plannerState(request), before = structuredClone(state.budgetState);
      const operations = deriveGroundedOperationCandidates(state).map(({ operation }) => operation);
      const manifest = operations.find((op) => op.type === "inspect_manifest" && op.path === "package.json");
      assert.ok(manifest);
      assert.equal(manifest.safetyClassification, "blocked");
      assert.deepEqual(manifest.estimatedCost, { operations: 1, fileReads: 1, fileBytes: 2, parsedFiles: 1,
        relationshipHops: 0, plannerRounds: 0, wallTimeMs: 0 });
      const plan = createDeterministicInvestigationPlanner().proposeNextOperations(state);
      assert.ok(plan.operations.length <= state.policy.maxOperationsPerRound);
      assert.deepEqual(state.budgetState, before);
    }],
  ];
  for (const [name, check] of cases) {
    try { check(); } catch {
      process.stderr.write(`FAIL ${name}\n`); process.exitCode = 1; return;
    }
    process.stdout.write(`PASS ${name}\n`);
  }
  process.stdout.write("deterministic_planning_regression_complete 14/14\n");
}

// Guarded, import-safe preparation only. A CLI flag is not owner permission.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-planning-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else { main(); }
}
