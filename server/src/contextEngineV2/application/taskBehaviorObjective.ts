import { createHash } from "node:crypto";

/** Closed English profile; this is request interpretation, never source authority.
 * Grammar (case-insensitive; ASCII space/tab/CR/LF runs; optional final period):
 * Find a local function that returns BOOL when its finite-number argument is
 * less than DECIMAL and BOOL otherwise[.]
 * DECIMAL: optional '-', 0 or 1..6 digits without leading zero, optional 1..6
 * fractional digits. Number -> String must round-trip exactly. No -0, exponent,
 * '+', trailing fractional zero, separator, hex, NaN or Infinity. Comparison is
 * JavaScript Number '<' over finite-number inputs, NOT runtime input validation.
 */
export const TASK_BEHAVIOR_OBJECTIVE_PROFILE = "finite_number_lt_boolean_lookup/1" as const;
export const TASK_BEHAVIOR_REQUEST_LIMIT = 512;
export interface NumericGuardSemantics {
  readonly domain: "finite_number";
  readonly parameterOrdinal: 0;
  readonly comparator: "lt";
  readonly threshold: string;
  readonly whenTrue: boolean;
  readonly otherwise: boolean;
}
export interface TaskBehaviorObjective {
  readonly profile: typeof TASK_BEHAVIOR_OBJECTIVE_PROFILE;
  readonly intent: "lookup_current_local_behavior";
  readonly id: string;
  readonly normalizedRequest: string;
  readonly normalizedRequestSha256: string;
  readonly originalRequestSha256: string;
  readonly consumedRange: Readonly<{ start: 0; end: number }>;
  readonly semantics: NumericGuardSemantics;
}
export type TaskBehaviorObjectiveResult =
  | Readonly<{ status: "accepted"; objective: TaskBehaviorObjective }>
  | Readonly<{ status: "rejected"; reason: "request_bounds" | "unsupported_objective" | "unsupported_threshold" }>;
const issuedObjectives = new WeakSet<object>();
const digest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** Canonical finite decimal subset shared with the separately selected extractor. */
export function canonicalFiniteDecimal(text: string): string | undefined {
  if (typeof text !== "string" || !/^-?(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,6})?$/u.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) && !Object.is(value, -0) && String(value) === text ? text : undefined;
}

/** No best-effort substring, ignored clause, target inference or language fallback. */
export function parseTaskBehaviorObjective(request: string): TaskBehaviorObjectiveResult {
  if (typeof request !== "string" || !request.length || request.length > TASK_BEHAVIOR_REQUEST_LIMIT) {
    return Object.freeze({ status: "rejected", reason: "request_bounds" });
  }
  // Only documented whitespace and printable ASCII are in this language profile.
  if (/[^\x20-\x7e\t\r\n]/u.test(request)) return Object.freeze({ status: "rejected", reason: "unsupported_objective" });
  const normalizedRequest = request.replace(/[ \t\r\n]+/gu, " ").trim().toLowerCase().replace(/\.$/u, "");
  const match = /^find a local function that returns (true|false) when its finite-number argument is less than ([^ ]+) and (true|false) otherwise$/u.exec(normalizedRequest);
  if (!match) return Object.freeze({ status: "rejected", reason: "unsupported_objective" });
  const threshold = canonicalFiniteDecimal(match[2]!);
  if (threshold === undefined) return Object.freeze({ status: "rejected", reason: "unsupported_threshold" });
  const normalizedRequestSha256 = digest(normalizedRequest);
  const objective: TaskBehaviorObjective = Object.freeze({
    profile: TASK_BEHAVIOR_OBJECTIVE_PROFILE, intent: "lookup_current_local_behavior",
    id: `task_behavior_${digest(TASK_BEHAVIOR_OBJECTIVE_PROFILE + "\0" + normalizedRequest)}`,
    normalizedRequest, normalizedRequestSha256, originalRequestSha256: digest(request),
    consumedRange: Object.freeze({ start: 0 as const, end: request.length }),
    semantics: Object.freeze({ domain: "finite_number", parameterOrdinal: 0, comparator: "lt", threshold,
      whenTrue: match[1] === "true", otherwise: match[3] === "true" }),
  });
  issuedObjectives.add(objective);
  return Object.freeze({ status: "accepted", objective });
}

/** Issuance is request-parser ownership, NOT canonical request or inspection authority. */
export function isTaskBehaviorObjective(value: unknown): value is TaskBehaviorObjective {
  return !!value && typeof value === "object" && issuedObjectives.has(value);
}
