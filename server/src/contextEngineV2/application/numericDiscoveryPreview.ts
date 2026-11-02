/** Display data only. Neither this structural type nor a serialized copy is an
 * admission token, native EvidenceRecord, task answer or edit authorization.
 * Issuance is available only through the owned opt-in assembly, not a formatter
 * accepting caller-supplied reports/facts. No raw task/source text is retained.
 */
export interface NumericDiscoveryCitation {
  readonly source: Readonly<{
    snapshotId: string; fileId: string; path: string; contentFingerprint: string;
    sourceTextSha256: string; sourceBytes: number;
  }>;
  readonly offsets: Readonly<{ unit: "utf16_code_units"; start: number; end: number; endExclusive: true }>;
  readonly coordinates: Readonly<{
    unit: "one_based_utf16_columns"; startLine: number; startColumn: number;
    endLine: number; endColumn: number; endExclusive: true;
  }>;
  readonly normalizedSpanSha256: string;
}

export interface NumericDiscoveryPreviewObservation {
  readonly task: Readonly<{ originalSha256: string; normalizedSha256: string; runnerSha256: string; objectiveId: string; objectiveProfile: "numeric_decision_discovery/1" }>;
  readonly requestId: string;
  readonly investigationId: string;
  readonly snapshotId: string;
  readonly lineage: Readonly<{ factId: string; definitionFactId: string; readOperationId: string; parseOperationId: string; extractorId: string; extractorVersion: string }>;
  readonly declaration: Readonly<{ identifier: string; parameterIdentifier: string; citation: NumericDiscoveryCitation }>;
  readonly domain: "finite_number";
  readonly branches: readonly Readonly<{
    ordinal: number; comparator: "<"; threshold: string; output: string;
    condition: NumericDiscoveryCitation; thresholdCitation: NumericDiscoveryCitation; outputCitation: NumericDiscoveryCitation;
  }>[];
  readonly otherwise: Readonly<{ output: string; outputCitation: NumericDiscoveryCitation }>;
  readonly relevance: Readonly<{
    basis: "parsed_declarations_and_committed_same_file_calls";
    inputRoleTokens: readonly string[]; outputRoleTokens: readonly string[];
    contextIdentifiers: readonly string[];
    context: readonly Readonly<{ factId: string; predicate: string; citation: NumericDiscoveryCitation }>[];
    valuesProvidedByTask: false;
  }>;
}

export type NumericDiscoveryPreview =
  | Readonly<{
    profile: "numeric_discovery_preview/1"; status: "available";
    observation: NumericDiscoveryPreviewObservation;
    inspection: Readonly<{
      admittedFiles: 1; fullyParsedFiles: 1; scope: "one_admitted_source_file";
      uniqueness: "supported_matches_in_this_file_only"; wholeRepositoryCoverage: "not_established";
      otherImplementations: "not_excluded"; unsupportedSourceForms: "not_excluded";
    }>;
    stopReason: string;
    authority: "none"; acceptance: "unaccepted_local_candidate"; owner: "not_established";
    nativeTaskAnswer: "not_established"; safeToProject: false;
    lifecycle: "settled_display_data_only";
  }>
  | Readonly<{
    profile: "numeric_discovery_preview/1"; status: "unavailable";
    reason: "request_not_completed" | "no_unique_admitted_observation" | "source_citation_invalid" | "settled_lineage_mismatch" | "native_authority_conflict";
    stopReason: string | "NOT_OBSERVED"; authority: "none";
  }>;
