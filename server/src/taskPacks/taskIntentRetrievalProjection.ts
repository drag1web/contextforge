import { createHash } from "node:crypto";
import { types } from "node:util";
import { isSecretLikeSemanticLiteral } from "../contextEngineV2/domain/semanticLiteralSafety.js";
import { isSecretLikePath } from "../selection/safetyPolicy.js";
import type { TaskIntentAnalysis } from "../ollama/taskIntentAnalyzer.js";
import type { RetrievalProducer, RetrievalSuggestionInput } from "../contextEngineV2/application/retrievalBasis.js";

// A pure projection, not an issuer/capability. Only the backend route owns the
// current analysis; canonical preparation retains that exact instance privately.
export type IntentRetrievalIneligibility = "intent_bounds" | "intent_text_profile";
export type TaskIntentRetrievalProjection = Readonly<{
  status: "eligible"; identity: string; schemaVersion: 1; algorithmVersion: 1;
  producer: RetrievalProducer; suggestions: readonly RetrievalSuggestionInput[];
  inputCount: number; proposedCount: number; omittedCount: number;
  selectionPolicy: "field_round_robin_v1";
}> | Readonly<{ status: "not_eligible"; reason: IntentRetrievalIneligibility }>;

class IntentProfileLimit extends Error {
  constructor(readonly reason: IntentRetrievalIneligibility) { super(reason); }
}
function invalid(): never { throw new Error("retrieval_intent_invalid"); }
function object(value: unknown): object {
  if (!value || typeof value !== "object" || types.isProxy(value) || Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  return value;
}
function field(value: object, key: string, optional = false): unknown {
  const d = Object.getOwnPropertyDescriptor(value, key);
  if (!d && optional) return undefined;
  if (!d || !("value" in d) || !d.enumerable) invalid();
  return d.value;
}
function term(value: unknown): string {
  if (typeof value !== "string") invalid();
  if (value.length > 160) throw new IntentProfileLimit("intent_bounds");
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) invalid();
  if (!value || value !== value.trim() || /[\p{Cc}\p{Cf}]/u.test(value) ||
    isSecretLikeSemanticLiteral(value) || isSecretLikePath(value)) throw new IntentProfileLimit("intent_text_profile");
  return value;
}
function terms(value: unknown): string[] {
  if (!value || typeof value !== "object" || types.isProxy(value) || !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype) invalid();
  if (value.length > 64) throw new IntentProfileLimit("intent_bounds");
  if (Reflect.ownKeys(value).length !== value.length + 1) invalid();
  return Array.from({ length: value.length }, (_, i) => term(field(value, String(i))));
}

/** No analysis, translation, user confirmation or path inference is performed. */
export function projectTaskIntentRetrieval(intent: TaskIntentAnalysis): TaskIntentRetrievalProjection {
  try {
    const root = object(intent), understanding = object(field(root, "taskUnderstanding"));
    const source = field(root, "source"), understandingSource = field(understanding, "source");
    const schemaVersion = field(understanding, "schemaVersion");
    const action = field(understanding, "action"), reviewStatus = field(understanding, "reviewStatus", true);
    if (!["fallback", "ollama"].includes(source as string) ||
      !["fallback", "merged"].includes(understandingSource as string) || schemaVersion !== 1 ||
      !["create", "update", "replace", "remove", "fix", "refactor", "review", "test", "document",
        "configure", "investigate", "unknown"].includes(action as string) ||
      (reviewStatus !== undefined && !["not_required", "pending", "accepted"].includes(reviewStatus as string))) invalid();
    // Fixed field list and order. All consumed values (including omitted
    // proposals) are bound; requestedChanges/free prose and explicit targets
    // are deliberately NOT consumed, reclassified or rewritten.
    const channels = [
      { field: "recommendedSearchTerms", kind: "literal_term" as const, values: terms(field(root, "recommendedSearchTerms")) },
      { field: "domainTerms", kind: "concept" as const, values: terms(field(root, "domainTerms")) },
      { field: "fileRoleHints", kind: "role" as const, values: terms(field(root, "fileRoleHints")) },
      { field: "mentionedEntities", kind: "concept" as const, values: terms(field(root, "mentionedEntities")) },
      { field: "taskUnderstanding.targetHints", kind: "concept" as const, values: terms(field(understanding, "targetHints")) },
      { field: "taskUnderstanding.action", kind: "action" as const, values: action === "unknown" ? [] : [action as string] },
    ];
    const consumed = { schemaVersion: 1, algorithmVersion: 1, selectionPolicy: "field_round_robin_v1" as const, source, understandingSource,
      understandingSchemaVersion: schemaVersion, action, reviewStatus: reviewStatus ?? null, channels };
    const identity = "sha256:" + createHash("sha256").update(JSON.stringify(consumed), "utf8").digest("hex");
    const provenance = source === "fallback" && understandingSource === "fallback"
      ? "deterministic_understanding" as const : "model_inferred" as const;
    const suggestions: RetrievalSuggestionInput[] = [];
    const inputCount = channels.reduce((sum, c) => sum + c.values.length, 0);
    for (let index = 0; index < 64 && suggestions.length < 96; index += 1) {
      for (const channel of channels) {
        if (channel.values[index] !== undefined && suggestions.length < 96) {
          suggestions.push(Object.freeze({ kind: channel.kind, value: channel.values[index]!, provenance,
            parentIdentity: identity, transformation: "provided_intent" as const }));
        }
      }
    }
    return Object.freeze({ status: "eligible" as const, identity, schemaVersion: 1 as const, algorithmVersion: 1 as const,
      producer: Object.freeze({ id: "normalized_intent_data" as const, schemaVersion: 1 as const, algorithmVersion: 1 as const }),
      suggestions: Object.freeze(suggestions), inputCount, proposedCount: suggestions.length,
      omittedCount: inputCount - suggestions.length, selectionPolicy: consumed.selectionPolicy });
  } catch (error) {
    if (error instanceof IntentProfileLimit) return Object.freeze({ status: "not_eligible", reason: error.reason });
    throw error;
  }
}
