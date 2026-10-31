import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { parseTaskBehaviorObjective, canonicalFiniteDecimal, type TaskBehaviorObjective } from "../application/taskBehaviorObjective.js";
import { compareTaskSourceWitnesses } from "../application/sourceBehaviorWitness.js";
import { inspectNumericGuardExtraction } from "../adapters/extraction/numericGuardFactExtractorCore.js";
import { createOptInNumericGuardExtractor } from "../adapters/extraction/optInNumericGuardExtractor.js";
import type { ExtractorInput } from "../ports/factExtractorPort.js";

// Source authored only: every scenario NOT_RUN until separately authorized.
// No parser import/admission, fixtures, assertions or extraction at module entry.
async function main(): Promise<void> {
  const { createGenuineTypeScriptParserCustodian } = await import("../adapters/extraction/genuineTypeScriptParserAdmission.js");
  const clock = Object.freeze({ nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) });
  const custodian = createGenuineTypeScriptParserCustodian(), grant = custodian.admit();
  const extractor = createOptInNumericGuardExtractor(custodian, grant.session, grant.custody, clock);
  const request = "Find a local function that returns true when its finite-number argument is less than 10 and false otherwise.";
  function objective(text = request): TaskBehaviorObjective {
    const result = parseTaskBehaviorObjective(text);
    assert.equal(result.status, "accepted");
    assert.ok(result.status === "accepted"); return result.objective;
  }
  const digest = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
  async function extracted(content: string, filePath = "lib/alpha.ts") {
    const input: ExtractorInput = { snapshotId: "snapshot_unit" as ExtractorInput["snapshotId"],
      fileId: "entity_unit" as ExtractorInput["fileId"], path: filePath, content,
      contentFingerprint: "sha256:" + digest(content), language: "typescript" };
    const extraction = await extractor.extract(input);
    return { extraction, current: { snapshotId: input.snapshotId, fileId: input.fileId, path: input.path,
      contentFingerprint: input.contentFingerprint, sourceTextSha256: digest(content), sourceBytes: Buffer.byteLength(content, "utf8") } };
  }
  const source = "export function sample(n: number): boolean { if (n < 10) return true; return false; }\n";
  const cases: Array<[string, () => void | Promise<void>]> = [
    ["01 complete controlled request and original request identity", () => {
      const a = objective(), b = objective(" \tFIND a local function that returns TRUE\nwhen its finite-number argument is less than 10 and FALSE otherwise ");
      assert.equal(a.id, b.id); assert.equal(a.normalizedRequest, b.normalizedRequest);
      assert.equal(a.originalRequestSha256, digest(request)); assert.notEqual(a.originalRequestSha256, b.originalRequestSha256);
      assert.deepEqual(a.consumedRange, { start: 0, end: request.length });
      assert.deepEqual(a.semantics, { domain: "finite_number", parameterOrdinal: 0, comparator: "lt", threshold: "10", whenTrue: true, otherwise: false });
      assert.ok(Object.isFrozen(a) && Object.isFrozen(a.semantics));
    }],
    ["02 desired changes negation clauses and target qualifiers reject", () => {
      const rejected = ["Add a local function that returns true.", request.replace("Find", "Fix"), request.replace("Find", "Implement"),
        request.replace("Find", "Change"), request.replace("Find", "Replace"), request + " Also log the result.",
        request.replace("a local function", "a local function named sample"), request.replace("a local function", "a local function in lib/alpha.ts"),
        request.replace("finite-number", "number"), request.replace("less than", "greater than"), request.replace("less than", "not less than"),
        request.replace("otherwise.", "otherwise except for zero."), request.replace("argument", "request argument"),
        request.replace("otherwise.", "otherwise and send a notification."), "Найди функцию, возвращающую true.", request + "."];
      for (const text of rejected) assert.equal(parseTaskBehaviorObjective(text).status, "rejected");
    }],
    ["03 finite decimal and Boolean semantics are request-derived", async () => {
      for (const value of ["0", "-12", "0.125", "999999.999999"]) assert.equal(canonicalFiniteDecimal(value), value);
      for (const value of ["-0", "-0.0", "+1", "01", "1.0", "0.100", "1e2", "0x10", "NaN", "Infinity", "1000000", "0.0000001"]) {
        assert.equal(canonicalFiniteDecimal(value), undefined);
        assert.equal(parseTaskBehaviorObjective(request.replace("10", value)).status, "rejected");
      }
      const a = objective(request.replace("true when", "false when").replace("10", "-2.5").replace("false otherwise", "true otherwise"));
      assert.equal(a.semantics.threshold, "-2.5"); assert.equal(a.semantics.whenTrue, false); assert.equal(a.semantics.otherwise, true);
      const inverted = source.replace("< 10", "< -2.5").replace("return true; return false;", "return false; return true;");
      assert.equal(compareTaskSourceWitnesses(a, [await extracted(inverted)]).status, "candidate");
    }],
    ["04 genuine local structure matches independently of file and binding names", async () => {
      const a = await extracted(source), b = await extracted(source.replaceAll("sample", "different").replaceAll("n:", "value:").replace("n <", "value <"), "other/renamed.ts");
      const ra = compareTaskSourceWitnesses(objective(), [a]), rb = compareTaskSourceWitnesses(objective(), [b]);
      assert.equal(ra.status, "candidate"); assert.equal(rb.status, "candidate");
      assert.deepEqual(ra.candidates[0]!.semantics, rb.candidates[0]!.semantics);
      assert.notEqual(ra.candidates[0]!.factId, rb.candidates[0]!.factId);
      assert.equal(ra.candidates[0]!.acceptance, "unaccepted_local_candidate");
    }],
    ["05 comparator threshold branch and conditional near matches abstain", async () => {
      for (const text of [source.replace("< 10", "<= 10"), source.replace("< 10", "> 10"), source.replace("< 10", "< 11"),
        source.replace("return true", "return false"), source.replace("return false", "return true"),
        source.replace("n < 10", "n < 10 && n > 0"), source.replace("n < 10", "Number(n) < 10")]) {
        const r = compareTaskSourceWitnesses(objective(), [await extracted(text)]);
        assert.equal(r.status, "no_match"); assert.equal(r.candidates.length, 0);
      }
    }],
    ["06 duplicate observations add no independence and multiple functions stay ambiguous", async () => {
      const a = await extracted(source);
      const duplicate = compareTaskSourceWitnesses(objective(), [a, a]);
      assert.equal(duplicate.candidates.length, 1); assert.equal(duplicate.duplicates, 1);
      const both = await extracted(source + source.replace("sample", "second"));
      const r = compareTaskSourceWitnesses(objective(), [both]);
      assert.equal(r.status, "ambiguous"); assert.equal(r.candidates.length, 2);
      assert.equal(r.reason, "multiple_local_matches");
    }],
    ["07 foreign scope copied results stale identities and forged completion reject", async () => {
      const a = await extracted(source), o = objective();
      assert.equal(compareTaskSourceWitnesses({ ...o }, [a]).reason, "unissued_objective");
      for (const extraction of [structuredClone(a.extraction), { scope: "application_owner" },
        { status: "completed", producedFactIds: a.extraction.facts.map((f) => f.id) }, { status: "failed" }, { status: "provisional" }]) {
        assert.equal(compareTaskSourceWitnesses(o, [{ ...a, extraction }]).reason, "unissued_extraction_result");
      }
      for (const key of ["snapshotId", "fileId", "path", "contentFingerprint", "sourceTextSha256"] as const) {
        assert.equal(compareTaskSourceWitnesses(o, [{ ...a, current: { ...a.current, [key]: "foreign" } }]).status, "rejected");
      }
      assert.equal(inspectNumericGuardExtraction(structuredClone(a.extraction)), undefined);
      assert.throws(() => { (a.extraction.facts[0]!.source as unknown as Record<string, unknown>).path = "foreign"; });
    }],
    ["08 bounded work immutable caller state and absent native authority", async () => {
      const a = await extracted(source), before = JSON.stringify(a), o = objective();
      const r = compareTaskSourceWitnesses(o, [a]);
      assert.equal(JSON.stringify(a), before); assert.ok(Object.isFrozen(r) && Object.isFrozen(r.candidates));
      assert.equal(r.authority, "none");
      for (const key of ["questionIds", "hypothesisIds", "claimId", "evidence", "finding", "safeToProject", "editPermit"]) {
        assert.ok(!Object.hasOwn(r, key)); assert.ok(!Object.hasOwn(r.candidates[0]!, key));
      }
      assert.equal(compareTaskSourceWitnesses(o, Array.from({ length: 17 }, () => a)).reason, "comparison_limit");
      const large = await extracted(" ".repeat(32769));
      assert.equal(inspectNumericGuardExtraction(large.extraction)?.reason, "source_byte_limit");
      assert.equal(compareTaskSourceWitnesses(o, [large]).reason, "incomplete_extraction");
      assert.ok(Buffer.byteLength(JSON.stringify(r), "utf8") <= 32768);
    }],
  ];
  try {
    for (const [name, run] of cases) { await run(); process.stdout.write("PASS " + name + "\n"); }
    process.stdout.write("task_source_witness_regression_complete 8/8\n");
  } finally { custodian.revoke(grant.session, grant.custody); }
}
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-task-source-witness-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else main().catch(() => { process.stderr.write("task_source_witness_regression_failed\n"); process.exitCode = 1; });
}
