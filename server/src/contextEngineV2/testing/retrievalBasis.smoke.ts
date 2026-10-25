import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  compileRetrievalBasis, describeRetrievalBasisIdentity, RetrievalBasisError,
  RETRIEVAL_BASIS_LIMITS, RETRIEVAL_METADATA_SCHEMA_VERSION, RETRIEVAL_METADATA_ALGORITHM_VERSION,
  type RetrievalBasisContext, type RetrievalBasisInput,
  type RetrievalDescriptor, type RetrievalInventoryFile, type RetrievalSuggestionInput,
} from "../application/retrievalBasis.js";
import type { NegativeConstraint } from "../contracts/task.js";
import type { RepositorySnapshot } from "../contracts/repository.js";

// Prepared source only: all 30 cases NOT_RUN. Fixtures below are ordinary
// caller data, NOT genuine issuer/source-byte authority or semantic oracles.
function hash(value: string): string {
  return "sha256:" + createHash("sha256").update(value, "utf8").digest("hex");
}
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
function fixture() {
  const normalizedTask = "Изучить журналирование очереди и сведения lib/cache.ts.";
  const snapshotId = "snapshot-inert-retrieval" as RetrievalDescriptor["snapshotId"];
  const descriptor: Mutable<RetrievalDescriptor> = {
    id: "file-inert-cache" as RetrievalDescriptor["id"], snapshotId,
    path: "lib/cache.ts", normalizedPath: "lib/cache.ts", extension: ".ts",
    language: "typescript", kind: "source", sizeBytes: 12,
    contentFingerprint: "metadata-sha256:fixture", readable: true, generated: false, secretRisk: "none",
  };
  const file: Mutable<RetrievalInventoryFile> = {
    path: "lib/cache.ts", name: "cache.ts", extension: ".ts", kind: "source", role: "utility",
    routePath: "/cache", imports: ["./queue"], exports: ["cache"], symbols: ["cache"],
    textHints: ["очереди"], semanticFacts: {
      declarations: ["cache"], references: [], assignments: [], objectProperties: [],
      typeFields: [], stateSymbols: [], translationKeys: [], routePaths: ["/cache"],
      translationEntries: [{ key: "caption", value: "Журналирование" }],
      stringLiterals: ["Сведения"], structuredEntries: [{ values: [{ key: "mode", value: "compact" }] }],
    },
  };
  const context = {
    task: { normalizedTask, identity: hash(normalizedTask) },
    clarification: { identity: hash("canonical clarification fixture"),
      answers: [{ questionId: "question-format", answer: "Сохранить формат отчёта." }] },
    intent: { identity: hash("normalized intent fixture"),
      producer: { id: "normalized_intent_data" as const, schemaVersion: 1 as const, algorithmVersion: 1 as const } },
    snapshot: { id: snapshotId, projectId: "inert-project", rootFingerprint: "inventory-metadata-sha256:fixture",
      source: "legacy_inventory_adapter" as const, files: [descriptor],
      truncation: { truncated: false, reasons: [] } as RepositorySnapshot["truncation"] },
    inventory: { files: [file], totalFiles: 1, scannedFiles: 1, truncated: false as boolean },
    negativeConstraints: [] as NegativeConstraint[],
  } satisfies RetrievalBasisContext;
  function input(suggestions?: readonly RetrievalSuggestionInput[]): RetrievalBasisInput {
    return { schemaVersion: 1, algorithmVersion: 1, identity: describeRetrievalBasisIdentity(context),
      ...(suggestions === undefined ? {} : { suggestions }) };
  }
  function hint(value: string, provenance: RetrievalSuggestionInput["provenance"] = "deterministic_understanding",
    kind: RetrievalSuggestionInput["kind"] = "concept"): RetrievalSuggestionInput {
    const identity = describeRetrievalBasisIdentity(context);
    return { kind, provenance, value,
      parentIdentity: provenance === "user_literal" ? identity.taskIdentity :
        provenance === "user_clarification" ? identity.clarificationIdentity :
          provenance === "snapshot_structure" ? identity.retrievalMetadataIdentity : identity.intentIdentity,
      transformation: provenance === "user_literal" || provenance === "user_clarification" ? "verbatim" :
        provenance === "snapshot_structure" ? "snapshot_descriptor" : "provided_intent" };
  }
  const compile = (suggestions?: readonly RetrievalSuggestionInput[]) => compileRetrievalBasis(input(suggestions), context);
  return { context, descriptor, file, input, hint, compile };
}
// Inert file-cap fixture only; no scanner, source loading or canonical issuer.
function fileCapFixture() {
  const f = fixture();
  f.context.snapshot.files = Array.from({ length: RETRIEVAL_BASIS_LIMITS.files }, (_, i) => {
    const name = "unit-" + String(i).padStart(3, "0") + ".ts";
    return { ...f.descriptor, id: ("file-inert-" + i) as RetrievalDescriptor["id"],
      path: "lib/" + name, normalizedPath: "lib/" + name };
  });
  f.context.inventory.files = f.context.snapshot.files.map((d) => ({ ...f.file,
    path: d.path, name: d.path.split("/").at(-1)! }));
  f.context.inventory.totalFiles = RETRIEVAL_BASIS_LIMITS.files;
  f.context.inventory.scannedFiles = RETRIEVAL_BASIS_LIMITS.files;
  f.context.inventory.truncated = true;
  f.context.snapshot.truncation = { truncated: true, reasons: ["file_limit"] };
  return f;
}
function rejects(check: () => unknown, code?: RetrievalBasisError["code"]): void {
  assert.throws(check, (error: unknown) => error instanceof RetrievalBasisError && (!code || error.code === code));
}
function plainOutput(value: unknown): void {
  if (!value || typeof value !== "object") { assert.notEqual(typeof value, "function"); return; }
  assert.ok(Object.isFrozen(value));
  assert.ok(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype);
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!["explicitTargets", "user_confirmed", "facts", "sourceSpan", "ownerVerdict", "ownerProof",
      "executionPermit", "ports", "reader", "search", "run", "execute", "parser"].includes(key));
    plainOutput(child);
  }
}
function freezeInput(value: object): void {
  for (const child of Object.values(value)) if (child && typeof child === "object") freezeInput(child);
  Object.freeze(value);
}

function main(): void {
  const cases: Array<[string, () => void]> = [
    ["01 safe original-language literal and clarification terms", () => {
      const f = fixture();
      const result = f.compile([f.hint("очереди", "user_literal", "literal_term"),
        f.hint("отчёта", "user_clarification", "literal_term")]);
      assert.deepEqual(new Set(result.suggestions.map((x) => x.value)), new Set(["очереди", "отчёта"]));
      assert.equal(result.identity.taskIdentity, f.context.task.identity);
      assert.equal(f.context.task.normalizedTask, "Изучить журналирование очереди и сведения lib/cache.ts.");
      const decomposed = fixture();
      decomposed.context.task.normalizedTask = "Review re\u0301sume\u0301 details.";
      decomposed.context.task.identity = hash(decomposed.context.task.normalizedTask);
      assert.equal(decomposed.compile([decomposed.hint("re\u0301sume\u0301", "user_literal", "literal_term")])
        .suggestions[0]!.value, "re\u0301sume\u0301");
    }],
    ["02 user deterministic model-labelled and snapshot origins remain distinct data", () => {
      const f = fixture();
      const result = f.compile([f.hint("очереди", "user_literal"),
        f.hint("очереди"), f.hint("очереди", "model_inferred"),
        f.hint("lib/cache.ts", "snapshot_structure", "proposed_path")]);
      assert.equal(result.suggestions.length, 4);
      assert.equal(new Set(result.suggestions.map((x) => x.provenance)).size, 4);
      assert.equal(result.suggestions.find((x) => x.kind === "proposed_path")!.file!.fileId, f.descriptor.id);
    }],
    ["03 a literal path is not promoted to an explicit user edit target", () => {
      const f = fixture(), result = f.compile([f.hint("lib/cache.ts", "user_literal", "proposed_path")]);
      assert.equal(result.suggestions[0]!.provenance, "user_literal");
      assert.ok(!("explicitTargets" in result));
      assert.ok(!JSON.stringify(result).includes("user_confirmed"));
      assert.equal(result.suggestions[0]!.file!.canonicalFingerprint, f.descriptor.contentFingerprint);
    }],
    ["04 deterministic IDs ordering and property-order independence", () => {
      const f = fixture(), hints = [f.hint("retry strategy"), f.hint("journal"), f.hint("очереди")];
      const a = f.compile(hints), b = f.compile([...hints].reverse());
      assert.deepEqual(a, b);
      const reordered = { identity: a.identity, algorithmVersion: 1, schemaVersion: 1, suggestions: hints };
      assert.deepEqual(compileRetrievalBasis(reordered, f.context), a);
      assert.equal(new Set(a.suggestions.map((x) => x.id)).size, 3);
    }],
    ["05 exact duplicates deduplicate without merging different origins", () => {
      const f = fixture(), literal = f.hint("очереди", "user_literal"), inferred = f.hint("очереди");
      const result = f.compile([literal, inferred, literal]);
      assert.equal(result.admission.inputCount, 3); assert.equal(result.admission.uniqueCount, 2);
      assert.equal(result.admission.duplicateCount, 1);
      assert.deepEqual(new Set(result.suggestions.map((x) => x.provenance)),
        new Set(["user_literal", "deterministic_understanding"]));
    }],
    ["06 malformed provenance unknown producers and closed records reject", () => {
      const f = fixture();
      rejects(() => f.compile([{ ...f.hint("journal"), provenance: "user_confirmed" } as unknown as RetrievalSuggestionInput]));
      rejects(() => compileRetrievalBasis({ ...f.input(), source: "trusted" }, f.context));
      const bad = { ...f.context, intent: { ...f.context.intent,
        producer: { ...f.context.intent.producer, id: "unknown_producer" } } };
      rejects(() => describeRetrievalBasisIdentity(bad as unknown as RetrievalBasisContext));
    }],
    ["07 oversize credentials control characters and broken Unicode reject", () => {
      const f = fixture();
      for (const value of ["x".repeat(161), "password=privateValue123", "Bearer abcdefgh12345678",
        "line\nbreak", "invisible\u202evalue", "\ud800"]) rejects(() => f.compile([f.hint(value)]));
      assert.equal(f.compile([f.hint("x".repeat(160))]).suggestions.length, 1);
    }],
    ["08 supported relative-path normalization and traversal rejection", () => {
      const f = fixture();
      assert.equal(f.compile([f.hint("./lib\\cache.ts", "deterministic_understanding", "proposed_path")])
        .suggestions[0]!.value, "lib/cache.ts");
      for (const value of ["../lib/cache.ts", "lib/../cache.ts", "/lib/cache.ts", "C:\\lib\\cache.ts",
        "\\\\host\\share", "lib//cache.ts", "lib/./cache.ts", "lib/cache.ts:stream", "lib/NUL.ts", "././lib/cache.ts"]) {
        rejects(() => f.compile([f.hint(value, "deterministic_understanding", "proposed_path")]));
      }
    }],
    ["09 snapshot and descriptor identities cannot be substituted", () => {
      const f = fixture(), input = f.input();
      rejects(() => compileRetrievalBasis({ ...input, identity: { ...input.identity, snapshotId: "snapshot-foreign" } }, f.context), "identity_mismatch");
      f.descriptor.snapshotId = "snapshot-foreign" as RetrievalDescriptor["snapshotId"];
      rejects(() => describeRetrievalBasisIdentity(f.context), "identity_mismatch");
    }],
    ["10 stale task clarification digest and answer content reject", () => {
      const f = fixture(), input = f.input();
      for (const key of ["taskIdentity", "clarificationIdentity"] as const) {
        rejects(() => compileRetrievalBasis({ ...input, identity: { ...input.identity, [key]: hash("foreign") } }, f.context), "identity_mismatch");
      }
      f.context.clarification.answers[0]!.answer = "Сохранить компактный формат.";
      rejects(() => compileRetrievalBasis(input, f.context), "identity_mismatch");
      f.context.task.normalizedTask = "Другой исходный запрос.";
      rejects(() => describeRetrievalBasisIdentity(f.context), "identity_mismatch");
    }],
    ["11 every admitted retrieval-metadata channel invalidates stale references", () => {
      const mutations: Array<(f: ReturnType<typeof fixture>) => void> = [
        (f) => { f.file.role = "service"; }, (f) => { f.file.kind = "runtime"; },
        (f) => { f.file.routePath = "/other"; },
        ...(["imports", "exports", "symbols", "textHints"] as const).map((key) =>
          (f: ReturnType<typeof fixture>) => { f.file[key].push("different-marker"); }),
        ...(["declarations", "references", "assignments", "objectProperties", "typeFields", "stateSymbols",
          "translationKeys", "stringLiterals", "routePaths"] as const).map((key) =>
          (f: ReturnType<typeof fixture>) => { f.file.semanticFacts![key]!.push("different-marker"); }),
        (f) => { f.file.semanticFacts!.translationEntries[0]!.value = "Другой заголовок"; },
        (f) => { f.file.semanticFacts!.structuredEntries![0]!.values[0]!.value = "expanded"; },
        (f) => { f.descriptor.contentFingerprint = "metadata-sha256:changed"; },
        (f) => { f.descriptor.sizeBytes += 1; }, (f) => { f.descriptor.language = "javascript"; },
        (f) => { f.descriptor.readable = false; }, (f) => { f.descriptor.generated = true; },
        (f) => { f.descriptor.secretRisk = "possible"; },
      ];
      for (const mutate of mutations) {
        const f = fixture(), input = f.input(); mutate(f);
        rejects(() => compileRetrievalBasis(input, f.context), "identity_mismatch");
      }
    }],
    ["12 schema algorithm producer and upstream-intent changes reject", () => {
      const f = fixture(), input = f.input();
      for (const key of ["schemaVersion", "algorithmVersion"]) {
        rejects(() => compileRetrievalBasis({ ...input, [key]: 2 }, f.context), "unsupported_version");
      }
      const bad = { ...f.context, intent: { ...f.context.intent,
        producer: { ...f.context.intent.producer, algorithmVersion: 2 } } };
      rejects(() => describeRetrievalBasisIdentity(bad as unknown as RetrievalBasisContext), "unsupported_version");
      f.context.intent.identity = hash("new intent");
      rejects(() => compileRetrievalBasis(input, f.context), "identity_mismatch");
    }],
    ["13 no input mutation owned frozen output and no retained caller aliases", () => {
      const f = fixture(), input = f.input([f.hint("journal")]);
      const before = JSON.stringify({ context: f.context, input });
      const a = compileRetrievalBasis(input, f.context), captured = JSON.stringify(a);
      assert.equal(JSON.stringify({ context: f.context, input }), before);
      plainOutput(a);
      assert.notEqual(a.identity, input.identity);
      f.context.task.normalizedTask = "Изменённый запрос.";
      f.file.textHints.push("another");
      assert.equal(JSON.stringify(a), captured);
      const frozen = fixture(), frozenInput = frozen.input([frozen.hint("journal")]);
      freezeInput(frozen.context); freezeInput(frozenInput);
      plainOutput(compileRetrievalBasis(frozenInput, frozen.context));
      assert.throws(() => (a.suggestions as unknown as unknown[]).push("unexpected"), TypeError);
    }],
    ["14 bounded truncation validates even omitted proposals", () => {
      const f = fixture(), hints = Array.from({ length: 96 }, (_, i) => f.hint("concept-" + String(i).padStart(2, "0")));
      const result = f.compile(hints);
      assert.equal(result.suggestions.length, 24); assert.equal(result.admission.omittedCount, 72);
      assert.equal(result.admission.truncated, true);
      assert.deepEqual(result, f.compile([...hints].reverse()));
      rejects(() => f.compile([...hints, f.hint("extra")]), "bounds_exceeded");
      rejects(() => f.compile([...hints.slice(0, 95), f.hint("z".repeat(161))]), "bounds_exceeded");
      assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= RETRIEVAL_BASIS_LIMITS.basisBytes);
    }],
    ["15 absence and empty suggestions preserve no-hint preparation", () => {
      const f = fixture(), a = f.compile();
      assert.deepEqual(a, f.compile([])); assert.equal(a.suggestions.length, 0);
      assert.equal(a.admission.truncated, false);
      assert.equal(a.admission.metadataFileCount, 1);
    }],
    ["16 result is data only without facts permissions ports or owner verdicts", () => {
      const f = fixture(), result = f.compile([f.hint("lib/cache.ts", "snapshot_structure", "proposed_path")]);
      plainOutput(result);
      assert.deepEqual(Object.keys(result).sort(), ["admission", "algorithmVersion", "basisIdentity",
        "identity", "producer", "schemaVersion", "suggestions"]);
      assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
      const input = f.input();
      for (const key of ["facts", "ownerVerdict", "explicitTargets", "execute", "executionPermit"]) {
        rejects(() => compileRetrievalBasis({ ...input, [key]: () => assert.fail("must not invoke") }, f.context));
      }
    }],
    ["17 negative constraints remain bound and paths fail closed", () => {
      for (const pattern of ["lib", "lib/*"]) {
        const f = fixture(); f.context.negativeConstraints.push({ kind: "path", pattern });
        rejects(() => f.compile([f.hint("lib/cache.ts", "snapshot_structure", "proposed_path")]), "restricted_path");
      }
      const f = fixture(), old = f.input();
      f.context.negativeConstraints.push({ kind: "semantic", description: "Не изменять формат отчёта." });
      rejects(() => compileRetrievalBasis(old, f.context), "identity_mismatch");
      rejects(() => f.compile([f.hint("lib/cache.ts", "snapshot_structure", "proposed_path")]), "semantic_constraint_unresolved");
      assert.equal(f.compile([f.hint("journal")]).suggestions.length, 1);
      const complex = fixture();
      complex.context.negativeConstraints.push({ kind: "path", pattern: "*a*a*a*" });
      rejects(() => describeRetrievalBasisIdentity(complex.context), "bounds_exceeded");
    }],
    ["18 nonexistent unreadable generated and risky path suggestions reject", () => {
      const f = fixture();
      rejects(() => f.compile([f.hint("lib/missing.ts", "model_inferred", "proposed_path")]), "identity_mismatch");
      for (const mutate of [
        (d: Mutable<RetrievalDescriptor>) => { d.readable = false; },
        (d: Mutable<RetrievalDescriptor>) => { d.generated = true; },
        (d: Mutable<RetrievalDescriptor>) => { d.secretRisk = "known"; },
      ]) {
        const fresh = fixture(); mutate(fresh.descriptor);
        rejects(() => fresh.compile([fresh.hint("lib/cache.ts", "snapshot_structure", "proposed_path")]), "restricted_path");
      }
      rejects(() => f.compile([f.hint(".env")]), "unsafe_literal");
    }],
    ["19 getters proxies functions sparse arrays and nonfinite metadata reject", () => {
      const f = fixture(), input = f.input(), getter = { invoked: 0 };
      const accessed = Object.defineProperty({}, "schemaVersion", { enumerable: true, get() { getter.invoked += 1; return 1; } });
      rejects(() => compileRetrievalBasis(accessed, f.context)); assert.equal(getter.invoked, 0);
      rejects(() => compileRetrievalBasis(new Proxy(input, { ownKeys() { assert.fail("proxy trap"); } }), f.context));
      rejects(() => compileRetrievalBasis({ ...input, toJSON() { assert.fail("toJSON"); } }, f.context));
      const sparse: RetrievalSuggestionInput[] = []; sparse.length = 1;
      rejects(() => f.compile(sparse));
      f.descriptor.sizeBytes = Number.NaN; rejects(() => describeRetrievalBasisIdentity(f.context));
    }],
    ["20 malformed oversized and secret-bearing metadata is never silently omitted", () => {
      for (const mutate of [
        (f: ReturnType<typeof fixture>) => { f.file.textHints = ["x".repeat(2049)]; },
        (f: ReturnType<typeof fixture>) => { f.file.textHints = Array.from({ length: 1001 }, () => "marker"); },
        (f: ReturnType<typeof fixture>) => { f.file.semanticFacts!.translationEntries = [{ key: "password", value: "privateValue" }]; },
        (f: ReturnType<typeof fixture>) => { f.file.semanticFacts!.stringLiterals = ["token=privateValue123"]; },
        (f: ReturnType<typeof fixture>) => { f.file.imports = Array.from({ length: 1000 }, () => "x".repeat(2048));
          f.file.exports = Array.from({ length: 1000 }, () => "x".repeat(2048)); },
      ]) { const f = fixture(); mutate(f); rejects(() => describeRetrievalBasisIdentity(f.context)); }
      const f = fixture();
      const bad = { ...f.file.semanticFacts!, symbolSyntax: { arbitrary: "not admitted" } };
      f.file.semanticFacts = bad;
      rejects(() => describeRetrievalBasisIdentity(f.context));
    }],
    ["21 parent provenance and transformation references cannot be relabelled", () => {
      const f = fixture(), valid = f.hint("journal");
      rejects(() => f.compile([{ ...valid, parentIdentity: hash("foreign") }]), "identity_mismatch");
      rejects(() => f.compile([{ ...valid, provenance: "user_literal", transformation: "verbatim",
        parentIdentity: f.context.task.identity }]), "identity_mismatch");
      rejects(() => f.compile([{ ...valid, provenance: "snapshot_structure" }]), "identity_mismatch");
      rejects(() => f.compile([{ ...valid, transformation: "verbatim" }]), "identity_mismatch");
    }],
    ["22 semantic prefix order and snapshot path-set coverage are identity inputs", () => {
      const f = fixture(); f.file.textHints = ["alpha", "beta"];
      const input = f.input(), prior = input.identity.retrievalMetadataIdentity;
      f.file.textHints.reverse();
      assert.notEqual(describeRetrievalBasisIdentity(f.context).retrievalMetadataIdentity, prior);
      rejects(() => compileRetrievalBasis(input, f.context), "identity_mismatch");
      f.context.inventory.files = [];
      rejects(() => describeRetrievalBasisIdentity(f.context), "identity_mismatch");
    }],
    ["23 complete scanner and canonical coverage with an explicit supported profile", () => {
      const f = fixture(), before = JSON.stringify(f.context), result = f.compile();
      assert.equal(result.schemaVersion, 1); assert.equal(result.algorithmVersion, 1);
      assert.equal(result.admission.metadataSchemaVersion, 2);
      assert.equal(result.admission.metadataAlgorithmVersion, 2);
      assert.equal(result.admission.metadataSchemaVersion, RETRIEVAL_METADATA_SCHEMA_VERSION);
      assert.equal(result.admission.metadataAlgorithmVersion, RETRIEVAL_METADATA_ALGORITHM_VERSION);
      assert.equal(result.admission.metadataFileCount, 1);
      assert.deepEqual(result, f.compile()); assert.equal(JSON.stringify(f.context), before);
      for (const source of ["local_repository", "remote_repository", "test_fixture", "unknown"]) {
        const foreign = { ...f.context, snapshot: { ...f.context.snapshot, source } };
        rejects(() => describeRetrievalBasisIdentity(foreign as unknown as RetrievalBasisContext));
      }
      const { source: _source, ...unqualified } = f.context.snapshot;
      rejects(() => describeRetrievalBasisIdentity({ ...f.context, snapshot: unqualified } as unknown as RetrievalBasisContext));
    }],
    ["24 excluded-file omission does not invent scanner file-cap truncation", () => {
      const f = fixture(); f.context.inventory.totalFiles = 2;
      f.context.snapshot.truncation = { truncated: true, reasons: ["adapter_limit"], omittedPathCount: 1 };
      const before = JSON.stringify(f.context), result = f.compile();
      assert.equal(result.admission.metadataFileCount, 1);
      assert.equal(f.context.inventory.truncated, false);
      assert.equal(f.context.snapshot.truncation.truncated, true);
      assert.equal(JSON.stringify(f.context), before);
      plainOutput(result);
    }],
    ["25 scanner file-cap and combined adapter omissions retain genuine reasons", () => {
      const f = fileCapFixture(), capped = f.compile();
      assert.equal(capped.admission.metadataFileCount, 800);
      assert.deepEqual(f.context.snapshot.truncation, { truncated: true, reasons: ["file_limit"] });
      f.context.inventory.totalFiles = 801;
      f.context.snapshot.truncation = {
        truncated: true, reasons: ["adapter_limit", "file_limit"], omittedPathCount: 1,
      };
      const before = JSON.stringify(f.context), combined = f.compile();
      assert.equal(combined.admission.metadataFileCount, 800);
      assert.notEqual(combined.identity.retrievalMetadataIdentity, capped.identity.retrievalMetadataIdentity);
      assert.equal(JSON.stringify(f.context), before);
    }],
    ["26 forged counts reasons flags and noncanonical omission representations reject", () => {
      const mutations: Array<(f: ReturnType<typeof fixture>) => void> = [
        (f) => { f.context.inventory.totalFiles = -1; },
        (f) => { f.context.inventory.totalFiles = Number.POSITIVE_INFINITY; },
        (f) => { f.context.inventory.totalFiles = 1.5; },
        (f) => { f.context.inventory.totalFiles = 0; },
        (f) => { f.context.inventory.scannedFiles = -1; },
        (f) => { f.context.inventory.scannedFiles = 0; },
        (f) => { f.context.inventory.scannedFiles = 2; },
        (f) => { f.context.snapshot.truncation.omittedPathCount = 0; },
        (f) => { f.context.snapshot.truncation.omittedPathCount = 1; },
        (f) => { f.context.inventory.totalFiles = 2; },
        (f) => { f.context.inventory.totalFiles = 2;
          f.context.snapshot.truncation = { truncated: true, reasons: ["adapter_limit"], omittedPathCount: 2 }; },
        (f) => { f.context.inventory.totalFiles = 2;
          f.context.snapshot.truncation = { truncated: true, reasons: ["adapter_limit"] }; },
        (f) => { f.context.inventory.totalFiles = 2;
          f.context.snapshot.truncation = { truncated: false, reasons: [], omittedPathCount: 1 }; },
        (f) => { f.context.snapshot.truncation = { truncated: true, reasons: ["file_limit"] }; },
        (f) => { f.context.inventory.truncated = true; },
        (f) => { f.context.snapshot.truncation = { truncated: true, reasons: [] }; },
        (f) => { f.context.inventory.totalFiles = 2;
          f.context.snapshot.truncation = { truncated: false, reasons: ["adapter_limit"], omittedPathCount: 1 }; },
        (f) => { f.context.snapshot.truncation = { truncated: true, reasons: ["byte_limit"] }; },
        (f) => { f.context.inventory.totalFiles = 2;
          f.context.snapshot.truncation = { truncated: true, reasons: ["adapter_limit", "adapter_limit"], omittedPathCount: 1 }; },
      ];
      for (const mutate of mutations) {
        const f = fixture(); mutate(f); rejects(() => describeRetrievalBasisIdentity(f.context));
      }
      const explicitUndefined = fixture();
      rejects(() => describeRetrievalBasisIdentity({ ...explicitUndefined.context,
        snapshot: { ...explicitUndefined.context.snapshot,
          truncation: { truncated: false, reasons: [], omittedPathCount: undefined } },
      } as unknown as RetrievalBasisContext), "identity_mismatch");
      const reversed = fileCapFixture(); reversed.context.inventory.totalFiles = 801;
      reversed.context.snapshot.truncation = { truncated: true, reasons: ["file_limit", "adapter_limit"], omittedPathCount: 1 };
      rejects(() => describeRetrievalBasisIdentity(reversed.context), "identity_mismatch");
      const missingCap = fileCapFixture(); missingCap.context.inventory.totalFiles = 801;
      missingCap.context.snapshot.truncation = { truncated: true, reasons: ["adapter_limit"], omittedPathCount: 1 };
      rejects(() => describeRetrievalBasisIdentity(missingCap.context), "identity_mismatch");
    }],
    ["27 coverage changes and prior metadata versions invalidate stale identities", () => {
      const f = fixture(), complete = f.input();
      f.context.inventory.totalFiles = 2;
      f.context.snapshot.truncation = { truncated: true, reasons: ["adapter_limit"], omittedPathCount: 1 };
      const omitted = f.input();
      assert.notEqual(omitted.identity.retrievalMetadataIdentity, complete.identity.retrievalMetadataIdentity);
      rejects(() => compileRetrievalBasis(complete, f.context), "identity_mismatch");
      f.context.inventory.totalFiles = 3; f.context.snapshot.truncation.omittedPathCount = 2;
      assert.notEqual(f.input().identity.retrievalMetadataIdentity, omitted.identity.retrievalMetadataIdentity);
      rejects(() => compileRetrievalBasis(omitted, f.context), "identity_mismatch");
      const cap = fileCapFixture(); cap.context.inventory.truncated = false;
      cap.context.snapshot.truncation = { truncated: false, reasons: [] };
      const beforeCap = cap.input();
      cap.context.inventory.truncated = true;
      cap.context.snapshot.truncation = { truncated: true, reasons: ["file_limit"] };
      assert.notEqual(cap.input().identity.retrievalMetadataIdentity, beforeCap.identity.retrievalMetadataIdentity);
      rejects(() => compileRetrievalBasis(beforeCap, cap.context), "identity_mismatch");
      const empty = fixture(); empty.context.snapshot.files = []; empty.context.inventory.files = [];
      empty.context.inventory.totalFiles = 0; empty.context.inventory.scannedFiles = 0;
      const current = empty.input();
      // Exact former v1 serialization for this inert empty metadata projection.
      const legacyDigest = hash(JSON.stringify({
        schemaVersion: 1, algorithmVersion: 1, snapshotId: empty.context.snapshot.id,
        projectId: empty.context.snapshot.projectId, rootFingerprint: empty.context.snapshot.rootFingerprint,
        truncation: { truncated: false, reasons: [], omittedPathCount: null }, descriptors: [],
        inventory: { totalFiles: 0, scannedFiles: 0, truncated: false, files: [] },
      }));
      assert.notEqual(current.identity.retrievalMetadataIdentity, legacyDigest);
      rejects(() => compileRetrievalBasis({ ...current,
        identity: { ...current.identity, retrievalMetadataIdentity: legacyDigest } }, empty.context), "identity_mismatch");
    }],
    ["28 LF CRLF tabs and Unicode translation values are losslessly identity-bound", () => {
      const values = ["Первая строка\nВторая строка", "Первая строка\r\nВторая строка",
        "Первая строка\n\tВторая строка", "Первая\tстрока\nВторая строка",
        "Первая\u00a0строка\nВторая\u2003строка", "Cafe\u0301\nСведения \u{1f4d6}"];
      const identities: string[] = [];
      for (const value of values) {
        const f = fixture(); f.file.semanticFacts!.translationEntries = [{ key: "caption", value }];
        const sf = f.file.semanticFacts!, input = f.input(), before = JSON.stringify(f.context);
        // Independently spell the fixed single-fixture metadata representation;
        // the original value must be hashed, not a whitespace-normalized copy.
        const expected = hash(JSON.stringify({
          schemaVersion: 2, algorithmVersion: 2, source: "legacy_inventory_adapter",
          snapshotId: f.context.snapshot.id, projectId: f.context.snapshot.projectId,
          rootFingerprint: f.context.snapshot.rootFingerprint,
          truncation: { truncated: false, reasons: [], omittedPathCount: null },
          descriptors: [f.descriptor], inventory: { totalFiles: 1, scannedFiles: 1, truncated: false,
            files: [{ path: f.file.path, name: f.file.name, extension: f.file.extension, kind: f.file.kind,
              role: f.file.role, routePath: f.file.routePath, imports: f.file.imports, exports: f.file.exports,
              symbols: f.file.symbols, textHints: f.file.textHints, semanticFacts: {
                declarations: sf.declarations, references: sf.references, assignments: sf.assignments,
                objectProperties: sf.objectProperties, typeFields: sf.typeFields, stateSymbols: sf.stateSymbols,
                translationKeys: sf.translationKeys, stringLiterals: sf.stringLiterals, routePaths: sf.routePaths,
                translationEntries: [{ key: "caption", value }], structuredEntries: sf.structuredEntries,
              } }],
          },
        }));
        const result = compileRetrievalBasis(input, f.context);
        assert.equal(result.identity.retrievalMetadataIdentity, expected);
        assert.equal(JSON.stringify(f.context), before);
        assert.equal(f.file.semanticFacts!.translationEntries[0]!.value, value);
        identities.push(result.identity.retrievalMetadataIdentity);
        f.file.semanticFacts!.translationEntries[0]!.value = value.replace("\n", "\n ");
        rejects(() => compileRetrievalBasis(input, f.context), "identity_mismatch");
      }
      assert.equal(new Set(identities).size, values.length);
    }],
    ["29 multiline values cannot bypass secret Unicode control or size rejection", () => {
      for (const value of ["password=\nprivateValue123", "First line\nBearer abcdefgh12345678",
        "First line\r\nclient_secret=privateValue123"]) {
        const f = fixture(); f.file.semanticFacts!.translationEntries = [{ key: "caption", value }];
        rejects(() => describeRetrievalBasisIdentity(f.context), "unsafe_literal");
      }
      for (const key of ["password", "client_secret", "authorization", "registry-token"]) {
        const f = fixture(); f.file.semanticFacts!.translationEntries = [{ key, value: "First line\nSecond line" }];
        rejects(() => describeRetrievalBasisIdentity(f.context), "unsafe_literal");
      }
      for (const value of ["Line\n\ud800", "Line\r\n\udc00", "Line\n\u0000end", "Line\n\u000bend",
        "Line\n\u000cend", "Line\n\u001bend", "Line\n\u0085end", "Line\n\u202eend",
        "Line\n\u200dend", "First\rSecond", "First\r\r\nSecond", " First\nSecond", "First\nSecond\t"]) {
        const f = fixture(); f.file.semanticFacts!.translationEntries = [{ key: "caption", value }];
        rejects(() => describeRetrievalBasisIdentity(f.context));
      }
      const oversized = fixture(); oversized.file.semanticFacts!.translationEntries = [
        { key: "caption", value: "x".repeat(RETRIEVAL_BASIS_LIMITS.metadataValueChars) + "\nend" },
      ];
      rejects(() => describeRetrievalBasisIdentity(oversized.context), "bounds_exceeded");
      const structured = fixture(); structured.file.semanticFacts!.structuredEntries = [
        { values: [{ key: "password", value: "privateValue" }] },
      ];
      rejects(() => describeRetrievalBasisIdentity(structured.context), "unsafe_literal");
    }],
    ["30 keys and unrelated fields stay strict and absent metadata is not empty metadata", () => {
      const mutations: Array<(f: ReturnType<typeof fixture>) => void> = [
        (f) => { f.file.semanticFacts!.translationEntries = [{ key: "cap\ntion", value: "First\nSecond" }]; },
        (f) => { f.file.semanticFacts!.translationEntries = [{ key: "cap\ttion", value: "First\nSecond" }]; },
        (f) => { f.file.semanticFacts!.structuredEntries![0]!.values[0]!.value = "First\nSecond"; },
        (f) => { f.file.semanticFacts!.stringLiterals = ["First\r\nSecond"]; },
        (f) => { f.file.semanticFacts!.translationKeys = ["First\nSecond"]; },
        (f) => { f.file.semanticFacts!.routePaths = ["/first\nsecond"]; },
        (f) => { f.file.symbols = ["first\nsecond"]; },
        (f) => { f.file.imports = ["first\r\nsecond"]; },
        (f) => { f.file.exports = ["first\tsecond"]; },
        (f) => { f.file.textHints = ["first\nsecond"]; },
        (f) => { f.file.routePath = "/first\nsecond"; },
        (f) => { f.descriptor.path = "lib/first\nsecond.ts"; f.descriptor.normalizedPath = f.descriptor.path; },
        (f) => { f.descriptor.id = "file\nforeign" as RetrievalDescriptor["id"]; },
      ];
      for (const mutate of mutations) {
        const f = fixture(); mutate(f); rejects(() => describeRetrievalBasisIdentity(f.context));
      }
      for (const key of ["typeFields", "stringLiterals", "structuredEntries"] as const) {
        const f = fixture(); f.file.semanticFacts![key] = [];
        const empty = f.input(); delete f.file.semanticFacts![key];
        assert.notEqual(f.input().identity.retrievalMetadataIdentity, empty.identity.retrievalMetadataIdentity);
        rejects(() => compileRetrievalBasis(empty, f.context), "identity_mismatch");
      }
      const f = fixture(), populated = f.input(); delete f.file.semanticFacts;
      assert.notEqual(f.input().identity.retrievalMetadataIdentity, populated.identity.retrievalMetadataIdentity);
      rejects(() => compileRetrievalBasis(populated, f.context), "identity_mismatch");
    }],
  ];
  assert.equal(cases.length, 30);
  for (const [name, check] of cases) {
    try { check(); } catch {
      process.stderr.write("FAIL " + name + "\n"); process.exitCode = 1; return;
    }
    process.stdout.write("PASS " + name + "\n");
  }
  process.stdout.write("retrieval_basis_regression_complete 30/30\n");
}

// A flag is not owner permission. Importing this module constructs no fixture,
// hashes no input and invokes no compiler, scanner, parser, provider or Runner.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-retrieval-basis-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else {
    try { main(); } catch { process.stderr.write("retrieval_basis_regression_failed\n"); process.exitCode = 1; }
  }
}

