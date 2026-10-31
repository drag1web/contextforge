import type {
  ClaimRecord,
  ContradictionRecord,
  EvidenceRecord,
  FactRecord,
  Finding,
  InvestigationBudget,
  InvestigationBudgetState,
  InvestigationCoverage,
  InvestigationHypothesis,
  InvestigationId,
  InvestigationRequest,
  InvestigationOperation,
  InvestigationOperationRecord,
  InvestigationPhase,
  InvestigationPurpose,
  InvestigationQuestion,
  InvestigationStop,
  KnowledgeGap,
  RepositoryEntity,
  RepositorySnapshot,
  SnapshotId,
  EngineTaskUnderstanding,
  ExplicitTargetConstraint,
  NegativeConstraint,
} from "../contracts/index.js";
import type {
  ClockPort,
  FactExtractorPort,
  InvestigationCancellationPort,
  KnowledgeGraphStorePort,
  RepositoryReaderPort,
  RepositorySearchPort,
} from "../ports/index.js";

export interface DeterministicPlannerPolicy {
  maxOperationsPerRound: number;
  searchResultLimit: number;
  maxFailedOperationRetries: number;
}

export interface DeterministicPlannerState {
  snapshotId: SnapshotId;
  snapshot: RepositorySnapshot;
  taskUnderstanding?: EngineTaskUnderstanding;
  explicitTargets: readonly ExplicitTargetConstraint[];
  negativeConstraints: readonly NegativeConstraint[];
  questions: readonly InvestigationQuestion[];
  claims: readonly ClaimRecord[];
  hypotheses: readonly InvestigationHypothesis[];
  evidence: readonly EvidenceRecord[];
  facts: readonly FactRecord[];
  contradictions: readonly ContradictionRecord[];
  knowledgeGaps: readonly KnowledgeGap[];
  findings: readonly Finding[];
  entities: readonly RepositoryEntity[];
  coverage: InvestigationCoverage;
  budgetState: InvestigationBudgetState;
  operationCandidates: readonly InvestigationOperation[];
  operationRecords: readonly InvestigationOperationRecord[];
  policy: DeterministicPlannerPolicy;
  repositoryChanged: boolean;
}

export type GroundedOperationSource =
  | "explicit_path"
  | "explicit_symbol"
  | "task_token"
  | "snapshot_manifest"
  | "knowledge_gap"
  | "graph_fact"
  | "numeric_navigation"
  | "search_lead"
  | "caller_seed";

export interface InvestigationSeedRationale {
  source:
    | GroundedOperationSource
    | "generic_question"
    | "unknown_explicit_target"
    | "prior_knowledge_reference";
  questionIds: InvestigationQuestion["id"][];
  hypothesisIds: InvestigationHypothesis["id"][];
  knowledgeGapIds: KnowledgeGap["id"][];
  operationIds: InvestigationOperation["id"][];
  reason: string;
}

export interface DeterministicInvestigationSeed {
  questions: InvestigationQuestion[];
  claims: ClaimRecord[];
  hypotheses: InvestigationHypothesis[];
  knowledgeGaps: KnowledgeGap[];
  operationCandidates: InvestigationOperation[];
  rationale: InvestigationSeedRationale[];
}

export interface DeterministicInvestigationInterpreter {
  interpret(request: InvestigationRequest): DeterministicInvestigationSeed;
}

export interface DeterministicInvestigationPlan {
  rationale: string;
  operations: InvestigationOperation[];
  skippedDuplicateOperationIds: InvestigationOperation["id"][];
  consideredQuestionIds: InvestigationQuestion["id"][];
  consideredHypothesisIds: InvestigationHypothesis["id"][];
  consideredKnowledgeGapIds: KnowledgeGap["id"][];
  synthesizedOperationSources: Array<{
    operationId: InvestigationOperation["id"];
    source: GroundedOperationSource;
  }>;
  productive: boolean;
}

export interface DeterministicInvestigationPlannerStep {
  groundedOperationCandidates: InvestigationOperation[];
  plan: DeterministicInvestigationPlan;
}

export interface DeterministicInvestigationPlanner {
  proposeNextOperations(
    state: Readonly<DeterministicPlannerState>,
  ): DeterministicInvestigationPlan;
  prepareNextOperations?(
    state: Readonly<DeterministicPlannerState>,
  ): DeterministicInvestigationPlannerStep;
}

export interface InvestigationPlanner {
  proposeNextOperations(
    state: Readonly<DeterministicPlannerState>,
    signal?: AbortSignal,
  ): Promise<DeterministicInvestigationPlan>;
}

export type InvestigationRunnerTraceEvent =
  | {
      type: "seed_interpreted";
      questionIds: InvestigationQuestion["id"][];
      hypothesisIds: InvestigationHypothesis["id"][];
      knowledgeGapIds: KnowledgeGap["id"][];
      operationIds: InvestigationOperation["id"][];
      rationaleCount: number;
      negativeConstraintCount: number;
      semanticNegativeConstraintCount: number;
    }
  | {
      type: "planner_proposal_synthesized";
      round: number;
      operationId: InvestigationOperation["id"];
      operationType: InvestigationOperation["type"];
      source: GroundedOperationSource;
      questionIds: InvestigationQuestion["id"][];
      hypothesisIds: InvestigationHypothesis["id"][];
    }
  | {
      type: "question_updated";
      round: number;
      questionId: InvestigationQuestion["id"];
      previousStatus: InvestigationQuestion["status"];
      status: InvestigationQuestion["status"];
      answerFindingIds: Finding["id"][];
    }
  | {
      type: "gap_evaluated";
      round: number;
      knowledgeGapId: KnowledgeGap["id"];
      outcome: "resolved" | "kept_open";
      reasonCode: string;
      evidenceIds: EvidenceRecord["id"][];
    }
  | {
      type: "domain_evaluated";
      round: number;
      supportedHypothesisIds: InvestigationHypothesis["id"][];
      confirmedFindingIds: Finding["id"][];
      openGapIds: KnowledgeGap["id"][];
    }
  | {
      type: "atomic_commit";
      round: number;
      operationId: InvestigationOperation["id"];
      status: "committed" | "rejected" | "cancelled";
      entityIds: RepositoryEntity["id"][];
      factIds: FactRecord["id"][];
    }
  | {
      type: "stop_checked";
      round: number;
      stage: "before_planning" | "after_planning" | "before_operation" | "after_ingestion" | "after_budget" | "final";
      decision: "continue" | "stop";
      stopReason?: InvestigationStop["reason"];
    }
  | {
      type: "plan_created";
      round: number;
      rationale: string;
      consideredQuestionIds: InvestigationQuestion["id"][];
      consideredHypothesisIds: InvestigationHypothesis["id"][];
      consideredKnowledgeGapIds: KnowledgeGap["id"][];
      proposedOperationIds: InvestigationOperation["id"][];
      skippedDuplicateOperationIds: InvestigationOperation["id"][];
    }
  | {
      type: "operation_selected";
      round: number;
      operationId: InvestigationOperation["id"];
      operationType: InvestigationOperation["type"];
    }
  | {
      type: "operation_completed";
      round: number;
      operationId: InvestigationOperation["id"];
      status: InvestigationOperationRecord["status"];
      producedEntityIds: RepositoryEntity["id"][];
      producedFactIds: FactRecord["id"][];
      producedEvidenceIds: EvidenceRecord["id"][];
    }
  | {
      type: "operation_budget_rejected";
      round: number;
      operationId: InvestigationOperation["id"];
    };

export interface InvestigationRunnerInput {
  investigationId: InvestigationId;
  snapshot: RepositorySnapshot;
  purpose: InvestigationPurpose;
  request?: InvestigationRequest;
  questions: readonly InvestigationQuestion[];
  claims: readonly ClaimRecord[];
  hypotheses: readonly InvestigationHypothesis[];
  entities: readonly RepositoryEntity[];
  facts: readonly FactRecord[];
  evidence: readonly EvidenceRecord[];
  findings: readonly Finding[];
  contradictions: readonly ContradictionRecord[];
  knowledgeGaps: readonly KnowledgeGap[];
  operationCandidates: readonly InvestigationOperation[];
  budget: InvestigationBudget;
  plannerPolicy: DeterministicPlannerPolicy;
  deadlineMonotonicMs?: number;
}

export interface InvestigationRunnerDependencies {
  clock: ClockPort;
  cancellation: InvestigationCancellationPort;
  repositoryReader: RepositoryReaderPort;
  repositorySearch: RepositorySearchPort;
  factExtractor: FactExtractorPort;
  graphStore: KnowledgeGraphStorePort;
  planner?: DeterministicInvestigationPlanner;
  actionPlanner?: InvestigationPlanner;
  plannerSignal?: AbortSignal;
  /** Trusted, request-local assembly instrumentation; never an external proof DTO.
   * The ordinary assembly does not install this seam. It grants no evidence or
   * planner authority and its implementation must release custody in close(). */
  ownedAdmission?: RunnerOwnedAdmission;
}

export interface RunnerOwnedAdmission {
  /** Private active-scope planner, never reconstructed from a result DTO. */
  readonly planner?: DeterministicInvestigationPlanner;
  begin(input: InvestigationRunnerInput, seed: DeterministicInvestigationSeed): void;
  completed(event: {
    input: InvestigationRunnerInput;
    record: InvestigationOperationRecord;
    records: readonly InvestigationOperationRecord[];
    facts: readonly FactRecord[];
    trace: readonly InvestigationRunnerTraceEvent[];
    /** Only candidates actually ingested by this operation's atomic commit. */
    committedCandidates: readonly InvestigationOperation[];
    verifiedWholeFileRead?: import("../ports/repositoryReaderPort.js").RepositoryReadSuccess;
  }): void;
  close(): void;
}

/** Navigation data only. Eligibility is supplied by a private active source at
 * planner construction, not by possession/copying of this serialization. */
export interface NumericNavigationProjection {
  readonly profile: "request_owned_numeric_navigation_projection/1" | "request_owned_numeric_decision_navigation_projection/1";
  readonly requestId: string;
  readonly investigationId: string;
  readonly snapshotId: string;
  readonly objectiveId: string;
  readonly originalTaskSha256: string;
  readonly normalizedTaskSha256: string;
  readonly source: import("../adapters/extraction/numericGuardFactExtractorCore.js").NumericGuardSourceIdentity;
  readonly numericFactId: string;
  readonly definitionFactId: string;
  readonly readOperationId: string;
  readonly parseOperationId: string;
  readonly relationshipFactId: string;
  readonly moduleSpecifier: string;
  readonly targetFileId: string;
  readonly targetPath: string;
  readonly targetFingerprint: string;
  /** Revalidated by the private active source each round, never a bearer token.
   * Omitted on legacy read projections. Parse requires the actual owned read. */
  readonly continuation?:
    | Readonly<{ type: "read_file" }>
    | Readonly<{ type: "parse_file"; readOperationId: string }>;
  readonly parserRuntimeSha256: string;
  readonly questionIds: readonly InvestigationQuestion["id"][];
  readonly hypothesisIds: readonly InvestigationHypothesis["id"][];
  readonly acceptance: "unaccepted_local_candidate";
  readonly authority: "none";
}
export type ActiveNumericNavigationSource = (state: Readonly<DeterministicPlannerState>) => readonly NumericNavigationProjection[];

export interface InvestigationRunnerResult {
  investigationId: InvestigationId;
  snapshotId: SnapshotId;
  phase: Extract<InvestigationPhase, "stopped">;
  questions: InvestigationQuestion[];
  claims: ClaimRecord[];
  hypotheses: InvestigationHypothesis[];
  entities: RepositoryEntity[];
  facts: FactRecord[];
  evidence: EvidenceRecord[];
  findings: Finding[];
  contradictions: ContradictionRecord[];
  knowledgeGaps: KnowledgeGap[];
  coverage: InvestigationCoverage;
  budgetState: InvestigationBudgetState;
  operationRecords: InvestigationOperationRecord[];
  trace: InvestigationRunnerTraceEvent[];
  stop: InvestigationStop;
  safeToProject: boolean;
}

export interface InvestigationRunner {
  run(input: InvestigationRunnerInput): Promise<InvestigationRunnerResult>;
}

export type InvestigationRunnerErrorCode =
  | "invalid_input"
  | "operation_conflict"
  | "operation_failed"
  | "deadline_exceeded"
  | "cancelled";

export class InvestigationRunnerError extends Error {
  readonly stage = "CE2-04" as const;

  constructor(
    readonly code: InvestigationRunnerErrorCode,
    message: string,
    readonly recordId?: string,
  ) {
    super(message);
    this.name = "InvestigationRunnerError";
  }
}
