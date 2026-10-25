/** T1 only: run ONE fixed scenario in a supervised, fresh trusted child process. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { Session } from "node:inspector";
import { createRequire } from "node:module";
import type { SyntheticProductionRunnerAssemblyReceipt } from "./syntheticProductionRunnerAssembly.js";

const id = process.argv[2];
assert.ok(["T1-01", "T1-02", "T1-03", "T1-04", "T1-05", "T1-06"].includes(id));
const started = performance.now();
let stage = "observer_setup";
const parsed = new Set<string>();
const observer = new Session();
// Passive native script metadata only: no breakpoints, evaluations, loader hooks,
// function replacement, filesystem patches or global JS instrumentation.
observer.connect();
observer.on("Debugger.scriptParsed", ({ params }: { params: { url: string } }) => {
  const value = params.url.replaceAll("\\", "/").split("?")[0];
  const marker = "/server/src/contextEngineV2/";
  if (value.includes(marker)) parsed.add(`CE2/${value.split(marker)[1]}`);
  else if (/\/typescript\/lib\/typescript\.js$/u.test(value)) parsed.add("dependency:typescript/lib/typescript.js");
  else if (/\/server\/src\//u.test(value)) parsed.add("UNEXPECTED_NON_CE2_SERVER_MODULE");
});
await new Promise<void>((resolve, reject) => observer.post("Debugger.enable", {}, (error) => error ? reject(error) : resolve()));

const require = createRequire(import.meta.url);
const tsRuntime = require.resolve("typescript"); // Resolution only; never require()/import TS here.
const sha = (bytes: Uint8Array | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const reads: { purpose: string; bytes: number; sha256: string }[] = [];
function policySource(): string {
  const url = new URL("../retirement/primaryPolicy.ts", import.meta.url);
  assert.ok(statSync(url).size <= 4096);
  const bytes = readFileSync(url);
  const hash = sha(bytes);
  assert.ok([
    "sha256:56eac2206b2af326debdde168b3441ae6d46d749045ca9eaa59767bb227b391b",
    "sha256:19b7918564e5bf0df34e3edd805c247987bd68c388800911619435e36089ef3f",
  ].includes(hash));
  reads.push({ purpose: "audited_primary_policy_data", bytes: bytes.length, sha256: hash });
  return bytes.toString("utf8");
}
function observation() {
  return {
    mechanism: "PASSIVE_LOCAL_INSPECTOR_MAIN_ISOLATE_SCRIPT_PARSED",
    parsedCE2Scripts: [...parsed].filter((x) => x.startsWith("CE2/")).sort(),
    typeScriptRuntimeScriptObserved: parsed.has("dependency:typescript/lib/typescript.js"),
    genuineAdmissionScriptObserved: parsed.has("CE2/adapters/extraction/genuineTypeScriptParserAdmission.ts"),
    genuineFactoryScriptObserved: parsed.has("CE2/adapters/extraction/typescriptJavaScriptFactExtractor.ts"),
    exactTypeScriptCommonJsCachePresent: Object.hasOwn(require.cache, tsRuntime),
    unexpectedNonCE2ServerModuleObserved: parsed.has("UNEXPECTED_NON_CE2_SERVER_MODULE"),
    limits: "Main-isolate parsed-script evidence, not complete ESM resolution/loader-worker, method-call or OS effect tracing. CommonJS cache is supplemental, not ESM absence proof.",
  };
}
function noParserBootstrapObserved() {
  const value = observation();
  assert.equal(value.typeScriptRuntimeScriptObserved, false);
  assert.equal(value.genuineAdmissionScriptObserved, false);
  assert.equal(value.genuineFactoryScriptObserved, false);
  assert.equal(value.exactTypeScriptCommonJsCachePresent, false);
}
function noCapabilities(value: unknown, depth = 0): void {
  assert.ok(depth <= 8);
  if (value === null || typeof value === "boolean" || typeof value === "number") return;
  if (typeof value === "string") { assert.ok(value.length <= 256); return; }
  assert.equal(typeof value, "object");
  assert.ok(Array.isArray(value) ? Object.getPrototypeOf(value) === Array.prototype : Object.getPrototypeOf(value) === Object.prototype);
  const fields = Object.getOwnPropertyDescriptors(value);
  for (const key of Reflect.ownKeys(fields)) {
    assert.equal(typeof key, "string");
    const descriptor = fields[key as string];
    assert.ok("value" in descriptor && !descriptor.get && !descriptor.set);
    noCapabilities(descriptor.value, depth + 1);
  }
}

let receipt: Readonly<SyntheticProductionRunnerAssemblyReceipt> | null = null;
let rejection: string | null = null;
let injectionCalls = 0;
let b1Code: string | null = null;
let status: "PASS" | "FAIL" = "FAIL";
let failure: { stage: string; category: string } | null = null;
let afterImport: ReturnType<typeof observation> | null = null;
try {
  stage = "adapter_import";
  const { constructSyntheticProductionRunnerAssembly } = await import("./syntheticProductionRunnerAssembly.js");
  afterImport = observation();
  noParserBootstrapObserved();
  assert.equal(afterImport.unexpectedNonCE2ServerModuleObserved, false);
  const base = { profileId: "rw02-s3-r1-construction-only", acknowledgeTrustedDependencyBootstrap: true, acknowledgeNoExecution: true };
  if (id === "T1-01") {
    stage = "import_only_complete"; // No construction call in this branch.
  } else if (["T1-02", "T1-03", "T1-04"].includes(id)) {
    stage = "negative_closed_data_admission";
    const input = id === "T1-02"
      ? { ...base, acknowledgeTrustedDependencyBootstrap: false, productionPolicySource: "unused" }
      : id === "T1-03"
        ? { ...base, productionPolicySource: "deliberately incorrect policy" }
        : { ...base, productionPolicySource: policySource(), extractorFactory: () => { injectionCalls += 1; } };
    try { await constructSyntheticProductionRunnerAssembly(input); assert.fail("unexpected admission"); }
    catch (error) {
      assert.ok(error instanceof Error);
      assert.equal(error.message, "synthetic_production_assembly_rejected");
      assert.equal(Object.hasOwn(error, "cause"), false);
      rejection = error.message;
    }
    assert.equal(injectionCalls, 0);
    noParserBootstrapObserved();
  } else if (id === "T1-05") {
    stage = "genuine_construction";
    receipt = await constructSyntheticProductionRunnerAssembly({ ...base, productionPolicySource: policySource() });
    stage = "receipt_inspection";
    noCapabilities(receipt);
    const expected = {
      profileId: "rw02-s3-r1-construction-only", constructionStatus: "constructed_then_references_discarded",
      engineInvoked: false, primaryInvoked: false, semanticVerdict: null, executionAuthority: "none",
      fullProductionParity: false, benchmarkReady: false, runnablePermitIssued: false,
      executableSnapshotRemapping: "not_implemented", metadataIsByteSeal: false,
      parserAdmission: "genuine_production_factory", bootstrapConfinement: "trusted_process_not_os_sandbox",
      mappedFileCount: 2, noMatchIsAbsenceEvidence: false, plannerMode: "deterministic",
      parserRevocation: "not_exposed_by_production_wrapper", searchCoverage: "path_and_derived_name_only",
    };
    for (const [key, value] of Object.entries(expected)) assert.equal(Reflect.get(receipt, key), value);
    assert.deepEqual(Object.keys(receipt).sort(), [...Object.keys(expected), "sourceDigest", "sourceSnapshotId", "canonicalSnapshotId", "canonicalStateDigest", "policySourceDigest", "configurationFingerprint", "unavailableMetadata"].sort());
    for (const key of ["sourceDigest", "canonicalStateDigest", "policySourceDigest", "configurationFingerprint"]) assert.match(Reflect.get(receipt, key), /^sha256:[a-f0-9]{64}$/u);
    assert.notEqual(receipt.sourceSnapshotId, receipt.canonicalSnapshotId);
    assert.deepEqual(receipt.unavailableMetadata, ["textHints", "semanticFacts", "symbols", "exports", "imports"]);
    assert.ok(Object.isFrozen(receipt) && Object.isFrozen(receipt.unavailableMetadata));
    const observed = observation();
    assert.equal(observed.typeScriptRuntimeScriptObserved, true);
    assert.equal(observed.genuineAdmissionScriptObserved, true);
    assert.equal(observed.genuineFactoryScriptObserved, true);
    assert.equal(observed.exactTypeScriptCommonJsCachePresent, true);
    assert.equal(require.cache[tsRuntime]?.exports.version, "6.0.3");
    // Receipt + unchanged source call chain establishes completed construction;
    // no Runner/extractor methods, handles or instances are available to this test.
  } else {
    stage = "B1_rejection_only";
    const b1 = await import("../validation/realWorld/primaryReadOnlyBoundary.js");
    const policy = await import("../validation/realWorld/primaryBoundaryPolicy.js");
    const source = b1.createSyntheticPrimarySource({ kind: "synthetic_in_memory", files: [{ path: "inert.ts", content: "export {};\n" }] });
    const authorization = b1.authorizeSyntheticPrimarySource({ source, sourceDigest: source.sourceDigest, scope: "synthetic_boundary_only", approved: true, evidenceDigest: sha("T1 synthetic-only rejection fixture") });
    const capabilities = b1.createRestrictedPrimaryCapabilities({ source, authorization });
    const boundary = b1.createPrimaryReadOnlyBoundary();
    const packet = { profileId: b1.PRIMARY_BOUNDARY_PROFILE, source, sourceDigest: source.sourceDigest, authorization, capabilities, policy: policy.inspectPrimaryPolicySource(policySource()), plannerMode: "deterministic" };
    assert.equal(boundary.requestSourceReadPermit(packet).status, "source_read_permitted");
    const result = boundary.requestPrimaryExecutionPermit(packet);
    assert.equal(result.status, "blocked"); assert.equal(result.permit, null);
    assert.equal(result.code, "production_adapter_not_connected");
    assert.equal(result.engineInvoked, false); assert.equal(result.semanticVerdict, null);
    b1Code = result.code;
    noParserBootstrapObserved();
  }
  assert.equal(observation().unexpectedNonCE2ServerModuleObserved, false);
  status = "PASS";
} catch (error) {
  failure = { stage, category: error instanceof Error && error.message === "synthetic_production_assembly_rejected" ? error.message : "targeted_assertion_or_import_failure" };
  process.exitCode = 1;
} finally {
  const finalObservation = observation();
  observer.post("Debugger.disable"); observer.disconnect();
  const output = { schemaVersion: 1, scenarioId: id, status, pid: process.pid, durationMs: Math.round(performance.now() - started), nodeVersion: process.version,
    isolationProfile: "TRUSTED_CHILD_PROCESS_OBSERVATION_ONLY", afterImport, finalObservation, explicitPolicyReads: reads,
    rejection, injectionCalls, b1Code, receipt, failure, forbiddenMethodCallsByHarness: 0,
    methodCallTracing: "NOT_PERFORMED; unchanged adapter/source + returned flags, not independent call-level tracing", observerClosed: true };
  const serialized = JSON.stringify(output);
  assert.ok(Buffer.byteLength(serialized) <= 32768);
  process.stdout.write(serialized + "\n");
}
