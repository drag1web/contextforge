import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { admittedTaskIntent } from "../../contextComposer/admittedTaskIntent.js";
import sourceFs, {
  acquisitionCounts, acquiredSourceDigests, createProjectAccess, snapshotFiles, sourceCoverage, sourceSnapshotIdentity,
  verifyAcquiredSourceDigests,
} from "../../desktop/projectAccess.js";
import { buildDeterministicTaskIntentFallback } from "../../ollama/taskIntentAnalyzer.js";
import { scanProjectInventory } from "../../scanner/projectInventoryScanner.js";
import { createDesktopTaskPackAnalysis } from "../../desktop/taskPackAnalysis.js";
import type { AppSettings } from "../../settings/settingsService.js";
import type { ScannedProject } from "../../scanner/projectScanner.js";

const fixture = await fs.mkdtemp(path.join(os.tmpdir(), "contextforge-bounded-read-"));
const root = path.join(fixture, "project");
const testSources = ["nested/src/options/Picker.tsx", "test/Picker.smoke.ts", "nested/service.ts"];
try {
  const put = async (name: string, text: string) => {
    const file = path.join(root, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, text);
  };
  await put(testSources[0]!, "export function Picker() { return undefined; }\n");
  await put(testSources[1]!, "function helper() { return 1; }\n");
  await put(testSources[2]!, "export function consume() { return 1; }\n");
  await put("benchmark/holdout.ts", "excluded\n");
  await put(".contextforge-validation/private.ts", "excluded\n");
  await put("data/private.md", "excluded\n");
  await put(".env", "excluded\n");
  for (let i = 0; i < 10; i++) await put(`large-${i}.txt`, "x".repeat(1_000_000));
  await put("oversized.txt", "x".repeat(1_048_577));
  const access = createProjectAccess();
  await assert.rejects(access.run(root, async () => snapshotFiles()));
  assert.deepEqual(acquisitionCounts(), { inventories: 0, opens: 0, reads: 0 });
  await access.approve(root);
  let selectedDigests: ReturnType<typeof acquiredSourceDigests> = [];
  await access.run(root, async () => {
    const files = snapshotFiles();
    for (const file of testSources) assert(files.some(({ relative }) => relative === file));
    assert.equal(sourceCoverage().oversized, 1);
    assert.equal(acquisitionCounts().opens, 0);
    for (const file of ["benchmark/holdout.ts", ".contextforge-validation/private.ts", "data/private.md", ".env", "oversized.txt"]) {
      assert(!files.some(({ relative }) => relative === file));
      await assert.rejects(sourceFs.readFile(path.join(root, file), "utf8"));
    }
    assert.equal(acquisitionCounts().opens, 0);
    await sourceFs.readFile(path.join(root, testSources[0]!), "utf8");
    await sourceFs.readFile(path.join(root, testSources[0]!), "utf8");
    assert.equal(acquisitionCounts().opens, 1);
    assert.equal(acquisitionCounts().reads, 1);
    assert.equal(sourceSnapshotIdentity().physicalModify, false);
    selectedDigests = acquiredSourceDigests();
  });
  await access.run(root, async () => verifyAcquiredSourceDigests(selectedDigests));
  await put(testSources[0]!, "export function Picker() { return null; }\n");
  await assert.rejects(access.run(root, async () => verifyAcquiredSourceDigests(selectedDigests)));
  const signal = new AbortController();
  await assert.rejects(access.run(root, async () => {
    signal.abort();
    return await sourceFs.readFile(path.join(root, testSources[0]!), "utf8");
  }, undefined, true, signal.signal), { message: "project_access_timeout" });
  await access.run(root, async () => {
    const inventory = await scanProjectInventory(root, undefined, sourceFs, {
      prioritize: file => Number(testSources.includes(file.path)), maxFiles: 3, maxBytes: 12_000, checkActive: sourceCoverage,
    });
    const intent = (rawTask: string) => admittedTaskIntent(rawTask,
      buildDeterministicTaskIntentFallback({ rawTask, taskType: "ui", projectTree: inventory.files.map(file => file.path) }).taskUnderstanding!, inventory);
    assert.deepEqual(intent("In options/Picker.tsx, keep focus after the options change. Preserve selection.").paths, [testSources[0]]);
    assert.equal(intent("In options/Picker.tsx, keep focus.").normalizedTask, "In nested/src/options/Picker.tsx, keep focus.");
    assert.equal(intent("Update Picker.tsx to keep focus.").normalizedTask, "Update nested/src/options/Picker.tsx to keep focus.");
    assert.equal(intent("Update missing/Picker.tsx to keep focus").purpose, "clarification");
    assert.equal(intent("Explain the failure in nested/service.ts.").purpose, "review_context");
    assert.equal(intent("Improve the menu so it works better.").purpose, "clarification");
  });
  const analysisSignal = new AbortController();
  const settings = {
    generationMode: "template", contextComposerEngineMode: "v2_primary", contextEnginePlannerMode: "deterministic",
    taskUnderstandingInteractionMode: "balanced", selectorPipelineMode: "legacy", contextQualityMode: "balanced",
  } as AppSettings;
  let releaseSettings!: () => void;
  const delayedSettings = new Promise<void>(resolve => { releaseSettings = resolve; });
  const sessionProject = { id: 1, localPath: root } as ScannedProject & { id: number };
  const analysis = createDesktopTaskPackAnalysis(access, () => sessionProject, async () => {
    await delayedSettings;
    return settings;
  });
  const request = { projectId: 1, rawTask: "Inspect nested/service.ts.", taskType: "backend", targetTool: "codex" };
  const interrupted = analysis.understand(request, analysisSignal.signal);
  analysisSignal.abort();
  await assert.rejects(analysis.understand(request), { message: "task_pack_busy" });
  releaseSettings();
  await assert.rejects(interrupted, { message: "task_pack_timeout" });
  const recovered = await analysis.understand(request);
  assert("understandingSnapshotId" in recovered);
  await fs.mkdir(path.join(fixture, "outside"));
  const link = path.join(root, "linked-source");
  await fs.symlink(path.join(fixture, "outside"), link, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(access.run(root, async () => snapshotFiles()));
  await fs.unlink(link);
  await assert.rejects(access.run(root, async () => {
    access.revoke();
    return await sourceFs.readFile(path.join(root, testSources[0]!), "utf8");
  }));
  console.log("PASS: bounded metadata, excluded and oversized sources, lazy acquisition, digests, cancellation, intent and READ revocation.");
} finally {
  assert.equal(path.dirname(path.resolve(fixture)), path.resolve(os.tmpdir()));
  assert(path.basename(fixture).startsWith("contextforge-bounded-read-"));
  await fs.rm(fixture, { recursive: true, force: true });
}
