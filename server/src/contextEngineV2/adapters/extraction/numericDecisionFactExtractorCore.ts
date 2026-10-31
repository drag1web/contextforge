import { createHash } from "node:crypto";
import { isProxy } from "node:util/types";
import type ts from "typescript";
import type { NumericGuardParserCapabilities } from "./typescriptParserCapabilities.js";
import type { ClockPort } from "../../ports/clockPort.js";
import type { ExtractionResult, ExtractorInput, FactExtractorPort } from "../../ports/factExtractorPort.js";
import type { EntityId, FactId, JsonObject } from "../../contracts/index.js";
import type { NumericGuardSourceIdentity } from "./numericGuardFactExtractorCore.js";
import { canonicalFiniteDecimal } from "../../application/taskBehaviorObjective.js";
import { isNumericDecisionObjective, numericDecisionSemantics, NUMERIC_DECISION_BRANCH_LIMIT,
  type NumericDecisionObjective, type NumericDecisionSemantics } from "../../application/numericDecisionObjective.js";
import { createEntity, createLiteralFact, createRelationFact, limitation, type ExtractorContext, type SourceOffsets } from "./extractionSupport.js";

export const NUMERIC_DECISION_PROFILE = "numeric_decision_return/1" as const;
export const NUMERIC_DECISION_EXTRACTOR_ID = "numeric-decision-fact-extractor" as const;
export const NUMERIC_DECISION_LIMITS = Object.freeze({ sourceBytes: 32768, declarations: 32, astNodes: 4096, observations: 16, branches: NUMERIC_DECISION_BRANCH_LIMIT });
export interface NumericDecisionObservation {
  readonly profile: typeof NUMERIC_DECISION_PROFILE;
  readonly producer: Readonly<{ id: typeof NUMERIC_DECISION_EXTRACTOR_ID; version: "1"; method: "compiler_api" }>;
  readonly source: NumericGuardSourceIdentity;
  readonly scope: "declared_local_function";
  readonly functionEntityId: EntityId;
  readonly factId: FactId;
  readonly definitionFactId: FactId;
  readonly semantics: NumericDecisionSemantics;
  readonly ranges: Readonly<{ function: Readonly<SourceOffsets>; parameter: Readonly<SourceOffsets>;
    branches: readonly Readonly<{ condition: Readonly<SourceOffsets>; threshold: Readonly<SourceOffsets>; returnValue: Readonly<SourceOffsets> }>[];
    otherwise: Readonly<SourceOffsets> }>;
}
export interface NumericDecisionInspection {
  readonly reason: "complete" | "unsupported_language" | "input_identity_invalid" | "source_byte_limit" | "syntax_error" | "declaration_limit" | "ast_node_limit" | "observation_limit";
  readonly observations: readonly NumericDecisionObservation[];
  readonly examinedNodes: number;
}
// Original issuance only, NOT parser/session/read/commit authority. The genuine
// request-owned assembly must separately authenticate all of those boundaries.
const issued = new WeakMap<object, NumericDecisionInspection>();
export function inspectNumericDecisionExtraction(value: unknown): NumericDecisionInspection | undefined {
  return value && typeof value === "object" ? issued.get(value) : undefined;
}
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
function freeze<T>(value: T): T {
  if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

/** Typed-number functions only; no JS coercion inference. A finite-number domain
 * is a conditional source observation, not a proof about application callers.
 * Flat early-return guards OR a single complete if/else-if/else ladder. No other
 * statement, free variable, assignment, call, arithmetic or unresolved flow.
 */
export function createNumericDecisionFactExtractorCore(clock: ClockPort, parser: NumericGuardParserCapabilities): FactExtractorPort {
  const supports = (input: ExtractorInput) => /\.(?:ts|tsx|mts|cts)$/u.test(input.path);
  return Object.freeze({ id: NUMERIC_DECISION_EXTRACTOR_ID, version: "1", supports,
    async extract(input: ExtractorInput): Promise<ExtractionResult> {
      let examinedNodes = 0;
      const empty = (reason: NumericDecisionInspection["reason"]): ExtractionResult => {
        const value: ExtractionResult = { entities: [], facts: [], limitations: [limitation(NUMERIC_DECISION_EXTRACTOR_ID, "1",
          reason === "syntax_error" ? "syntax_error" : reason === "unsupported_language" ? "unsupported_language" : "unsupported_construct", reason)] };
        issued.set(value, freeze<NumericDecisionInspection>({ reason, observations: [], examinedNodes })); return freeze(value);
      };
      if (!supports(input)) return empty("unsupported_language");
      if ([input.snapshotId, input.fileId, input.path, input.contentFingerprint].some((value) => typeof value !== "string" || !value.length || value.length > 512) ||
        typeof input.content !== "string" || ![input.snapshotId, input.fileId].every((value) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(value)) ||
        /[\\:*?%#\p{Cc}\p{Cf}]/u.test(input.path) || input.path.split("/").some((part) => !part || part === "." || part === "..")) return empty("input_identity_invalid");
      if (input.content.length > 32768 || Buffer.byteLength(input.content, "utf8") > 32768) return empty("source_byte_limit");
      const captured: ExtractorInput = { snapshotId: input.snapshotId, fileId: input.fileId, path: input.path, content: input.content,
        contentFingerprint: input.contentFingerprint, language: input.language };
      if (Buffer.from(captured.content, "utf8").toString("utf8") !== captured.content || /\r(?!\n)/u.test(captured.content)) return empty("input_identity_invalid");
      const source = parser.createSourceFile(captured.path, captured.content, parser.ScriptTarget.Latest, true,
        captured.path.endsWith(".tsx") ? parser.ScriptKind.TSX : parser.ScriptKind.TS);
      const diagnostics = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
      if (!Array.isArray(diagnostics) || diagnostics.length) return empty("syntax_error");
      if (source.statements.length > 32) return empty("declaration_limit");
      const pending: ts.Node[] = [source];
      while (pending.length) {
        if (examinedNodes >= 4096) return empty("ast_node_limit");
        const node = pending.pop()!; examinedNodes += 1; parser.forEachChild(node, (child) => { pending.push(child); });
      }
      const offsets = (node: ts.Node): SourceOffsets => ({ start: node.getStart(source), end: node.getEnd() });
      const number = (node: ts.Node | undefined): string | undefined => {
        if (!node || !(parser.isNumericLiteral(node) || (parser.isPrefixUnaryExpression(node) && node.operator === parser.SyntaxKind.MinusToken && parser.isNumericLiteral(node.operand)))) return undefined;
        return canonicalFiniteDecimal(node.getText(source));
      };
      const numericReturn = (statement: ts.Statement | undefined): { output: string; node: ts.Node } | undefined => {
        if (statement && parser.isBlock(statement)) return statement.statements.length === 1 ? numericReturn(statement.statements[0]) : undefined;
        if (!statement || !parser.isReturnStatement(statement)) return undefined;
        const output = number(statement.expression); return output === undefined ? undefined : { output, node: statement.expression! };
      };
      const names = new Map<string, number>();
      for (const statement of source.statements) if (parser.isFunctionDeclaration(statement) && statement.name) names.set(statement.name.text, (names.get(statement.name.text) ?? 0) + 1);
      const context: ExtractorContext = { input: captured, extractorId: NUMERIC_DECISION_EXTRACTOR_ID, extractorVersion: "1", method: "compiler_api", observedAt: clock.nowIso() };
      const identity = freeze<NumericGuardSourceIdentity>({ snapshotId: captured.snapshotId, fileId: captured.fileId, path: captured.path,
        contentFingerprint: captured.contentFingerprint, sourceTextSha256: sha(captured.content), sourceBytes: Buffer.byteLength(captured.content, "utf8") });
      const module = createEntity(context, { semanticKey: `numeric_decision_module:${identity.sourceTextSha256}`, kind: "module", displayName: captured.path, source: { start: 0, end: captured.content.length } });
      const result: ExtractionResult = { entities: [], facts: [], limitations: [] }, observations: NumericDecisionObservation[] = [];
      let unsupported = 0;
      for (const statement of source.statements) {
        const recognize = () => {
          if (!parser.isFunctionDeclaration(statement) || !statement.name || !statement.body || statement.asteriskToken || statement.typeParameters?.length ||
            statement.modifiers?.some((modifier) => modifier.kind !== parser.SyntaxKind.ExportKeyword) || names.get(statement.name.text) !== 1 ||
            statement.parameters.length !== 1 || (statement.type && statement.type.kind !== parser.SyntaxKind.NumberKeyword)) return undefined;
          const parameter = statement.parameters[0]!;
          if (!parser.isIdentifier(parameter.name) || parameter.type?.kind !== parser.SyntaxKind.NumberKeyword || parameter.initializer ||
            parameter.questionToken || parameter.dotDotDotToken || parameter.modifiers?.length) return undefined;
          const branches: { upperExclusive: string; output: string }[] = [], ranges: NumericDecisionObservation["ranges"]["branches"][number][] = [];
          const add = (guard: ts.IfStatement): boolean => {
            if (branches.length >= NUMERIC_DECISION_BRANCH_LIMIT || !parser.isBinaryExpression(guard.expression) ||
              guard.expression.operatorToken.kind !== parser.SyntaxKind.LessThanToken || !parser.isIdentifier(guard.expression.left) ||
              guard.expression.left.text !== parameter.name.getText(source)) return false;
            const threshold = number(guard.expression.right), returned = numericReturn(guard.thenStatement);
            if (threshold === undefined || !returned) return false;
            branches.push({ upperExclusive: threshold, output: returned.output });
            ranges.push({ condition: offsets(guard.expression), threshold: offsets(guard.expression.right), returnValue: offsets(returned.node) }); return true;
          };
          const statements = statement.body.statements;
          let alternative: ReturnType<typeof numericReturn>;
          if (statements.length === 1 && parser.isIfStatement(statements[0]!)) {
            let cursor: ts.Statement | undefined = statements[0];
            while (cursor && parser.isIfStatement(cursor)) { if (!add(cursor)) return undefined; cursor = cursor.elseStatement; }
            alternative = numericReturn(cursor);
          } else {
            if (statements.length < 3 || statements.length > NUMERIC_DECISION_BRANCH_LIMIT + 1) return undefined;
            for (let index = 0; index < statements.length - 1; index += 1) {
              const guard = statements[index]!;
              if (!parser.isIfStatement(guard) || guard.elseStatement || !add(guard)) return undefined;
            }
            alternative = numericReturn(statements[statements.length - 1]);
          }
          if (!alternative) return undefined;
          const semantics = numericDecisionSemantics(branches, alternative.output); if (!semantics) return undefined;
          return { semantics, ranges: { function: offsets(statement), parameter: offsets(parameter), branches: ranges, otherwise: offsets(alternative.node) } };
        };
        const recognized = recognize(); if (!recognized) { unsupported += 1; continue; }
        if (observations.length >= 16) return empty("observation_limit");
        const entity = createEntity(context, { semanticKey: `numeric_decision_function:${identity.sourceTextSha256}:${recognized.ranges.function.start}`,
          kind: "function", displayName: parser.isFunctionDeclaration(statement) ? statement.name!.text : "", source: recognized.ranges.function });
        const definition = createRelationFact(context, { subject: module, predicate: "contains", object: entity, source: recognized.ranges.function });
        const rangeJson = (range: Readonly<SourceOffsets>): JsonObject => ({ start: range.start, end: range.end });
        const value: JsonObject = { schema: NUMERIC_DECISION_PROFILE, scope: "declared_local_function", domain: "finite_number", parameterOrdinal: 0,
          comparator: "ordered_lt", branches: recognized.semantics.branches.map((branch) => ({ ...branch })), otherwise: recognized.semantics.otherwise,
          snapshotId: identity.snapshotId, fileId: identity.fileId, path: identity.path, contentFingerprint: identity.contentFingerprint,
          sourceTextSha256: identity.sourceTextSha256, sourceBytes: identity.sourceBytes,
          ranges: { function: rangeJson(recognized.ranges.function), parameter: rangeJson(recognized.ranges.parameter),
            branches: recognized.ranges.branches.map((branch) => ({ condition: rangeJson(branch.condition), threshold: rangeJson(branch.threshold), returnValue: rangeJson(branch.returnValue) })),
            otherwise: rangeJson(recognized.ranges.otherwise) } };
        const fact = createLiteralFact(context, { subject: entity, predicate: NUMERIC_DECISION_PROFILE, object: { type: "json", value }, source: recognized.ranges.function });
        if (fact.kind !== "fact" || fact.object.type !== "json" || JSON.stringify(fact.object.value) !== JSON.stringify(value)) return empty("input_identity_invalid");
        result.entities.push(entity); result.facts.push(definition, fact);
        observations.push(freeze<NumericDecisionObservation>({ profile: NUMERIC_DECISION_PROFILE, producer: { id: NUMERIC_DECISION_EXTRACTOR_ID, version: "1", method: "compiler_api" },
          source: identity, scope: "declared_local_function", functionEntityId: entity.id, factId: fact.id, definitionFactId: definition.id,
          semantics: recognized.semantics, ranges: recognized.ranges }));
      }
      if (observations.length) result.entities.unshift(module);
      if (unsupported) result.limitations.push(limitation(NUMERIC_DECISION_EXTRACTOR_ID, "1", "unsupported_construct", "unsupported_declarations_omitted"));
      issued.set(result, freeze<NumericDecisionInspection>({ reason: "complete", observations, examinedNodes })); return freeze(result);
    },
  });
}

/** A local comparison, not an admission token. Copied JSON loses original
 * issuance. Request/session/read/parse/commit/purpose are checked by assembly. */
export function matchNumericDecisionWitness(objective: NumericDecisionObjective, extraction: unknown, current: NumericGuardSourceIdentity): NumericDecisionObservation | undefined {
  if (!isNumericDecisionObjective(objective) || !current || typeof current !== "object" || isProxy(current)) return undefined;
  const keys = ["snapshotId", "fileId", "path", "contentFingerprint", "sourceTextSha256", "sourceBytes"] as const;
  if (Reflect.ownKeys(current).length !== keys.length || keys.some((key) => { const d = Object.getOwnPropertyDescriptor(current, key); return !d || !("value" in d); })) return undefined;
  const inspection = inspectNumericDecisionExtraction(extraction); if (!inspection || inspection.reason !== "complete") return undefined;
  const matches = inspection.observations.filter((observation) => keys.every((key) => current[key] === observation.source[key]) &&
    JSON.stringify(objective.semantics) === JSON.stringify(observation.semantics));
  return matches.length === 1 ? matches[0] : undefined;
}
