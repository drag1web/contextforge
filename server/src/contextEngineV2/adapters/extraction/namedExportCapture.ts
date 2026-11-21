import { createHash } from "node:crypto";
import type { FactRecord } from "../../contracts/index.js";
import type { ExtractionResult, ExtractorInput } from "../../ports/index.js";
import { stableSerialize } from "./extractionSupport.js";
import { readGenuineNamedExportOperation } from "./genuineTypeScriptParserAdmission.js";

interface NamedExportEvidence {
  assertActive(): void;
  contribution: ExtractionResult;
  facts: readonly FactRecord[];
}

interface PendingCapture {
  started: boolean;
  failed: boolean;
  evidence?: NamedExportEvidence;
}

const pending = new WeakMap<ExtractorInput, PendingCapture>();
const captures = new WeakMap<object, {
  input: ExtractorInput;
  result: ExtractionResult;
  resultHash: string;
  evidence: NamedExportEvidence;
}>();

export function hasNamedExportCapture(input: ExtractorInput): boolean {
  return pending.has(input);
}

function invalidCapture(): never {
  throw new Error("Invalid named export capture.");
}

/** The only source of witnesses is the admitted parser's sealed operation. */
export async function extractIntoNamedExportCapture(
  input: ExtractorInput,
  operation: object,
): Promise<ExtractionResult> {
  const capture = pending.get(input);
  if (!capture) invalidCapture();
  const genuine = readGenuineNamedExportOperation(operation, input);
  if (!genuine || capture.started || capture.failed) {
    capture.failed = true;
    invalidCapture();
  }
  capture.started = true;
  try {
    genuine.assertActive();
    const { result, facts } = await genuine.extract();
    genuine.assertActive();
    if (pending.get(input) !== capture || capture.failed) invalidCapture();
    if (facts.length > 0) {
      // The registry merges and clones ordinary output before returning it.
      capture.evidence = {
        assertActive: genuine.assertActive,
        contribution: structuredClone(result),
        facts: structuredClone(facts),
      };
    }
    return result;
  } catch (error) {
    capture.failed = true;
    throw error;
  }
}

function containsAll<T>(combined: readonly T[], genuine: readonly T[]): boolean {
  const identities = new Set(combined.map(stableSerialize));
  return genuine.every(record => identities.has(stableSerialize(record)));
}

function resultHash(result: ExtractionResult): string {
  return createHash("sha256").update(stableSerialize(result)).digest("hex");
}

export async function captureNamedExports(
  input: ExtractorInput,
  extract: () => Promise<ExtractionResult>,
): Promise<{ result: ExtractionResult; receipt?: object }> {
  Object.freeze(input);
  if (pending.has(input)) throw new Error("Named export capture already active.");
  const capture: PendingCapture = { started: false, failed: false };
  pending.set(input, capture);
  try {
    const result = await extract();
    const { evidence } = capture;
    if (capture.failed || !evidence) return { result };
    evidence.assertActive();
    const { contribution } = evidence;
    if (!containsAll(result.entities, contribution.entities) ||
        !containsAll(result.facts, contribution.facts) ||
        !containsAll(result.limitations, contribution.limitations)) invalidCapture();
    const receipt = Object.freeze(Object.create(null)) as object;
    captures.set(receipt, { input, result, resultHash: resultHash(result), evidence });
    return { result, receipt };
  } finally {
    pending.delete(input);
  }
}

export function takeNamedExports(
  receipt: object,
  input: ExtractorInput,
  result: unknown,
): readonly FactRecord[] | undefined {
  const capture = captures.get(receipt);
  if (!capture || capture.input !== input || capture.result !== result) return undefined;
  captures.delete(receipt);
  try {
    capture.evidence.assertActive();
    return resultHash(capture.result) === capture.resultHash ? capture.evidence.facts : undefined;
  } catch {
    return undefined;
  }
}

