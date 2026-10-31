import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";
import { isTaskBehaviorObjective, type TaskBehaviorObjective } from "./taskBehaviorObjective.js";
import { inspectNumericGuardExtraction, NUMERIC_GUARD_PROFILE,
  type NumericGuardSourceIdentity, type NumericGuardObservation } from "../adapters/extraction/numericGuardFactExtractorCore.js";

export const TASK_SOURCE_WITNESS_PROFILE = "local_task_source_witness_candidate/1" as const;
export const TASK_SOURCE_WITNESS_LIMITS = Object.freeze({ comparisons: 16, receiptBytes: 32 * 1024 });
export interface TaskSourceWitnessInput {
  /** Original object returned by the core, not a registry clone or operation DTO. */
  readonly extraction: unknown;
  /** Caller assertion checked for consistency only; NOT independently admitted bytes. */
  readonly current: NumericGuardSourceIdentity;
}
export interface TaskSourceWitnessCandidate {
  readonly profile: typeof TASK_SOURCE_WITNESS_PROFILE;
  readonly id: string;
  readonly objectiveId: string;
  readonly factId: string;
  readonly definitionFactId: string;
  readonly functionEntityId: string;
  readonly producer: NumericGuardObservation["producer"];
  readonly source: NumericGuardSourceIdentity;
  readonly semantics: NumericGuardObservation["semantics"];
  readonly ranges: NumericGuardObservation["ranges"];
  readonly scope: "declared_local_function";
  readonly acceptance: "unaccepted_local_candidate";
  readonly sourceCustody: "not_established_by_comparator";
  readonly originalOperationPurpose: "not_available_to_comparator";
}
export type TaskSourceWitnessReason = "exact_local_match" | "multiple_local_matches" | "no_semantic_match" |
  "unissued_objective" | "unissued_extraction_result" | "malformed_input" | "source_identity_mismatch" |
  "incomplete_extraction" | "comparison_limit" | "receipt_limit" | "conflicting_duplicate";
export interface TaskSourceWitnessResult {
  readonly status: "candidate" | "ambiguous" | "no_match" | "rejected";
  readonly reason: TaskSourceWitnessReason;
  readonly candidates: readonly TaskSourceWitnessCandidate[];
  readonly comparisons: number;
  readonly duplicates: number;
  readonly authority: "none";
}

function record(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return undefined;
  if (Reflect.ownKeys(value).length !== keys.length) return undefined;
  const fields: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!d || !("value" in d) || !d.enumerable) return undefined;
    fields[key] = d.value;
  }
  return fields;
}
const sourceKeys = ["snapshotId", "fileId", "path", "contentFingerprint", "sourceTextSha256", "sourceBytes"] as const;
function currentMatches(current: unknown, observation: NumericGuardObservation): boolean {
  const fields = record(current, sourceKeys);
  return !!fields && sourceKeys.every((key) => fields[key] === observation.source[key]);
}
function result(status: TaskSourceWitnessResult["status"], reason: TaskSourceWitnessReason,
  candidates: readonly TaskSourceWitnessCandidate[], comparisons: number, duplicates: number): TaskSourceWitnessResult {
  return Object.freeze({ status, reason, candidates: Object.freeze([...candidates]), comparisons, duplicates, authority: "none" });
}

/** Exact local tuple comparison only. Does not accept an operation record, read,
 * parse again, mint canonical IDs, modify facts/purpose, or produce claim evidence.
 * Even a genuine core result is NOT proof of a current completed Runner producer.
 * Request-owned integration must separately establish bytes/descriptor/operation
 * membership. No accepted investigation witness is issued by this function.
 */
export function compareTaskSourceWitnesses(objective: TaskBehaviorObjective, inputs: readonly TaskSourceWitnessInput[]): TaskSourceWitnessResult {
  let comparisons = 0, duplicates = 0;
  const reject = (reason: TaskSourceWitnessReason) => result("rejected", reason, [], comparisons, duplicates);
  if (!isTaskBehaviorObjective(objective)) return reject("unissued_objective");
  if (!inputs || typeof inputs !== "object" || isProxy(inputs) || !Array.isArray(inputs) ||
    Object.getPrototypeOf(inputs) !== Array.prototype) return reject("malformed_input");
  if (inputs.length > TASK_SOURCE_WITNESS_LIMITS.comparisons) return reject("comparison_limit");
  if (Reflect.ownKeys(inputs).length !== inputs.length + 1) return reject("malformed_input");
  const unique = new Map<string, NumericGuardObservation>();
  for (let index = 0; index < inputs.length; index += 1) {
    const d = Object.getOwnPropertyDescriptor(inputs, String(index));
    if (!d || !("value" in d)) return reject("malformed_input");
    const fields = record(d.value, ["extraction", "current"]);
    if (!fields) return reject("malformed_input");
    const inspection = inspectNumericGuardExtraction(fields.extraction);
    if (!inspection) return reject("unissued_extraction_result");
    if (inspection.reason !== "complete") return reject("incomplete_extraction");
    // Validate the supplied association even for empty, complete extractions.
    const current = record(fields.current, sourceKeys);
    if (!current || !sourceKeys.slice(0, 5).every((key) => typeof current[key] === "string" &&
      (current[key] as string).length > 0 && (current[key] as string).length <= 512) ||
      typeof current.sourceTextSha256 !== "string" || !/^[a-f0-9]{64}$/u.test(current.sourceTextSha256) ||
      !Number.isSafeInteger(current.sourceBytes) || (current.sourceBytes as number) < 0 ||
      (current.sourceBytes as number) > 32 * 1024) return reject("malformed_input");
    for (const observation of inspection.observations) {
      if (!currentMatches(fields.current, observation)) return reject("source_identity_mismatch");
      const previous = unique.get(observation.factId);
      if (previous) {
        if (JSON.stringify(previous) !== JSON.stringify(observation)) return reject("conflicting_duplicate");
        duplicates += 1; continue;
      }
      unique.set(observation.factId, observation);
      if (unique.size > TASK_SOURCE_WITNESS_LIMITS.comparisons) return reject("comparison_limit");
    }
  }
  const candidates: TaskSourceWitnessCandidate[] = [];
  // Source order is deterministic, but never relevance/owner priority.
  const ordered = [...unique.values()].sort((a, b) => a.source.path < b.source.path ? -1 :
    a.source.path > b.source.path ? 1 : a.ranges.function.start - b.ranges.function.start ||
    (a.factId < b.factId ? -1 : a.factId > b.factId ? 1 : 0));
  for (const observation of ordered) {
    comparisons += 1;
    if (observation.profile !== NUMERIC_GUARD_PROFILE || observation.scope !== "declared_local_function") return reject("malformed_input");
    const a = objective.semantics, b = observation.semantics;
    if (a.domain !== b.domain || a.parameterOrdinal !== b.parameterOrdinal || a.comparator !== b.comparator ||
      a.threshold !== b.threshold || a.whenTrue !== b.whenTrue || a.otherwise !== b.otherwise) continue;
    const id = createHash("sha256").update(TASK_SOURCE_WITNESS_PROFILE + "\0" + objective.id + "\0" + observation.factId).digest("hex");
    candidates.push(Object.freeze({ profile: TASK_SOURCE_WITNESS_PROFILE, id: `local_witness_${id}`,
      objectiveId: objective.id, factId: observation.factId, definitionFactId: observation.definitionFactId,
      functionEntityId: observation.functionEntityId, producer: observation.producer, source: observation.source, semantics: observation.semantics,
      ranges: observation.ranges, scope: "declared_local_function", acceptance: "unaccepted_local_candidate",
      sourceCustody: "not_established_by_comparator", originalOperationPurpose: "not_available_to_comparator" }));
  }
  const output = result(candidates.length > 1 ? "ambiguous" : candidates.length ? "candidate" : "no_match",
    candidates.length > 1 ? "multiple_local_matches" : candidates.length ? "exact_local_match" : "no_semantic_match",
    candidates, comparisons, duplicates);
  return Buffer.byteLength(JSON.stringify(output), "utf8") <= TASK_SOURCE_WITNESS_LIMITS.receiptBytes ? output : reject("receipt_limit");
}
