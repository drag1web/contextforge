import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { deflateSync } from "node:zlib";
import { createCommittedGitSourceAdapter, committedSourceIdentifierHints } from "../adapters/committedGit/committedGitSourceAdapter.js";
import { CommittedSourceError, gitObjectOid, sourceSha256, type CommittedGitSelection } from "../adapters/committedGit/committedGitObjects.js";
import { createNumericDiscoveryPreviewRunner } from "../assembly/numericDiscoveryPreviewRunner.js";
import { parseNumericDecisionDiscoveryObjective } from "../application/numericDecisionDiscoveryObjective.js";
import { createContextEngineShadowExecutionBasis } from "../shadow/shadowExecutionBasis.js";
import { DEFAULT_TASK_PACK_PRIMARY_POLICY as policy } from "../retirement/primaryPolicy.js";
import { buildPureDeterministicTaskIntentFallback } from "../../ollama/taskIntentFallbackPure.js";
import type { InvestigationRunnerInput } from "../application/investigationRunnerTypes.js";
import type { NumericDiscoveryCitation } from "../application/numericDiscoveryPreview.js";

const flag = "--separately-authorized-committed-git-source-test";
const checks: string[] = [], commands: object[] = [], adapters: ReturnType<typeof createCommittedGitSourceAdapter>[] = [];
let active = "setup", runCount = 0;
const fixtureBase = process.env.CE2_COMMITTED_SOURCE_FIXTURE_ROOT;
const gitPath = process.env.CE2_COMMITTED_SOURCE_GIT;
const gitSha = process.env.CE2_COMMITTED_SOURCE_GIT_SHA256;
const evidencePath = process.env.CE2_COMMITTED_SOURCE_EVIDENCE;
function required(value: string | undefined): string { assert.ok(value); return value; }
async function main() {
  assert.ok(process.argv.includes(flag), "explicit_committed_git_source_flag_required");
  const base = path.resolve(required(fixtureBase)), evidence = path.resolve(required(evidencePath));
  const repository = path.resolve(process.cwd(), "..");
  const outside = (target: string) => { const relative = path.relative(repository, target); assert.ok(relative.startsWith("..") || path.isAbsolute(relative), "fixtures_must_be_external"); };
  outside(base); outside(evidence); await fs.mkdir(base, { recursive: true }); await fs.mkdir(evidence, { recursive: true });
  assert.equal(await fs.realpath(base), base); assert.equal(await fs.realpath(evidence), evidence);
  const executable = { path: required(gitPath), sha256: required(gitSha) };
  assert.equal(sourceSha256(await fs.readFile(executable.path)), executable.sha256);
  const root = await fs.mkdtemp(path.join(base, "committed-source-"));
  const emptyTemplates = path.join(root, "empty-templates"); await fs.mkdir(emptyTemplates);
  const source = "// unfamiliar flux instrument: λ 📡\r\nexport function chooseHazardTier(flux: number) {\r\n  if (flux < -5.5) return 7;\r\n  if (flux < 19) return 12;\r\n  if (flux < 88) return 25;\r\n  return 41;\r\n}\r\nexport const statusMark = <aside />;\r\n";
  const bytes = Buffer.from(source), relative = "sensors/flux.tsx";
  function fixtureGit(cwd: string, args: string[], input?: Buffer): Buffer {
    const started = performance.now();
    const env: NodeJS.ProcessEnv = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, PATH: "",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: "NUL", GIT_CONFIG_GLOBAL: "NUL", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1",
      GIT_AUTHOR_NAME: "Offline Fixture", GIT_AUTHOR_EMAIL: "fixture@invalid.local", GIT_COMMITTER_NAME: "Offline Fixture", GIT_COMMITTER_EMAIL: "fixture@invalid.local" };
    const p = spawnSync(executable.path, ["--no-optional-locks", "--no-pager", "-c", "protocol.allow=never", "-c", "core.autocrlf=false", ...args],
      { cwd, env, shell: false, windowsHide: true, input, encoding: null, timeout: 5000, maxBuffer: 1048576 });
    commands.push({ cwd, args, pid: p.pid, exitCode: p.status, durationMs: performance.now() - started, stdout: p.stdout.toString("utf8"), stderr: p.stderr.toString("utf8"), error: p.error?.message ?? null, fixtureOnly: true });
    assert.ok(!p.error); assert.equal(p.status, 0, "fixture_git_failed"); return p.stdout;
  }
  fixtureGit(root, ["init", "--template=" + emptyTemplates, "repository"]);
  const repo = path.join(root, "repository");
  const hash = (b: Buffer) => fixtureGit(repo, ["hash-object", "-w", "--stdin"], b).toString("ascii").trim();
  const blob = hash(bytes);
  const treeOf = (mode: string, type: string, object: string, name: string) =>
    fixtureGit(repo, ["mktree", "-z"], Buffer.from(`${mode} ${type} ${object}\t${name}\0`)).toString("ascii").trim();
  const commitTree = (tree: string) => fixtureGit(repo, ["commit-tree", tree], Buffer.from("Disposable offline source\n")).toString("ascii").trim();
  const subtree = treeOf("100644", "blob", blob, "flux.tsx"), tree = treeOf("040000", "tree", subtree, "sensors"), commit = commitTree(tree);
  const selected: CommittedGitSelection = { repositoryId: "offline-flux-fixture", repositoryRoot: repo, commitOid: commit, treeOid: tree, relativePath: relative, expectedBlobOid: blob };
  const sourceVersions: object[] = [];
  function adapter(selection: CommittedGitSelection = selected) {
    const result = createCommittedGitSourceAdapter({ gitExecutable: executable, selectSource: () => selection }); adapters.push(result); return result;
  }
  function request(id: string, abort = new AbortController(), ms = 5000, maxSourceBytes = 32768, maxReads = 8) {
    return { requestId: id, signal: abort.signal, deadlineMonotonicMs: performance.now() + ms, maxSourceBytes, maxReads };
  }
  async function rejection(label: string, fn: () => Promise<unknown> | unknown, allowed: readonly string[]) {
    active = label; await assert.rejects(async () => fn(), e => e instanceof CommittedSourceError && allowed.includes(e.code)); checks.push(label);
  }
  async function refuseSelection(label: string, selection: CommittedGitSelection, codes: readonly string[], limit = 32768) {
    const a = adapter(selection); await rejection(label, () => a.open(a.bind(request(label, undefined, 5000, limit))), codes);
  }
  active = "committed_bytes_snapshot_ports_and_metadata";
  const a = adapter(), lease = await a.open(a.bind(request(active)));
  try {
    assert.deepEqual(lease.readExact(), bytes); assert.equal(lease.origin.commitOid, commit); assert.equal(lease.origin.treeOid, tree);
    assert.equal(lease.origin.blobOid, blob); assert.equal(lease.origin.sourceSha256, sourceSha256(bytes)); assert.equal(gitObjectOid("blob", bytes), blob);
    assert.equal(lease.origin.sourceBytes, bytes.length); assert.equal(lease.snapshot.files.length, 1);
    assert.notEqual(lease.snapshot.files[0]!.contentFingerprint, lease.origin.sourceSha256);
    assert.deepEqual(lease.identifierHints, [...new Set(source.match(/[A-Za-z_$][A-Za-z0-9_$]{2,63}/gu) ?? [])].slice(0, 512));
    assert.deepEqual(committedSourceIdentifierHints("ab gamma gamma xy delta"), ["gamma", "delta"]);
    assert.equal(committedSourceIdentifierHints(Array.from({ length: 600 }, (_, n) => `token_${n}`).join(" ")).length, 512);
    const f = lease.snapshot.files[0]!;
    const q = { snapshotId: lease.snapshot.id, fileId: f.id, path: f.normalizedPath, expectedFingerprint: f.contentFingerprint, maxBytes: 32768 };
    const read = await lease.reader.readFile(q); assert.equal(read.status, "success"); if (read.status === "success") assert.equal(read.content, source);
    assert.equal((await lease.reader.readFile({ ...q, path: "sibling.tsx" })).status, "failure");
    assert.equal((await lease.reader.readFile({ ...q, snapshotId: "snapshot_stale" as typeof q.snapshotId })).status, "failure");
    assert.equal((await lease.reader.readFile({ ...q, expectedFingerprint: "forged" })).status, "failure");
    assert.equal((await lease.reader.readRange({ ...q, startLine: 1, endLine: 2 })).status, "failure");
    const search = await lease.search.searchText({ snapshotId: lease.snapshot.id, query: "function", limit: 20 });
    assert.equal(search.length, 1); assert.equal(search[0]!.path, relative);
    // Public snapshot mutation cannot rewrite the private reader descriptor.
    lease.snapshot.files[0]!.contentFingerprint = "altered-copy";
    assert.equal((await lease.reader.readFile(q)).status, "success");
    const escaped = lease.readExact(); escaped.fill(0); assert.deepEqual(lease.readExact(), bytes);
    sourceVersions.push({ origin: lease.origin, metadataFingerprint: q.expectedFingerprint, verifiedSourceSha256: sourceSha256(bytes), hints: lease.identifierHints });
  } finally { lease.close(); lease.close(); }
  assert.equal(lease.audit().closed, true); assert.equal(lease.audit().retainedSource, false);
  await rejection("use_after_close", () => lease.readExact(), ["closed"]); checks.push("committed_bytes_snapshot_ports_and_metadata");
  active = "dirty_worktree_not_source";
  await fs.mkdir(path.join(repo, "sensors")); await fs.writeFile(path.join(repo, relative), "not the committed source");
  const dirty = await a.open(a.bind(request(active))); try { assert.deepEqual(dirty.readExact(), bytes); } finally { dirty.close(); } checks.push(active);
  await rejection("detached_binding", () => a.open({ scope: "internal_committed_selection" }), ["unauthorized_binding"]);
  const binding = a.bind(request("copied")); await rejection("copied_binding", () => a.open({ ...binding }), ["unauthorized_binding"]);
  const cross = adapter(); await rejection("cross_adapter_binding", () => cross.open(binding), ["unauthorized_binding"]);
  const once = await a.open(binding); once.close(); await rejection("settled_binding_reuse", () => a.open(binding), ["unauthorized_binding"]);
  await refuseSelection("missing_path", { ...selected, relativePath: "absent.tsx" }, ["missing_source"]);
  await refuseSelection("missing_commit", { ...selected, commitOid: "0".repeat(40) }, ["missing_source"]);
  await refuseSelection("wrong_tree", { ...selected, treeOid: "1".repeat(40) }, ["invalid_identity"]);
  await refuseSelection("wrong_blob", { ...selected, expectedBlobOid: "2".repeat(40) }, ["invalid_identity"]);
  for (const p of ["../escape.tsx", "/escape.tsx", "C:/escape.tsx", "sensors/flux.tsx:stream", "bad\0.tsx"]) await refuseSelection("unsafe_path_" + checks.length, { ...selected, relativePath: p }, ["unsafe_path"]);
  await refuseSelection("unsupported_extension", { ...selected, relativePath: "sensors/flux.py" }, ["unsupported_content"]);
  await refuseSelection("oversized_source", selected, ["byte_limit"], 32);
  async function special(label: string, b: Buffer, mode = "100644", type = "blob", object = hash(b)) {
    const t = treeOf(mode, type, object, "special.tsx"), c = commitTree(t);
    const selection = { ...selected, commitOid: c, treeOid: t, relativePath: "special.tsx", expectedBlobOid: undefined };
    await refuseSelection(label, selection, ["unsupported_content"]);
  }
  await special("symlink_entry", Buffer.from("../elsewhere.tsx"), "120000");
  await special("gitlink_entry", Buffer.alloc(0), "160000", "commit", commit);
  await special("invalid_utf8", Buffer.from([0xff, 0xfe, 0x00]));
  await special("binary_content", Buffer.from("export\0function"));
  await special("lfs_pointer", Buffer.from("version https://git-lfs.github.com/spec/v1\noid sha256:" + "0".repeat(64)));
  // Only external disposable object stores are copied/mutated for negative cases.
  async function copiedRepo(label: string): Promise<string> { const target = path.join(root, label); await fs.cp(repo, target, { recursive: true }); return target; }
  const corrupted = await copiedRepo("corrupted"), objectPath = (r: string) => path.join(r, ".git/objects", blob.slice(0, 2), blob.slice(2));
  async function prepareCopiedObject(copy: string, target: string): Promise<void> {
    assert.ok(copy === path.join(root, "corrupted") || copy === path.join(root, "missing-object"));
    assert.notEqual(copy, repo);
    const objects = path.join(copy, ".git/objects"), relative = path.relative(objects, target);
    assert.equal(target, objectPath(copy));
    assert.ok(relative.length > 0 && !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep));
    const stat = await fs.lstat(target); assert.ok(stat.isFile() && !stat.isSymbolicLink());
    assert.equal(await fs.realpath(copy), copy); assert.equal(await fs.realpath(objects), objects); assert.equal(await fs.realpath(target), target);
    await fs.chmod(target, 0o666);
  }
  const changed = Buffer.from(bytes); changed[changed.length - 2] ^= 1;
  await prepareCopiedObject(corrupted, objectPath(corrupted));
  await fs.writeFile(objectPath(corrupted), deflateSync(Buffer.concat([Buffer.from(`blob ${changed.length}\0`), changed])));
  await refuseSelection("corrupt_object_identity", { ...selected, repositoryRoot: corrupted }, ["invalid_identity", "git_failed"]);
  const missing = await copiedRepo("missing-object"); await prepareCopiedObject(missing, objectPath(missing)); await fs.unlink(objectPath(missing));
  await refuseSelection("missing_object_no_worktree_fallback", { ...selected, repositoryRoot: missing }, ["missing_source", "git_failed"]);
  const alternates = await copiedRepo("alternates"); await fs.mkdir(path.join(alternates, ".git/objects/info"), { recursive: true });
  await fs.writeFile(path.join(alternates, ".git/objects/info/alternates"), path.join(repo, ".git/objects"));
  await refuseSelection("alternate_object_store", { ...selected, repositoryRoot: alternates }, ["unsupported_repository"]);
  const included = await copiedRepo("includes"); await fs.appendFile(path.join(included, ".git/config"), "\n[include]\n\tpath = untrusted.config\n");
  await refuseSelection("local_config_include", { ...selected, repositoryRoot: included }, ["unsupported_repository"]);
  const linked = await copiedRepo("linked-store"), junctionTarget = path.join(root, "junction-target"); await fs.mkdir(junctionTarget);
  await fs.symlink(junctionTarget, path.join(linked, ".git/objects/redirect"), process.platform === "win32" ? "junction" : "dir");
  await refuseSelection("object_store_junction", { ...selected, repositoryRoot: linked }, ["unsupported_repository"]);
  const replacementTree = treeOf("100644", "blob", hash(Buffer.from("replacement")), "other.tsx"), replacementCommit = commitTree(replacementTree);
  fixtureGit(repo, ["update-ref", "refs/replace/" + commit, replacementCommit]);
  const replaced = await a.open(a.bind(request("replacement_disabled"))); try { assert.deepEqual(replaced.readExact(), bytes); } finally { replaced.close(); } checks.push("replacement_objects_disabled");
  const aborted = new AbortController(); aborted.abort(); await rejection("cancelled_before_bind", () => a.bind(request("pre-abort", aborted)), ["cancelled"]);
  const beforeOpen = new AbortController(), beforeBinding = a.bind(request("abort-before-open", beforeOpen)); beforeOpen.abort();
  await rejection("cancelled_before_open", () => a.open(beforeBinding), ["cancelled"]);
  await rejection("expired_before_bind", () => a.bind(request("expired", undefined, -1)), ["expired"]);
  active = "cancel_during_owned_git_process";
  const during = new AbortController(), duringAdapter = adapter(); let settled = false;
  const pending = duringAdapter.open(duringAdapter.bind(request(active, during))).finally(() => { settled = true; });
  const waitStart = performance.now(); while (!settled && duringAdapter.audit().processes.active === 0 && performance.now() - waitStart < 2000) await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(duringAdapter.audit().processes.active > 0, "no_inflight_git_process_observed"); during.abort();
  await rejection(active, () => pending, ["cancelled"]); assert.equal(duringAdapter.audit().processes.active, 0);
  const cancelLeaseAbort = new AbortController(), cancelLease = await a.open(a.bind(request("cancel-read", cancelLeaseAbort)));
  cancelLease.readExact();
  const cf = cancelLease.snapshot.files[0]!;
  const lateRead = cancelLease.reader.readFile({ snapshotId: cancelLease.snapshot.id, fileId: cf.id, path: cf.path, expectedFingerprint: cf.contentFingerprint, maxBytes: 32768 });
  const lateSearch = cancelLease.search.searchText({ snapshotId: cancelLease.snapshot.id, query: "function", limit: 20 });
  cancelLeaseAbort.abort(); assert.equal((await lateRead).status, "failure"); assert.deepEqual(await lateSearch, []);
  await rejection("cancel_retained_read", () => cancelLease.readExact(), ["cancelled"]); assert.equal(cancelLease.audit().retainedSource, false);
  const expiring = await a.open(a.bind(request("deadline_lease", undefined, 1500)));
  await new Promise(resolve => setTimeout(resolve, 1550)); await rejection("deadline_release", () => expiring.readExact(), ["expired"]); assert.equal(expiring.audit().retainedSource, false);
  const bounded = await a.open(a.bind(request("read_budget", undefined, 5000, 32768, 1)));
  try { bounded.readExact(); await rejection("read_count_limit", () => bounded.readExact(), ["read_limit"]); } finally { bounded.close(); }

  active = "optional_genuine_preview_integration";
  const task = "Find a source-backed function that maps numeric flux to a hazard tier, and identify its ordered threshold comparisons and numeric return values.";
  const objective = parseNumericDecisionDiscoveryObjective(task); assert.equal(objective.status, "accepted"); assert.ok(!/\d/u.test(task));
  const signal = new AbortController(), deadline = Math.floor(performance.now()) + 1750, integrationAdapter = adapter();
  const sourceLease = await integrationAdapter.open(integrationAdapter.bind({ ...request("genuine-preview", signal), deadlineMonotonicMs: deadline }));
  const clock = { nowIso: () => new Date().toISOString(), monotonicMs: () => Math.floor(performance.now()) };
  const cancelled = () => signal.signal.aborted || performance.now() >= deadline;
  const runner = createNumericDiscoveryPreviewRunner({ clock, cancellation: { isCancellationRequested: cancelled }, signal: signal.signal,
    repositoryReader: sourceLease.reader, repositorySearch: sourceLease.search });
  try {
    const intent = buildPureDeterministicTaskIntentFallback({ rawTask: task, taskType: "review", projectTree: [relative] });
    const execution = createContextEngineShadowExecutionBasis({ policy, requestedTaskType: "review", effectiveTaskArea: intent.taskArea, plannerMode: "deterministic" });
    const input: InvestigationRunnerInput = { investigationId: "investigation_git_bridge" as InvestigationRunnerInput["investigationId"], snapshot: sourceLease.snapshot, purpose: "implementation_context",
      request: { requestId: "request_git_bridge" as NonNullable<InvestigationRunnerInput["request"]>["requestId"], projectId: sourceLease.snapshot.projectId,
        task: { normalizedTask: task }, snapshot: sourceLease.snapshot, purpose: "implementation_context", explicitTargets: [], negativeConstraints: [], budget: policy.budget },
      questions: [], claims: [], hypotheses: [], entities: [], facts: [], evidence: [], findings: [], contradictions: [], knowledgeGaps: [], operationCandidates: [],
      budget: policy.budget, plannerPolicy: execution.plannerPolicy, deadlineMonotonicMs: deadline };
    runCount++; const result = await runner.run(input, task);
    await fs.writeFile(path.join(evidence, "preview-integration.original.json"), JSON.stringify({ originalTask: task, sourceOrigin: sourceLease.origin, result }, null, 2), { flag: "wx" });
    assert.equal(result.preview.status, "available"); assert.ok(result.observation); assert.equal(result.observation.candidates.length, 1);
    const preview = result.preview; assert.ok(preview.status === "available");
    assert.equal(preview.authority, "none"); assert.equal(preview.acceptance, "unaccepted_local_candidate"); assert.equal(preview.owner, "not_established");
    assert.equal(preview.nativeTaskAnswer, "not_established"); assert.equal(preview.safeToProject, false);
    const report = result.observation, investigation = report.investigation;
    assert.equal(report.parserCalls, 1); assert.equal(report.closed, true); assert.equal(report.parserRevoked, true);
    assert.ok(report.candidates.every(c => !runner.isLiveCandidate(c)));
    const read = investigation.operationRecords.find(r => r.operation.type === "read_file"), parse = investigation.operationRecords.find(r => r.operation.type === "parse_file");
    assert.ok(read && parse); assert.equal(read.status, "completed"); assert.equal(parse.status, "completed");
    assert.ok(read.operation.questionIds.length && read.operation.hypothesisIds.length);
    assert.deepEqual(read.operation.questionIds, parse.operation.questionIds); assert.deepEqual(read.operation.hypothesisIds, parse.operation.hypothesisIds);
    const numericIds = [preview.observation.lineage.factId, preview.observation.lineage.definitionFactId];
    assert.ok(numericIds.every(id => parse.producedFactIds.some(produced => produced === id)));
    assert.ok(investigation.trace.some(e => e.type === "atomic_commit" && e.operationId === parse.operation.id && numericIds.every(id => e.factIds.some(produced => produced === id))));
    assert.ok(investigation.evidence.filter(e => e.factIds.some(id => numericIds.includes(id))).every(e => e.role === "context_only" && !e.claimId));
    assert.ok(investigation.claims.every(c => c.derivation.inputFactIds.every(id => !numericIds.includes(id)))); assert.equal(investigation.safeToProject, false);
    assert.deepEqual(preview.observation.branches.map(b => [b.threshold, b.output]), [["-5.5", "7"], ["19", "12"], ["88", "25"]]); assert.equal(preview.observation.otherwise.output, "41");
    const cites: NumericDiscoveryCitation[] = [preview.observation.declaration.citation, ...preview.observation.branches.flatMap(b => [b.condition, b.thresholdCitation, b.outputCitation]), preview.observation.otherwise.outputCitation];
    for (const c of cites) {
      assert.equal(c.source.sourceTextSha256, sourceSha256(bytes)); assert.equal(c.source.path, relative); assert.equal(c.source.snapshotId, sourceLease.snapshot.id);
      assert.ok(c.offsets.start >= 0 && c.offsets.end > c.offsets.start && c.offsets.end <= source.length);
      assert.equal(c.normalizedSpanSha256, sourceSha256(source.slice(c.offsets.start, c.offsets.end).replaceAll("\r\n", "\n").replaceAll("\r", "\n")));
      const coordinate = (offset: number) => { const lines = source.slice(0, offset).split("\n"); return [lines.length, lines.at(-1)!.length + 1]; };
      assert.deepEqual([c.coordinates.startLine, c.coordinates.startColumn], coordinate(c.offsets.start)); assert.deepEqual([c.coordinates.endLine, c.coordinates.endColumn], coordinate(c.offsets.end));
    }
    sourceVersions.push({ integration: "genuine_owned_preview", previewStatus: preview.status, origin: sourceLease.origin, stop: investigation.stop,
      usage: investigation.budgetState.usage, candidateCount: report.candidates.length, citationCount: cites.length, closed: report.closed, parserRevoked: report.parserRevoked });
    checks.push(active);
  } finally { runner.revoke(); signal.abort(); sourceLease.close(); }
  for (const x of adapters) {
    const audit = x.audit(); assert.equal(audit.processes.active, 0); assert.equal(audit.processes.opened, audit.processes.closed);
    assert.ok(audit.processes.records.every(r => r.closeObserved)); assert.equal(audit.acquired, audit.released);
  }
  checks.push("all_owned_processes_reaped_and_leases_released");
  await fs.writeFile(path.join(evidence, "fixture-processes.json"), JSON.stringify(commands, null, 2), { flag: "wx" });
  await fs.writeFile(path.join(evidence, "S11-C1-FOCUSED-QUALIFICATION.json"), JSON.stringify({ status: "PASS", checks, fixtureRoot: root, sourceVersions,
    adapters: adapters.map(a => a.audit()), CE2Executions: runCount, retries: 0, fixtureAuthorization: "trusted_offline_only_not_application_consent",
    warning: "SEARCH_PURPOSE_REFUSAL_ORIGIN_NOT_OBSERVED" }, null, 2), { flag: "wx" });
  console.log(JSON.stringify({ marker: "S11C1_COMMITTED_GIT_SOURCE_PASS", groups: checks.length, CE2Executions: runCount, preview: "available", fixtureOnly: true }));
}
main().catch(async error => {
  if (evidencePath) {
    await fs.mkdir(evidencePath, { recursive: true });
    await fs.writeFile(path.join(evidencePath, "S11-C1-FOCUSED-QUALIFICATION.json"), JSON.stringify({ status: "FAIL", active, checks, CE2Executions: runCount,
      firstFailure: { code: error?.code ?? error?.message, stack: error?.stack }, fixtureCommands: commands, adapters: adapters.map(a => a.audit()), retries: 0 }, null, 2), { flag: "wx" });
  }
  console.error(error); process.exitCode = 1;
});
