import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { projectTaskIntentRetrieval } from "../../taskPacks/taskIntentRetrievalProjection.js";
import { prepareContextEngineShadowInput as prepare, assertContextEngineShadowInputEquivalent as equivalent,
  isPreparedContextEngineShadowInput as issued, type PrepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { createPrimaryReadOnlyBoundary } from "../validation/realWorld/primaryReadOnlyBoundary.js";
import { prepareBoundedTaskPackCanaryInput } from "../canary/canaryPreparationBoundary.js";
import type { TaskIntentAnalysis } from "../../ollama/taskIntentAnalyzer.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";

// All 22 cases NOT_RUN. Ordinary inert data in production shapes, not actual
// analyzeTaskIntent output, issuer authentication, real source or owner oracles.
function intent(): TaskIntentAnalysis {
  return { taskArea: "backend", intentTags: [], domainTerms: ["очередь"], mentionedEntities: ["queue"],
    fileRoleHints: ["service"], recommendedSearchTerms: ["queue", "journal"], riskLevel: "low", confidence: 0.8, notes: [],
    structuredIntent: { schemaVersion: 1, primaryTargets: [], positiveActions: [], protectedScopes: [],
      allowedEditScope: "unknown", needsStyles: null, needsBackend: null, ambiguities: [], modelNotes: [] },
    taskUnderstanding: { schemaVersion: 1, goal: "Проверить журнал очереди.", action: "investigate",
      targetHints: ["journal"], requestedChanges: ["Проверить журнал очереди."], constraints: [],
      interpretationRisk: "objective", changeDefinition: "bounded", explicitValues: [], missingInformation: [],
      readiness: "ready", canProceed: true, clarificationQuestion: null, confidence: 0.8,
      source: "fallback", reviewStatus: "not_required", reasons: [] }, source: "fallback", durationMs: 0 };
}
function file(relative = "lib/ledger.ts"): ProjectInventoryFile {
  const contentPreview = "export const ledger = true;";
  return { path: relative, name: relative.split("/").at(-1)!, extension: ".ts", kind: "source", role: "service",
    imports: [], exports: ["ledger"], symbols: ["ledger"], textHints: ["journal"], contentPreview,
    sizeBytes: Buffer.byteLength(contentPreview), depth: 1, canReadText: true, isLikelyGenerated: false,
    semanticFacts: { declarations: ["ledger"], references: [], assignments: [], objectProperties: [], stateSymbols: [],
      translationKeys: [], translationEntries: [{ key: "caption", value: "Сведения" }], routePaths: [],
      typeFields: [], stringLiterals: [], structuredEntries: [] } };
}
function fixture() {
  const currentIntent = intent(), inventory: ProjectInventory = { rootPath: path.resolve("/__inert_retrieval_handoff__"),
    files: [file()], totalFiles: 1, scannedFiles: 1, truncated: false, notes: [] };
  const input: PrepareContextEngineShadowInput = { projectId: "inert-handoff", projectRoot: inventory.rootPath, inventory,
    normalizedTask: "Проверить журнал очереди.", clarificationBasis: [{ questionId: "format", answer: "Сохранить формат." }],
    structuredTargets: [], protectedScopes: [], executionBasis: createContextEngineShadowExecutionBasis({
      policy: DEFAULT_TASK_PACK_PRIMARY_POLICY, requestedTaskType: "review", effectiveTaskArea: "backend", plannerMode: "deterministic",
    }), createdAt: "2026-01-01T00:00:00.000Z", retrievalIntent: currentIntent };
  const legacy = () => { const { retrievalIntent: _intent, ...old } = input; return prepare(old); };
  return { input, intent: currentIntent, inventory, legacy };
}
function dataOnly(value: unknown): void {
  if (!value || typeof value !== "object") { assert.notEqual(typeof value, "function"); return; }
  assert.ok(Object.isFrozen(value));
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!["explicitTargets", "operationCandidates", "facts", "ownerProof", "ownerVerdict", "executionPermit",
      "reader", "search", "run", "execute", "parser", "user_confirmed"].includes(key));
    dataOnly(child);
  }
}
function freeze(value: object): void {
  for (const child of Object.values(value)) if (child && typeof child === "object") freeze(child);
  Object.freeze(value);
}
function main(): void {
  const cases: Array<[string, () => void]> = [
    ["01 fallback-shaped current backend data projection", () => {
      const f = fixture(), p = projectTaskIntentRetrieval(f.intent);
      assert.equal(p.status, "eligible"); if (p.status !== "eligible") assert.fail();
      assert.ok(p.suggestions.every((s) => s.provenance === "deterministic_understanding" && s.parentIdentity === p.identity));
      assert.ok(p.suggestions.some((s) => s.kind === "role"));
      assert.ok(p.suggestions.some((s) => s.kind === "action" && s.value === "investigate"));
      assert.equal(p.suggestions.some((s) => s.kind === "proposed_path"), false);
      const empty = fixture(); empty.intent.recommendedSearchTerms = []; empty.intent.domainTerms = [];
      empty.intent.fileRoleHints = []; empty.intent.mentionedEntities = []; empty.intent.taskUnderstanding.targetHints = [];
      empty.intent.taskUnderstanding.action = "unknown";
      assert.deepEqual(prepare(empty.input).retrievalBasis!.suggestions, []);
    }],
    ["02 model and merged origins stay conservatively model-labelled", () => {
      for (const mixed of [false, true]) {
        const f = fixture(); if (mixed) f.intent.taskUnderstanding.source = "merged"; else f.intent.source = "ollama";
        f.intent.recommendedSearchTerms = ["Проверить"]; // Matching user words do not elevate provenance.
        const p = projectTaskIntentRetrieval(f.intent); if (p.status !== "eligible") assert.fail();
        assert.ok(p.suggestions.every((s) => s.provenance === "model_inferred"));
      }
    }],
    ["03 current user wording and actual clarification identities are preserved", () => {
      const f = fixture(); f.input.normalizedTask = "  Проверить журнал\r\nочереди.  ";
      const before = JSON.stringify(f.input), old = f.legacy(), c = prepare(f.input);
      assert.equal(c.normalizedTask, "Проверить журнал\nочереди.");
      assert.equal(c.taskFingerprint, old.taskFingerprint); assert.equal(c.clarificationFingerprint, old.clarificationFingerprint);
      assert.deepEqual(c.clarificationBasis, old.clarificationBasis); assert.equal(JSON.stringify(f.input), before);
      equivalent(c);
    }],
    ["04 inferred hints never become explicit targets", () => {
      const f = fixture(); f.intent.taskUnderstanding.targetHints = ["lib/ledger.ts"];
      const c = prepare(f.input); assert.deepEqual(c.explicitTargets, []);
      assert.ok(c.retrievalBasis!.suggestions.every((s) => s.kind !== "proposed_path"));
      f.input.structuredTargets = [{ kind: "file", value: "ledger", path: "lib/ledger.ts", provenance: "user_confirmed" },
        { kind: "file", value: "inferred", path: "lib/inferred.ts", provenance: "model_proposed" }];
      assert.deepEqual(prepare(f.input).explicitTargets, f.legacy().explicitTargets);
      assert.deepEqual(prepare(f.input).explicitTargets, [{ kind: "path", path: "lib/ledger.ts" }]);
    }],
    ["05 canonical issuer compiles the current producer and metadata v2", () => {
      const f = fixture(), p = projectTaskIntentRetrieval(f.intent), c = prepare(f.input);
      if (p.status !== "eligible") assert.fail();
      assert.ok(issued(c)); assert.equal(c.retrievalBasisPreparation!.status, "prepared");
      assert.equal(c.retrievalBasis!.identity.intentIdentity, p.identity);
      assert.equal(c.retrievalBasis!.identity.snapshotId, c.snapshot.id);
      assert.equal(c.retrievalBasis!.admission.metadataSchemaVersion, 2);
      assert.equal(c.retrievalBasis!.admission.metadataAlgorithmVersion, 2); equivalent(c);
    }],
    ["06 absent handoff retains original no-basis preparation", () => {
      const f = fixture(), c = f.legacy(); equivalent(c); assert.ok(issued(c));
      assert.equal(Object.hasOwn(c, "retrievalBasis"), false);
      assert.equal(Object.hasOwn(c, "retrievalBasisPreparation"), false);
      const active = prepare(f.input);
      for (const key of ["taskFingerprint", "clarificationFingerprint", "inventoryFingerprint", "snapshotFingerprint",
        "configurationFingerprint"] as const) assert.equal(c[key], active[key]);
      assert.deepEqual(c.explicitTargets, active.explicitTargets); assert.deepEqual(c.executionBasis, active.executionBasis);
    }],
    ["07 stale task and actual upstream clarification reject", () => {
      const f = fixture(), c = prepare(f.input); f.input.normalizedTask = "Другой запрос.";
      assert.throws(() => equivalent(c));
      const g = fixture(), d = prepare(g.input); g.input.clarificationBasis![0]!.answer = "Другой формат.";
      assert.throws(() => equivalent(d));
      const h = fixture(), e = prepare(h.input);
      (e.clarificationBasis[0] as { answer: string }).answer = "Изменённый ответ.";
      assert.throws(() => equivalent(e));
    }],
    ["08 consumed intent mutation and same-data instance substitution reject", () => {
      const f = fixture(), c = prepare(f.input); f.intent.recommendedSearchTerms.push("audit");
      assert.throws(() => equivalent(c));
      const g = fixture(), d = prepare(g.input); g.input.retrievalIntent = structuredClone(g.intent);
      assert.throws(() => equivalent(d));
      const h = fixture(), e = prepare(h.input); h.intent.taskUnderstanding.targetHints.push("history");
      assert.throws(() => equivalent(e));
      const nested = fixture(), owned = prepare(nested.input);
      nested.intent.taskUnderstanding = structuredClone(nested.intent.taskUnderstanding);
      assert.throws(() => equivalent(owned));
    }],
    ["09 semantic metadata changes missed by legacy inventory fingerprint reject", () => {
      const f = fixture(), c = prepare(f.input), before = f.legacy().inventoryFingerprint;
      f.inventory.files[0]!.semanticFacts!.translationEntries[0]!.value = "Другие сведения";
      assert.equal(f.legacy().inventoryFingerprint, before); assert.throws(() => equivalent(c));
      const g = fixture(), d = prepare(g.input); g.inventory.files[0]!.textHints.push("history");
      assert.throws(() => equivalent(d));
    }],
    ["10 genuine adapter preserves independent truncation observations", () => {
      const f = fixture(); f.inventory.totalFiles = 2;
      const c = prepare(f.input); assert.equal(c.inventory.truncated, false);
      assert.deepEqual(c.snapshot.truncation, { truncated: true, reasons: ["adapter_limit"], omittedPathCount: 1 });
      assert.ok(c.retrievalBasis); equivalent(c);
      const g = fixture(); g.inventory.files = Array.from({ length: 800 }, (_, i) => file("lib/unit-" + i + ".ts"));
      g.inventory.scannedFiles = 800; g.inventory.totalFiles = 801; g.inventory.truncated = true;
      const d = prepare(g.input); assert.ok(d.retrievalBasis);
      assert.deepEqual(d.snapshot.truncation, { truncated: true, reasons: ["adapter_limit", "file_limit"], omittedPathCount: 1 });
      equivalent(d);
    }],
    ["11 multiline translation values are retained without identity collapse", () => {
      const ids: string[] = [];
      for (const value of ["Первая\nВторая", "Первая\r\nВторая", "Первая\n\tВторая"]) {
        const f = fixture(); f.inventory.files[0]!.semanticFacts!.translationEntries[0]!.value = value;
        const c = prepare(f.input); assert.ok(c.retrievalBasis);
        ids.push(c.retrievalBasis.identity.retrievalMetadataIdentity);
        assert.equal(f.inventory.files[0]!.semanticFacts!.translationEntries[0]!.value, value); equivalent(c);
        f.inventory.files[0]!.semanticFacts!.translationEntries[0]!.value = value + " строка";
        assert.throws(() => equivalent(c));
      }
      assert.equal(new Set(ids).size, 3);
    }],
    ["12 foreign canonical snapshot descriptor and source profile reject", () => {
      const f = fixture(), c = prepare(f.input);
      assert.throws(() => equivalent({ ...c, snapshot: { ...c.snapshot, id: "foreign" as typeof c.snapshot.id } }));
      c.snapshot.files[0]!.id = "foreign-file" as typeof c.snapshot.files[0]["id"];
      assert.throws(() => equivalent(c));
      const g = fixture(), d = prepare(g.input); d.snapshot.source = "test_fixture";
      assert.throws(() => equivalent(d));
    }],
    ["13 schema producer and review-stage changes cannot qualify stale basis", () => {
      const f = fixture(); Object.assign(f.intent.taskUnderstanding, { schemaVersion: 2 });
      assert.throws(() => prepare(f.input));
      const g = fixture(); Object.assign(g.intent, { source: "external_verified" });
      assert.throws(() => prepare(g.input));
      const h = fixture(), c = prepare(h.input); h.intent.taskUnderstanding.reviewStatus = "accepted";
      assert.throws(() => equivalent(c));
      assert.throws(() => equivalent({ ...c, retrievalBasis: { ...c.retrievalBasis!, schemaVersion: 2 } } as unknown as typeof c));
    }],
    ["14 semantic and path constraints remain conservative without path inference", () => {
      const f = fixture(); f.input.protectedScopes = ["Preserve exported behavior", "lib/*"];
      const c = prepare(f.input); assert.ok(c.negativeConstraints.some((n) => n.kind === "semantic"));
      assert.deepEqual(c.negativeConstraints, f.legacy().negativeConstraints);
      assert.ok(c.retrievalBasis!.suggestions.every((s) => s.kind !== "proposed_path"));
      assert.deepEqual(c.explicitTargets, []); equivalent(c);
      const multiline = fixture(); multiline.input.protectedScopes = ["Preserve\nexported behavior"];
      const legacyProfile = prepare(multiline.input);
      assert.deepEqual(legacyProfile.retrievalBasisPreparation, { status: "not_activated", reason: "metadata_text_profile" });
      assert.deepEqual(legacyProfile.negativeConstraints, multiline.legacy().negativeConstraints); equivalent(legacyProfile);
    }],
    ["15 deterministic bounded field selection records omissions", () => {
      const f = fixture(), values = (prefix: string) => Array.from({ length: 48 }, (_, i) => prefix + i);
      f.intent.recommendedSearchTerms = values("query-"); f.intent.domainTerms = values("domain-");
      f.intent.fileRoleHints = values("role-"); f.intent.mentionedEntities = values("entity-");
      f.intent.taskUnderstanding.targetHints = values("hint-");
      const p = projectTaskIntentRetrieval(f.intent); if (p.status !== "eligible") assert.fail();
      assert.equal(p.inputCount, 241); assert.equal(p.proposedCount, 96); assert.equal(p.omittedCount, 145);
      assert.deepEqual(projectTaskIntentRetrieval(f.intent), p);
      const c = prepare(f.input); assert.equal(c.retrievalBasis!.suggestions.length, 24);
      assert.equal(c.retrievalBasis!.admission.inputCount, 96); assert.equal(c.retrievalBasis!.admission.truncated, true);
      assert.equal(c.retrievalBasisPreparation!.status, "prepared"); equivalent(c);
      f.intent.domainTerms[47] = "omitted-but-still-bound";
      assert.throws(() => equivalent(c));
    }],
    ["16 explicit profile ineligibility preserves authorized no-basis semantics", () => {
      const f = fixture(); f.intent.domainTerms = ["x".repeat(161)];
      const c = prepare(f.input); assert.equal(c.retrievalBasis, undefined);
      assert.deepEqual(c.retrievalBasisPreparation, { status: "not_activated", reason: "intent_bounds" }); equivalent(c);
      assert.equal(c.taskFingerprint, f.legacy().taskFingerprint);
      const g = fixture(); g.inventory.files = Array.from({ length: 801 }, (_, i) => file("lib/unit-" + i + ".ts"));
      g.inventory.totalFiles = 801; g.inventory.scannedFiles = 801;
      const d = prepare(g.input); assert.equal(d.retrievalBasis, undefined);
      assert.deepEqual(d.retrievalBasisPreparation, { status: "not_activated", reason: "metadata_bounds" }); equivalent(d);
      const h = fixture(); h.inventory.files[0]!.semanticFacts!.translationEntries[0]!.value = "First\rSecond";
      assert.deepEqual(prepare(h.input).retrievalBasisPreparation, { status: "not_activated", reason: "metadata_text_profile" });
      const broken = fixture(); Object.assign(broken.inventory.files[0]!.semanticFacts!, { declarations: null });
      assert.throws(() => prepare(broken.input)); // Malformed metadata is never an eligibility fallback.
      const unicode = fixture(); unicode.inventory.files[0]!.semanticFacts!.translationEntries[0]!.value = "\ud800";
      assert.throws(() => prepare(unicode.input));
    }],
    ["17 present invalid or stale basis is never silently removed", () => {
      const f = fixture(), c = prepare(f.input);
      assert.equal(Reflect.deleteProperty(c, "retrievalBasis"), false);
      assert.throws(() => equivalent({ ...c, retrievalBasis: undefined }));
      assert.throws(() => prepare({ ...f.input, retrievalBasis: c.retrievalBasis } as unknown as PrepareContextEngineShadowInput));
      f.intent.domainTerms = ["x".repeat(161)]; assert.throws(() => equivalent(c));
      assert.ok(c.retrievalBasis);
      const { retrievalBasis: _basis, retrievalBasisPreparation: _status, ...stripped } = c;
      assert.equal(issued(stripped), false); // Existing Primary ownership gate rejects detached legacy-shaped copies.
    }],
    ["18 caller data is not mutated and canonical basis is independently immutable", () => {
      const f = fixture(), before = JSON.stringify(f.input); freeze(f.input);
      const c = prepare(f.input); assert.equal(JSON.stringify(f.input), before);
      assert.ok(Object.isFrozen(c)); dataOnly(c.retrievalBasis); dataOnly(c.retrievalBasisPreparation);
      assert.notEqual(c.clarificationBasis, f.input.clarificationBasis);
      assert.notEqual(c.clarificationBasis[0], f.input.clarificationBasis![0]); equivalent(c);
      assert.throws(() => (c.retrievalBasis!.suggestions as unknown as unknown[]).push("foreign"), TypeError);
    }],
    ["19 basis carries no facts operations owner proof ports or execution right", () => {
      const c = prepare(fixture().input); dataOnly(c.retrievalBasis); dataOnly(c.retrievalBasisPreparation);
      for (const key of ["operationCandidates", "facts", "ownerProof", "run", "execute", "executionPermit"]) assert.ok(!(key in c));
      assert.deepEqual(c.explicitTargets, []);
    }],
    ["20 nonrequesting profiles and existing preparation deadline remain intact", () => {
      for (const _profile of ["disabled", "legacy", "shadow", "canary", "manual"]) {
        const c = fixture().legacy(); assert.equal(Object.hasOwn(c, "retrievalBasisPreparation"), false); equivalent(c);
      } // Actual route branching is reviewed statically; these are boundary fixtures only.
      const f = fixture();
      assert.throws(() => prepareBoundedTaskPackCanaryInput({ preparationInput: f.input,
        prepare, deadlineMonotonicMs: 10, monotonicMs: () => 10 }));
    }],
    ["21 a retrieval packet cannot bypass the unchanged public B1 rejection", () => {
      const c = prepare(fixture().input), boundary = createPrimaryReadOnlyBoundary();
      const rejected = boundary.requestPrimaryExecutionPermit({ retrievalBasis: c.retrievalBasis });
      assert.equal(rejected.status, "blocked"); assert.equal(rejected.engineInvoked, false); assert.equal(rejected.permit, null);
      // Otherwise-valid production_adapter_not_connected is preserved by source
      // identity/branch review; this inert case mints no source-read authority.
    }],
    ["22 isolated pure imports and malformed data cannot trigger caller callbacks", () => {
      const f = fixture(), calls = { value: 0 };
      Object.defineProperty(f.intent, "recommendedSearchTerms", { enumerable: true, get() { calls.value += 1; return []; } });
      assert.throws(() => projectTaskIntentRetrieval(f.intent)); assert.equal(calls.value, 0);
      const g = fixture(); g.input.retrievalIntent = new Proxy(g.intent, { get() { assert.fail("proxy callback"); } });
      assert.throws(() => prepare(g.input));
      dataOnly(prepare(fixture().input).retrievalBasis);
      // Startup/settings/storage/provider absence is also an explicit static
      // transitive-import review obligation, not inferred from an empty sample.
    }],
  ];
  assert.equal(cases.length, 22);
  for (const [name, check] of cases) {
    try { check(); } catch { process.stderr.write("FAIL " + name + "\n"); process.exitCode = 1; return; }
    process.stdout.write("PASS " + name + "\n");
  }
  process.stdout.write("retrieval_basis_handoff_regression_complete 22/22\n");
}

// The guard is not owner permission. Importing runs no fixture/preparation/test.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-retrieval-basis-handoff-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else {
    try { main(); } catch { process.stderr.write("retrieval_basis_handoff_regression_failed\n"); process.exitCode = 1; }
  }
}
