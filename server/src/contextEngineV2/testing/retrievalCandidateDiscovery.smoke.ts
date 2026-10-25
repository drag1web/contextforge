import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { discoverRetrievalCandidates as discover, RETRIEVAL_CANDIDATE_LIMITS as limits } from "../application/retrievalCandidateDiscovery.js";
import { prepareContextEngineShadowInput as prepare, type PrepareContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import type { TaskIntentAnalysis } from "../../ollama/taskIntentAnalyzer.js";
import type { ProjectInventory, ProjectInventoryFile } from "../../scanner/projectInventoryScanner.js";

// All 26 cases NOT_RUN under the source work order. Only inert producer-shaped
// data; no real analyzer, repository, scanner, parser, Runner or owner oracle.
function file(relative: string, fields: Partial<ProjectInventoryFile> = {}): ProjectInventoryFile {
  return { path: relative, name: path.posix.basename(relative), extension: path.posix.extname(relative),
    kind: "source", role: "utility", imports: [], exports: [], symbols: [], textHints: [],
    contentPreview: "/* inert fixture */", sizeBytes: 19, depth: relative.split("/").length - 1,
    canReadText: true, isLikelyGenerated: false, ...fields };
}
function fixture(files = [file("lib/start.ts", { exports: ["ledger"] })]) {
  const intent: TaskIntentAnalysis = { taskArea: "backend", intentTags: [], domainTerms: [], mentionedEntities: [],
    fileRoleHints: [], recommendedSearchTerms: ["ledger"], riskLevel: "low", confidence: 0.8, notes: [],
    structuredIntent: { schemaVersion: 1, primaryTargets: [], positiveActions: [], protectedScopes: [],
      allowedEditScope: "unknown", needsStyles: null, needsBackend: null, ambiguities: [], modelNotes: [] },
    taskUnderstanding: { schemaVersion: 1, goal: "Review the ledger workflow.", action: "unknown", targetHints: [],
      requestedChanges: ["Review the ledger workflow."], constraints: [], interpretationRisk: "objective",
      changeDefinition: "bounded", explicitValues: [], missingInformation: [], readiness: "ready", canProceed: true,
      clarificationQuestion: null, confidence: 0.8, source: "fallback", reviewStatus: "not_required", reasons: [] },
    source: "fallback", durationMs: 0 };
  const inventory: ProjectInventory = { rootPath: path.resolve("/__inert_candidate_discovery__"), files,
    totalFiles: files.length, scannedFiles: files.length, truncated: false, notes: [] };
  const input: PrepareContextEngineShadowInput = { projectId: "inert-discovery", projectRoot: inventory.rootPath, inventory,
    normalizedTask: "Review the ledger workflow.", clarificationBasis: [], structuredTargets: [], protectedScopes: [],
    executionBasis: createContextEngineShadowExecutionBasis({ policy: DEFAULT_TASK_PACK_PRIMARY_POLICY,
      requestedTaskType: "review", effectiveTaskArea: "backend", plannerMode: "deterministic" }),
    createdAt: "2026-01-01T00:00:00.000Z", retrievalIntent: intent };
  return { intent, inventory, input, canonical: () => prepare(input) };
}
function semantic(): NonNullable<ProjectInventoryFile["semanticFacts"]> {
  return { declarations: [], references: [], assignments: [], objectProperties: [], stateSymbols: [],
    translationKeys: [], translationEntries: [], routePaths: [] };
}
function immutableData(value: unknown): void {
  assert.notEqual(typeof value, "function");
  if (!value || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value));
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!["facts", "ownerProof", "ownerVerdict", "sourceSpan", "explicitTargets", "editableTargets",
      "operationCandidates", "reader", "search", "run", "execute", "executionPermit", "parser"].includes(key));
    immutableData(child);
  }
}
function main(): void {
  const cases: Array<[string, () => void]> = [
    ["01 genuine current canonical basis admits metadata discovery", () => {
      const f = fixture(), c = f.canonical(), r = discover(c);
      assert.equal(r.status, "candidates"); assert.equal(r.basisIdentity, c.retrievalBasis!.basisIdentity);
      assert.equal(r.retrievalMetadataIdentity, c.retrievalBasis!.identity.retrievalMetadataIdentity);
      assert.equal(r.candidates.length, 1); assert.equal(r.candidates[0]!.discovery, "direct");
    }],
    ["02 absent and explicitly nonactivated basis remain no-discovery", () => {
      const f = fixture(); delete f.input.retrievalIntent;
      assert.equal(discover(f.canonical()).reason, "basis_absent");
      const g = fixture(); g.intent.recommendedSearchTerms = ["a".repeat(161)];
      const r = discover(g.canonical()); assert.equal(r.reason, "basis_not_activated");
      assert.equal(r.candidates.length, 0); assert.ok(r.nonactivationReason);
    }],
    ["03 stale foreign copied and fabricated canonical objects reject", () => {
      const f = fixture(), c = f.canonical();
      assert.throws(() => discover({ ...c })); assert.throws(() => discover(structuredClone(c)));
      f.input.normalizedTask = "Review a different workflow."; assert.throws(() => discover(c));
    }],
    ["04 exact descriptor identity and metadata fingerprint are preserved", () => {
      const c = fixture().canonical(), r = discover(c), d = c.snapshot.files[0]!, p = r.candidates[0]!;
      assert.equal(p.fileId, d.id); assert.equal(p.snapshotId, d.snapshotId);
      assert.equal(p.normalizedPath, d.normalizedPath); assert.equal(p.descriptorFingerprint, d.contentFingerprint);
      assert.equal(r.snapshotRootFingerprint, c.snapshot.rootFingerprint);
    }],
    ["05 allowlisted exact metadata channels create only real descriptor proposals", () => {
      const facts = semantic(); facts.translationEntries = [{ key: "caption", value: "Ledger summary" }];
      const f = fixture([file("lib/a.ts", { textHints: ["ledger"] }), file("lib/b.ts", { symbols: ["ledger"] }),
        file("lib/c.ts", { routePath: "/ledger" }), file("lib/d.ts", { semanticFacts: facts })]);
      const r = discover(f.canonical()); assert.equal(r.candidates.length, 4);
      assert.deepEqual(r.candidates.map((p) => p.normalizedPath), ["lib/a.ts", "lib/b.ts", "lib/c.ts", "lib/d.ts"]);
      assert.ok(r.candidates.every((p) => p.evidence.some((e) => e.kind === "metadata_match")));
    }],
    ["06 role hints match only actual supported roles without invented files", () => {
      const f = fixture([file("lib/a.ts", { role: "service" }), file("lib/service.ts")]);
      f.intent.recommendedSearchTerms = []; f.intent.fileRoleHints = ["service", "imaginary-role"];
      const r = discover(f.canonical()); assert.deepEqual(r.candidates.map((p) => p.normalizedPath), ["lib/a.ts"]);
      assert.equal(r.counters.unsupportedRoleSuggestions, 1);
    }],
    ["07 distinct suggestion references and genuine producer provenance survive", () => {
      const f = fixture(); f.intent.domainTerms = ["ledger"];
      const a = discover(f.canonical()).candidates[0]!;
      assert.equal(a.suggestions.length, 2); assert.equal(new Set(a.suggestions.map((s) => s.id)).size, 2);
      assert.ok(a.suggestions.every((s) => s.provenance === "deterministic_understanding"));
      const g = fixture(); g.intent.source = "ollama";
      const c = g.canonical(), b = discover(c).candidates[0]!;
      assert.ok(b.suggestions.every((s) => s.provenance === "model_inferred"));
      assert.deepEqual(b.suggestions, c.retrievalBasis!.suggestions.map(({ id, kind, provenance, parentIdentity, transformation }) =>
        ({ id, kind, provenance, parentIdentity, transformation })).sort((x, y) => x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    }],
    ["08 action alone cannot ground a candidate", () => {
      const f = fixture([file("lib/update.ts", { textHints: ["update"] })]);
      f.intent.recommendedSearchTerms = []; f.intent.taskUnderstanding.action = "update";
      const r = discover(f.canonical()); assert.equal(r.reason, "no_match");
      assert.equal(r.counters.actionSuggestionsIgnored, 1); assert.equal(r.candidates.length, 0);
    }],
    ["09 exact explicit-extension relative import expands from a grounded seed", () => {
      const f = fixture([file("lib/start.ts", { exports: ["ledger"], imports: ["./store.ts"] }), file("lib/store.ts")]);
      const c = f.canonical(), r = discover(c), expanded = r.candidates.find((p) => p.discovery === "expanded")!;
      assert.equal(expanded.normalizedPath, "lib/store.ts"); assert.equal(expanded.fileId, c.snapshot.files.find((d) => d.normalizedPath === "lib/store.ts")!.id);
      assert.equal(expanded.evidence[0]!.kind, "relative_import"); assert.deepEqual(expanded.suggestions, r.candidates[0]!.suggestions);
    }],
    ["10 ambiguous extensionless imports abstain", () => {
      const f = fixture([file("lib/start.ts", { exports: ["ledger"], imports: ["./module"] }), file("lib/module.ts"), file("lib/module.js")]);
      const r = discover(f.canonical()); assert.equal(r.candidates.length, 1); assert.equal(r.counters.ambiguousImports, 1);
    }],
    ["11 aliases extensionless guesses and escaping imports are unsupported", () => {
      const f = fixture([file("lib/start.ts", { exports: ["ledger"], imports: ["@app/store", "./store", "../../outside.ts"] }), file("lib/store.ts")]);
      const r = discover(f.canonical()); assert.equal(r.candidates.length, 1); assert.equal(r.counters.unsupportedImports, 3);
    }],
    ["12 negative path constraints apply to direct and expanded candidates", () => {
      const f = fixture([file("lib/start.ts", { exports: ["ledger"], imports: ["./private.ts"] }), file("lib/private.ts", { textHints: ["ledger"] })]);
      f.input.protectedScopes = ["lib/private.ts"];
      const r = discover(f.canonical()); assert.deepEqual(r.candidates.map((p) => p.normalizedPath), ["lib/start.ts"]);
      assert.equal(r.counters.rejectedFiles, 1); assert.equal(r.counters.blockedRelationshipTargets, 1);
    }],
    ["13 unresolved semantic restrictions admit no allegedly eligible file", () => {
      const f = fixture(); f.input.protectedScopes = ["preserve storage behavior"];
      const r = discover(f.canonical()); assert.equal(r.reason, "semantic_constraint_unresolved"); assert.deepEqual(r.candidates, []);
      assert.equal(r.counters.examinedMetadataItems, 0);
    }],
    ["14 secret unreadable and generated descriptors remain rejected", () => {
      const f = fixture([file("lib/a.ts", { canReadText: false, exports: ["ledger"] }),
        file("lib/b.ts", { isLikelyGenerated: true, exports: ["ledger"] }),
        file("secrets/record.ts", { exports: ["ledger"] }), file("lib/safe.ts", { exports: ["ledger"] })]);
      const r = discover(f.canonical()); assert.deepEqual(r.candidates.map((p) => p.normalizedPath), ["lib/safe.ts"]);
      assert.equal(r.counters.rejectedFiles, 3);
    }],
    ["15 candidates contain no proof facts editable targets or executable rights", () => {
      const c = fixture().canonical(), before = JSON.stringify(c.explicitTargets), r = discover(c);
      immutableData(r); assert.equal(JSON.stringify(c.explicitTargets), before); assert.deepEqual(c.explicitTargets, []);
    }],
    ["16 candidate evidence import and hop ceilings are independent of Runner budgets", () => {
      const files = Array.from({ length: 40 }, (_, i) => file("lib/seed-" + String(i).padStart(2, "0") + ".ts",
        { exports: ["ledger"], imports: Array.from({ length: 40 }, (_, j) => "./target-" + String(j).padStart(2, "0") + ".ts") }));
      files.push(...Array.from({ length: 40 }, (_, i) => file("lib/target-" + String(i).padStart(2, "0") + ".ts", { imports: ["./final.ts"] })), file("lib/final.ts"));
      const c = fixture(files).canonical(), before = JSON.stringify(c.executionBasis), r = discover(c);
      assert.equal(r.candidates.filter((p) => p.discovery === "direct").length, limits.direct);
      assert.equal(r.candidates.filter((p) => p.discovery === "expanded").length, limits.expanded);
      assert.ok(r.candidates.length <= limits.total); assert.ok(r.counters.examinedImports <= limits.imports);
      assert.ok(r.counters.evidenceRecords <= limits.evidenceRecords); assert.ok(r.truncated.candidates && r.truncated.relationships);
      assert.equal(r.candidates.some((p) => p.normalizedPath === "lib/final.ts"), false);
      assert.equal(JSON.stringify(c.executionBasis), before);
    }],
    ["17 path ordering deduplication and repeated results are deterministic", () => {
      const f = fixture([file("lib/z.ts", { exports: ["ledger"], imports: ["./plain.ts", "./plain.ts"] }),
        file("lib/a.ts", { symbols: ["ledger"], textHints: ["ledger", "ledger"] }), file("lib/plain.ts")]);
      const c = f.canonical(), r = discover(c); assert.deepEqual(discover(c), r);
      assert.deepEqual(r.candidates.map((p) => p.normalizedPath), ["lib/a.ts", "lib/z.ts", "lib/plain.ts"]);
      assert.equal(new Set(r.candidates.map((p) => p.fileId)).size, r.candidates.length);
      const g = fixture([...f.inventory.files].reverse()), reversed = discover(g.canonical());
      assert.deepEqual(reversed.candidates.map((p) => p.normalizedPath), r.candidates.map((p) => p.normalizedPath));
      // M1A intentionally seals metadata array order: reordered input is not an
      // identical basis even when discovery's path ordering is unchanged.
      assert.notEqual(reversed.retrievalMetadataIdentity, r.retrievalMetadataIdentity);
    }],
    ["18 semantic metadata and snapshot mutations invalidate the current basis", () => {
      const facts = semantic(); facts.translationEntries = [{ key: "caption", value: "Ledger summary" }];
      const f = fixture([file("lib/a.ts", { semanticFacts: facts })]), c = f.canonical();
      facts.translationEntries[0]!.value = "Changed summary"; assert.throws(() => discover(c));
      const g = fixture(), d = g.canonical(); d.snapshot.files[0]!.contentFingerprint = "foreign"; assert.throws(() => discover(d));
    }],
    ["19 output is independently immutable and input is not mutated", () => {
      const f = fixture(), c = f.canonical(), before = JSON.stringify(f.input), r = discover(c), copy = JSON.stringify(r);
      immutableData(r); assert.equal(JSON.stringify(f.input), before);
      assert.throws(() => { (r.candidates as unknown as unknown[]).push({}); });
      f.inventory.files[0]!.exports.push("new-value"); assert.equal(JSON.stringify(r), copy);
      assert.throws(() => discover(c));
    }],
    ["20 no match returns an honest empty discovery", () => {
      const r = discover(fixture([file("lib/other.ts", { textHints: ["unrelated"] })]).canonical());
      assert.equal(r.status, "no_discovery"); assert.equal(r.reason, "no_match"); assert.deepEqual(r.candidates, []);
      assert.equal(r.counters.directMatchedFiles, 0); assert.equal(r.counters.examinedImports, 0);
    }],
    ["21 no-basis canonical behavior and old execution configuration stay unchanged", () => {
      const f = fixture(); delete f.input.retrievalIntent; const c = f.canonical(), before = JSON.stringify(c);
      const r = discover(c); assert.equal(r.reason, "basis_absent"); assert.equal(JSON.stringify(c), before);
      assert.equal(Object.hasOwn(c, "retrievalBasis"), false); assert.deepEqual(c.executionBasis.policy, DEFAULT_TASK_PACK_PRIMARY_POLICY);
    }],
    ["22 unowned data cannot trigger callbacks or activate a pure import", () => {
      let called = 0;
      const forged = { get snapshot() { called += 1; throw new Error("callback"); } };
      assert.throws(() => discover(forged as never));
      assert.throws(() => discover(new Proxy({}, { get() { called += 1; throw new Error("proxy"); } }) as never));
      assert.equal(called, 0);
      // Isolated import closure is also reviewed statically. This assertion is
      // not a process/network monitor or execution of the production route.
    }],
    ["23 metadata limits expose omissions rather than inventing broader coverage", () => {
      const files = Array.from({ length: 120 }, (_, i) => file("lib/unit-" + String(i).padStart(3, "0") + ".ts",
        { exports: ["ledger"], textHints: Array.from({ length: 128 }, (_, j) => "hint" + j) }));
      const r = discover(fixture(files).canonical()); assert.equal(r.counters.examinedMetadataItems, limits.metadataItems);
      assert.ok(r.counters.omittedMetadataItems > 0); assert.equal(r.truncated.metadata, true);
      assert.ok(r.counters.directMatchedFiles < files.length); assert.ok(Buffer.byteLength(JSON.stringify(r)) <= limits.resultBytes);
    }],
    ["24 path-looking concepts remain metadata suggestions never proposed paths", () => {
      const f = fixture([file("lib/journal.ts")]); f.intent.recommendedSearchTerms = []; f.intent.domainTerms = ["lib/journal.ts"];
      const c = f.canonical(), r = discover(c); assert.equal(r.candidates.length, 1);
      assert.ok(r.candidates[0]!.suggestions.every((s) => s.kind === "concept"));
      assert.ok(r.candidates[0]!.evidence.every((e) => e.kind !== "metadata_match" || e.channel !== "proposed_path"));
      assert.deepEqual(c.explicitTargets, []);
    }],
    ["25 evidence omissions retain distinct suggestion provenance within bounds", () => {
      const terms = ["alpha", "bravo", "charlie", "delta", "echo"];
      const f = fixture([file("lib/a.ts", { exports: terms })]); f.intent.recommendedSearchTerms = terms;
      const r = discover(f.canonical()), c = r.candidates[0]!;
      assert.equal(c.suggestions.length, terms.length); assert.equal(c.evidence.length, limits.evidencePerCandidate);
      assert.equal(c.evidenceOmitted, terms.length - limits.evidencePerCandidate);
      assert.equal(r.truncated.evidence, true); immutableData(r);
    }],
    ["26 omitted direct matches cannot bypass their quota through expansion", () => {
      const files = Array.from({ length: 17 }, (_, i) => file("lib/a-" + String(i).padStart(2, "0") + ".ts", { exports: ["ledger"] }));
      files[0]!.imports = ["./a-16.ts"];
      const r = discover(fixture(files).canonical());
      assert.equal(r.counters.directOmitted, 1); assert.equal(r.counters.expandedMatchedFiles, 0);
      assert.equal(r.candidates.length, limits.direct); assert.equal(r.candidates.some((p) => p.normalizedPath === "lib/a-16.ts"), false);
    }],
  ];
  assert.equal(cases.length, 26);
  for (const [name, check] of cases) {
    try { check(); } catch { process.stderr.write("FAIL " + name + "\n"); process.exitCode = 1; return; }
    process.stdout.write("PASS " + name + "\n");
  }
  process.stdout.write("retrieval_candidate_discovery_regression_complete 26/26\n");
}

// The guard is not owner permission. Importing performs no preparation/test.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-retrieval-candidate-discovery-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else {
    try { main(); } catch { process.stderr.write("retrieval_candidate_discovery_regression_failed\n"); process.exitCode = 1; }
  }
}
