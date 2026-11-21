import assert from "node:assert/strict";
import type { EntityId, SnapshotId } from "../contracts/index.js";
import type { ClockPort, ExtractionResult, ExtractorInput, FactExtractorPort } from "../ports/index.js";
import { createGenuineTypeScriptParserCustodian, readGenuineNamedExportOperation } from "../adapters/extraction/genuineTypeScriptParserAdmission.js";
import * as captureApi from "../adapters/extraction/namedExportCapture.js";
import { createFactExtractorRegistry } from "../adapters/extraction/factExtractorRegistry.js";
import { isNamedRuntimeExport } from "../application/routeCallbackEvidence.js";
import { createTypeScriptJavaScriptFactExtractor as createLegacy } from "./fixtures/typescriptJavaScriptFactExtractorBaseline.js";

const { captureNamedExports, extractIntoNamedExportCapture, hasNamedExportCapture, takeNamedExports } = captureApi;
const clock: ClockPort = { nowIso: () => "2026-01-01T00:00:00.000Z", monotonicMs: () => 0 };
const legacy = createLegacy(clock);
const custodian = createGenuineTypeScriptParserCustodian();
const grant = custodian.admit();
const extractor = custodian.createExtractor(grant.session, grant.custody, clock);
const registry = createFactExtractorRegistry([extractor]);

function source(label: string): ExtractorInput {
  return {
    path: "src/fixture.ts",
    language: "typescript",
    fileId: ("file-" + label) as EntityId,
    snapshotId: ("snapshot-" + label) as SnapshotId,
    contentFingerprint: "synthetic-fingerprint-" + label,
    content: "export function " + label + "() { return 1; }",
  };
}

const invalid = /Invalid named export capture/u;
let count = 0;
async function check(name: string, scenario: () => Promise<void>): Promise<void> {
  await scenario();
  count++;
  console.log("PUBLICATION PASS " + name);
}

function proveNotIssued(input: ExtractorInput, result: { result: ExtractionResult; receipt?: object }): void {
  assert.equal(result.receipt, undefined);
  assert.equal(takeNamedExports({}, input, result.result), undefined);
  assert.equal(result.result.facts.some(isNamedRuntimeExport), false);
  assert.equal(hasNamedExportCapture(input), false);
}

await check("only genuine operation over a real parse issues a one-time receipt", async () => {
  const input = source("direct");
  const capture = await captureNamedExports(input, () => registry.extract(input));
  assert.ok(capture.receipt);
  assert.equal(capture.result.facts.some(isNamedRuntimeExport), false);
  assert.equal(takeNamedExports(capture.receipt, input, capture.result)?.filter(isNamedRuntimeExport).length, 1);
  assert.equal(takeNamedExports(capture.receipt, input, capture.result), undefined);
});

await check("ambient publisher is absent and a forged operation has no authority", async () => {
  assert.deepEqual(Object.keys(captureApi).sort(), [
    "captureNamedExports", "extractIntoNamedExportCapture", "hasNamedExportCapture", "takeNamedExports",
  ]);
  const input = source("forged");
  // Reject a lookalike without reading its properties or issuing a receipt.
  const handle = Object.defineProperty({}, "extract", { get() { assert.fail("Untrusted getter was reached"); } });
  assert.equal(readGenuineNamedExportOperation(handle, input), undefined);
  const captured = await captureNamedExports(input, async () => {
    await assert.rejects(extractIntoNamedExportCapture(input, handle), invalid);
    return legacy.extract(input);
  });
  proveNotIssued(input, captured);
});

await check("no publication outside the capture window", async () => {
  const input = source("outside");
  assert.equal(hasNamedExportCapture(input), false);
  await assert.rejects(extractIntoNamedExportCapture(input, {}), invalid);
  const ordinary = await extractor.extract(input);
  assert.equal(ordinary.facts.some(isNamedRuntimeExport), false);
  assert.equal(takeNamedExports({}, input, ordinary), undefined);
});

for (const [action, errorCode] of [["revoke", "parser_session_revoked"], ["expire", "parser_session_expired"]] as const) {
  await check(action + " before witness collection completes leaves no receipt", async () => {
    const owned = custodian.admit();
    const input = source(action);
    const interruptedClock = {
      ...clock,
      nowIso() {
        custodian[action](owned.session, owned.custody);
        return clock.nowIso();
      },
    };
    const interrupted = custodian.createExtractor(owned.session, owned.custody, interruptedClock);
    const captured = await captureNamedExports(input, async () => {
      await assert.rejects(interrupted.extract(input), { code: errorCode });
      return legacy.extract(input);
    });
    proveNotIssued(input, captured);
    const recovered = await captureNamedExports(input, () => extractor.extract(input));
    assert.ok(recovered.receipt);
    assert.equal(takeNamedExports(recovered.receipt, input, recovered.result)?.filter(isNamedRuntimeExport).length, 1);
  });

  await check(action + " before receipt issuance rejects a completed contribution", async () => {
    const owned = custodian.admit();
    const input = source(action + "AfterParse");
    const admitted = custodian.createExtractor(owned.session, owned.custody, clock);
    await assert.rejects(captureNamedExports(input, async () => {
      const result = await admitted.extract(input);
      custodian[action](owned.session, owned.custody);
      return result;
    }), { code: errorCode });
    proveNotIssued(input, await captureNamedExports(input, () => legacy.extract(input)));
  });

  await check(action + " after issuance invalidates the unconsumed receipt", async () => {
    const owned = custodian.admit();
    const input = source(action + "Receipt");
    const admitted = custodian.createExtractor(owned.session, owned.custody, clock);
    const issued = await captureNamedExports(input, () => admitted.extract(input));
    assert.ok(issued.receipt);
    custodian[action](owned.session, owned.custody);
    assert.equal(takeNamedExports(issued.receipt, input, issued.result), undefined);
    assert.equal(takeNamedExports(issued.receipt, input, issued.result), undefined);
  });
}

await check("foreign custodian cannot create an authorized operation with an unrelated grant", async () => {
  const second = createGenuineTypeScriptParserCustodian();
  const input = source("foreign");
  const captured = await captureNamedExports(input, async () => {
    assert.throws(() => second.createExtractor(grant.session, grant.custody, clock), { code: "parser_session_custody_invalid" });
    return legacy.extract(input);
  });
  proveNotIssued(input, captured);
});

await check("a different active session cannot join an already claimed capture", async () => {
  const second = createGenuineTypeScriptParserCustodian();
  const foreign = second.admit();
  const other = second.createExtractor(foreign.session, foreign.custody, clock);
  const input = source("shared");
  const captured = await captureNamedExports(input, async () => {
    const first = extractor.extract(input);
    await Promise.all([assert.rejects(first, invalid), assert.rejects(other.extract(input), invalid)]);
    return legacy.extract(input);
  });
  proveNotIssued(input, captured);
});

await check("independent concurrent captures have independent inputs and results", async () => {
  const left = source("left"), right = source("right");
  const owned = custodian.admit();
  const second = custodian.createExtractor(owned.session, owned.custody, clock);
  const [a, b] = await Promise.all([
    captureNamedExports(left, () => extractor.extract(left)),
    captureNamedExports(right, () => second.extract(right)),
  ]);
  assert.ok(a.receipt && b.receipt);
  assert.equal(takeNamedExports(a.receipt, right, a.result), undefined);
  assert.equal(takeNamedExports(a.receipt, left, b.result), undefined);
  assert.equal(takeNamedExports(a.receipt, { ...left }, a.result), undefined);
  assert.equal(takeNamedExports(a.receipt, left, structuredClone(a.result)), undefined);
  assert.equal(takeNamedExports(a.receipt, { ...left, snapshotId: right.snapshotId }, a.result), undefined);
  assert.equal(takeNamedExports(a.receipt, { ...left, contentFingerprint: right.contentFingerprint }, a.result), undefined);
  const [leftExport] = takeNamedExports(a.receipt, left, a.result) ?? [];
  const [rightExport] = takeNamedExports(b.receipt, right, b.result) ?? [];
  assert.ok(leftExport && isNamedRuntimeExport(leftExport));
  assert.ok(rightExport && isNamedRuntimeExport(rightExport));
  assert.equal(leftExport.object.displayName, "left");
  assert.equal(rightExport.object.displayName, "right");
});

await check("same-object result mutation invalidates receipt without replay", async () => {
  const input = source("mutated");
  const captured = await captureNamedExports(input, () => registry.extract(input));
  assert.ok(captured.receipt);
  const original = captured.result.facts;
  captured.result.facts = [];
  assert.equal(takeNamedExports(captured.receipt, input, captured.result), undefined);
  captured.result.facts = original;
  assert.equal(takeNamedExports(captured.receipt, input, captured.result), undefined);
});

await check("discarding genuine contribution before receipt creation fails closed", async () => {
  const input = source("discarded");
  await assert.rejects(captureNamedExports(input, async () => {
    const extracted = await extractor.extract(input);
    return { ...extracted, facts: [] };
  }), invalid);
  assert.equal(hasNamedExportCapture(input), false);
  proveNotIssued(input, await captureNamedExports(input, () => legacy.extract(input)));
});

await check("extractor failure and failed outer operation clean up capture state", async () => {
  const input = source("interrupted");
  const owned = custodian.admit();
  const failure = new Error("synthetic extractor interruption");
  const failing = custodian.createExtractor(owned.session, owned.custody, {
    ...clock, nowIso() { throw failure; },
  });
  await assert.rejects(captureNamedExports(input, () => failing.extract(input)), error => error === failure);
  assert.equal(hasNamedExportCapture(input), false);
  await assert.rejects(captureNamedExports(input, async () => {
    await extractor.extract(input);
    throw failure;
  }), error => error === failure);
  proveNotIssued(input, await captureNamedExports(input, () => legacy.extract(input)));
});

await check("a late parser completion cannot publish after capture abort", async () => {
  const input = source("late");
  const failure = new Error("synthetic capture abort");
  let late: Promise<void> | undefined;
  await assert.rejects(captureNamedExports(input, async () => {
    late = assert.rejects(extractor.extract(input), invalid);
    throw failure;
  }), error => error === failure);
  assert.ok(late);
  await late;
  proveNotIssued(input, await captureNamedExports(input, () => legacy.extract(input)));
});

await check("forged publication invalidates an existing capture without leaving stale state", async () => {
  const input = source("recovered");
  const rejected = await captureNamedExports(input, async () => {
    const result = await extractor.extract(input);
    await assert.rejects(extractIntoNamedExportCapture(input, Object.create(null)), invalid);
    return result;
  });
  proveNotIssued(input, rejected);
  const valid = await captureNamedExports(input, () => extractor.extract(input));
  assert.ok(valid.receipt);
  assert.equal(takeNamedExports(valid.receipt, input, valid.result)?.filter(isNamedRuntimeExport).length, 1);
});

await check("a custom FactExtractorPort retains ordinary extraction without receipt authority", async () => {
  const input = source("custom");
  const custom: FactExtractorPort = {
    id: extractor.id, version: extractor.version,
    supports: () => true,
    extract: request => legacy.extract(request),
  };
  const captured = await captureNamedExports(input, () => createFactExtractorRegistry([custom]).extract(input));
  assert.ok(captured.result.facts.some(fact => fact.predicate === "exports"));
  proveNotIssued(input, captured);
});

console.log("Named export publication custody smoke passed: " + count + " scenarios.");

