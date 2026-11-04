import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { inflateSync } from "node:zlib";
import { createCommittedSourceObservationCoordinator, ObservationCoordinatorError,
  type TrustedBackendObservationIssuer, type BackendObservationSelection, type BackendObservationAuthorizationRequest } from "../assembly/committedSourceObservationCoordinator.js";
import { validateCommittedSourceObservationEnvelope, verifyNumericPreviewForSource, COMMITTED_OBSERVATION_MAX_BYTES,
  type PreviewSourceContext, type CommittedSourceObservationEnvelope } from "../application/committedSourceObservationEnvelope.js";
import { parseNumericDecisionDiscoveryObjective } from "../application/numericDecisionDiscoveryObjective.js";
import { sourceSha256, gitObjectOid } from "../adapters/committedGit/committedGitObjects.js";
import type { NumericDiscoveryPreview } from "../application/numericDiscoveryPreview.js";

const checks: string[] = [], fixtureProcesses: object[] = [], observations: object[] = [];
const owners: ReturnType<typeof createCommittedSourceObservationCoordinator>[] = [];
const audits: ReturnType<ReturnType<typeof createCommittedSourceObservationCoordinator>["audit"]>[] = [];
let active = "setup";
const evidence = process.env.CE2_COMMITTED_SOURCE_EVIDENCE;
const task = "Find a source-backed function that maps numeric dose to an exposure band, and identify its ordered threshold comparisons and numeric return values.";
function required(value: string | undefined): string { assert.ok(value); return value; }
async function main() {
  assert.ok(process.argv.includes("--separately-authorized-committed-source-coordinator-test"));
  const output = path.resolve(required(evidence)), base = path.resolve(required(process.env.CE2_COMMITTED_SOURCE_FIXTURE_ROOT));
  const appRoot = path.resolve(process.cwd(), "..");
  for (const target of [output, base]) { const rel = path.relative(appRoot, target); assert.ok(rel.startsWith("..") || path.isAbsolute(rel)); assert.equal(await fs.realpath(target), target); }
  const executable = { path: required(process.env.CE2_COMMITTED_SOURCE_GIT), sha256: required(process.env.CE2_COMMITTED_SOURCE_GIT_SHA256) };
  assert.equal(sourceSha256(await fs.readFile(executable.path)), executable.sha256);
  const root = await fs.mkdtemp(path.join(base, "coordinator-")), templates = path.join(root, "empty-templates"); await fs.mkdir(templates);
  const source = "// voxel instrument: μ 🧪\r\nexport function chooseExposureBand(dose: number) {\r\n  if (dose < 11) return 4;\r\n  if (dose < 46) return 10;\r\n  if (dose < 93) return 17;\r\n  return 29;\r\n}\r\nexport const gaugeMarker = <output />;\r\n";
  const bytes = Buffer.from(source), file = "readouts/gauge.tsx";
  function git(cwd: string, args: string[], input?: Buffer): string {
    const started = performance.now(), p = spawnSync(executable.path, ["--no-optional-locks", "--no-pager", "-c", "protocol.allow=never", "-c", "core.autocrlf=false", ...args],
      { cwd, env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: "", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: "NUL", GIT_CONFIG_GLOBAL: "NUL",
        GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_AUTHOR_NAME: "Offline Coordinator", GIT_AUTHOR_EMAIL: "fixture@invalid.local", GIT_COMMITTER_NAME: "Offline Coordinator", GIT_COMMITTER_EMAIL: "fixture@invalid.local" },
      shell: false, windowsHide: true, encoding: null, input, timeout: 5000, maxBuffer: 1048576 });
    fixtureProcesses.push({ cwd, args, pid: p.pid, exitCode: p.status, durationMs: performance.now() - started, stdout: p.stdout.toString("utf8"), stderr: p.stderr.toString("utf8"), error: p.error?.message ?? null });
    assert.ok(!p.error); assert.equal(p.status, 0); return p.stdout.toString("ascii").trim();
  }
  git(root, ["init", "--template=" + templates, "repository"]); const repo = path.join(root, "repository");
  const blob = git(repo, ["hash-object", "-w", "--stdin"], bytes), inner = git(repo, ["mktree", "-z"], Buffer.from(`100644 blob ${blob}\tgauge.tsx\0`));
  const tree = git(repo, ["mktree", "-z"], Buffer.from(`040000 tree ${inner}\treadouts\0`)), commit = git(repo, ["commit-tree", tree], Buffer.from("Offline coordinator fixture\n"));
  const selected = { repositoryId: "offline-coordinator", repositoryRoot: repo, commitOid: commit, treeOid: tree, relativePath: file, expectedBlobOid: blob };
  type Mode = "normal" | "expired" | "cross" | "detached" | "wrong_commit" | "wrong_blob" | "reuse" | "stall";
  const contexts = new WeakMap<object, Mode>(), grants = new WeakMap<object, { requestId: string; mode: Mode }>();
  const reused = Object.freeze({}), issuerLog: { action: string; requestId: string; accepted: boolean }[] = [];
  const context = (mode: Mode = "normal") => { const ctx = Object.freeze({}); contexts.set(ctx, mode); return ctx; };
  const issuer: TrustedBackendObservationIssuer = {
    authorize(ctx, request) {
      const mode = ctx && typeof ctx === "object" ? contexts.get(ctx) : undefined;
      issuerLog.push({ action: "authorize", requestId: request.requestId, accepted: mode !== undefined });
      if (!mode) return null;
      const grant = mode === "reuse" ? reused : Object.freeze({});
      grants.set(grant, { requestId: mode === "cross" ? "foreign_request" : request.requestId, mode });
      return mode === "detached" ? Object.freeze({}) : grant;
    },
    consume(grant, request): BackendObservationSelection | null {
      const entry = grants.get(grant); const accepted = !!entry && entry.requestId === request.requestId;
      issuerLog.push({ action: "consume", requestId: request.requestId, accepted });
      if (!entry || !accepted) return null;
      grants.delete(grant);
      if (entry.mode === "stall") while (performance.now() <= request.deadlineMonotonicMs + 1) { /* bounded hostile-delay qualification; no source/async work */ }
      return { projectId: "offline_project", expiresMonotonicMs: entry.mode === "expired" ? 0 : Math.floor(performance.now()) + 10000,
        selection: { ...selected, commitOid: entry.mode === "wrong_commit" || entry.mode === "reuse" ? "0".repeat(40) : commit, expectedBlobOid: entry.mode === "wrong_blob" ? "1".repeat(40) : blob } };
    },
  };
  const owner = createCommittedSourceObservationCoordinator({ gitExecutable: executable, issuer }); owners.push(owner);
  async function test<T>(name: string, action: () => Promise<T> | T): Promise<T> { active = name; const result = await action(); checks.push(name); return result; }
  const isError = (code: ObservationCoordinatorError["code"]) => (e: unknown) => e instanceof ObservationCoordinatorError && e.code === code;
  const positive = await test("genuine_coordinator_source_to_cited_display", async () => {
    const ctx = context(), request = owner.createRequest(ctx, { task });
    assert.equal(owner.audit(request).phase, "created"); assert.ok(request.requestId.startsWith("request_"));
    const genuine = await owner.run(request), genuineAudit = owner.audit(request); audits.push(genuineAudit);
    await fs.writeFile(path.join(output, "coordinator-positive.original.json"), JSON.stringify({ originalTask: task, envelope: genuine, audit: genuineAudit }, null, 2), { flag: "wx" });
    assert.equal(genuine.status, "available"); assert.ok(genuine.origin && genuine.observation); assert.ok(validateCommittedSourceObservationEnvelope(genuine));
    assert.equal(genuine.origin.projectId, "offline_project"); assert.equal(genuine.origin.repositoryId, selected.repositoryId);
    assert.equal(genuine.origin.commitOid, commit); assert.equal(genuine.origin.treeOid, tree); assert.equal(genuine.origin.blobOid, blob); assert.equal(genuine.origin.sourceSha256, sourceSha256(bytes)); assert.equal(genuine.origin.sourceBytes, bytes.length);
    assert.equal(gitObjectOid("blob", bytes), blob);
    const framed = inflateSync(await fs.readFile(path.join(repo, ".git/objects", blob.slice(0, 2), blob.slice(2))));
    assert.deepEqual(framed, Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), bytes]));
    assert.equal(genuine.taskSha256, sourceSha256(task)); assert.equal(genuine.incomplete, true); assert.equal(genuine.lifecycle, "settled_display_data_only");
    assert.equal(genuine.authority, "none"); assert.equal(genuine.owner, "not_established"); assert.equal(genuine.nativeTaskAnswer, "not_established"); assert.equal(genuine.acceptance, "unaccepted_local_candidate"); assert.equal(genuine.safeToProject, false);
    assert.ok(["no_grounded_lead", "planner_round_budget_exhausted"].includes(genuine.stopReason));
    assert.equal(genuineAudit.runnerExecutions, 1); assert.equal(genuineAudit.candidateCount, 1); assert.equal(genuineAudit.parserRevoked, true); assert.equal(genuineAudit.atomicSourceCommit, true);
    assert.equal(genuineAudit.operations.filter(o => o.type === "read_file" && o.status === "completed").length, 1);
    assert.equal(genuineAudit.operations.filter(o => o.type === "parse_file" && o.status === "completed").length, 1);
    assert.ok(genuineAudit.operations.filter(o => o.type === "search_text" && o.status === "completed").length >= 1);
    const reads = genuineAudit.operations.find(o => o.type === "read_file")!, parses = genuineAudit.operations.find(o => o.type === "parse_file")!;
    assert.ok(reads.questionIds.length && reads.hypothesisIds.length); assert.deepEqual(reads.questionIds, parses.questionIds); assert.deepEqual(reads.hypothesisIds, parses.hypothesisIds);
    assert.deepEqual(genuine.observation.branches.map(b => [b.threshold, b.output]), [["11", "4"], ["46", "10"], ["93", "17"]]); assert.equal(genuine.observation.otherwise.output, "29");
    const cites = [genuine.observation.declaration.citation, ...genuine.observation.branches.flatMap(b => [b.condition, b.thresholdCitation, b.outputCitation]), genuine.observation.otherwise.outputCitation, ...genuine.observation.relevance.context.map(c => c.citation)];
    assert.equal(cites.length, 11); assert.equal(genuineAudit.citationCount, cites.length);
    for (const c of cites) {
      assert.equal(c.source.sourceTextSha256, sourceSha256(bytes)); assert.equal(c.source.sourceBytes, bytes.length); assert.equal(c.source.path, file);
      assert.notEqual(c.source.contentFingerprint, c.source.sourceTextSha256); assert.ok(c.offsets.start >= 0 && c.offsets.end > c.offsets.start && c.offsets.end <= source.length); assert.equal(c.offsets.unit, "utf16_code_units"); assert.equal(c.offsets.endExclusive, true);
      const position = (at: number) => { const lines = source.slice(0, at).split("\n"); return [lines.length, lines.at(-1)!.length + 1]; };
      assert.equal(c.coordinates.unit, "one_based_utf16_columns"); assert.equal(c.coordinates.endExclusive, true);
      assert.deepEqual([c.coordinates.startLine, c.coordinates.startColumn], position(c.offsets.start)); assert.deepEqual([c.coordinates.endLine, c.coordinates.endColumn], position(c.offsets.end));
      assert.equal(c.normalizedSpanSha256, sourceSha256(source.slice(c.offsets.start, c.offsets.end).replaceAll("\r\n", "\n").replaceAll("\r", "\n")));
    }
    const json = JSON.stringify(genuine); assert.ok(!json.includes(repo) && !json.includes("repositoryRoot") && !json.includes("operationRecords") && !json.includes("sourceText\":"));
    assert.ok(Object.isFrozen(genuine) && Object.isFrozen(genuine.observation));
    assert.equal(genuineAudit.phase, "settled"); assert.equal(genuineAudit.leaseClosed, true); assert.equal(genuineAudit.runnerRevoked, true);
    assert.equal(owner.cancel(request), false); assert.equal(owner.close(request), false); await assert.rejects(() => owner.run(request), isError("request_reused"));
    const other = createCommittedSourceObservationCoordinator({ gitExecutable: executable, issuer }); owners.push(other);
    await assert.rejects(() => other.run(request), isError("foreign_request"));
    observations.push({ case: active, envelope: genuine, audit: genuineAudit, citationsVerified: cites.length });
    return { genuine, genuineAudit };
  });
  const { genuine, genuineAudit } = positive;
  assert.ok(genuine.origin && genuine.observation);
  const actual = genuine, display = genuine.observation, origin = genuine.origin;
  await test("missing_issuer_refuses_before_source", () => {
    const absent = createCommittedSourceObservationCoordinator({ gitExecutable: executable }); owners.push(absent);
    assert.throws(() => absent.createRequest(context(), { task }), isError("issuer_required"));
  });
  await test("closed_request_dto_rejects_source_and_report_injection", () => {
    const before = issuerLog.length, ctx = context();
    for (const field of ["repositoryRoot", "relativePath", "commitOid", "blobOid", "snapshotId", "candidate", "facts", "preview", "requestId"]) assert.throws(() => owner.createRequest(ctx, { task, [field]: repo }), isError("invalid_request"));
    assert.equal(issuerLog.length, before);
  });
  await test("unsupported_task_before_issuer_and_source", () => { const before = issuerLog.length; assert.throws(() => owner.createRequest(context(), { task: "Explain the whole application" }), isError("unsupported_task")); assert.equal(issuerLog.length, before); });
  async function refused(name: string, ctx: unknown, reason: string) {
    await test(name, async () => { const h = owner.createRequest(ctx, { task }), result = await owner.run(h), audit = owner.audit(h); audits.push(audit);
      assert.equal(result.status, "unavailable"); assert.equal(result.reason, reason); assert.equal(result.observation, null); assert.equal(audit.runnerExecutions, 0); assert.equal(audit.leaseClosed, true);
      observations.push({ case: name, result, audit }); });
  }
  await refused("missing_trusted_context", {}, "authorization_refused");
  await refused("expired_grant", context("expired"), "authorization_refused");
  await refused("cross_request_grant", context("cross"), "authorization_refused");
  await refused("detached_grant", context("detached"), "authorization_refused");
  await refused("wrong_committed_identity", context("wrong_commit"), "source_refused");
  await refused("wrong_blob_identity", context("wrong_blob"), "source_refused");
  const reuseContext = context("reuse");
  await refused("first_grant_consumption_no_fallback", reuseContext, "source_refused");
  await refused("repeated_grant_consumption", reuseContext, "authorization_refused");
  await test("cancel_before_request_execution", async () => {
    const abort = new AbortController(); abort.abort(); const before = issuerLog.length, h = owner.createRequest(context(), { task }, abort.signal), result = await owner.run(h), audit = owner.audit(h); audits.push(audit);
    assert.equal(result.reason, "cancelled"); assert.equal(result.status, "unavailable"); assert.equal(issuerLog.length, before); assert.equal(audit.source, null);
  });
  await test("cancel_during_owned_acquisition_and_no_late_result", async () => {
    const abort = new AbortController(), h = owner.createRequest(context(), { task }, abort.signal); let done = false;
    const pending = owner.run(h).finally(() => { done = true; });
    await assert.rejects(() => owner.run(h), isError("request_reused"));
    const start = performance.now(); while (!done && (owner.audit(h).source?.processes.active ?? 0) === 0 && performance.now() - start < 1700) await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok((owner.audit(h).source?.processes.active ?? 0) > 0, "inflight_source_process_not_observed"); abort.abort();
    const result = await pending; assert.equal(result.reason, "cancelled"); assert.equal(result.status, "unavailable"); assert.equal(result.observation, null);
    await new Promise(resolve => setTimeout(resolve, 20)); const audit = owner.audit(h); audits.push(audit); assert.equal(audit.phase, "settled"); assert.equal(audit.runnerExecutions, 0); assert.equal(audit.source?.processes.active, 0);
    assert.equal(owner.cancel(h), false); assert.equal(owner.close(h), false); await assert.rejects(() => owner.run(h), isError("request_reused")); observations.push({ case: active, result, audit });
  });
  await test("deadline_expiry_cannot_publish_available", async () => {
    const h = owner.createRequest(context("stall"), { task }), result = await owner.run(h), audit = owner.audit(h); audits.push(audit);
    assert.equal(result.reason, "expired"); assert.equal(result.status, "unavailable"); assert.equal(audit.expired, true); assert.equal(audit.runnerExecutions, 0); assert.ok(Number.isSafeInteger(audit.deadlineMonotonicMs));
    observations.push({ case: active, result, audit, synchronousIssuerNotPreempted: true });
  });
  await test("close_created_double_close_and_use_after_close", async () => { const h = owner.createRequest(context(), { task }); assert.equal(owner.close(h), true); assert.equal(owner.close(h), false); await assert.rejects(() => owner.run(h), isError("request_reused")); audits.push(owner.audit(h)); });
  const objective = parseNumericDecisionDiscoveryObjective(task); assert.ok(objective.status === "accepted");
  // Synthetic DTOs below are PURE VALIDATOR NEGATIVE inputs only. They are never
  // supplied to the coordinator, source adapter, parser or trusted presenter.
  const fake: Extract<NumericDiscoveryPreview, { status: "available" }> = { profile: "numeric_discovery_preview/1", status: "available",
    observation: { task: { originalSha256: actual.taskSha256, normalizedSha256: objective.objective.normalizedRequestSha256, runnerSha256: actual.taskSha256, objectiveId: objective.objective.id, objectiveProfile: "numeric_decision_discovery/1" },
      requestId: actual.requestId, investigationId: genuineAudit.investigationId, snapshotId: display.declaration.citation.source.snapshotId,
      lineage: { factId: "fact_negative_fixture", definitionFactId: "fact_negative_definition", readOperationId: "operation_negative_read", parseOperationId: "operation_negative_parse", extractorId: "numeric-decision-fact-extractor", extractorVersion: "1" },
      declaration: display.declaration, domain: "finite_number", branches: display.branches, otherwise: display.otherwise,
      relevance: { basis: "parsed_declarations_and_committed_same_file_calls", inputRoleTokens: display.relevance.inputRoleTokens, outputRoleTokens: display.relevance.outputRoleTokens, contextIdentifiers: display.relevance.contextIdentifiers, context: [], valuesProvidedByTask: false } },
    inspection: display.inspection, stopReason: actual.stopReason, acceptance: "unaccepted_local_candidate", authority: "none", owner: "not_established", nativeTaskAnswer: "not_established", safeToProject: false, lifecycle: "settled_display_data_only" };
  const sourceContext: PreviewSourceContext = { origin: { profile: "committed_git_source/1", repositoryId: origin.repositoryId, commitOid: origin.commitOid, treeOid: origin.treeOid, blobOid: origin.blobOid, path: origin.path, sourceBytes: origin.sourceBytes, sourceSha256: origin.sourceSha256, worktreeFreshness: origin.worktreeFreshness, scope: origin.scope },
    snapshotId: display.declaration.citation.source.snapshotId, fileId: display.declaration.citation.source.fileId, metadataFingerprint: display.declaration.citation.source.contentFingerprint, sourceText: source, taskSha256: actual.taskSha256, requestId: actual.requestId, investigationId: genuineAudit.investigationId };
  await test("pure_validator_stale_snapshot_and_source_identity", () => {
    assert.equal(verifyNumericPreviewForSource(fake, { ...sourceContext, snapshotId: "snapshot_stale" }), false);
    assert.equal(verifyNumericPreviewForSource(fake, { ...sourceContext, origin: { ...sourceContext.origin, sourceSha256: "0".repeat(64) } }), false);
    assert.equal(verifyNumericPreviewForSource(fake, { ...sourceContext, origin: { ...sourceContext.origin, blobOid: "0".repeat(40) } }), false);
    assert.equal(verifyNumericPreviewForSource(fake, { ...sourceContext, requestId: "request_foreign" }), false);
  });
  await test("pure_validator_forged_offsets_coordinates_and_span_hash", () => {
    const d = fake.observation.declaration, c = d.citation;
    assert.equal(verifyNumericPreviewForSource({ ...fake, observation: { ...fake.observation, declaration: { ...d, citation: { ...c, offsets: { ...c.offsets, end: source.length + 100 } } } } }, sourceContext), false);
    assert.equal(verifyNumericPreviewForSource({ ...fake, observation: { ...fake.observation, declaration: { ...d, citation: { ...c, normalizedSpanSha256: "0".repeat(64) } } } }, sourceContext), false);
    assert.equal(verifyNumericPreviewForSource({ ...fake, observation: { ...fake.observation, declaration: { ...d, citation: { ...c, coordinates: { ...c.coordinates, startLine: 1, startColumn: c.offsets.start + 1 } } } } }, sourceContext), false);
  });
  await test("strict_display_schema_no_internal_report_or_authority_injection", () => {
    assert.equal(validateCommittedSourceObservationEnvelope({ ...actual, investigation: { facts: [] } }), false);
    assert.equal(validateCommittedSourceObservationEnvelope({ ...actual, sourceLease: {} }), false);
    assert.equal(validateCommittedSourceObservationEnvelope({ ...actual, safeToProject: true }), false);
    assert.equal(validateCommittedSourceObservationEnvelope({ ...actual, origin: { ...origin, repositoryRoot: repo } }), false);
    assert.equal(validateCommittedSourceObservationEnvelope({ ...actual, origin: { ...origin, sourceSha256: "0".repeat(64) } }), false);
    const malformed = Object.create(null); Object.defineProperty(malformed, "profile", { enumerable: true, get() { throw new Error("getter_must_not_run"); } });
    assert.equal(validateCommittedSourceObservationEnvelope(malformed), false);
  });
  await test("bounded_serialization_excess_size", () => {
    const size = Buffer.byteLength(JSON.stringify(actual)); assert.ok(size < COMMITTED_OBSERVATION_MAX_BYTES);
    assert.equal(validateCommittedSourceObservationEnvelope(actual, size - 1), false);
    assert.equal(validateCommittedSourceObservationEnvelope({ ...actual, observation: { ...display, declaration: { ...display.declaration, identifier: "x".repeat(COMMITTED_OBSERVATION_MAX_BYTES + 1) } } }), false);
  });
  await test("all_request_lifetimes_settled_and_no_live_resources", () => {
    for (const a of audits) { assert.equal(a.phase, "settled"); assert.equal(a.leaseClosed, true); assert.equal(a.runnerRevoked, true);
      if (a.source) { assert.equal(a.source.processes.active, 0); assert.equal(a.source.processes.opened, a.source.processes.closed); assert.equal(a.source.acquired, a.source.released); assert.ok(a.source.processes.records.every(r => r.closeObserved)); } }
    assert.equal(audits.reduce((n, a) => n + a.runnerExecutions, 0), 1);
  });
  await fs.writeFile(path.join(output, "fixture-processes.json"), JSON.stringify(fixtureProcesses, null, 2), { flag: "wx" });
  await fs.writeFile(path.join(output, "S11-C2-A-FOCUSED-QUALIFICATION.json"), JSON.stringify({ status: "PASS", checks, observations, audits, fixtureRoot: root, fixtureSource: { commit, tree, blob, path: file, bytes: bytes.length, sha256: sourceSha256(bytes) },
    issuerLog, CE2Executions: audits.reduce((n, a) => n + a.runnerExecutions, 0), retries: 0, productionAuthorization: "NOT_IMPLEMENTED", trustedOfflineFixtureIssuerOnly: true,
    warning: "SEARCH_PURPOSE_REFUSAL_ORIGIN_NOT_OBSERVED" }, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ marker: "S11C2A_COORDINATOR_PASS", groups: checks.length, CE2Executions: 1, preview: "available", fixtureOnly: true }));
}
main().catch(async error => {
  if (evidence) await fs.writeFile(path.join(evidence, "S11-C2-A-FOCUSED-QUALIFICATION.json"), JSON.stringify({ status: "FAIL", active, checks, observations, audits, fixtureProcesses,
    firstFailure: { code: error?.code ?? error?.message, stack: error?.stack }, retries: 0 }, null, 2), { flag: "wx" });
  console.error(error); process.exitCode = 1;
});
