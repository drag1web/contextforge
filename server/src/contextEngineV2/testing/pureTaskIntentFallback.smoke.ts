import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { TaskIntentAnalysis } from "../../ollama/taskIntentAnalyzer.js";
import type { PureTaskIntentFallbackInput } from "../../ollama/taskIntentFallbackPure.js";

// DATA only at import. All 18 scenarios remain NOT_RUN under the source order.
// These hashes seal reviewed ContextForge source, not repository authority.
// Frozen fragments come from producer SHA-256:
// 6ee27895a510d0cda62cd810f7c8154a8280e1a89357ab8eae9bbc18df8ccb6b.
// Identities include ALL characters/trivia except CRLF -> LF; there is no
// whitespace/regex/string normalization and no execution of the old analyzer.
const CLOSURE = [
  {
    "path": "server/src/ollama/taskIntentFallbackPure.ts",
    "bytes": 33782,
    "sha256": "ceab99b309e591ca0fb4473c8f2e418fc84042254a3ea3a26889df6d4919f1d5",
    "imports": [
      "../selection/explicitFileMentions.js",
      "../selection/negativeConstraintSemantics.js",
      "./taskUnderstanding.js"
    ]
  },
  {
    "path": "server/src/ollama/taskUnderstanding.ts",
    "bytes": 32961,
    "sha256": "f36e1b13f62018517479c095248f16c1aaae40cf681da3feba53258e3c56fee3",
    "imports": [
      "./taskValueGrounding.js",
      "../selection/explicitFileMentions.js"
    ]
  },
  {
    "path": "server/src/ollama/taskValueGrounding.ts",
    "bytes": 10732,
    "sha256": "2669636ecdd8b9391940517392a4f314ffc57a30039a2eb12eb4b3727368a0a9",
    "imports": []
  },
  {
    "path": "server/src/selection/explicitFileMentions.ts",
    "bytes": 26943,
    "sha256": "57f76478b68970eaf24346243bc6210293eef6b2cbe125d3ffff5b14278e4368",
    "imports": [
      "node:path"
    ]
  },
  {
    "path": "server/src/selection/negativeConstraintSemantics.ts",
    "bytes": 7270,
    "sha256": "55109a7da0b587947cf5bfe131bd1d95f5bf38d539f837c7ae51f5e6fb49233f",
    "imports": []
  }
] as const;
const FROZEN = [
  {
    "name": "AreaScores",
    "kind": "type",
    "moved": true,
    "sha256": "c5ddab482bcd64ca7e58c734b2faef899df571901de4100c5b150365e4809a80",
    "originalLine": 118
  },
  {
    "name": "STOP_WORDS",
    "kind": "constant",
    "moved": true,
    "sha256": "2c00a69bad3c9f44501f7f49efba67f4cbea2c73f0883c37110c2484036debe6",
    "originalLine": 153
  },
  {
    "name": "GENERIC_DOMAIN_WORDS",
    "kind": "constant",
    "moved": true,
    "sha256": "6e20850463e82f473a8bc88a560e73e94ddc866084b6bd273e9de4b025e08a5c",
    "originalLine": 164
  },
  {
    "name": "getDurationMs",
    "kind": "function",
    "moved": true,
    "sha256": "65f89e8de126e11246c5e91f5ae9c39023095270a5fc18dbc01a993b8493e2f9",
    "originalLine": 177
  },
  {
    "name": "normalizePath",
    "kind": "function",
    "moved": true,
    "sha256": "830ebe2c9940b8fbf67f1c875cd6aac32e4dbec9703a1966f83ec074f5be7647",
    "originalLine": 181
  },
  {
    "name": "normalizeForCompare",
    "kind": "function",
    "moved": true,
    "sha256": "40e05cc7f7fd5acd0af50520f2603c1f795c311421bd2ac47ba40fcae7b2ca78",
    "originalLine": 185
  },
  {
    "name": "includesAny",
    "kind": "function",
    "moved": true,
    "sha256": "58276c19e2c1a72087d445560fd428e4f5c89f9c507297a6760cea778379d3f3",
    "originalLine": 189
  },
  {
    "name": "matchesAny",
    "kind": "function",
    "moved": true,
    "sha256": "a8d1d15c34de01a144d1e27bbb06f0b33e78602e7d4f972383a9782a00613327",
    "originalLine": 194
  },
  {
    "name": "hasRuntimeNoBackendConstraint",
    "kind": "function",
    "moved": true,
    "sha256": "763f96dae125b9aa29997c9670127a986ed2dcea1d2cb21ad7b7e6ac9254b77f",
    "originalLine": 199
  },
  {
    "name": "hasRuntimeUiSurfaceTerm",
    "kind": "function",
    "moved": true,
    "sha256": "f9f54b99c98d8809d713e78794368dca43310bd7dfe8b1e378fbb930261372f6",
    "originalLine": 212
  },
  {
    "name": "hasNoBackendChangeConstraint",
    "kind": "function",
    "moved": true,
    "sha256": "c0eece23363950ff11608c0e519076bb0a8bea6bdaa56c980045bbb049f0d7f0",
    "originalLine": 219
  },
  {
    "name": "hasNoFrontendChangeConstraint",
    "kind": "function",
    "moved": true,
    "sha256": "17850f8391355e979436b4d199a266a9966dec8208ea162839b2d494e5b5d95d",
    "originalLine": 284
  },
  {
    "name": "tokenize",
    "kind": "function",
    "moved": true,
    "sha256": "d02e478ce1bd84441095ea8f2065dee39e097fae42eeb692c52e41d53dcda50e",
    "originalLine": 328
  },
  {
    "name": "normalizeStringArray",
    "kind": "function",
    "moved": true,
    "sha256": "daad8b571f1e1ff8e9751818c2ff4138bfe759bbd257e9292750694155aac115",
    "originalLine": 335
  },
  {
    "name": "mergeUniqueStrings",
    "kind": "function",
    "moved": true,
    "sha256": "f8ede0f99ce37edf19fd180025d69fd2f566a7f65a20505f2b20d7c03cf54d16",
    "originalLine": 350
  },
  {
    "name": "extractPathMentionsFromTask",
    "kind": "function",
    "moved": true,
    "sha256": "5d3e5f0afae94cf2985c02389d95c933b788e5ace831daf4ffc54d0ca85049b9",
    "originalLine": 419
  },
  {
    "name": "getExistingExplicitPathTargets",
    "kind": "function",
    "moved": true,
    "sha256": "fe38c96110ea158380571573d3ba2ee077f6705d99558e6324390c49f9ab18ca",
    "originalLine": 440
  },
  {
    "name": "mentionsOnlyExplicitScope",
    "kind": "function",
    "moved": true,
    "sha256": "ac984b6db99a52bceef439484e373a5360620b4b597d250c6e26fbd9a160e116",
    "originalLine": 466
  },
  {
    "name": "inferFallbackProtectedScopes",
    "kind": "function",
    "moved": true,
    "sha256": "cc83e0327b9a4918cf7ede9ff19d65436344bd6a75c1ead89d8cd86f8c1e9795",
    "originalLine": 484
  },
  {
    "name": "getDefaultStructuredIntent",
    "kind": "function",
    "moved": true,
    "sha256": "d8003766d2a833b5a7667e607df707d97dbcb11b53bbb6980fb10f177e5e1075",
    "originalLine": 492
  },
  {
    "name": "emptyScores",
    "kind": "function",
    "moved": true,
    "sha256": "3677e1903b2851df95313c9c81203588b75dedd5fbdb3c4b2af2476c1782ce68",
    "originalLine": 525
  },
  {
    "name": "bestArea",
    "kind": "function",
    "moved": true,
    "sha256": "812d3d3fa504167b0cb784d403c61935eb95bf66eeabca6368df2222a8aa6018",
    "originalLine": 539
  },
  {
    "name": "getSelectedTaskTypeArea",
    "kind": "function",
    "moved": true,
    "sha256": "d6644b467c1e0a47ebde46f8feeba767f776e93f0165a2c13e7210bfdfde6cef",
    "originalLine": 546
  },
  {
    "name": "scoreTaskMeaning",
    "kind": "function",
    "moved": true,
    "sha256": "b7a8fe67c23a84e424c2cdeb1524fde60ed60ceb733db551b3412ca447078629",
    "originalLine": 561
  },
  {
    "name": "getFallbackConfidence",
    "kind": "function",
    "moved": true,
    "sha256": "c40024bd8102dca40834b214d001325a34d5b51838aa9b1381c7198b1b522987",
    "originalLine": 640
  },
  {
    "name": "getFallbackRiskLevel",
    "kind": "function",
    "moved": true,
    "sha256": "1f69e030c979ad5d06f327bf62eae5694fc2fc532383baed6722782b26e7ae02",
    "originalLine": 649
  },
  {
    "name": "extractTaskDomainTerms",
    "kind": "function",
    "moved": true,
    "sha256": "a22c0ff4d2246b114257b1dbfc946faaae72ff3f3e00f55a793c80226e02d26a",
    "originalLine": 661
  },
  {
    "name": "groundRecommendedSearchTerms",
    "kind": "function",
    "moved": true,
    "sha256": "1c5b523da1a5679b332d5d393c247bbdcef2bee4d362c4391316fb0176e80dbd",
    "originalLine": 687
  },
  {
    "name": "meaningfulTaskTokens",
    "kind": "function",
    "moved": true,
    "sha256": "fae81446737dacec08b555cc8dcd260bffed7f48de480e352f214ef7822c8c9d",
    "originalLine": 705
  },
  {
    "name": "hasMeaningfulTaskOverlap",
    "kind": "function",
    "moved": true,
    "sha256": "396a64e884eef591f9b949d9a2069bc962e71312dc1e8a74bae69ed74f7f59a0",
    "originalLine": 715
  },
  {
    "name": "addIfTaskMatches",
    "kind": "function",
    "moved": true,
    "sha256": "810bcb50e0a4d2e8b9039f2eaaa370d1a4d7aeb8ed489c4db1fd4366a2c6e1db",
    "originalLine": 916
  },
  {
    "name": "buildFallbackIntent",
    "kind": "function",
    "moved": true,
    "sha256": "f3fff280e5545b7bcbf3581a165bfd124b371f7b6ec3657fa28079f0a3982e00",
    "originalLine": 920
  },
  {
    "name": "scoreIntentProjectPath",
    "kind": "function",
    "moved": true,
    "sha256": "b587a092338aaaa90d2995d2f9bd0817137a4c7717195d25db2c5dda1addd4ed",
    "originalLine": 1254
  },
  {
    "name": "normalizeTaskArea",
    "kind": "function",
    "moved": false,
    "sha256": "ba89c0065355542445c71df63c1cf8cfb8387657a64b61eb83b33dbb90eb4a60",
    "originalLine": 356
  },
  {
    "name": "normalizeRiskLevel",
    "kind": "function",
    "moved": false,
    "sha256": "859fd561ee928f6d4ab5695dd0dd0c95c2e68a9d7168876732393a6677816f9f",
    "originalLine": 363
  },
  {
    "name": "normalizeConfidence",
    "kind": "function",
    "moved": false,
    "sha256": "36309a7f12a4b89c18a40705844fad4b165cbd0e67b943435ed0ab2544c63798",
    "originalLine": 370
  },
  {
    "name": "normalizeTargetKind",
    "kind": "function",
    "moved": false,
    "sha256": "6ed43ff999bb7e3bad2d5912ca4f9c02438274b38ee680b97db14216ca5be13c",
    "originalLine": 377
  },
  {
    "name": "normalizeAllowedEditScope",
    "kind": "function",
    "moved": false,
    "sha256": "4f08408668f5e51f5eb90f11cecbaa29fed53c2c65f2a5dc511eecff332df811",
    "originalLine": 384
  },
  {
    "name": "normalizeNullableBoolean",
    "kind": "function",
    "moved": false,
    "sha256": "5688c7b9e25936531146cd059baa41ff6c92d760ba953becad59343e59e3d984",
    "originalLine": 391
  },
  {
    "name": "normalizeShortString",
    "kind": "function",
    "moved": false,
    "sha256": "f4ce0f3f90d1b18712eb6fec9bb64593ce8b54285ffb252f92155677bedbb7c3",
    "originalLine": 401
  },
  {
    "name": "projectHasPath",
    "kind": "function",
    "moved": false,
    "sha256": "fd46b91f4176f43cc106ddb9376a74ad30cb13da4b6db4700fb60b195cbb4cc8",
    "originalLine": 405
  },
  {
    "name": "pathAppearsInProject",
    "kind": "function",
    "moved": false,
    "sha256": "5884e1eee0269f30f28cc4f18766c4ca7c73cf3c01aa11575d716ca2f33e719a",
    "originalLine": 410
  },
  {
    "name": "termAppearsInTaskOrProject",
    "kind": "function",
    "moved": false,
    "sha256": "caf4eb324a40b75ea42b9c965e408618b601bda68d989aead8c1022904ba9516",
    "originalLine": 676
  },
  {
    "name": "groundTermsToTaskOrProject",
    "kind": "function",
    "moved": false,
    "sha256": "b47a5deca771ed73d3f3becf35a65f5b4f4b364be432a4a6b822c19dcc94cdbe",
    "originalLine": 683
  },
  {
    "name": "taskMentionsPath",
    "kind": "function",
    "moved": false,
    "sha256": "339b15953c7283ad3c35b45eb5c1a5e9abe8013e057eabbe2d1f1f7542c8b7d6",
    "originalLine": 692
  },
  {
    "name": "getStructuredObject",
    "kind": "function",
    "moved": false,
    "sha256": "67278862ae1f12584d7059ad94ec63416d6a0dd00d33202f81680effaba70b80",
    "originalLine": 730
  },
  {
    "name": "normalizeStructuredTarget",
    "kind": "function",
    "moved": false,
    "sha256": "7a6ed59e037313a019212075a29cd38764218653d822740aad3327bab12553e3",
    "originalLine": 737
  },
  {
    "name": "normalizeStructuredTargets",
    "kind": "function",
    "moved": false,
    "sha256": "1bc4f9a082e8b4b62a13695e366e6f79cda591e68cff1329ec8c73dae563b352",
    "originalLine": 835
  },
  {
    "name": "mergeStructuredTargets",
    "kind": "function",
    "moved": false,
    "sha256": "445ba2121dfba1ec6284d9082e567960f15e6ee293e1e4b54a79d83b6ff6b68f",
    "originalLine": 853
  },
  {
    "name": "normalizeStructuredIntent",
    "kind": "function",
    "moved": false,
    "sha256": "0bbb1fd9dc2b26ac54f13c3b8eab35b4a2f1dccc3c8c1435805a6942cb8feb65",
    "originalLine": 871
  },
  {
    "name": "buildDeterministicTaskIntentFallback",
    "kind": "function",
    "moved": false,
    "sha256": "9967acbaf7214b589d02c9873347faf856ec30d919dc099a61a218cd1993e4e4",
    "originalLine": 1025
  },
  {
    "name": "cleanupJsonCandidate",
    "kind": "function",
    "moved": false,
    "sha256": "6f5faa6a646b8659991fe44e7168c594b5845587eff248d67a351249873163b0",
    "originalLine": 1031
  },
  {
    "name": "parseJsonCandidate",
    "kind": "function",
    "moved": false,
    "sha256": "584aa6246949e6b4962f7e41edb13db806d46331efbfb436019ded844bba5144",
    "originalLine": 1041
  },
  {
    "name": "extractBalancedJsonFragments",
    "kind": "function",
    "moved": false,
    "sha256": "929d25c3d88137df48830f0d8ef460689cf2068ed2d6c21a8340f85d9cd94d40",
    "originalLine": 1046
  },
  {
    "name": "extractJsonObject",
    "kind": "function",
    "moved": false,
    "sha256": "3fa56dc714cd6e3bd74d4f39e898e8fcf68c633d2c21d691af71b8477448a974",
    "originalLine": 1107
  },
  {
    "name": "normalizeIntentResult",
    "kind": "function",
    "moved": false,
    "sha256": "34682d14d6e5e408c123055384b8bc72e66d272a89dcd908baac7ea1bd1ffe3e",
    "originalLine": 1126
  },
  {
    "name": "isRepresentativeIntentProjectPath",
    "kind": "function",
    "moved": false,
    "sha256": "2778efbfa8790a1b27155038feadfee53abbe417b1ece3fe64144fc24c3b2946",
    "originalLine": 1202
  },
  {
    "name": "isUiIntentProjectPath",
    "kind": "function",
    "moved": false,
    "sha256": "17f006cd73b9605fe33f62004e3df8c74c2bf9db33895e16e86504d7d8c4e214",
    "originalLine": 1215
  },
  {
    "name": "isBackendIntentProjectPath",
    "kind": "function",
    "moved": false,
    "sha256": "e75acbf168eb6c25120d93083e43e0a64953d569db2d1ec2c86597fec1040831",
    "originalLine": 1220
  },
  {
    "name": "scoreRepresentativeIntentProjectPath",
    "kind": "function",
    "moved": false,
    "sha256": "81a2f468756566b1374a2c0b0ddec051a959af0ca76215e3e6d33a06f1e4c5a1",
    "originalLine": 1225
  },
  {
    "name": "buildCompactIntentProjectTreeSnapshot",
    "kind": "function",
    "moved": false,
    "sha256": "b1cc797e68595572974afab73de4a1c61616051ea7f92c780cbf0b90501c3018",
    "originalLine": 1277
  },
  {
    "name": "buildIntentPrompt",
    "kind": "function",
    "moved": false,
    "sha256": "04f4f1be193e575ef1c3f84c6171b683abc4d70ab6515b108b6d3097719bca8b",
    "originalLine": 1349
  },
  {
    "name": "buildIntentRepairPrompt",
    "kind": "function",
    "moved": false,
    "sha256": "89223dfdf8a0ff7b3571ebd8465e5aced6ab896c89976fe59378146ba588343b",
    "originalLine": 1418
  },
  {
    "name": "requestOllamaJson",
    "kind": "function",
    "moved": false,
    "sha256": "7655fb6a5ad31ec250137a2d17b3bb46748d10a17b8d4103bc20d4fc4d435d34",
    "originalLine": 1451
  },
  {
    "name": "analyzeTaskIntent",
    "kind": "function",
    "moved": false,
    "sha256": "1adb171c8b58863c586ec23c1d4dc9ab3945095e958285b3561e23e16ee5c693",
    "originalLine": 1534
  }
] as const;
const SHARED = [
  "getDurationMs",
  "normalizePath",
  "normalizeForCompare",
  "hasNoBackendChangeConstraint",
  "normalizeStringArray",
  "mergeUniqueStrings",
  "getExistingExplicitPathTargets",
  "bestArea",
  "getSelectedTaskTypeArea",
  "scoreTaskMeaning",
  "groundRecommendedSearchTerms",
  "hasMeaningfulTaskOverlap",
  "buildFallbackIntent",
  "scoreIntentProjectPath"
] as const;
const PRODUCER = "server/src/ollama/taskIntentAnalyzer.ts";
const PURE = "server/src/ollama/taskIntentFallbackPure.ts";
const AUTHORIZATION = "--separately-authorized-pure-task-intent-fallback-regression-test";
type Produce = (input: PureTaskIntentFallbackInput) => TaskIntentAnalysis;
const sha = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const lf = (value: string) => value.replace(/\r\n/g, "\n");

function declaration(source: string, name: string, kind: "function" | "constant" | "type" = "function"): string {
  const start = new RegExp("^(?:" + (kind === "function" ? "(?:export )?(?:async )?function" :
    kind === "constant" ? "const" : "type") + ") " + name + "\\b", "gm");
  const matches = [...source.matchAll(start)];
  assert.equal(matches.length, 1, "unique_declaration_required");
  const tail = source.slice(matches[0]!.index);
  if (kind === "type") return tail.slice(0, tail.indexOf(";") + 1);
  if (kind === "constant") {
    const end = /^\]\);$/m.exec(tail);
    assert.ok(end, "reviewed_constant_end_required");
    return tail.slice(0, end.index + end[0].length);
  }
  // These frozen files have declaration-only top-level code. Use the last close
  // before the next declaration, not a JSON brace inside a prompt template.
  // This bounded custody helper is not a general TypeScript parser.
  const headerLength = matches[0]![0].length;
  const next = /^(?:(?:export )?(?:async )?function|const|type|interface|export const|export type|export interface) [A-Za-z_$][\w$]*/m.exec(tail.slice(headerLength));
  const scope = next ? tail.slice(0, headerLength + next.index) : tail;
  const end = [...scope.matchAll(/^\}$/gm)].at(-1);
  assert.ok(end, "reviewed_function_end_required");
  return scope.slice(0, end.index + end[0].length);
}
function valueImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(type\s+)?([\s\S]*?)\s+from\s+["']([^"']+)["'];/gm)]
    .filter((m) => !m[1]).map((m) => m[3]!);
}
function withoutDuration(value: TaskIntentAnalysis) {
  const { durationMs, ...stable } = value;
  assert.ok(Number.isFinite(durationMs) && durationMs >= 0);
  return stable;
}
function complete(value: TaskIntentAnalysis): void {
  assert.deepEqual(Object.keys(value).sort(), ["taskArea", "intentTags", "domainTerms", "mentionedEntities",
    "fileRoleHints", "recommendedSearchTerms", "riskLevel", "confidence", "notes", "structuredIntent",
    "taskUnderstanding", "source", "durationMs"].sort());
  assert.equal(value.source, "fallback");
  assert.ok(value.structuredIntent && value.taskUnderstanding);
  assert.equal(value.structuredIntent.schemaVersion, 1);
  assert.equal(value.taskUnderstanding.schemaVersion, 1);
  assert.equal(value.taskUnderstanding.source, "fallback");
}

async function main(): Promise<void> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const text = new Map<string, string>();
  let produce: Produce | undefined;
  const sourceAt = async (relative: string): Promise<string> => {
    assert.ok(relative === PRODUCER || CLOSURE.some((r) => r.path === relative));
    const known = text.get(relative);
    if (known !== undefined) return known;
    // Own reviewed source-text custody audit only. No application/user repository.
    const bytes = await readFile(path.join(root, relative));
    assert.ok(bytes.length <= 131072, "source_audit_bound");
    const expected = CLOSURE.find((r) => r.path === relative);
    if (expected) { assert.equal(bytes.length, expected.bytes); assert.equal(sha(bytes), expected.sha256); }
    const value = lf(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    text.set(relative, value);
    return value;
  };
  const run = (rawTask: string, taskType = "general", projectTree?: string[]) => {
    assert.ok(produce, "pure_module_not_loaded");
    return produce({ rawTask, taskType, ...(projectTree ? { projectTree } : {}) });
  };
  const cases: Array<[string, () => void | Promise<void>]> = [
    ["01 exact pure value-import closure excludes application infrastructure", async () => {
      for (const file of CLOSURE) {
        const source = await sourceAt(file.path);
        assert.deepEqual(valueImports(source), [...file.imports]);
        assert.ok(!/\b(?:import\s*\(|require\s*\(|fetch\s*\(|getAppSettings\s*\(|loadLocalEnv\s*\()/u.test(source));
      }
      assert.ok(/import type \{[\s\S]*?TaskIntentAnalysis,[\s\S]*?\} from "\.\/taskIntentAnalyzer\.js";/u.test(await sourceAt(PURE)));
      // Explicit inventory imports are type-only and do not load the scanner.
      const mentions = await sourceAt("server/src/selection/explicitFileMentions.ts");
      assert.ok(/import type \{[\s\S]*?\} from "\.\.\/scanner\/projectInventoryScanner\.js";/u.test(mentions));
    }],
    ["02 guarded pure import does not initialize application infrastructure", async () => {
      // ESM cache is not a complete observation surface. Exact source/edge custody
      // in case 01 is the primary import-boundary proof; this CJS check is secondary.
      const require = createRequire(import.meta.url);
      const forbidden = /[/\\](?:settings|storage|config|db|routes)[/\\]/u;
      const before = Object.keys(require.cache).filter((p) => forbidden.test(p));
      assert.deepEqual(before, []);
      const envBefore = { ...process.env };
      const module = await import("../../ollama/taskIntentFallbackPure.js");
      produce = module.buildPureDeterministicTaskIntentFallback;
      assert.equal(typeof produce, "function");
      assert.deepEqual(Object.keys(require.cache).filter((p) => forbidden.test(p)), []);
      assert.deepEqual({ ...process.env }, envBefore);
    }],
    ["03 original public fallback delegates to the same moved implementation", async () => {
      const source = await sourceAt(PRODUCER);
      const frozen = FROZEN.find((f) => f.name === "buildDeterministicTaskIntentFallback")!;
      assert.equal(sha(declaration(source, frozen.name)), frozen.sha256);
      assert.match(declaration(source, frozen.name), /return buildFallbackIntent\(input\);/u);
      const importMatch = /import \{([^}]+)\} from "\.\/taskIntentFallbackPure\.js";/u.exec(source);
      assert.ok(importMatch);
      assert.deepEqual(importMatch[1]!.split(",").map((s) => s.trim()).filter(Boolean), [...SHARED]);
      assert.match(await sourceAt(PURE), /return buildFallbackIntent\(input\);/u);
    }],
    ["04 live analyzer and model normalization bodies remain frozen", async () => {
      const source = await sourceAt(PRODUCER);
      for (const frozen of FROZEN.filter((f) => !f.moved)) {
        assert.equal(sha(declaration(source, frozen.name)), frozen.sha256, frozen.name);
      }
      assert.equal((declaration(source, "analyzeTaskIntent").match(/buildFallbackIntent\(/gu) ?? []).length, 1);
      assert.match(source, /import \{ getAppSettings \} from "\.\.\/settings\/settingsService\.js";/u);
      // Read as TEXT, never import/evaluate the unsafe production analyzer.
    }],
    ["05 Russian UI and form classification follows original scoring", () => {
      // Original scoreTaskMeaning: UI +5; getFallbackConfidence(5)=0.62.
      // Original form-flow branch starts with these five literal recommendations.
      const value = run("Обнови форму input на странице.");
      assert.equal(value.taskArea, "ui"); assert.equal(value.confidence, 0.62);
      assert.equal(value.riskLevel, "medium"); assert.ok(value.intentTags.includes("form-flow"));
      assert.deepEqual(value.fileRoleHints, ["component", "state", "style"]);
      assert.deepEqual(value.recommendedSearchTerms.slice(0, 5), ["form", "input", "modal", "dialog", "focus"]);
    }],
    ["06 Russian backend and API classification follows original scoring", () => {
      // Original API/auth/server score: +5 +7=12; confidence 0.82; auth risk high.
      const value = run("Исправь API авторизации на сервере.");
      assert.equal(value.taskArea, "backend"); assert.equal(value.confidence, 0.82);
      assert.equal(value.riskLevel, "high"); assert.ok(value.intentTags.includes("backend-flow"));
      assert.ok(value.fileRoleHints.includes("api"));
    }],
    ["07 only actual user path wording creates an existing explicit target", () => {
      const explicit = run("Update lib/notice.ts only this file", "general", ["lib/notice.ts", "lib/cache.ts"]);
      assert.equal(explicit.structuredIntent.allowedEditScope, "explicit_targets_only");
      assert.ok(explicit.structuredIntent.primaryTargets.some((t) => t.path === "lib/notice.ts" && t.provenance === "user_confirmed"));
      const inferred = run("Review notification behavior", "general", ["lib/notice.ts"]);
      assert.deepEqual(inferred.structuredIntent.primaryTargets, []);
    }],
    ["08 frontend and backend negative scopes remain distinct", () => {
      const ui = run("Обнови экран, backend не менять.");
      assert.equal(ui.taskArea, "ui"); assert.equal(ui.structuredIntent.needsBackend, false);
      assert.ok(ui.structuredIntent.protectedScopes.includes("backend/api"));
      const api = run("Измени API сервера; frontend не менять.");
      assert.equal(api.taskArea, "backend");
      assert.ok(api.structuredIntent.protectedScopes.includes("frontend/ui"));
    }],
    ["09 structured intent and TaskUnderstanding are genuine complete outputs", () => {
      const value = run("Document a catalogue", "docs");
      complete(value);
      assert.deepEqual(Object.keys(value.structuredIntent).sort(), ["schemaVersion", "primaryTargets", "positiveActions",
        "protectedScopes", "allowedEditScope", "needsStyles", "needsBackend", "ambiguities", "modelNotes"].sort());
      assert.ok(["ready", "review", "needs_clarification"].includes(value.taskUnderstanding.readiness));
      assert.ok(["not_required", "pending", "accepted"].includes(value.taskUnderstanding.reviewStatus!));
      assert.ok(Array.isArray(value.taskUnderstanding.missingInformation));
      assert.ok(Array.isArray(value.taskUnderstanding.explicitValues));
      assert.ok(Array.isArray(value.taskUnderstanding.requestedChanges));
      assert.ok(value.taskUnderstanding.reasons.length > 0);
    }],
    ["10 domain and recommendation limits remain the original limits", () => {
      // Literal expected domain sequence follows tokenize/filter/Set/slice(0,12),
      // not a golden generated by invoking the refactored implementation.
      const words = Array.from({ length: 36 }, (_, i) => "orchard" + i);
      const value = run(words.join(" "));
      assert.deepEqual(value.domainTerms, words.slice(0, 12));
      assert.ok(value.recommendedSearchTerms.length <= 48);
      assert.ok(value.structuredIntent.positiveActions.length <= 3);
    }],
    ["11 case normalization deduplication and ordering remain deterministic", () => {
      const a = run("ORCHARD orchard ORCHARD pine");
      const b = run("ORCHARD orchard ORCHARD pine");
      assert.deepEqual(a.domainTerms, ["orchard", "pine"]);
      assert.deepEqual(withoutDuration(a), withoutDuration(b));
      assert.equal(new Set(a.recommendedSearchTerms).size, a.recommendedSearchTerms.length);
    }],
    ["12 omitted and empty project trees preserve no-path behavior", () => {
      const task = "Review orchard behavior";
      assert.deepEqual(withoutDuration(run(task)), withoutDuration(run(task, "general", [])));
      const empty = run("", "general", []);
      assert.equal(empty.taskArea, "general"); assert.equal(empty.confidence, 0.45);
      assert.deepEqual(empty.structuredIntent.primaryTargets, []);
      assert.deepEqual(empty.domainTerms, []);
    }],
    ["13 task-area confidence risk and duration rules are retained", () => {
      // Selected docs gives score 1 even without docs words; docs risk is low.
      const docs = run("Catalogue summary", "docs");
      assert.equal(docs.taskArea, "docs"); assert.equal(docs.riskLevel, "low");
      const build = run("Fix build import resolution");
      assert.equal(build.taskArea, "build"); assert.equal(build.riskLevel, "high");
      assert.ok(Number.isFinite(build.durationMs) && build.durationMs >= 0);
    }],
    ["14 pure invocation has no model provider or network dependency", () => {
      for (const file of CLOSURE) {
        const source = text.get(file.path)!;
        assert.ok(!/\b(?:getAppSettings|requestOllamaJson|beginPerformanceAiCall)\s*\(/u.test(source));
        assert.ok(!valueImports(source).some((s) => /provider|settings|storage|config|db\/pool|routes/u.test(s)));
      }
      assert.equal(run("Review orchard").source, "fallback");
    }],
    ["15 output is full TaskIntentAnalysis not a reduced understanding wrapper", () => {
      const value = run("Add input form");
      complete(value);
      assert.ok(value.intentTags.length > 0 && value.fileRoleHints.length > 0 && value.recommendedSearchTerms.length > 0);
      assert.equal(typeof value.confidence, "number"); assert.ok(Array.isArray(value.notes));
      assert.ok(value.notes.includes("Fallback keyword intent analysis was used."));
      assert.equal(value.structuredIntent.modelNotes[0], "Fallback structured intent was inferred from task text and project paths.");
    }],
    ["16 original keyword tables contain no test-only aliases or owner answers", () => {
      const source = text.get(PURE)!;
      for (const name of ["STOP_WORDS", "GENERIC_DOMAIN_WORDS"]) {
        assert.equal(sha(declaration(source, name, "constant")), FROZEN.find((f) => f.name === name)!.sha256);
      }
      assert.ok(!/metall|6872cfd4|RW-03|oracle/iu.test(source));
      assert.deepEqual(run("Review orchard behavior").structuredIntent.primaryTargets, []);
    }],
    ["17 all moved declarations retain authenticated original source identity", async () => {
      const pure = await sourceAt(PURE), production = await sourceAt(PRODUCER);
      for (const item of FROZEN.filter((f) => f.moved)) {
        assert.equal(sha(declaration(pure, item.name, item.kind)), item.sha256, item.name);
        assert.ok(!new RegExp("^(?:function|const|type) " + item.name + "\\b", "m").test(production));
      }
      assert.equal(FROZEN.filter((f) => f.moved).length, 33);
    }],
    ["18 caller input remains unchanged and results are independently owned", () => {
      const input: PureTaskIntentFallbackInput = { rawTask: "Review orchard behavior", taskType: "general", projectTree: ["lib/notice.ts"] };
      const before = structuredClone(input);
      Object.freeze(input.projectTree); Object.freeze(input);
      assert.ok(produce);
      const a = produce(input), b = produce(input);
      assert.deepEqual(input, before);
      assert.deepEqual(withoutDuration(a), withoutDuration(b));
      a.recommendedSearchTerms.push("caller-owned-change");
      assert.ok(!b.recommendedSearchTerms.includes("caller-owned-change"));
      assert.deepEqual(input, before);
    }],
  ];
  let passed = 0;
  for (const [name, check] of cases) {
    try { await check(); process.stdout.write("PASS " + name + "\n"); passed += 1; }
    catch { process.stderr.write("FAIL " + name + "\n"); process.exitCode = 1; break; }
  }
  if (passed === cases.length) process.stdout.write("pure_task_intent_fallback_regression_complete 18/18\n");
}

// Import-safe guard only, never a grant of user/repository/production authority.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== AUTHORIZATION) {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else {
    void main().catch(() => { process.stderr.write("pure_task_intent_fallback_regression_failed\n"); process.exitCode = 1; });
  }
}

