import { createHash } from "node:crypto";
import type ts from "typescript";
import type { NumericGuardParserCapabilities } from "./typescriptParserCapabilities.js";
import type { ClockPort } from "../../ports/clockPort.js";
import type { ExtractionResult, ExtractorInput, FactExtractorPort } from "../../ports/factExtractorPort.js";
import type { FactId, EntityId, JsonObject } from "../../contracts/index.js";
import { canonicalFiniteDecimal, type NumericGuardSemantics } from "../../application/taskBehaviorObjective.js";
import { createEntity, createLiteralFact, createRelationFact, limitation,
  type ExtractorContext, type SourceOffsets } from "./extractionSupport.js";

export const NUMERIC_GUARD_EXTRACTOR_ID = "numeric-guard-fact-extractor";
export const NUMERIC_GUARD_EXTRACTOR_VERSION = "1";
export const NUMERIC_GUARD_PROFILE = "numeric_guard_return/1" as const;
export const NUMERIC_GUARD_LIMITS = Object.freeze({ sourceBytes: 32 * 1024, declarations: 32,
  astNodes: 4096, observations: 16 });
export interface NumericGuardSourceIdentity {
  readonly snapshotId: string;
  readonly fileId: string;
  readonly path: string;
  readonly contentFingerprint: string;
  readonly sourceTextSha256: string;
  readonly sourceBytes: number;
}
export interface NumericGuardObservation {
  readonly profile: typeof NUMERIC_GUARD_PROFILE;
  readonly producer: Readonly<{ id: typeof NUMERIC_GUARD_EXTRACTOR_ID; version: typeof NUMERIC_GUARD_EXTRACTOR_VERSION; method: "compiler_api" }>;
  readonly scope: "declared_local_function";
  readonly source: NumericGuardSourceIdentity;
  readonly functionEntityId: EntityId;
  readonly factId: FactId;
  readonly definitionFactId: FactId;
  readonly semantics: NumericGuardSemantics;
  readonly ranges: Readonly<{ function: Readonly<SourceOffsets>; parameter: Readonly<SourceOffsets>;
    comparison: Readonly<SourceOffsets>; threshold: Readonly<SourceOffsets>;
    thenReturn: Readonly<SourceOffsets>; alternativeReturn: Readonly<SourceOffsets> }>;
}
export interface NumericGuardExtractionInspection {
  readonly observations: readonly NumericGuardObservation[];
  readonly examinedNodes: number;
  readonly examinedDeclarations: number;
  readonly unsupportedDeclarations: number;
  readonly reason: "complete" | "unsupported_language" | "input_identity_invalid" | "source_byte_limit" |
    "declaration_limit" | "ast_node_limit" | "observation_limit" | "syntax_error";
}

// Local object issuance only. The core accepts a capability-shaped dependency;
// neither this WeakMap nor a public producer label attests genuine parser/Runner
// ownership or physical bytes. The explicit genuine custodian is the opt-in seam.
// Registry/Runner clones intentionally do NOT inherit this local object identity.
const issuedResults = new WeakMap<object, NumericGuardExtractionInspection>();
export function inspectNumericGuardExtraction(result: unknown): NumericGuardExtractionInspection | undefined {
  return result && typeof result === "object" ? issuedResults.get(result) : undefined;
}
function freezeData<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const entry of Object.values(value)) freezeData(entry);
    Object.freeze(value);
  }
  return value;
}
const digest = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");
const extensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]);
const extension = (path: string): string => path.toLowerCase().match(/\.[^./\\]+$/u)?.[0] ?? "";

/** No TS runtime import, source read, global lookup, registration or extra parse.
 * Whole-file work-limit/syntax failure discards ALL observations. Unsupported
 * declarations have no observation; a complete supported local declaration can
 * coexist with unrelated declarations. No whole-program behavior is asserted.
 */
export function createNumericGuardFactExtractorCore(clock: ClockPort, parser: NumericGuardParserCapabilities): FactExtractorPort {
  const supports = (input: ExtractorInput): boolean => typeof input.path === "string" && extensions.has(extension(input.path));
  return Object.freeze({
    id: NUMERIC_GUARD_EXTRACTOR_ID, version: NUMERIC_GUARD_EXTRACTOR_VERSION, supports,
    async extract(input: ExtractorInput): Promise<ExtractionResult> {
      let examinedNodes = 0, examinedDeclarations = 0, unsupportedDeclarations = 0;
      const empty = (reason: NumericGuardExtractionInspection["reason"]): ExtractionResult => {
        const result: ExtractionResult = { entities: [], facts: [], limitations: [limitation(
          NUMERIC_GUARD_EXTRACTOR_ID, NUMERIC_GUARD_EXTRACTOR_VERSION,
          reason === "syntax_error" ? "syntax_error" : reason === "unsupported_language" ? "unsupported_language" : "unsupported_construct", reason)] };
        freezeData(result);
        issuedResults.set(result, freezeData<NumericGuardExtractionInspection>({ observations: [], examinedNodes, examinedDeclarations, unsupportedDeclarations, reason }));
        return result;
      };
      if (!supports(input)) return empty("unsupported_language");
      if ([input.snapshotId, input.fileId, input.path, input.contentFingerprint].some((s) =>
        typeof s !== "string" || !s.length || s.length > 512) || typeof input.content !== "string") return empty("input_identity_invalid");
      if (![input.snapshotId, input.fileId].every((id) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(id)) ||
        /[\\:*?%#\p{Cc}\p{Cf}]/u.test(input.path) || input.path.split("/").some((p) => !p || p === "." || p === "..")) {
        return empty("input_identity_invalid"); // Relative identity only; this grants no source-read permission.
      }
      // Check UTF-16 length before UTF-8 counting/allocation. No parser work yet.
      if (input.content.length > NUMERIC_GUARD_LIMITS.sourceBytes ||
        Buffer.byteLength(input.content, "utf8") > NUMERIC_GUARD_LIMITS.sourceBytes) return empty("source_byte_limit");
      // Capture primitives, never retain caller-owned input records.
      const captured: ExtractorInput = { snapshotId: input.snapshotId, fileId: input.fileId, path: input.path,
        content: input.content, contentFingerprint: input.contentFingerprint, language: input.language };
      if (Buffer.from(captured.content, "utf8").toString("utf8") !== captured.content || /\r(?!\n)/u.test(captured.content)) {
        return empty("input_identity_invalid"); // No lossy text/byte or lone-CR span association.
      }
      const ext = extension(captured.path);
      const kind = ext === ".tsx" ? parser.ScriptKind.TSX : ext === ".jsx" ? parser.ScriptKind.JSX :
        [".js", ".mjs", ".cjs"].includes(ext) ? parser.ScriptKind.JS : parser.ScriptKind.TS;
      const source = parser.createSourceFile(captured.path, captured.content, parser.ScriptTarget.Latest, true, kind);
      // TS SourceFile's public type omits this parser-owned diagnostic collection.
      // Reading this one known field does not grant arbitrary TS capabilities.
      const diagnostics = (source as ts.SourceFile & { parseDiagnostics: readonly ts.Diagnostic[] }).parseDiagnostics;
      if (!Array.isArray(diagnostics) || diagnostics.length) return empty("syntax_error");
      if (source.statements.length > NUMERIC_GUARD_LIMITS.declarations) return empty("declaration_limit");
      const pending: ts.Node[] = [source];
      while (pending.length) {
        // A pending node beyond the ceiling is neither popped nor examined.
        // A fully drained 4096-node traversal is complete; another pending node
        // rejects the whole extraction with examinedNodes still exactly 4096.
        if (examinedNodes >= NUMERIC_GUARD_LIMITS.astNodes) return empty("ast_node_limit");
        const node = pending.pop()!;
        examinedNodes += 1;
        parser.forEachChild(node, (child) => { pending.push(child); });
      }
      const offsets = (node: ts.Node): SourceOffsets => ({ start: node.getStart(source), end: node.getEnd() });
      const booleanReturn = (node: ts.Node | undefined): { node: ts.ReturnStatement; value: boolean } | undefined => {
        if (!node || !parser.isReturnStatement(node) || !node.expression) return undefined;
        if (node.expression.kind === parser.SyntaxKind.TrueKeyword) return { node, value: true };
        if (node.expression.kind === parser.SyntaxKind.FalseKeyword) return { node, value: false };
        return undefined;
      };
      const branchReturn = (node: ts.Statement): ReturnType<typeof booleanReturn> => {
        if (parser.isBlock(node)) return node.statements.length === 1 ? booleanReturn(node.statements[0]) : undefined;
        return booleanReturn(node);
      };
      const names = new Map<string, number>();
      for (const statement of source.statements) {
        if (parser.isFunctionDeclaration(statement) && statement.name) {
          names.set(statement.name.text, (names.get(statement.name.text) ?? 0) + 1);
        }
      }
      const context: ExtractorContext = { input: captured, extractorId: NUMERIC_GUARD_EXTRACTOR_ID,
        extractorVersion: NUMERIC_GUARD_EXTRACTOR_VERSION, method: "compiler_api", observedAt: clock.nowIso() };
      const sourceIdentity = freezeData<NumericGuardSourceIdentity>({ snapshotId: captured.snapshotId, fileId: captured.fileId,
        path: captured.path, contentFingerprint: captured.contentFingerprint, sourceTextSha256: digest(captured.content),
        sourceBytes: Buffer.byteLength(captured.content, "utf8") });
      const result: ExtractionResult = { entities: [], facts: [], limitations: [] };
      const observations: NumericGuardObservation[] = [];
      const module = createEntity(context, { semanticKey: `numeric_module:${sourceIdentity.sourceTextSha256}`,
        kind: "module", displayName: captured.path, source: { start: 0, end: captured.content.length } });
      for (const statement of source.statements) {
        examinedDeclarations += 1;
        // Complete closed syntactic recognizer, not a name-based behavioral guess.
        const recognize = (): Omit<NumericGuardObservation, "functionEntityId" | "factId" | "definitionFactId"> | undefined => {
          if (!parser.isFunctionDeclaration(statement) || !statement.name || !statement.body || statement.asteriskToken ||
            statement.typeParameters?.length || statement.parameters.length !== 1 || names.get(statement.name.text) !== 1 ||
            statement.modifiers?.some((m) => m.kind !== parser.SyntaxKind.ExportKeyword) ||
            (statement.type && statement.type.kind !== parser.SyntaxKind.BooleanKeyword)) return undefined;
          const parameter = statement.parameters[0]!;
          if (!parser.isIdentifier(parameter.name) || parameter.initializer || parameter.dotDotDotToken || parameter.questionToken ||
            parameter.modifiers?.length || (parameter.type && parameter.type.kind !== parser.SyntaxKind.NumberKeyword)) return undefined;
          const statements = statement.body.statements;
          const guard = statements[0];
          if (!guard || !parser.isIfStatement(guard) || !parser.isBinaryExpression(guard.expression)) return undefined;
          const comparison = guard.expression;
          if (comparison.operatorToken.kind !== parser.SyntaxKind.LessThanToken || !parser.isIdentifier(comparison.left) ||
            comparison.left.text !== parameter.name.text) return undefined;
          const literal = comparison.right;
          if (!(parser.isNumericLiteral(literal) || (parser.isPrefixUnaryExpression(literal) &&
            literal.operator === parser.SyntaxKind.MinusToken && parser.isNumericLiteral(literal.operand)))) return undefined;
          const threshold = canonicalFiniteDecimal(literal.getText(source));
          if (threshold === undefined) return undefined;
          const then = branchReturn(guard.thenStatement);
          const alternative = guard.elseStatement ? branchReturn(guard.elseStatement) : booleanReturn(statements[1]);
          if (!then || !alternative || statements.length !== (guard.elseStatement ? 1 : 2)) return undefined;
          return { profile: NUMERIC_GUARD_PROFILE,
            producer: { id: NUMERIC_GUARD_EXTRACTOR_ID, version: NUMERIC_GUARD_EXTRACTOR_VERSION, method: "compiler_api" },
            scope: "declared_local_function", source: sourceIdentity,
            semantics: { domain: "finite_number", parameterOrdinal: 0, comparator: "lt", threshold,
              whenTrue: then.value, otherwise: alternative.value },
            ranges: { function: offsets(statement), parameter: offsets(parameter), comparison: offsets(comparison),
              threshold: offsets(literal), thenReturn: offsets(then.node), alternativeReturn: offsets(alternative.node) } };
        };
        const recognized = recognize();
        if (!recognized) { unsupportedDeclarations += 1; continue; }
        if (observations.length === NUMERIC_GUARD_LIMITS.observations) return empty("observation_limit");
        const functionName = (statement as ts.FunctionDeclaration).name!.text;
        const entity = createEntity(context, { semanticKey: `numeric_function:${sourceIdentity.sourceTextSha256}:${recognized.ranges.function.start}`,
          kind: "function", displayName: functionName, source: recognized.ranges.function });
        const definition = createRelationFact(context, { subject: module, predicate: "contains", object: entity,
          source: recognized.ranges.function });
        // Closed JSON carries the semantic tuple AND full text digest in fact identity.
        const object: JsonObject = { schema: NUMERIC_GUARD_PROFILE, scope: recognized.scope,
          parameterOrdinal: 0, domain: "finite_number", comparator: "lt", threshold: recognized.semantics.threshold,
          whenTrue: recognized.semantics.whenTrue, otherwise: recognized.semantics.otherwise,
          sourceTextSha256: sourceIdentity.sourceTextSha256, sourceBytes: sourceIdentity.sourceBytes,
          snapshotId: captured.snapshotId, fileId: captured.fileId, path: captured.path, contentFingerprint: captured.contentFingerprint,
          ranges: Object.fromEntries(Object.entries(recognized.ranges).map(([key, value]) => [key, { start: value.start, end: value.end }])) };
        const fact = createLiteralFact(context, { subject: entity, predicate: NUMERIC_GUARD_PROFILE,
          object: { type: "json", value: object }, source: recognized.ranges.function });
        if (fact.kind !== "fact" || fact.object.type !== "json" || JSON.stringify(fact.object.value) !== JSON.stringify(object)) {
          return empty("input_identity_invalid"); // Redacted metadata cannot silently change the semantic record.
        }
        result.entities.push(entity); result.facts.push(definition, fact);
        observations.push({ ...recognized, functionEntityId: entity.id, factId: fact.id, definitionFactId: definition.id });
      }
      if (observations.length) result.entities.unshift(module);
      if (unsupportedDeclarations) result.limitations.push(limitation(NUMERIC_GUARD_EXTRACTOR_ID,
        NUMERIC_GUARD_EXTRACTOR_VERSION, "unsupported_construct", "unsupported_declarations_omitted"));
      freezeData(result);
      issuedResults.set(result, freezeData<NumericGuardExtractionInspection>({ observations, examinedNodes, examinedDeclarations, unsupportedDeclarations, reason: "complete" }));
      return result;
    },
  });
}
