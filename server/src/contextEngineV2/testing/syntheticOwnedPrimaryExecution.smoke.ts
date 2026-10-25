/** SOURCE ONLY in S4-C. Future execution requires explicit owner authorization and a bounded child process. */
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { boundaryHash } from "../validation/realWorld/primaryBoundaryData.js";
import { inspectPrimaryPolicySource } from "../validation/realWorld/primaryBoundaryPolicy.js";
import { createSyntheticPrimarySource, authorizeSyntheticPrimarySource, createRestrictedPrimaryCapabilities,
  createPrimaryReadOnlyBoundary, assertSyntheticSourceReadAdmission, describeSyntheticSourceReadBasis,
  PRIMARY_BOUNDARY_PROFILE } from "../validation/realWorld/primaryReadOnlyBoundary.js";
import { createPrimarySyntheticRepositoryPorts } from "../validation/realWorld/primarySyntheticRepositoryPorts.js";
import { createSyntheticCanonicalSourceBinding } from "./syntheticCanonicalSourceBinding.js";
import { createSyntheticOwnedPrimaryExecution, OWNED_SYNTHETIC_EXECUTION_PROFILE } from "./syntheticOwnedPrimaryExecution.js";
import type { SyntheticOwnedExecutionReceipt, SyntheticOwnedExecutionSession } from "./syntheticOwnedPrimaryExecution.js";

async function main() {
  // This read is inside the guarded future entry point, never on import.
  const policyUrl = new URL("../retirement/primaryPolicy.ts", import.meta.url);
  assert.ok(statSync(policyUrl).size <= 4096);
  const productionPolicySource = readFileSync(policyUrl, "utf8"), policy = inspectPrimaryPolicySource(productionPolicySource);
  const input = { profileId: OWNED_SYNTHETIC_EXECUTION_PROFILE, productionPolicySource };
  const sessions: Readonly<SyntheticOwnedExecutionSession>[] = [];
  function session() { const value = createSyntheticOwnedPrimaryExecution(input); sessions.push(value); return value; }
  const fixtures: { ports: ReturnType<typeof createPrimarySyntheticRepositoryPorts>;
    binding: ReturnType<typeof createSyntheticCanonicalSourceBinding> }[] = [];
  function fixture() {
    const source = createSyntheticPrimarySource({ kind: "synthetic_in_memory", files: [{ path: "src/inert.ts", content: "export const inert = 1;\n" }] });
    const authorization = authorizeSyntheticPrimarySource({ source, sourceDigest: source.sourceDigest, scope: "synthetic_boundary_only",
      approved: true, evidenceDigest: boundaryHash("mechanical source-read custody check, not execution authorization") });
    const capabilities = createRestrictedPrimaryCapabilities({ source, authorization });
    const boundary = createPrimaryReadOnlyBoundary();
    const request = { profileId: PRIMARY_BOUNDARY_PROFILE, source, sourceDigest: source.sourceDigest, authorization, capabilities, policy, plannerMode: "deterministic" };
    const admission = boundary.requestSourceReadPermit(request);
    if (admission.status !== "source_read_permitted") throw new Error("source_admission_failed");
    const authority = { boundary, permit: admission.permit, sourceDigest: source.sourceDigest };
    const binding = createSyntheticCanonicalSourceBinding(authority);
    const prepared = binding.prepare({ normalizedTask: "Inspect inert behavior.", clarificationBasis: [], structuredTargets: [], protectedScopes: [],
      createdAt: new Date().toISOString(), executionBasis: createContextEngineShadowExecutionBasis({ policy: DEFAULT_TASK_PACK_PRIMARY_POLICY,
        requestedTaskType: "general", effectiveTaskArea: "backend", plannerMode: "deterministic" }) });
    const ports = createPrimarySyntheticRepositoryPorts(authority);
    const value = { source, request, authority, binding, prepared, ports }; fixtures.push(value); return value;
  }
  let cases = 0, receipt: Readonly<SyntheticOwnedExecutionReceipt> | undefined;
  let cancellationReceipt: Readonly<SyntheticOwnedExecutionReceipt> | undefined;
  async function check(name: string, body: () => void | Promise<void>) { await body(); cases += 1; process.stdout.write(`PASS ${name}\n`); }
  function actual(): Readonly<SyntheticOwnedExecutionReceipt> { assert.ok(receipt); return receipt; }
  function data(value: unknown): void {
    assert.notEqual(typeof value, "function");
    if (value && typeof value === "object") {
      assert.ok(Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype);
      for (const child of Object.values(value)) data(child);
    }
  }
  try {
    const f = fixture();
    await check("01 authentic B1 S1 S2 complete source/canonical association", () => {
      assertSyntheticSourceReadAdmission({ boundary: f.authority.boundary, permit: f.authority.permit, request: f.request });
      assert.equal(describeSyntheticSourceReadBasis(f.authority.boundary, f.authority.permit).sourceDigest, f.source.sourceDigest);
      assert.equal(f.binding.verify({ ...f.authority, ...f.prepared }), f.prepared.witness);
      assert.equal(f.ports.snapshot.id, f.prepared.witness.sourceSnapshotId);
      assert.notEqual(f.ports.snapshot.id, f.prepared.canonical.snapshot.id);
    });
    await check("02 forged foreign and copied source authorization rejected", () => {
      const other = fixture();
      const reissuedAuthorization = authorizeSyntheticPrimarySource({ source: f.source, sourceDigest: f.source.sourceDigest,
        scope: "synthetic_boundary_only", approved: true, evidenceDigest: boundaryHash("distinct read authorization for same inert source") });
      const reissuedCapabilities = createRestrictedPrimaryCapabilities({ source: f.source, authorization: reissuedAuthorization });
      for (const mutation of [{ boundary: { ...f.authority.boundary } }, { permit: { ...f.authority.permit } },
        { boundary: other.authority.boundary }, { permit: other.authority.permit },
        { request: { ...f.request, source: { ...f.source } } }, { request: { ...f.request, authorization: { ...f.request.authorization } } },
        { request: { ...f.request, capabilities: other.request.capabilities } }, { request: { ...f.request, policy: { ...policy } } },
        { request: { ...f.request, authorization: reissuedAuthorization, capabilities: reissuedCapabilities } },
        { request: { ...f.request, policy: inspectPrimaryPolicySource(productionPolicySource) } }]) {
        assert.throws(() => assertSyntheticSourceReadAdmission({ boundary: f.authority.boundary, permit: f.authority.permit, request: f.request, ...mutation }));
      }
    });
    await check("03 foreign canonical witness and changed fingerprint rejected", () => {
      const other = fixture();
      assert.throws(() => f.binding.verify({ ...f.authority, canonical: other.prepared.canonical, witness: f.prepared.witness }));
      assert.throws(() => f.binding.createRepositoryView({ canonical: f.prepared.canonical, witness: { ...f.prepared.witness } }));
      other.prepared.canonical.snapshot.files[0].contentFingerprint = "metadata-sha256:changed";
      assert.throws(() => other.binding.verify({ ...other.authority, ...other.prepared }));
    });
    await check("04 missing invalid or fabricated policy rejected before bootstrap", () => {
      assert.throws(() => createSyntheticOwnedPrimaryExecution({ profileId: OWNED_SYNTHETIC_EXECUTION_PROFILE }));
      assert.throws(() => createSyntheticOwnedPrimaryExecution({ ...input, productionPolicySource: "wrong policy" }));
      assert.throws(() => createSyntheticOwnedPrimaryExecution({ ...input, productionPolicySource: policy }));
    });
    await check("05 copied foreign serialized and closed sessions rejected", async () => {
      const closed = session(), foreign = session(), copied = { ...closed };
      await assert.rejects(copied.attempt());
      await assert.rejects(closed.attempt.call(foreign));
      assert.deepEqual(JSON.parse(JSON.stringify(closed)), {});
      closed.close(); await assert.rejects(closed.attempt(), { code: "session_unavailable" }); foreign.close();
    });
    await check("06 one genuine deterministic Runner attempt; duplicate rejected", async () => {
      const real = session(), pending = real.attempt();
      try { await assert.rejects(real.attempt(), { code: "session_unavailable" }); }
      finally {
        receipt = await pending; // Settle the actual first attempt even if duplicate admission is broken.
        process.stdout.write("OWNED_EXECUTION_RECEIPT " + JSON.stringify(receipt) + "\n");
      }
      assert.equal(receipt.engineInvoked, true); assert.equal(receipt.runnerPromiseSettled, true);
      assert.equal(receipt.technicalStatus, "runner_returned"); assert.equal(receipt.runnerResult?.phase, "stopped");
      await assert.rejects(real.attempt(), { code: "session_unavailable" });
    });
    await check("07 both genuine production extractor identities constructed", () => {
      assert.deepEqual(actual().constructedExtractors, ["typescript-javascript-fact-extractor", "package-manifest-fact-extractor"]);
    });
    await check("08 owned elapsed clock policy deadline and expired admission", async () => {
      assert.equal(actual().timeoutMs, DEFAULT_TASK_PACK_PRIMARY_POLICY.timeoutMs);
      assert.ok(Number.isSafeInteger(actual().elapsedMs) && actual().elapsedMs >= 0);
      const expired = session();
      await new Promise<void>((done) => setTimeout(done, DEFAULT_TASK_PACK_PRIMARY_POLICY.timeoutMs + 30));
      await assert.rejects(expired.attempt(), { code: "session_expired" });
    });
    await check("09 cancellation before construction and post-close denial", async () => {
      const cancelled = session(); cancelled.cancel();
      await assert.rejects(cancelled.attempt(), { code: "session_unavailable" });
      const duringBootstrap = session(), pending = duringBootstrap.attempt(); duringBootstrap.cancel();
      const cancelledReceipt = await pending;
      cancellationReceipt = cancelledReceipt;
      assert.equal(cancelledReceipt.technicalStatus, "cancelled"); assert.equal(cancelledReceipt.engineInvoked, false);
      assert.equal(cancelledReceipt.runnerPromiseSettled, false);
      await assert.rejects(duringBootstrap.attempt(), { code: "session_unavailable" });
    });
    await check("10 real settled operation and budget observations never invented", () => {
      const observed = actual().observations; assert.ok(observed);
      assert.equal(observed.basis, "settled_runner_records_not_system_call_monitoring");
      assert.ok(observed.operations.some((op) => op.type.startsWith("search_") && op.status === "completed"));
      for (const value of Object.values(observed.budgetUsage)) assert.ok(Number.isSafeInteger(value) && value >= 0);
      assert.equal(observed.exactExtractorCallCounts, null);
      // Zero reads/parses/facts, if genuinely returned, stay zero: no owner/quality PASS inferred.
    });
    await check("11 original negative constraint carried in canonical request", () => {
      assert.equal(actual().identity.negativeConstraintCount, 1); assert.equal(actual().identity.explicitTargetCount, 0);
      // Actual per-path denial remains S4-B's proven transport behavior, not hidden owner data.
    });
    await check("12 failure and cancellation settlement do not fabricate Runner results", () => {
      assert.equal(actual().failureStage, null); assert.equal(actual().failureCode, null);
      assert.ok(actual().runnerResult); assert.ok(actual().observations);
      assert.ok(cancellationReceipt); assert.equal(cancellationReceipt.failureCode, "cancelled");
      assert.equal(cancellationReceipt.runnerResult, null); assert.equal(cancellationReceipt.observations, null);
      // Factory exceptions and in-flight Runner rejection are source-reviewed, not injected.
      // Case 09 asserts a cancelled bootstrap returns no fabricated completed Runner.
    });
    await check("13 public B1 still rejects production execution", () => {
      const blocked = f.authority.boundary.requestPrimaryExecutionPermit(f.request);
      assert.equal(blocked.status, "blocked"); assert.equal(blocked.code, "production_adapter_not_connected");
      assert.equal(blocked.engineInvoked, false); assert.equal(blocked.permit, null);
      assert.equal(actual().publicB1Code, "production_adapter_not_connected"); assert.equal(actual().primaryInvoked, false);
    });
    await check("14 data-only receipt and narrow session no external capability injection", () => {
      data(actual()); assert.ok(Object.isFrozen(actual()));
      for (const key of ["reader", "search", "source", "canonical", "witness", "authorization", "permit", "parser", "extractor", "runner", "clock", "cancel", "execute", "verify", "executor"])
        assert.throws(() => createSyntheticOwnedPrimaryExecution({ ...input, [key]: () => assert.fail("injected callback") }));
      assert.deepEqual(Object.keys(session()).sort(), ["attempt", "cancel", "close"]);
      assert.equal(actual().executionAuthority, "none"); assert.equal(actual().runnablePermitIssued, false);
    });
    await check("15 no task oracle facts or prepared answers accepted or exposed", () => {
      for (const key of ["normalizedTask", "files", "expectedOwners", "explicitTargets", "facts", "operationCandidates", "oracle"])
        assert.throws(() => createSyntheticOwnedPrimaryExecution({ ...input, [key]: [] }));
      const serialized = JSON.stringify(actual());
      for (const privateText of ["hello", "Do not inspect", "src/protected.ts", "export function"]) assert.ok(!serialized.includes(privateText));
      assert.equal(actual().semanticVerdict, null); assert.equal(actual().fullProductionParity, false); assert.equal(actual().benchmarkReady, false);
    });
    process.stdout.write(`Owned synthetic execution smoke completed: ${cases} cases. Technical construction/execution only; no semantic verdict.\n`);
  } finally {
    for (const value of sessions) value.close();
    for (const value of fixtures) { value.ports.cancel(); value.binding.close(); }
  }
}

// Import-safe: no policy read, session, parser bootstrap or Runner on import.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-owned-execution-test") {
    process.stderr.write("separate_owner_authorization_and_bounded_child_required\n"); process.exitCode = 1;
  } else {
    void main().catch(() => { process.stderr.write("owned_synthetic_execution_smoke_failed\n"); process.exitCode = 1; });
  }
}
