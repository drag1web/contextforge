import { createHash } from "node:crypto";
import { canonicalFiniteDecimal } from "./taskBehaviorObjective.js";

export const NUMERIC_DECISION_OBJECTIVE_PROFILE = "finite_number_ordered_lt_stages/1" as const;
export const NUMERIC_DECISION_BRANCH_LIMIT = 6;
export interface NumericDecisionSemantics {
  readonly domain: "finite_number";
  readonly parameterOrdinal: 0;
  readonly comparator: "ordered_lt";
  readonly branches: readonly Readonly<{ upperExclusive: string; output: string }>[];
  readonly otherwise: string;
}
export interface NumericDecisionObjective {
  readonly profile: typeof NUMERIC_DECISION_OBJECTIVE_PROFILE;
  readonly intent: "lookup_current_local_numeric_decision";
  readonly id: string;
  readonly normalizedRequest: string;
  readonly normalizedRequestSha256: string;
  readonly originalRequestSha256: string;
  readonly consumedRange: Readonly<{ start: 0; end: number }>;
  readonly semantics: NumericDecisionSemantics;
}
const issued = new WeakSet<object>();
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** Shared closed tuple validation, not objective issuance or source authority. */
export function numericDecisionSemantics(
  branches: readonly Readonly<{ upperExclusive: string; output: string }>[], otherwise: string,
): NumericDecisionSemantics | undefined {
  if (branches.length < 2 || branches.length > NUMERIC_DECISION_BRANCH_LIMIT || canonicalFiniteDecimal(otherwise) === undefined) return undefined;
  let previous = -Infinity;
  for (const branch of branches) {
    if (canonicalFiniteDecimal(branch.upperExclusive) === undefined || canonicalFiniteDecimal(branch.output) === undefined ||
      Number(branch.upperExclusive) <= previous) return undefined;
    previous = Number(branch.upperExclusive);
  }
  return Object.freeze({ domain: "finite_number", parameterOrdinal: 0, comparator: "ordered_lt",
    branches: Object.freeze(branches.map((branch) => Object.freeze({ ...branch }))), otherwise });
}

/** Full ASCII grammar, case-insensitive with whitespace runs and optional final
 * period: Find a local function with finite-number input mapping numeric stages:
 * below DECIMAL return DECIMAL; ...; otherwise return DECIMAL.
 * 2..6 strictly increasing thresholds. No function/file/parameter-name oracle,
 * substring matching, broad natural-language inference or ignored extra clause.
 */
export function parseNumericDecisionObjective(request: string):
  | Readonly<{ status: "accepted"; objective: NumericDecisionObjective }>
  | Readonly<{ status: "rejected"; reason: "request_bounds" | "unsupported_objective" | "unsupported_semantics" }> {
  if (typeof request !== "string" || !request.length || request.length > 512) return Object.freeze({ status: "rejected", reason: "request_bounds" });
  if (/[^\x20-\x7e\t\r\n]/u.test(request)) return Object.freeze({ status: "rejected", reason: "unsupported_objective" });
  const normalized = request.replace(/[ \t\r\n]+/gu, " ").trim().toLowerCase().replace(/\.$/u, "");
  const match = /^find a local function with finite-number input mapping numeric stages: (.+)$/u.exec(normalized);
  const reject = () => Object.freeze({ status: "rejected", reason: "unsupported_objective" } as const);
  if (!match) return reject();
  const clauses = match[1]!.split("; ");
  if (clauses.length < 3 || clauses.length > NUMERIC_DECISION_BRANCH_LIMIT + 1) return reject();
  const final = /^otherwise return ([^ ]+)$/u.exec(clauses.pop()!);
  if (!final) return reject();
  const branches: { upperExclusive: string; output: string }[] = [];
  for (const clause of clauses) {
    const branch = /^below ([^ ]+) return ([^ ]+)$/u.exec(clause);
    if (!branch) return reject();
    branches.push({ upperExclusive: branch[1]!, output: branch[2]! });
  }
  const semantics = numericDecisionSemantics(branches, final[1]!);
  if (!semantics) return Object.freeze({ status: "rejected", reason: "unsupported_semantics" });
  const objective: NumericDecisionObjective = Object.freeze({ profile: NUMERIC_DECISION_OBJECTIVE_PROFILE,
    intent: "lookup_current_local_numeric_decision", id: `numeric_decision_objective_${sha(NUMERIC_DECISION_OBJECTIVE_PROFILE + "\0" + normalized)}`,
    normalizedRequest: normalized, normalizedRequestSha256: sha(normalized), originalRequestSha256: sha(request),
    consumedRange: Object.freeze({ start: 0, end: request.length }), semantics });
  issued.add(objective);
  return Object.freeze({ status: "accepted", objective });
}
export function isNumericDecisionObjective(value: unknown): value is NumericDecisionObjective {
  return !!value && typeof value === "object" && issued.has(value);
}
