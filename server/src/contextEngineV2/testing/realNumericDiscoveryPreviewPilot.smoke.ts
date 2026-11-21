import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openScopedRealSource } from "./scopedRealSourceSnapshot.js";
import { createNumericDiscoveryPreviewRunner } from "../assembly/numericDiscoveryPreviewRunner.js";
import { parseNumericDecisionDiscoveryObjective } from "../application/numericDecisionDiscoveryObjective.js";
import type { NumericDiscoveryCitation } from "../application/numericDiscoveryPreview.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";

const TASK = "Locate the source-backed function that maps numeric loading progress to a stage index, and identify its ordered threshold comparisons and numeric return values.";
const SOURCE = "apps/desktop/renderer/src/components/ui/LoadingOverlay.tsx";
const SOURCE_SHA256 = "b9ce9226a699d49787b8e6f0e69e11f4cf0ba598aa7cdf6661bc62ea4bb565d3";
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function emit(prefix: string, value: unknown) {
  const line = prefix + " " + JSON.stringify(value) + "\n";
  assert.ok(Buffer.byteLength(line, "utf8") <= 262144, "real_preview_evidence_limit");
  process.stdout.write(line);
}

/** This entrypoint requires the separately authenticated Windows controller
 * holding non-reparse path-chain handles denying write/delete sharing. The
 * environment marker is coordination metadata, NOT a security capability.
 * The external oracle is never passed to this program or the Runner. */
async function main() {
  assert.equal(sha(TASK), "e4993dc458b930c6a2dcfaf19a6d03a6fb3f58feb93c7d306d9c6e3b9232726a");
  const objective = parseNumericDecisionDiscoveryObjective(TASK); assert.ok(objective.status === "accepted");
  assert.equal(objective.objective.originalRequest, TASK);
  assert.equal(objective.objective.required.thresholdValues, "unknown"); assert.equal(objective.objective.required.outputValues, "unknown");
  assert.ok(!("semantics" in objective.objective)); assert.ok(!/\d/u.test(TASK));
  assert.equal(process.platform, "win32"); assert.equal(process.env.CE2_REAL_SOURCE_NATIVE_CHAIN_GUARDED, "1");
  const abort = new AbortController(); let closed = false, requestDeadline: number | undefined;
  const clock = { nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) };
  const cancelled = () => closed || abort.signal.aborted || (requestDeadline !== undefined && clock.monotonicMs() >= requestDeadline);
  const physical = await openScopedRealSource({ root: fileURLToPath(new URL("../../../../", import.meta.url)), relativePath: SOURCE,
    expectedByteSha256: SOURCE_SHA256, expectedNativeFileId: process.env.CE2_REAL_SOURCE_NATIVE_FILE_ID ?? "",
    cancellation: { isCancellationRequested: cancelled }, signal: abort.signal, nowIso: clock.nowIso });
  let runner: ReturnType<typeof createNumericDiscoveryPreviewRunner> | undefined;
  try {
    emit("REAL_NUMERIC_PREVIEW_SNAPSHOT", { snapshot: physical.snapshot, source: physical.audit(), taskSha256: sha(TASK),
      objective: { profile: objective.objective.profile, id: objective.objective.id, required: objective.objective.required,
        inputRoles: objective.objective.inputRoleTokens, outputRoles: objective.objective.outputRoleTokens },
      coverage: "One expressly permitted physical file, NOT whole repository" });
    const policy = DEFAULT_TASK_PACK_PRIMARY_POLICY;
    assert.equal(policy.timeoutMs, 1750); assert.equal(policy.budget.maxWallTimeMs, 1500);
    const execution = createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: "general", plannerMode: "deterministic" });
    const started = clock.monotonicMs(); requestDeadline = started + policy.timeoutMs;
    const input: InvestigationRunnerInput = { investigationId: `real_preview_${sha(physical.snapshot.id + TASK).slice(0, 24)}` as InvestigationRunnerInput["investigationId"],
      snapshot: physical.snapshot, purpose: "implementation_context", request: {
        requestId: `real_preview_request_${sha(physical.snapshot.id + TASK).slice(0, 24)}` as NonNullable<InvestigationRunnerInput["request"]>["requestId"],
        projectId: physical.snapshot.projectId, task: { normalizedTask: TASK }, snapshot: physical.snapshot, purpose: "implementation_context",
        explicitTargets: [], negativeConstraints: [], budget: policy.budget },
      questions: [], claims: [], hypotheses: [], facts: [], entities: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [], operationCandidates: [],
      budget: policy.budget, plannerPolicy: execution.plannerPolicy, deadlineMonotonicMs: requestDeadline };
    const presenter = createNumericDiscoveryPreviewRunner({ clock, cancellation: { isCancellationRequested: cancelled },
      repositoryReader: physical.reader, repositorySearch: physical.search, signal: abort.signal });
    runner = presenter;
    const returned = await presenter.run(input, TASK), preview = returned.preview, report = returned.observation;
    const requestElapsedMs = clock.monotonicMs() - started;
    // Preserve the actual public output even when the presenter abstains.
    emit("REAL_NUMERIC_PREVIEW_PAYLOAD", preview);
    const verified = await physical.verifyBytes(), descriptor = physical.snapshot.files[0]!;
    const result = report?.investigation;
    const failures: string[] = [], citationResults: object[] = [];
    const check = (ok: boolean, reason: string) => { if (!ok && failures.length < 64) failures.push(reason); return ok; };
    const coordinate = (offset: number) => {
      const lines = verified.slice(0, offset).split("\n");
      return { line: lines.length, column: lines[lines.length - 1]!.length + 1 };
    };
    const offset = (line: number, column: number) => {
      if (!Number.isSafeInteger(line) || !Number.isSafeInteger(column) || line < 1 || column < 1) return -1;
      let at = 0, current = 1;
      while (current < line) { const next = verified.indexOf("\n", at); if (next < 0) return -1; at = next + 1; current += 1; }
      const next = verified.indexOf("\n", at), value = at + column - 1;
      return value <= (next < 0 ? verified.length : next) ? value : -1;
    };
    const citation = (label: string, value: NumericDiscoveryCitation, expectedRange: Readonly<{ start: number; end: number }>, literal?: string) => {
      const range = value.offsets, point = value.coordinates;
      let valid = Number.isSafeInteger(range.start) && Number.isSafeInteger(range.end) && range.start >= 0 && range.end > range.start && range.end <= verified.length;
      valid = valid && range.unit === "utf16_code_units" && range.endExclusive && point.unit === "one_based_utf16_columns" && point.endExclusive &&
        range.start === expectedRange.start && range.end === expectedRange.end &&
        offset(point.startLine, point.startColumn) === range.start && offset(point.endLine, point.endColumn) === range.end;
      if (valid) {
        const a = coordinate(range.start), b = coordinate(range.end);
        valid = a.line === point.startLine && a.column === point.startColumn && b.line === point.endLine && b.column === point.endColumn &&
          value.normalizedSpanSha256 === sha(verified.slice(range.start, range.end).replaceAll("\r\n", "\n").replaceAll("\r", "\n")) &&
          (literal === undefined || verified.slice(range.start, range.end) === literal);
      }
      valid = valid && value.source.snapshotId === physical.snapshot.id && value.source.fileId === descriptor.id && value.source.path === SOURCE &&
        value.source.contentFingerprint === descriptor.contentFingerprint && value.source.sourceTextSha256 === sha(verified) &&
        value.source.sourceTextSha256 === SOURCE_SHA256 && value.source.sourceBytes === Buffer.byteLength(verified);
      check(valid, "citation_" + label);
      citationResults.push({ label, valid, offsets: range, coordinates: point, normalizedSpanSha256: value.normalizedSpanSha256 });
    };
    const checks: Record<string, boolean> = {
      previewAvailable: check(preview.status === "available", "preview_unavailable"),
      ownedReport: check(report !== null, "owned_report_unavailable"),
      deadline: check(requestElapsedMs < 1750 && !cancelled(), "request_deadline"),
      actualBytes: check(sha(verified) === SOURCE_SHA256 && Buffer.byteLength(verified) === 6679, "source_bytes"),
    };
    const numericFacts = result?.facts.filter((fact) => fact.predicate === "numeric_decision_return/1") ?? [];
    const numericIds = new Set(numericFacts.map((fact) => fact.id));
    const numericEvidence = result?.evidence.filter((e) => e.factIds.some((id) => numericIds.has(id))) ?? [];
    const evidenceIds = new Set(numericEvidence.map((e) => e.id));
    if (result && report) {
      checks.numericAuthority = check(numericFacts.length > 0 && numericEvidence.every((e) => e.role === "context_only" && e.claimId === undefined) &&
        numericFacts.every((fact) => numericEvidence.some((e) => e.factIds.includes(fact.id))) &&
        result.claims.every((claim) => claim.derivation.inputFactIds.every((id) => !numericIds.has(id)) && claim.supportingEvidenceIds.every((id) => !evidenceIds.has(id))) &&
        result.hypotheses.every((h) => h.supportingEvidenceIds.every((id) => !evidenceIds.has(id))), "numeric_authority");
      checks.nativeRestrictions = check(result.safeToProject === false && result.stop.safeToProject === false &&
        result.claims.filter((claim) => claim.type === "implementation_owner").every((claim) => claim.status !== "supported") &&
        result.questions.every((q) => q.status !== "answered") && result.findings.every((f) => f.status !== "confirmed"), "native_restrictions");
      checks.closedAdmission = check(report.closed && report.parserRevoked && report.candidates.every((c) => !presenter.isLiveCandidate(c)), "admission_not_closed");
      const usage = result.budgetState.usage;
      checks.budgets = check(usage.operations <= 20 && usage.fileReads <= 8 && usage.fileBytes <= 512000 && usage.parsedFiles <= 7 &&
        usage.relationshipHops <= 12 && usage.plannerRounds <= 10 && usage.wallTimeMs < 1500 && execution.plannerPolicy.maxOperationsPerRound === 1, "work_budget");
      const reads = result.operationRecords.filter((r) => r.operation.type === "read_file" && r.status === "completed");
      const parses = result.operationRecords.filter((r) => r.operation.type === "parse_file" && r.status === "completed");
      const completedRead = reads[0], completedParse = parses[0];
      checks.physicalReadParse = check(reads.length === 1 && parses.length === 1 && physical.audit().runnerReads.length === 1 &&
        completedRead?.operation.type === "read_file" && completedParse?.operation.type === "parse_file" &&
        completedRead.operation.path === SOURCE && completedParse.operation.path === SOURCE && completedRead.actualCost?.fileBytes === Buffer.byteLength(verified) &&
        completedRead.actualCost.fileReads === 1 && completedParse.actualCost?.fileBytes === 0 && completedParse.actualCost.fileReads === 0 && completedParse.actualCost.parsedFiles === 1 &&
        report.parserCalls === 1 && report.navigation?.astParses === 1, "physical_read_parse");
      if (preview.status === "available") {
        const o = preview.observation, candidate = report.candidates[0];
        checks.candidate = check(report.candidates.length === 1 && !!candidate, "unique_candidate_missing");
        if (candidate) {
          checks.identity = check(o.requestId === input.request!.requestId && o.investigationId === result.investigationId && o.snapshotId === physical.snapshot.id &&
            o.task.objectiveId === objective.objective.id && o.task.objectiveProfile === objective.objective.profile && o.task.originalSha256 === sha(TASK) &&
            o.task.normalizedSha256 === objective.objective.normalizedRequestSha256 && o.task.runnerSha256 === sha(TASK) &&
            candidate.requestId === o.requestId && candidate.investigationId === o.investigationId && candidate.snapshotId === o.snapshotId &&
            o.lineage.factId === candidate.factId && o.lineage.definitionFactId === candidate.definitionFactId &&
            o.lineage.readOperationId === candidate.readOperationId && o.lineage.parseOperationId === candidate.parseOperationId &&
            o.declaration.identifier === candidate.discovery.functionIdentifier && o.declaration.parameterIdentifier === candidate.discovery.parameterIdentifier &&
            candidate.source.contentFingerprint === descriptor.contentFingerprint && candidate.source.sourceTextSha256 === sha(verified) &&
            descriptor.contentFingerprint !== sha(verified) && descriptor.contentFingerprint !== "sha256:" + sha(verified), "preview_identity");
          checks.scope = check(preview.inspection.scope === "one_admitted_source_file" && preview.inspection.admittedFiles === 1 && preview.inspection.fullyParsedFiles === 1 &&
            preview.inspection.uniqueness === "supported_matches_in_this_file_only" && preview.inspection.wholeRepositoryCoverage === "not_established" &&
            preview.inspection.otherImplementations === "not_excluded" && preview.inspection.unsupportedSourceForms === "not_excluded" && preview.stopReason === result.stop.reason, "scope_or_stop");
          checks.previewAuthority = check(preview.authority === "none" && preview.acceptance === "unaccepted_local_candidate" && preview.owner === "not_established" &&
            preview.nativeTaskAnswer === "not_established" && preview.safeToProject === false && preview.lifecycle === "settled_display_data_only" &&
            candidate.authority === "none" && candidate.acceptance === "unaccepted_local_candidate" && candidate.owner === "not_established" &&
            !presenter.isLiveCandidate(preview) && Object.isFrozen(preview) && Object.isFrozen(o.branches), "preview_authority");
          const record = result.operationRecords.find((r) => r.operation.id === candidate.parseOperationId && r.status === "completed" && r.operation.type === "parse_file");
          const read = result.operationRecords.find((r) => r.operation.id === candidate.readOperationId && r.status === "completed" && r.operation.type === "read_file");
          const commit = result.trace.filter((event) => event.type === "atomic_commit" && event.operationId === candidate.parseOperationId && event.status === "committed");
          const contextIds = o.relevance.context.map((fact) => fact.factId);
          checks.commitLineage = check(!!record && !!read && result.operationRecords.indexOf(read) < result.operationRecords.indexOf(record) && commit.length === 1 &&
            [candidate.factId, candidate.definitionFactId, ...candidate.discovery.contextFactIds].every((id) =>
              record.producedFactIds.some((factId) => factId === id) && commit[0]!.type === "atomic_commit" && commit[0]!.factIds.some((factId) => factId === id) &&
              result.facts.some((fact) => fact.id === id && fact.provenance.operationId === record.operation.id && fact.source.kind === "source_span" &&
                fact.source.snapshotId === physical.snapshot.id && fact.source.fileId === descriptor.id && fact.source.contentFingerprint === descriptor.contentFingerprint)) &&
            JSON.stringify([...contextIds].sort()) === JSON.stringify([...candidate.discovery.contextFactIds].sort()), "atomic_fact_lineage");
          citation("declaration", o.declaration.citation, candidate.ranges.function);
          check(o.branches.length === candidate.ranges.branches.length && o.branches.length === candidate.semantics.branches.length, "branch_count");
          o.branches.forEach((branch, index) => {
            const range = candidate.ranges.branches[index], semantics = candidate.semantics.branches[index];
            if (!range || !semantics) { check(false, "branch_range_missing"); return; }
            check(branch.ordinal === index + 1 && branch.comparator === "<" && branch.threshold === semantics.upperExclusive && branch.output === semantics.output &&
              verified.slice(range.condition.start, range.condition.end).replace(/\s+/gu, "") === o.declaration.parameterIdentifier + "<" + branch.threshold, "branch_semantics");
            citation(`condition_${index}`, branch.condition, range.condition);
            citation(`threshold_${index}`, branch.thresholdCitation, range.threshold, branch.threshold);
            citation(`output_${index}`, branch.outputCitation, range.returnValue, branch.output);
            check(/\breturn\s*$/u.test(verified.slice(0, range.returnValue.start)), "branch_return_context");
          });
          citation("otherwise_output", o.otherwise.outputCitation, candidate.ranges.otherwise, candidate.semantics.otherwise);
          check(o.otherwise.output === candidate.semantics.otherwise && /\breturn\s*$/u.test(verified.slice(0, candidate.ranges.otherwise.start)), "otherwise_return_context");
          o.relevance.context.forEach((context) => {
            const fact = result.facts.find((f) => f.id === context.factId);
            if (!fact || fact.source.kind !== "source_span") { check(false, "context_fact_missing"); return; }
            const span = fact.source;
            citation("context_" + fact.id, context.citation, { start: offset(span.startLine, span.startColumn), end: offset(span.endLine, span.endColumn) });
            check(context.predicate === fact.predicate && context.citation.normalizedSpanSha256 === span.excerptHash?.slice(7), "context_fact_citation");
          });
          checks.relevance = check(o.relevance.valuesProvidedByTask === false &&
            JSON.stringify(o.relevance.inputRoleTokens) === JSON.stringify(objective.objective.inputRoleTokens) &&
            JSON.stringify(o.relevance.outputRoleTokens) === JSON.stringify(objective.objective.outputRoleTokens) && o.relevance.context.length > 0, "role_relevance");
        }
      }
    }
    const elapsedBeforeCleanupMs = clock.monotonicMs() - started;
    check(elapsedBeforeCleanupMs < 1750 && !cancelled(), "verification_deadline");
    presenter.revoke(); await physical.close(); closed = true; abort.abort();
    checks.filesystemClosed = check(physical.audit().closed && closed && abort.signal.aborted, "filesystem_cleanup");
    checks.noUnauthorizedReads = check(physical.audit().refusals.length === 0 && physical.audit().runnerReads.every((r) => r.operationRequest.path === SOURCE), "unauthorized_read");
    checks.citations = !failures.some((reason) => reason.startsWith("citation_"));
    const relevantIds = new Set(report?.candidates.flatMap((c) => [c.factId, c.definitionFactId, ...c.discovery.contextFactIds]) ?? []);
    emit("REAL_NUMERIC_PREVIEW_OBSERVATION", { taskSha256: sha(TASK), snapshotId: physical.snapshot.id,
      investigationId: result?.investigationId ?? "NOT_OBSERVED", requestId: input.request!.requestId,
      candidates: report?.candidates ?? "NOT_OBSERVED", refusals: report?.refusals ?? "NOT_OBSERVED", numericFacts, numericEvidence,
      committedRelevantFacts: result?.facts.filter((fact) => relevantIds.has(fact.id)) ?? "NOT_OBSERVED",
      operationRecords: result?.operationRecords.map((r) => ({ id: r.operation.id, key: r.operation.deduplicationKey, type: r.operation.type,
        path: "path" in r.operation ? r.operation.path : null, querySha256: "query" in r.operation ? sha(r.operation.query) : null,
        questionIds: r.operation.questionIds, hypothesisIds: r.operation.hypothesisIds, status: r.status, actualCost: r.actualCost, producedFactIds: r.producedFactIds })) ?? "NOT_OBSERVED",
      trace: result?.trace.filter((event) => ["seed_interpreted", "planner_proposal_synthesized", "operation_selected", "atomic_commit", "operation_completed"].includes(event.type)) ?? "NOT_OBSERVED",
      questions: result?.questions.map((q) => ({ id: q.id, category: q.category, status: q.status })) ?? "NOT_OBSERVED",
      hypotheses: result?.hypotheses.map((h) => ({ id: h.id, claimId: h.claimId, status: h.status, supportingEvidenceIds: h.supportingEvidenceIds })) ?? "NOT_OBSERVED",
      claims: result?.claims.map((c) => ({ id: c.id, type: c.type, status: c.status, derivation: c.derivation })) ?? "NOT_OBSERVED",
      findings: result?.findings.map((f) => ({ id: f.id, status: f.status })) ?? "NOT_OBSERVED",
      safeToProject: result?.safeToProject ?? "NOT_OBSERVED", parserCalls: report?.parserCalls ?? "NOT_OBSERVED", navigation: report?.navigation ?? "NOT_OBSERVED",
      budget: result?.budgetState ?? "NOT_OBSERVED", stop: result?.stop ?? "NOT_OBSERVED", requestElapsedMs, elapsedBeforeCleanupMs,
      closed: report?.closed ?? "NOT_OBSERVED", parserRevoked: report?.parserRevoked ?? "NOT_OBSERVED",
      requestCleanup: { closed, signalAborted: abort.signal.aborted }, filesystem: physical.audit(), citationResults, checks, failures });
    assert.ok(preview.status === "available", "real_preview_unavailable");
    assert.ok(failures.length === 0 && Object.values(checks).every(Boolean), "real_preview_verification_failed");
    process.stdout.write("real_numeric_discovery_preview_pilot_complete\n");
  } finally { runner?.revoke(); await physical.close(); closed = true; abort.abort(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (!process.argv.includes("--separately-authorized-real-numeric-discovery-preview-pilot")) { process.stderr.write("real_numeric_preview_not_authorized\n"); process.exitCode = 1; }
  else main().catch((error: unknown) => { process.stderr.write("REAL_NUMERIC_PREVIEW_FAILURE " + JSON.stringify({
    name: error instanceof Error ? error.name : "non_error", message: error instanceof Error ? error.message.slice(0, 600) : "NOT_OBSERVED",
    frame: error instanceof Error ? error.stack?.match(/realNumericDiscoveryPreviewPilot\.smoke\.ts:\d+:\d+/u)?.[0] ?? "NOT_OBSERVED" : "NOT_OBSERVED" }) + "\n"); process.exitCode = 1; });
}
