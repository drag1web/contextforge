import { randomUUID } from "node:crypto";
import { createCommittedGitSourceAdapter, type CommittedGitSourceLease } from "../adapters/committedGit/committedGitSourceAdapter.js";
import { CommittedSourceError, sourceSha256, type AuditedGitExecutable, type CommittedGitSelection } from "../adapters/committedGit/committedGitObjects.js";
import { parseNumericDecisionDiscoveryObjective } from "../application/numericDecisionDiscoveryObjective.js";
import { createNumericDiscoveryPreviewRunner } from "./numericDiscoveryPreviewRunner.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY as policy } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { NumericDiscoveryCitation } from "../application/numericDiscoveryPreview.js";
import { closedObservationRecord, verifyNumericPreviewForSource, validateCommittedSourceObservationEnvelope, OBSERVATION_WARNING,
  type CommittedSourceObservationEnvelope, type DisplayCommittedOrigin, type DisplayNumericObservation, type ObservationUnavailableReason } from "../application/committedSourceObservationEnvelope.js";

export interface BackendObservationAuthorizationRequest { readonly requestId: string; readonly taskSha256: string; readonly deadlineMonotonicMs: number; readonly signal: AbortSignal }
export interface BackendObservationSelection {
  readonly projectId: string;
  readonly expiresMonotonicMs: number;
  readonly selection: CommittedGitSelection & { readonly expectedBlobOid: string };
}
/** Trusted backend dependency ONLY. No production application issuer exists.
 * authorize must authenticate the backend context; consume must atomically bind
 * a genuine opaque grant to this exact request and consume it once. Both are
 * synchronous, bounded local decisions, not uninterruptible network promises.
 * A callback/interface, project/OID or arbitrary route does NOT establish trust.
 * The offline qualification supplies a private fixture issuer, never a fallback. */
export interface TrustedBackendObservationIssuer {
  authorize(context: unknown, request: BackendObservationAuthorizationRequest): object | null;
  consume(grant: object, request: BackendObservationAuthorizationRequest): BackendObservationSelection | null;
}
export interface InternalObservationRequest { readonly requestId: string }
export class ObservationCoordinatorError extends Error {
  constructor(readonly code: "issuer_required" | "invalid_request" | "unsupported_task" | "foreign_request" | "request_reused") { super(code); this.name = "ObservationCoordinatorError"; }
}
type Phase = "created" | "authorizing" | "acquiring" | "investigating" | "validating" | "settling" | "settled";
type Adapter = ReturnType<typeof createCommittedGitSourceAdapter>;
interface State {
  readonly requestId: string; readonly investigationId: string; originalTask: string; readonly taskSha256: string;
  context: unknown; readonly externalSignal: AbortSignal | undefined; readonly controller: AbortController;
  phase: Phase; cancelled: boolean; expired: boolean; deadline: number;
  adapter?: Adapter; leaseClosed: boolean; runnerRevoked: boolean; runnerExecutions: number;
  sourceAudit: ReturnType<Adapter["audit"]> | null;
  parserRevoked: boolean | null; candidateCount: number | null; citationCount: number; atomicSourceCommit: boolean;
  operations: { id: string; type: string; status: string; questionIds: string[]; hypothesisIds: string[] }[];
  outcome: "available" | "unavailable" | null;
}
function freeze<T>(value: T): T { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
function citation(c: NumericDiscoveryCitation): NumericDiscoveryCitation {
  return { source: { snapshotId: c.source.snapshotId, fileId: c.source.fileId, path: c.source.path, contentFingerprint: c.source.contentFingerprint, sourceTextSha256: c.source.sourceTextSha256, sourceBytes: c.source.sourceBytes },
    offsets: { unit: c.offsets.unit, start: c.offsets.start, end: c.offsets.end, endExclusive: c.offsets.endExclusive },
    coordinates: { unit: c.coordinates.unit, startLine: c.coordinates.startLine, startColumn: c.coordinates.startColumn, endLine: c.coordinates.endLine, endColumn: c.coordinates.endColumn, endExclusive: c.coordinates.endExclusive }, normalizedSpanSha256: c.normalizedSpanSha256 };
}
function envelope(state: State, origin: DisplayCommittedOrigin | null, observation: DisplayNumericObservation | null, reason: ObservationUnavailableReason | null, stopReason: string): CommittedSourceObservationEnvelope {
  const result: CommittedSourceObservationEnvelope = { profile: "committed_source_observation/1", requestId: state.requestId, taskSha256: state.taskSha256,
    status: observation ? "available" : "unavailable", reason, origin, observation, stopReason, incomplete: true,
    acceptance: "unaccepted_local_candidate", authority: "none", owner: "not_established", nativeTaskAnswer: "not_established", safeToProject: false,
    lifecycle: "settled_display_data_only", warning: OBSERVATION_WARNING };
  return freeze(result);
}
function selection(value: unknown): BackendObservationSelection | null {
  const r = closedObservationRecord(value, ["projectId", "expiresMonotonicMs", "selection"]);
  const s = r && closedObservationRecord(r.selection, ["repositoryId", "repositoryRoot", "commitOid", "treeOid", "relativePath", "expectedBlobOid"]);
  if (!r || !s || typeof r.projectId !== "string" || !/^[A-Za-z0-9_.-]{1,128}$/u.test(r.projectId) || typeof r.expiresMonotonicMs !== "number" || !Number.isSafeInteger(r.expiresMonotonicMs) ||
    typeof s.repositoryId !== "string" || typeof s.repositoryRoot !== "string" || typeof s.relativePath !== "string" || typeof s.commitOid !== "string" || !/^[a-f0-9]{40}$/u.test(s.commitOid) || typeof s.treeOid !== "string" || !/^[a-f0-9]{40}$/u.test(s.treeOid) || typeof s.expectedBlobOid !== "string" || !/^[a-f0-9]{40}$/u.test(s.expectedBlobOid)) return null;
  return { projectId: r.projectId, expiresMonotonicMs: r.expiresMonotonicMs,
    selection: { repositoryId: s.repositoryId, repositoryRoot: s.repositoryRoot, commitOid: s.commitOid, treeOid: s.treeOid, relativePath: s.relativePath, expectedBlobOid: s.expectedBlobOid } };
}

/** No route/default registration. Only real source + real owned Preview Runner.
 * Request DTO is closed to {task}; neither source grants nor Preview DTOs are inputs. */
export function createCommittedSourceObservationCoordinator(options: { readonly gitExecutable: AuditedGitExecutable; readonly issuer?: TrustedBackendObservationIssuer }) {
  const executable = Object.freeze({ path: options.gitExecutable.path, sha256: options.gitExecutable.sha256 });
  const issuer = options.issuer;
  const authorize = issuer && typeof issuer.authorize === "function" ? issuer.authorize.bind(issuer) : undefined;
  const consume = issuer && typeof issuer.consume === "function" ? issuer.consume.bind(issuer) : undefined;
  const states = new WeakMap<InternalObservationRequest, State>(), consumed = new WeakSet<object>();
  const get = (handle: InternalObservationRequest): State => { const state = states.get(handle); if (!state) throw new ObservationCoordinatorError("foreign_request"); return state; };
  return Object.freeze({
    createRequest(context: unknown, dto: unknown, externalSignal?: AbortSignal): InternalObservationRequest {
      if (!authorize || !consume) throw new ObservationCoordinatorError("issuer_required");
      const r = closedObservationRecord(dto, ["task"]);
      if (!r || typeof r.task !== "string" || (externalSignal !== undefined && !(externalSignal instanceof AbortSignal))) throw new ObservationCoordinatorError("invalid_request");
      if (parseNumericDecisionDiscoveryObjective(r.task).status !== "accepted") throw new ObservationCoordinatorError("unsupported_task");
      const uuid = randomUUID(), requestId = `request_${uuid}`, handle = Object.freeze({ requestId });
      states.set(handle, { requestId, investigationId: `investigation_${uuid}`, originalTask: r.task, taskSha256: sourceSha256(r.task), context,
        externalSignal, controller: new AbortController(), phase: "created", cancelled: false, expired: false, deadline: 0,
        sourceAudit: null, leaseClosed: true, runnerRevoked: true, runnerExecutions: 0, parserRevoked: null, candidateCount: null, citationCount: 0, atomicSourceCommit: false, operations: [], outcome: null });
      return handle;
    },
    cancel(handle: InternalObservationRequest): boolean { const s = get(handle); if (s.phase === "settled" || s.cancelled) return false; s.cancelled = true; s.controller.abort(); return true; },
    close(handle: InternalObservationRequest): boolean { const s = get(handle); if (s.phase === "settled") return false; s.cancelled = true; s.controller.abort(); if (s.phase === "created") { s.phase = "settled"; s.context = undefined; s.originalTask = ""; } return true; },
    async run(handle: InternalObservationRequest): Promise<CommittedSourceObservationEnvelope> {
      const s = get(handle); if (s.phase !== "created") throw new ObservationCoordinatorError("request_reused");
      s.phase = "authorizing"; s.deadline = Math.floor(performance.now()) + policy.timeoutMs;
      let timer: ReturnType<typeof setTimeout> | undefined, lease: CommittedGitSourceLease | undefined, runner: ReturnType<typeof createNumericDiscoveryPreviewRunner> | undefined;
      let origin: DisplayCommittedOrigin | null = null, result: CommittedSourceObservationEnvelope | undefined, verifiedText: string | undefined;
      const abortExternal = () => { s.cancelled = true; s.controller.abort(); };
      const active = () => {
        if (s.externalSignal?.aborted) abortExternal();
        if (s.cancelled) throw new Error("cancelled");
        if (Math.floor(performance.now()) >= s.deadline) { s.expired = true; s.controller.abort(); throw new Error("expired"); }
      };
      const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { s.expired = true; s.controller.abort(); }, Math.max(1, s.deadline - Math.floor(performance.now()))); };
      try {
        s.externalSignal?.addEventListener("abort", abortExternal, { once: true }); schedule(); active();
        if (!authorize || !consume) throw new Error("authorization_refused");
        const descriptor: BackendObservationAuthorizationRequest = Object.freeze({ requestId: s.requestId, taskSha256: s.taskSha256, deadlineMonotonicMs: s.deadline, signal: s.controller.signal });
        const grant = authorize(s.context, descriptor); active();
        if (!grant || !closedObservationRecord(grant, []) || consumed.has(grant)) throw new Error("authorization_refused");
        consumed.add(grant);
        const approved = selection(consume(grant, descriptor)); active();
        if (!approved || approved.expiresMonotonicMs <= Math.floor(performance.now())) throw new Error("authorization_refused");
        s.deadline = Math.min(s.deadline, approved.expiresMonotonicMs); schedule();
        s.phase = "acquiring";
        s.adapter = createCommittedGitSourceAdapter({ gitExecutable: executable, selectSource: id => { if (id !== s.requestId) throw new Error("source_refused"); return approved.selection; } });
        lease = await s.adapter.open(s.adapter.bind({ requestId: s.requestId, signal: s.controller.signal, deadlineMonotonicMs: s.deadline, maxSourceBytes: 32768, maxReads: 4 }));
        s.leaseClosed = false; active();
        const bytes = lease.readExact(); verifiedText = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        const source = lease.origin, file = lease.snapshot.files[0];
        if (!file || lease.snapshot.files.length !== 1 || source.commitOid !== approved.selection.commitOid || source.treeOid !== approved.selection.treeOid || source.blobOid !== approved.selection.expectedBlobOid || source.path !== approved.selection.relativePath || source.repositoryId !== approved.selection.repositoryId || source.sourceSha256 !== sourceSha256(bytes) || source.sourceBytes !== bytes.length || file.normalizedPath !== source.path || file.sizeBytes !== bytes.length) throw new Error("source_refused");
        origin = { projectId: approved.projectId, repositoryId: source.repositoryId, commitOid: source.commitOid, treeOid: source.treeOid, blobOid: source.blobOid, path: source.path, sourceBytes: source.sourceBytes, sourceSha256: source.sourceSha256, scope: source.scope, worktreeFreshness: source.worktreeFreshness };
        const clock = { nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) };
        const intent = buildPureDeterministicTaskIntentFallback({ rawTask: s.originalTask, taskType: "review", projectTree: [source.path] });
        const execution = createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" });
        const input: InvestigationRunnerInput = { investigationId: s.investigationId as InvestigationRunnerInput["investigationId"], snapshot: lease.snapshot, purpose: "implementation_context",
          request: { requestId: s.requestId as NonNullable<InvestigationRunnerInput["request"]>["requestId"], projectId: lease.snapshot.projectId, task: { normalizedTask: s.originalTask }, snapshot: lease.snapshot, purpose: "implementation_context", explicitTargets: [], negativeConstraints: [], budget: policy.budget },
          questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [], operationCandidates: [], budget: policy.budget,
          plannerPolicy: execution.plannerPolicy, deadlineMonotonicMs: s.deadline };
        active(); s.phase = "investigating";
        runner = createNumericDiscoveryPreviewRunner({ clock, cancellation: { isCancellationRequested: () => s.cancelled || s.expired || Math.floor(performance.now()) >= s.deadline }, signal: s.controller.signal, repositoryReader: lease.reader, repositorySearch: lease.search });
        s.runnerRevoked = false; s.runnerExecutions++;
        const returned = await runner.run(input, s.originalTask); active(); s.phase = "validating";
        if (returned.preview.status !== "available") result = envelope(s, origin, null, "preview_unavailable", returned.preview.stopReason);
        else {
          const report = returned.observation, preview = returned.preview;
          if (!report || !report.closed || !report.parserRevoked || report.parserCalls !== 1 || report.candidates.length !== 1 || report.candidates.some(c => runner!.isLiveCandidate(c))) throw new Error("citation_invalid");
          s.parserRevoked = report.parserRevoked; s.candidateCount = report.candidates.length;
          const investigation = report.investigation, ids = [preview.observation.lineage.factId, preview.observation.lineage.definitionFactId];
          const candidate = report.candidates[0];
          if (!candidate || candidate.requestId !== s.requestId || candidate.investigationId !== s.investigationId || candidate.snapshotId !== lease.snapshot.id || candidate.factId !== ids[0] || candidate.definitionFactId !== ids[1] || candidate.source.sourceTextSha256 !== source.sourceSha256 || candidate.source.path !== source.path) throw new Error("citation_invalid");
          const reads = investigation.operationRecords.filter(r => r.status === "completed" && r.operation.type === "read_file"), parses = investigation.operationRecords.filter(r => r.status === "completed" && r.operation.type === "parse_file");
          s.operations = investigation.operationRecords.map(r => ({ id: r.operation.id, type: r.operation.type, status: r.status, questionIds: [...r.operation.questionIds], hypothesisIds: [...r.operation.hypothesisIds] }));
          s.atomicSourceCommit = investigation.trace.some(t => t.type === "atomic_commit" && t.status === "committed" && t.operationId === preview.observation.lineage.parseOperationId && ids.every(id => t.factIds.some(x => x === id)));
          if (reads.length !== 1 || parses.length !== 1 || reads[0]!.operation.id !== preview.observation.lineage.readOperationId || parses[0]!.operation.id !== preview.observation.lineage.parseOperationId || !s.atomicSourceCommit || !investigation.facts.some(f => f.id === ids[0] && f.predicate === "numeric_decision_return/1") ||
            !reads[0]!.operation.questionIds.length || !reads[0]!.operation.hypothesisIds.length || JSON.stringify(reads[0]!.operation.questionIds) !== JSON.stringify(parses[0]!.operation.questionIds) || JSON.stringify(reads[0]!.operation.hypothesisIds) !== JSON.stringify(parses[0]!.operation.hypothesisIds) ||
            !preview.observation.relevance.context.every(c => investigation.facts.some(f => f.id === c.factId && f.predicate === c.predicate) && parses[0]!.producedFactIds.some(id => id === c.factId)) ||
            investigation.safeToProject || investigation.evidence.filter(e => e.factIds.some(id => ids.includes(id))).some(e => e.role !== "context_only" || e.claimId !== undefined) || investigation.claims.some(c => c.derivation.inputFactIds.some(id => ids.includes(id)))) throw new Error("citation_invalid");
          if (!verifyNumericPreviewForSource(preview, { origin: source, snapshotId: lease.snapshot.id, fileId: file.id, metadataFingerprint: file.contentFingerprint, sourceText: verifiedText, taskSha256: s.taskSha256, requestId: s.requestId, investigationId: s.investigationId })) throw new Error("citation_invalid");
          const o = preview.observation;
          s.citationCount = 2 + 3 * o.branches.length + o.relevance.context.length;
          const observation: DisplayNumericObservation = { profile: preview.profile,
            declaration: { identifier: o.declaration.identifier, parameterIdentifier: o.declaration.parameterIdentifier, citation: citation(o.declaration.citation) },
            branches: o.branches.map(b => ({ ordinal: b.ordinal, comparator: b.comparator, threshold: b.threshold, output: b.output, condition: citation(b.condition), thresholdCitation: citation(b.thresholdCitation), outputCitation: citation(b.outputCitation) })),
            otherwise: { output: o.otherwise.output, outputCitation: citation(o.otherwise.outputCitation) },
            relevance: { inputRoleTokens: [...o.relevance.inputRoleTokens], outputRoleTokens: [...o.relevance.outputRoleTokens], contextIdentifiers: [...o.relevance.contextIdentifiers], context: o.relevance.context.map(c => ({ predicate: c.predicate, citation: citation(c.citation) })), valuesProvidedByTask: false },
            inspection: { admittedFiles: preview.inspection.admittedFiles, fullyParsedFiles: preview.inspection.fullyParsedFiles, scope: preview.inspection.scope, uniqueness: preview.inspection.uniqueness,
              wholeRepositoryCoverage: preview.inspection.wholeRepositoryCoverage, otherImplementations: preview.inspection.otherImplementations, unsupportedSourceForms: preview.inspection.unsupportedSourceForms } };
          active(); result = envelope(s, origin, observation, null, preview.stopReason);
        }
        if (!validateCommittedSourceObservationEnvelope(result)) result = envelope(s, null, null, "invalid_output", "NOT_OBSERVED");
      } catch (error) {
        const code = error instanceof Error ? error.message : "internal_failure";
        const reason: ObservationUnavailableReason = s.cancelled || s.externalSignal?.aborted ? "cancelled" : s.expired || Math.floor(performance.now()) >= s.deadline ? "expired" :
          code === "authorization_refused" ? "authorization_refused" : code === "citation_invalid" ? "citation_invalid" : s.phase === "authorizing" ? "authorization_refused" : error instanceof CommittedSourceError || code === "source_refused" ? "source_refused" : "internal_failure";
        result = envelope(s, null, null, reason, "NOT_OBSERVED");
      } finally {
        s.phase = "settling"; runner?.revoke(); s.runnerRevoked = true; lease?.close(); s.leaseClosed = lease?.audit().closed ?? true; verifiedText = undefined;
        runner = undefined; lease = undefined; s.context = undefined; s.originalTask = "";
        clearTimeout(timer); s.externalSignal?.removeEventListener("abort", abortExternal); s.phase = "settled";
      }
      if (s.cancelled || s.externalSignal?.aborted) result = envelope(s, null, null, "cancelled", "NOT_OBSERVED");
      else if (s.expired || Math.floor(performance.now()) >= s.deadline) result = envelope(s, null, null, "expired", "NOT_OBSERVED");
      const audit = s.adapter?.audit();
      if (audit && (audit.processes.active !== 0 || audit.processes.opened !== audit.processes.closed || audit.acquired !== audit.released)) result = envelope(s, null, null, "internal_failure", "NOT_OBSERVED");
      s.sourceAudit = audit ?? null; s.adapter = undefined;
      if (!result || !validateCommittedSourceObservationEnvelope(result)) result = envelope(s, null, null, "invalid_output", "NOT_OBSERVED");
      s.outcome = result.status; return result;
    },
    /** Internal diagnostics, not the display envelope or a transport API. No raw
     * task/source, roots, reports, live leases, sessions or grants are retained. */
    audit(handle: InternalObservationRequest) { const s = get(handle); return structuredClone({ requestId: s.requestId, investigationId: s.investigationId, phase: s.phase,
      cancelled: s.cancelled, expired: s.expired, deadlineMonotonicMs: s.deadline, runnerExecutions: s.runnerExecutions, candidateCount: s.candidateCount, parserRevoked: s.parserRevoked,
      citationCount: s.citationCount, atomicSourceCommit: s.atomicSourceCommit, operations: s.operations, leaseClosed: s.leaseClosed, runnerRevoked: s.runnerRevoked, outcome: s.outcome, source: s.adapter?.audit() ?? s.sourceAudit }); },
  });
}
