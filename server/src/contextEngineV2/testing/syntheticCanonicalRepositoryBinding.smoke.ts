/**
 * S4-B targeted transport smoke SOURCE ONLY. All cases are NOT_EXECUTED in S4-B.
 * A later owner-authorized run may use the existing local TS loader and this fixed
 * opt-in. No Runner, parser, extractor, provider, route or storage is imported.
 */
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import type { EntityId, SnapshotId } from "../contracts/ids.js";
import type { ReadFileRequest } from "../ports/repositoryReaderPort.js";
import type { RepositorySearchPort, SearchResult } from "../ports/repositorySearchPort.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY } from "../retirement/primaryPolicy.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { isPreparedContextEngineShadowInput } from "../shadow/shadowInputPreparation.js";
import { boundaryHash } from "../validation/realWorld/primaryBoundaryData.js";
import { inspectPrimaryPolicySource } from "../validation/realWorld/primaryBoundaryPolicy.js";
import { createSyntheticPrimarySource, authorizeSyntheticPrimarySource, createRestrictedPrimaryCapabilities,
  createPrimaryReadOnlyBoundary, PRIMARY_BOUNDARY_PROFILE } from "../validation/realWorld/primaryReadOnlyBoundary.js";
import { createPrimarySyntheticRepositoryPorts } from "../validation/realWorld/primarySyntheticRepositoryPorts.js";
import { createSyntheticCanonicalSourceBinding } from "./syntheticCanonicalSourceBinding.js";

assert.deepEqual(process.argv.slice(2), ["--separately-authorized-transport-test"], "Separate owner authorization required; not granted by source preparation.");
// Exact audited production policy SOURCE DATA only; no application settings read.
const policyUrl = new URL("../retirement/primaryPolicy.ts", import.meta.url);
assert.ok(statSync(policyUrl).size <= 4096);
const policy = inspectPrimaryPolicySource(readFileSync(policyUrl, "utf8"));
const files = [
  { path: "src/zeta.ts", content: "\uFEFFexport const contentOnlyToken = 1;\n" },
  { path: "src/alpha.tsx", content: "α🙂\r\nx\rlast\n" },
  { path: "lib/empty.json", content: "" },
];
function fixture(protectedScopes: string[] = []) {
  const source = createSyntheticPrimarySource({ kind: "synthetic_in_memory", files });
  const authorization = authorizeSyntheticPrimarySource({ source, sourceDigest: source.sourceDigest,
    scope: "synthetic_boundary_only", approved: true, evidenceDigest: boundaryHash("mechanical inert transport fixture") });
  const capabilities = createRestrictedPrimaryCapabilities({ source, authorization });
  const boundary = createPrimaryReadOnlyBoundary();
  const packet = { profileId: PRIMARY_BOUNDARY_PROFILE, source, sourceDigest: source.sourceDigest,
    authorization, capabilities, policy, plannerMode: "deterministic" };
  const admission = boundary.requestSourceReadPermit(packet);
  if (admission.status !== "source_read_permitted") throw new Error("fixture_admission_failed");
  const authority = { boundary, permit: admission.permit, sourceDigest: source.sourceDigest };
  const binding = createSyntheticCanonicalSourceBinding(authority);
  const prepared = binding.prepare({ normalizedTask: "Inspect inert transport fixture.", clarificationBasis: [],
    structuredTargets: [], protectedScopes, createdAt: "2026-01-01T00:00:00.000Z",
    executionBasis: createContextEngineShadowExecutionBasis({ policy: DEFAULT_TASK_PACK_PRIMARY_POLICY,
      requestedTaskType: "general", effectiveTaskArea: "backend", plannerMode: "deterministic" }) });
  const view = binding.createRepositoryView(prepared);
  const sourcePorts = createPrimarySyntheticRepositoryPorts({ ...authority, negativeConstraints: prepared.canonical.negativeConstraints });
  return { ...prepared, authority, packet, binding, view, sourcePorts };
}
type Fixture = ReturnType<typeof fixture>;
function request(f: Fixture, path = "src/alpha.tsx"): ReadFileRequest {
  const file = f.canonical.snapshot.files.find((candidate) => candidate.normalizedPath === path)!;
  return { snapshotId: f.canonical.snapshot.id, fileId: file.id, path, expectedFingerprint: file.contentFingerprint, maxBytes: file.sizeBytes };
}
const methods: (keyof RepositorySearchPort)[] = ["searchPaths", "searchText", "searchSymbols"];
const sessions: Fixture[] = [];
function owned(protectedScopes: string[] = []) { const f = fixture(protectedScopes); sessions.push(f); return f; }
let cases = 0;
async function check(name: string, work: () => void | Promise<void>) { await work(); cases += 1; process.stdout.write(`PASS ${name}\n`); }
function canonicalHits(f: Fixture, hits: SearchResult[]): SearchResult[] {
  return hits.map((hit) => {
    const row = f.witness.files.find((file) => file.path === hit.path)!;
    return { ...hit, snapshotId: f.canonical.snapshot.id,
      ...(hit.entityId === undefined ? {} : { entityId: row.canonicalFileId }),
      ...(hit.source === undefined ? {} : { source: { ...hit.source, snapshotId: f.canonical.snapshot.id,
        fileId: row.canonicalFileId, contentFingerprint: row.metadataFingerprint } }) };
  });
}
try {
  const f = owned();
  await check("01 genuine S1/S2 custody; no structural canonical or witness admission", () => {
    assert.ok(isPreparedContextEngineShadowInput(f.canonical));
    assert.equal(f.binding.verify({ ...f.authority, canonical: f.canonical, witness: f.witness }), f.witness);
    assert.notEqual(f.witness.canonicalSnapshotId, f.witness.sourceSnapshotId);
    assert.throws(() => f.binding.createRepositoryView({ canonical: { ...f.canonical }, witness: f.witness }));
    assert.throws(() => f.binding.createRepositoryView({ canonical: f.canonical, witness: { ...f.witness } }));
  });
  await check("02 canonical full reads including empty and UTF-8 content", async () => {
    for (const file of files) {
      const result = await f.view.reader.readFile(request(f, file.path));
      assert.equal(result.status, "success");
      if (result.status !== "success") throw new Error("expected_success");
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(file.content, "utf8"));
      assert.equal(result.content, decoded); assert.equal(result.bytesRead, Buffer.byteLength(file.content));
      assert.equal(result.snapshotId, f.canonical.snapshot.id); assert.equal(result.fileId, request(f, file.path).fileId);
      assert.equal(result.contentFingerprint, request(f, file.path).expectedFingerprint);
    }
  });
  await check("03 range semantics, full-file byte ceiling and failure propagation", async () => {
    const base = request(f);
    const result = await f.view.reader.readRange({ ...base, startLine: 1, endLine: 2 });
    assert.equal(result.status, "success");
    if (result.status !== "success") throw new Error("expected_success");
    assert.equal(result.content, "α🙂\nx"); assert.equal(result.bytesRead, Buffer.byteLength("α🙂\nx"));
    assert.equal(result.startLine, 1); assert.equal(result.endLine, 2);
    for (const maxBytes of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 16 * 1024 * 1024 + 1]) {
      const failed = await f.view.reader.readFile({ ...base, maxBytes });
      assert.equal(failed.status, "failure"); if (failed.status === "failure") assert.equal(failed.reason, "byte_limit");
    }
    for (const [startLine, endLine] of [[0, 1], [2, 1], [1, 99], [1.5, 2]]) {
      const failed = await f.view.reader.readRange({ ...base, startLine, endLine });
      assert.equal(failed.status, "failure"); if (failed.status === "failure") assert.equal(failed.reason, "range_invalid");
    }
  });
  await check("04 canonical path search delegates genuine S1 results", async () => {
    const query = { snapshotId: f.witness.sourceSnapshotId, query: "alpha", limit: 1 };
    const original = await f.sourcePorts.search.searchPaths(query);
    assert.ok(original.length > 0);
    assert.deepEqual(await f.view.search.searchPaths({ ...query, snapshotId: f.canonical.snapshot.id }), canonicalHits(f, original));
  });
  await check("05 exact byte/metadata round-trip without canonical mutation", async () => {
    const before = JSON.stringify(f.canonical);
    for (const row of f.witness.files) {
      const result = await f.view.reader.readFile(request(f, row.path));
      const original = await f.sourcePorts.reader.readFile({ snapshotId: f.witness.sourceSnapshotId, fileId: row.sourceFileId,
        path: row.path, expectedFingerprint: row.byteDigest, maxBytes: row.bytes });
      assert.equal(result.status, "success"); assert.equal(original.status, "success");
      if (result.status !== "success" || original.status !== "success") throw new Error("expected_success");
      assert.equal(result.content, original.content); assert.equal(result.bytesRead, row.bytes);
      assert.equal(boundaryHash(files.find((file) => file.path === row.path)!.content), row.byteDigest);
      assert.equal(original.contentFingerprint, row.byteDigest); assert.equal(result.contentFingerprint, row.metadataFingerprint);
      assert.notEqual(row.byteDigest, row.metadataFingerprint); assert.notEqual(row.sourceFileId, row.canonicalFileId);
    }
    assert.equal(JSON.stringify(f.canonical), before);
  });
  await check("06 unknown canonical file ID cannot be read", async () => {
    assert.equal((await f.view.reader.readFile({ ...request(f), fileId: "unknown_file" as EntityId })).status, "failure");
  });
  await check("07 wrong snapshot rejected for readers and all searches", async () => {
    assert.equal((await f.view.reader.readFile({ ...request(f), snapshotId: "foreign_snapshot" as SnapshotId })).status, "failure");
    for (const method of methods) await assert.rejects(f.view.search[method]({ snapshotId: f.witness.sourceSnapshotId, query: "src", limit: 2 }));
  });
  await check("08 source fingerprint and wrong path cannot substitute canonical tuple", async () => {
    const row = f.witness.files.find((file) => file.path === request(f).path)!;
    for (const changes of [{ expectedFingerprint: row.byteDigest }, { expectedFingerprint: "metadata-sha256:wrong" }, { path: "src/zeta.ts" }]) {
      assert.equal((await f.view.reader.readFile({ ...request(f), ...changes })).status, "failure");
    }
  });
  await check("09 foreign issuer and stale canonical state have no view custody", async () => {
    const other = owned();
    assert.throws(() => f.binding.createRepositoryView({ canonical: other.canonical, witness: other.witness }));
    assert.throws(() => f.binding.createRepositoryView({ canonical: other.canonical, witness: f.witness }));
    const stale = owned(); stale.canonical.inventory.notes.push("changed after issue");
    await assert.rejects(stale.view.reader.readFile(request(stale)));
  });
  await check("10 generated unreadable and secret-risk mutations fail closed", async () => {
    // Current S2 always issues readable/non-generated/secretRisk:none fixtures.
    // Do not forge a new issuer to reach restricted-descriptor success branches.
    // These mutations must be rejected by the original canonical/provenance seal.
    for (const mutation of [{ generated: true }, { readable: false }, { secretRisk: "known" as const }]) {
      const unsafe = owned(); Object.assign(unsafe.canonical.snapshot.files.find((file) => file.normalizedPath === request(unsafe).path)!, mutation);
      await assert.rejects(unsafe.view.reader.readFile(request(unsafe)));
    }
  });
  await check("11 production path negatives block reads and preserve search filtering", async () => {
    const restricted = owned(["SRC/alpha.tsx"]);
    const result = await restricted.view.reader.readFile(request(restricted));
    assert.equal(result.status, "failure"); if (result.status === "failure") assert.equal(result.reason, "restricted");
    assert.equal((await restricted.view.reader.readFile(request(restricted, "src/zeta.ts"))).status, "success");
    for (const method of methods) {
      const query = { snapshotId: restricted.witness.sourceSnapshotId, query: "src/", limit: 10 };
      assert.deepEqual(await restricted.view.search[method]({ ...query, snapshotId: restricted.canonical.snapshot.id }),
        canonicalHits(restricted, await restricted.sourcePorts.search[method](query)));
      assert.ok(!(await restricted.view.search[method]({ ...query, snapshotId: restricted.canonical.snapshot.id })).some((hit) => hit.path === "src/alpha.tsx"));
    }
    const wildcard = owned(["src/*"]);
    assert.equal((await wildcard.view.reader.readFile(request(wildcard))).status, "failure");
    assert.deepEqual(await wildcard.view.search.searchPaths({ snapshotId: wildcard.canonical.snapshot.id, query: "src", limit: 10 }), []);
  });
  await check("12 cancellation and closure reject pending and later operations", async () => {
    const cancelled = owned(); const pending = cancelled.view.reader.readFile(request(cancelled));
    cancelled.view.cancel(); cancelled.view.cancel();
    await assert.rejects(pending, { code: "binding_cancelled" });
    await assert.rejects(cancelled.view.reader.readFile(request(cancelled)), { code: "binding_cancelled" });
    for (const method of methods) await assert.rejects(cancelled.view.search[method]({ snapshotId: cancelled.canonical.snapshot.id, query: "src", limit: 1 }), { code: "binding_cancelled" });
    // Cancelling this view does not revoke the binding's source-read authority.
    const freshView = cancelled.binding.createRepositoryView({ canonical: cancelled.canonical, witness: cancelled.witness });
    try { assert.equal((await freshView.reader.readFile(request(cancelled))).status, "success"); }
    finally { freshView.cancel(); }
    const closed = owned(); const pendingSearch = closed.view.search.searchPaths({ snapshotId: closed.canonical.snapshot.id, query: "src", limit: 1 });
    closed.binding.close(); await assert.rejects(pendingSearch, { code: "binding_closed" });
    await assert.rejects(closed.view.reader.readFile(request(closed)), { code: "binding_closed" });
    assert.throws(() => closed.binding.createRepositoryView({ canonical: closed.canonical, witness: closed.witness }), { code: "binding_closed" });
    // Static ordering, not injected read counters, establishes no source calls
    // after cancellation/closure is recognized; no parser/process revocation claim.
  });
  await check("13 source span optionality and identities preserved where applicable", async () => {
    for (const method of methods) {
      const query = { snapshotId: f.witness.sourceSnapshotId, query: "src/", limit: 10 };
      const original = await f.sourcePorts.search[method](query);
      const translated = await f.view.search[method]({ ...query, snapshotId: f.canonical.snapshot.id });
      assert.deepEqual(translated, canonicalHits(f, original));
      original.forEach((hit, index) => assert.equal(Object.hasOwn(translated[index], "source"), hit.source !== undefined));
    }
    // Current genuine S1 never emits a span. Positive span/faulted-S1 response
    // branches require source review; no fabricated search hit or port injection.
  });
  await check("14 all searches retain ordering limits and unavailable metadata", async () => {
    for (const method of methods) for (const limit of [0, 1, 2, 100, 101, -1, 0.5, Number.NaN]) {
      const query = { snapshotId: f.witness.sourceSnapshotId, query: "src/", limit };
      assert.deepEqual(await f.view.search[method]({ ...query, snapshotId: f.canonical.snapshot.id }), canonicalHits(f, await f.sourcePorts.search[method](query)));
    }
    assert.equal(f.view.searchCoverage.noMatchIsAbsenceEvidence, false);
    assert.deepEqual(f.view.searchCoverage.unavailableFields, ["textHints", "semanticFacts", "symbols", "exports", "imports"]);
    assert.deepEqual(await f.view.search.searchText({ snapshotId: f.canonical.snapshot.id, query: "contentOnlyToken", limit: 10 }), []);
  });
  await check("15 B1 still grants no Primary execution authority", () => {
    const rejection = f.authority.boundary.requestPrimaryExecutionPermit(f.packet);
    assert.equal(rejection.code, "production_adapter_not_connected"); assert.equal(rejection.permit, null);
    assert.equal(rejection.engineInvoked, false); assert.equal(f.view.executionAuthority, "none");
  });
  await check("16 only intended transport capabilities exposed; injected inputs rejected", async () => {
    assert.deepEqual(Object.keys(f.view).sort(), ["cancel", "executionAuthority", "reader", "search", "searchCoverage"].sort());
    assert.deepEqual(Object.keys(f.view.reader).sort(), ["readFile", "readRange"]);
    assert.deepEqual(Object.keys(f.view.search).sort(), ["searchPaths", "searchSymbols", "searchText"]);
    assert.ok(Object.isFrozen(f.view) && Object.isFrozen(f.view.reader) && Object.isFrozen(f.view.search));
    for (const key of ["run", "execute", "runner", "extractor", "parser", "permit", "witness", "ports"])
      assert.equal(Object.hasOwn(f.view, key), false);
    for (const key of ["verify", "reader", "search", "factory", "oracle", "executor"])
      assert.throws(() => f.binding.createRepositoryView({ canonical: f.canonical, witness: f.witness, [key]: () => assert.fail("must not execute") }));
    const extraRequest = { ...request(f), executor: () => assert.fail("must not execute") };
    await assert.rejects(f.view.reader.readFile(extraRequest), { code: "invalid_input" });
    // Receipts contain only explicitly enumerated safe data, never the view.
  });
  process.stdout.write(`Transport smoke completed: ${cases} cases; executionAuthority:none; no Runner/Primary/parser/extractor calls.\n`);
} finally {
  for (const session of sessions) { session.view.cancel(); session.sourcePorts.cancel(); session.binding.close(); }
}
