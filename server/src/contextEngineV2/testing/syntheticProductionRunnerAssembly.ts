import { isProxy } from "node:util/types";
import { createProductionInvestigationRunner } from "../assembly/productionInvestigationRunner.js";
import { createManifestFactExtractor } from "../adapters/extraction/manifestFactExtractor.js";
import type { ClockPort } from "../ports/clockPort.js";
import type { FactExtractorPort } from "../ports/factExtractorPort.js";
import type { ContextEngineShadowPolicy } from "../shadow/shadowTypes.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { boundaryHash, boundaryRecord } from "../validation/realWorld/primaryBoundaryData.js";
import { inspectPrimaryPolicySource, verifiedPrimaryBudgetIdentity } from "../validation/realWorld/primaryBoundaryPolicy.js";
import {
  PRIMARY_BOUNDARY_PROFILE, createSyntheticPrimarySource, authorizeSyntheticPrimarySource,
  createRestrictedPrimaryCapabilities, createPrimaryReadOnlyBoundary,
} from "../validation/realWorld/primaryReadOnlyBoundary.js";
import { createPrimarySyntheticRepositoryPorts } from "../validation/realWorld/primarySyntheticRepositoryPorts.js";
import { createSyntheticCanonicalSourceBinding } from "./syntheticCanonicalSourceBinding.js";

export interface SyntheticProductionRunnerAssemblyReceipt {
  readonly profileId: "rw02-s3-r1-construction-only";
  readonly constructionStatus: "constructed_then_references_discarded";
  readonly sourceDigest: string;
  readonly sourceSnapshotId: string;
  readonly canonicalSnapshotId: string;
  readonly canonicalStateDigest: string;
  readonly policySourceDigest: string;
  readonly configurationFingerprint: string;
  readonly mappedFileCount: number;
  readonly metadataIsByteSeal: false;
  readonly executableSnapshotRemapping: "not_implemented";
  readonly searchCoverage: "path_and_derived_name_only";
  readonly unavailableMetadata: readonly string[];
  readonly noMatchIsAbsenceEvidence: false;
  readonly parserAdmission: "genuine_production_factory";
  readonly parserRevocation: "not_exposed_by_production_wrapper";
  readonly bootstrapConfinement: "trusted_process_not_os_sandbox";
  readonly plannerMode: "deterministic";
  readonly engineInvoked: false;
  readonly primaryInvoked: false;
  readonly semanticVerdict: null;
  readonly executionAuthority: "none";
  readonly fullProductionParity: false;
  readonly benchmarkReady: false;
  readonly runnablePermitIssued: false;
}

/** All outward errors are constant data: no raw factory cause, stack or object escapes. */
function fail(): never { throw new Error("synthetic_production_assembly_rejected"); }

/** Reify the already authenticated policy, without substituting shadow defaults. */
function canonicalPolicy(evidence: Parameters<typeof verifiedPrimaryBudgetIdentity>[0]): ContextEngineShadowPolicy {
  const policy = verifiedPrimaryBudgetIdentity(evidence);
  const budget: ContextEngineShadowPolicy["budget"] = {
    maxOperations: policy.budget.maxOperations,
    maxFileReads: policy.budget.maxFileReads,
    maxFileBytes: policy.budget.maxFileBytes,
    maxParsedFiles: policy.budget.maxParsedFiles,
    maxRelationshipHops: policy.budget.maxRelationshipHops,
    maxWallTimeMs: policy.budget.maxWallTimeMs,
    maxPlannerRounds: policy.budget.maxPlannerRounds,
    maxConcurrentOperations: policy.budget.maxConcurrentOperations,
  };
  if (Object.keys(policy.budget).length !== Object.keys(budget).length ||
      Object.entries(budget).some(([key, value]) => value !== policy.budget[key])) fail();
  return { budget, timeoutMs: policy.timeoutMs, maxHistoryRecords: policy.maxHistoryRecords };
}

/**
 * TEST ONLY. This function must NOT be called without separate owner-authorized
 * dependency-bootstrap testing. Its explicit opt-in is ordinary trusted-process
 * data, not a new authenticated owner permit, filesystem allowlist or OS sandbox.
 * Only exact audited policy SOURCE DATA is accepted; no task, files, ports,
 * factories, parser, loader, clock, witness or verify callback can be supplied.
 * Importing this module does not import the TS factory/admission/runtime.
 */
export async function constructSyntheticProductionRunnerAssembly(
  raw: unknown,
): Promise<Readonly<SyntheticProductionRunnerAssemblyReceipt>> {
  let ports: ReturnType<typeof createPrimarySyntheticRepositoryPorts> | undefined;
  let binding: ReturnType<typeof createSyntheticCanonicalSourceBinding> | undefined;
  let extractors: FactExtractorPort[] | undefined;
  let runner: ReturnType<typeof createProductionInvestigationRunner> | undefined;
  let closed = false;
  try {
    // Reject Proxy reflection before the closed data gate; intrinsics are trusted.
    if (!raw || typeof raw !== "object" || isProxy(raw)) fail();
    const prototype = Object.getPrototypeOf(raw);
    if (prototype !== null && prototype !== Object.prototype) fail();
    const input = boundaryRecord(raw, [
      "profileId", "acknowledgeTrustedDependencyBootstrap", "acknowledgeNoExecution", "productionPolicySource",
    ]);
    if (input.profileId !== "rw02-s3-r1-construction-only" ||
        input.acknowledgeTrustedDependencyBootstrap !== true || input.acknowledgeNoExecution !== true) fail();
    const policy = inspectPrimaryPolicySource(input.productionPolicySource);
    const executionBasis = createContextEngineShadowExecutionBasis({
      policy: canonicalPolicy(policy), requestedTaskType: "general",
      effectiveTaskArea: "backend", plannerMode: "deterministic",
    });
    // Owned inert bytes only. No project acquisition or caller-selected source.
    const source = createSyntheticPrimarySource({ kind: "synthetic_in_memory", files: [
      { path: "src/inert.ts", content: "export const inert = 1;\n" },
      { path: "package.json", content: '{"name":"inert-fixture","private":true}\n' },
    ] });
    const authorization = authorizeSyntheticPrimarySource({
      source, sourceDigest: source.sourceDigest, scope: "synthetic_boundary_only", approved: true,
      // Mechanical synthetic authorization reference, NOT evidence of a human grant.
      evidenceDigest: boundaryHash("rw02-s3-r1 owned inert construction fixture"),
    });
    const capabilities = createRestrictedPrimaryCapabilities({ source, authorization });
    const boundary = createPrimaryReadOnlyBoundary();
    const admission = boundary.requestSourceReadPermit({
      profileId: PRIMARY_BOUNDARY_PROFILE, source, sourceDigest: source.sourceDigest,
      authorization, capabilities, policy, plannerMode: "deterministic",
    });
    if (admission.status !== "source_read_permitted" ||
        admission.productionPolicy !== verifiedPrimaryBudgetIdentity(policy)) fail();
    const authority = { boundary, permit: admission.permit, sourceDigest: source.sourceDigest };
    binding = createSyntheticCanonicalSourceBinding(authority);
    const prepared = binding.prepare({
      normalizedTask: "Inspect inert fixture metadata.", clarificationBasis: [],
      structuredTargets: [], protectedScopes: [], createdAt: "2026-01-01T00:00:00.000Z", executionBasis,
    });
    const { canonical, witness } = prepared;
    // The genuine owned S2 verifier rehashes admitted UTF-8 bytes, checks the real
    // canonical issuer/equivalence/state and its private request-local witness.
    binding.verify({ ...authority, canonical, witness });
    ports = createPrimarySyntheticRepositoryPorts({ ...authority, negativeConstraints: canonical.negativeConstraints });
    const sourceRows = new Map(ports.snapshot.files.map((file) => [file.id, file]));
    if (witness.sourceDigest !== source.sourceDigest || ports.snapshot.sourceDigest !== source.sourceDigest ||
        witness.sourceSnapshotId !== ports.snapshot.id || witness.canonicalSnapshotId !== canonical.snapshot.id ||
        witness.metadataIsByteSeal !== false || sourceRows.size !== witness.files.length ||
        canonical.snapshot.files.length !== witness.files.length) fail();
    for (const row of witness.files) {
      const file = sourceRows.get(row.sourceFileId);
      const metadata = canonical.snapshot.files.find((candidate) => candidate.id === row.canonicalFileId);
      if (!file || !metadata || file.path !== row.path || metadata.normalizedPath !== row.path ||
          file.snapshotId !== witness.sourceSnapshotId || metadata.snapshotId !== witness.canonicalSnapshotId ||
          file.contentFingerprint !== row.byteDigest || file.sizeBytes !== row.bytes ||
          metadata.contentFingerprint !== row.metadataFingerprint) fail();
    }
    // Association is verified; NO translation of executable requests/results or
    // interchange of source/canonical snapshot IDs is implemented or claimed.
    const clock: ClockPort = Object.freeze({
      nowIso: () => "2026-01-01T00:00:00.000Z", monotonicMs: () => 0,
    });
    const cancellation = Object.freeze({ isCancellationRequested: () => closed });

    // Fixed local deferred edge. This loads genuine admission and installed TS,
    // including production metadata/runtime-byte verification, ONLY on invocation.
    // No runtime bootstrap authorization has been granted by this source work order.
    const { createTypeScriptJavaScriptFactExtractor } = await import("../adapters/extraction/typescriptJavaScriptFactExtractor.js");
    binding.verify({ ...authority, canonical, witness });
    extractors = [createTypeScriptJavaScriptFactExtractor(clock), createManifestFactExtractor(clock)];
    runner = createProductionInvestigationRunner({
      clock, cancellation, repositoryReader: ports.reader, repositorySearch: ports.search, extractors,
      // No actionPlanner/provider: the actual production deterministic planner owns planning.
    });
    // Never call Runner.run, extractor.supports/extract, reader/search or a facade.
    // Explicitly enumerate safe scalar/data output; no dependency is spread out.
    return Object.freeze({
      profileId: "rw02-s3-r1-construction-only", constructionStatus: "constructed_then_references_discarded",
      sourceDigest: witness.sourceDigest, sourceSnapshotId: witness.sourceSnapshotId,
      canonicalSnapshotId: witness.canonicalSnapshotId, canonicalStateDigest: witness.canonicalStateDigest,
      policySourceDigest: policy.sourceDigest, configurationFingerprint: canonical.configurationFingerprint,
      mappedFileCount: witness.files.length, metadataIsByteSeal: false,
      executableSnapshotRemapping: "not_implemented", searchCoverage: "path_and_derived_name_only",
      unavailableMetadata: Object.freeze([...ports.searchCoverage.unavailableFields]), noMatchIsAbsenceEvidence: false,
      parserAdmission: "genuine_production_factory", parserRevocation: "not_exposed_by_production_wrapper",
      bootstrapConfinement: "trusted_process_not_os_sandbox", plannerMode: "deterministic",
      engineInvoked: false, primaryInvoked: false, semanticVerdict: null, executionAuthority: "none",
      fullProductionParity: false, benchmarkReady: false, runnablePermitIssued: false,
    });
  } catch {
    // Never propagate factory errors/causes or private dependency objects.
    return fail();
  } finally {
    closed = true;
    ports?.cancel();
    binding?.close();
    runner = undefined;
    extractors = undefined;
    ports = undefined;
    binding = undefined;
    // Cooperative source-port cancellation / binding closure + reference discard
    // only. Production wrapper exposes no parser custody handles for revocation;
    // no hard cancellation, module-cache unloading or deterministic GC is claimed.
  }
}
