import assert from "node:assert/strict";
import type { EntityId, RepositorySnapshot, SnapshotId } from "../contracts/index.js";
import type { ExtractionResult, ExtractorInput } from "../ports/factExtractorPort.js";
import { createTypeScriptJavaScriptFactExtractor } from "../adapters/extraction/typescriptJavaScriptFactExtractor.js";
import { createFactExtractorRegistry } from "../adapters/extraction/factExtractorRegistry.js";
import { captureNamedExports } from "../adapters/extraction/namedExportCapture.js";
import { assertExtractionResultBoundToInput } from "../application/extractionResultBoundary.js";
import { createDeterministicOperation } from "../application/operationIdentity.js";
import { ZERO_OPERATION_COST } from "../application/operationCost.js";
import { isNamedRuntimeExport } from "../application/routeCallbackEvidence.js";
import { createTypeScriptJavaScriptFactExtractor as createBaseline } from "./fixtures/typescriptJavaScriptFactExtractorBaseline.js";

const timestamp = "2026-01-01T00:00:00.000Z";
const clock = { nowIso: () => timestamp, monotonicMs: () => 0 };
const genuine = createTypeScriptJavaScriptFactExtractor(clock);
const baseline = createBaseline(clock);
const registry = createFactExtractorRegistry([genuine]);
const makeInput = (content: string): ExtractorInput => ({
  snapshotId: "named-export-snapshot" as SnapshotId,
  fileId: "named-export-file" as EntityId,
  path: "src/signal.ts",
  content,
  contentFingerprint: "named-export-fixture-bytes",
  language: "typescript",
});

function bound(input: ExtractorInput, result: ExtractionResult, namedExportReceipt?: object) {
  const snapshot: RepositorySnapshot = {
    id: input.snapshotId, projectId: "named-export-open", rootUri: "repository://named-export-open",
    rootFingerprint: "named-export-root", createdAt: timestamp, source: "test_fixture",
    files: [{
      id: input.fileId, snapshotId: input.snapshotId, path: input.path, normalizedPath: input.path,
      extension: ".ts", language: input.language, kind: "source", sizeBytes: Buffer.byteLength(input.content),
      contentFingerprint: input.contentFingerprint, readable: true, generated: false, secretRisk: "none", attributes: {},
    }],
    limits: { excludedPatterns: [] }, truncation: { truncated: false, reasons: [] }, metadata: {},
  };
  const operation = createDeterministicOperation(snapshot.id, {
    type: "parse_file", path: input.path, reason: "Inspect open parser fixture", questionIds: [], hypothesisIds: [],
    priority: 1, estimatedCost: { ...ZERO_OPERATION_COST, operations: 1, parsedFiles: 1 }, safetyClassification: "safe",
  });
  assert.equal(operation.type, "parse_file");
  return assertExtractionResultBoundToInput({
    result, extractorInput: input, operation, snapshot, negativeConstraints: [], namedExportReceipt,
  });
}

for (const [name, source] of [
  ["direct named export", "export function tone() { return 1; }"],
  ["local declaration", "function tone() { return 1; }"],
  ["named default export", "export default function tone() { return 1; }"],
  ["named export beside unrelated imports", 'import { extra } from "./extra";\nexport function tone() { return 1; }'],
  ["local export alias", "function tone() { return 1; }\nexport { tone as other };"],
  ["type-only export", "function tone() { return 1; }\nexport type { tone };"],
  ["non-route declarations and calls", "export class Radio {}\nexport function tone() { return String(1); }"],
] as const) {
  const input = makeInput(source);
  assert.deepEqual(await genuine.extract(input), await baseline.extract(input));
  console.log(`EXPORT PARITY PASS ${name}`);
}

const input = makeInput("export function tone() { return 1; }");
const observedDirect = await captureNamedExports(input, () => genuine.extract(input));
assert.deepEqual(observedDirect.result, await baseline.extract(input));
assert.ok(bound(input, observedDirect.result, observedDirect.receipt).facts.some(isNamedRuntimeExport));
const captured = await captureNamedExports(input, () => registry.extract(input));
assert.equal(captured.result.facts.some(isNamedRuntimeExport), false);
const witness = bound(input, captured.result, captured.receipt).facts.find(isNamedRuntimeExport);
assert.ok(witness);
assert.equal(witness.object.displayName, "tone");
assert.ok(captured.result.facts.some((fact) => fact.id === witness.attributes.definitionFactId && fact.predicate === "contains"));
assert.ok(captured.result.facts.some((fact) => fact.id === witness.attributes.exportFactId && fact.predicate === "exports"));
assert.throws(() => bound(input, captured.result, captured.receipt), /authorized input boundary/u);
console.log("EXPORT CUSTODY PASS genuine capture binds both facts and cannot be replayed");

for (const [name, source] of [
  ["default-only", "export default function tone() { return 1; }"],
  ["local-only", "function tone() { return 1; }"],
  ["alias-only", "function tone() { return 1; }\nexport { tone as other };"],
  ["type-only", "function tone() { return 1; }\nexport type { tone };"],
  ["ambient", "export declare function tone(): number;"],
] as const) {
  const input = makeInput(source);
  const captured = await captureNamedExports(input, () => registry.extract(input));
  assert.equal(bound(input, captured.result, captured.receipt).facts.some(isNamedRuntimeExport), false);
  console.log(`EXPORT CUSTODY PASS ${name} cannot publish a runtime export`);
}

const withoutCustody = makeInput("export function tone() { return 1; }");
const unadmitted = await captureNamedExports(withoutCustody, () => baseline.extract(withoutCustody));
assert.equal(bound(withoutCustody, unadmitted.result, unadmitted.receipt).facts.some(isNamedRuntimeExport), false);
const marked = structuredClone(unadmitted.result);
marked.facts.find((fact) => fact.predicate === "exports")!.attributes.namedFunctionDeclaration = true;
assert.equal(bound(withoutCustody, marked).facts.some(isNamedRuntimeExport), false);
assert.throws(() => bound(input, {...captured.result, facts: [...captured.result.facts, witness]}), /authorized input boundary/u);
assert.throws(() => bound(input, captured.result, {}), /authorized input boundary/u);
console.log("EXPORT CUSTODY PASS missing custody and forged records cannot issue proof");

for (const change of ["snapshot", "fingerprint", "result", "disconnected"] as const) {
  const input = makeInput("export function tone() { return 1; }");
  const captured = await captureNamedExports(input, () => registry.extract(input));
  let result = captured.result;
  let scope = input;
  if (change === "result") result = structuredClone(result);
  if (change === "snapshot") scope = { ...input, snapshotId: "different-snapshot" as SnapshotId };
  if (change === "fingerprint") scope = { ...input, contentFingerprint: "different-bytes" };
  if (change === "disconnected") result.facts = result.facts.filter((fact) => fact.predicate !== "exports");
  assert.throws(() => bound(scope, result, captured.receipt), /authorized input boundary/u);
  console.log(`EXPORT CUSTODY PASS ${change} substitution rejected`);
}
