import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createLiveRepositorySearch, type LiveRepositorySearchInput } from "../adapters/liveShadow/liveRepositorySearch.js";
import type { ProjectInventorySemanticFacts } from "../../scanner/projectInventoryScanner.js";

// S5-P5 source preparation only: all 16 scenarios NOT_RUN. These inert inventory
// fixtures assert retrieval, not source reads, extracted facts or owner roles.
type File = LiveRepositorySearchInput["inventory"]["files"][number];
type Descriptor = LiveRepositorySearchInput["snapshot"]["files"][number];

function facts(partial: Partial<ProjectInventorySemanticFacts>): ProjectInventorySemanticFacts {
  return { declarations: [], references: [], assignments: [], objectProperties: [], stateSymbols: [],
    translationKeys: [], translationEntries: [], routePaths: [], ...partial };
}

function file(name: string, metadata: Partial<File> = {}): File {
  return { path: name, name: name.split("/").at(-1)!, textHints: [], symbols: [], imports: [], exports: [], ...metadata };
}

function fixture(files: File[]) {
  const snapshotId = "snapshot-recall-fixture" as LiveRepositorySearchInput["snapshot"]["id"];
  const descriptors = [...new Set(files.map((entry) => entry.path))].map((name, index): Descriptor => ({
    id: `recall-file-${index}` as Descriptor["id"], snapshotId, path: name, normalizedPath: name,
    sizeBytes: 0, contentFingerprint: `fixture-metadata-${index}`,
  }));
  let cancelled = false;
  const controller = new AbortController();
  const input: LiveRepositorySearchInput = { inventory: { files }, snapshot: { id: snapshotId, files: descriptors },
    negativeConstraints: [], cancellation: { isCancellationRequested: () => cancelled }, abortSignal: controller.signal };
  const search = createLiveRepositorySearch(input);
  const query = (text: string, limit = 20) => ({ snapshotId, query: text, limit });
  return { input, search, query, controller, cancel: () => { cancelled = true; } };
}

async function main(): Promise<void> {
  const cases: Array<[string, () => Promise<void>]> = [
    ["01 existing exact path and text-hint substrings", async () => {
      const f = fixture([file("src/cache.ts", { textHints: ["widgetCache"] })]);
      assert.deepEqual((await f.search.searchText(f.query("SRC/CACHE"))).map((x) => x.path), ["src/cache.ts"]);
      assert.equal((await f.search.searchText(f.query("WIDGET"))).length, 1);
    }],
    ["02 only the documented semantic string fields gain exact recall", async () => {
      const keys = ["declarations", "references", "assignments", "objectProperties", "typeFields",
        "stateSymbols", "translationKeys", "routePaths", "stringLiterals"] as const;
      for (const key of keys) {
        const f = fixture([file("src/a.ts", { semanticFacts: facts({ [key]: ["distinctiveMarker"] }) })]);
        assert.equal((await f.search.searchText(f.query("distinctiveMarker"))).length, 1, key);
      }
    }],
    ["03 translations, literals and explicit structured key/value entries", async () => {
      const f = fixture([file("src/a.ts", { semanticFacts: facts({
        translationEntries: [{ key: "panel.caption", value: "Резервирование билетов" }],
        stringLiterals: ["Unavailable destination"], structuredEntries: [{ values: [{ key: "caption", value: "Сведения профиля" }] }],
      }) })]);
      for (const query of ["panel.caption", "резервирование", "destination", "сведения"]) {
        assert.equal((await f.search.searchText(f.query(query))).length, 1);
      }
    }],
    ["04 unrelated Cyrillic inflection examples preserve language", async () => {
      const f = fixture([file("src/a.ts", { textHints: ["ПРОВЕРКИ", "настройки"] })]);
      for (const query of ["проверку", "настройку"]) {
        assert.equal((await f.search.searchText(f.query(query))).length, 1);
      }
    }],
    ["05 conservative Latin plural fallback and accented Unicode", async () => {
      const f = fixture([file("src/a.ts", { textHints: ["widget", "résumé"] })]);
      assert.equal((await f.search.searchText(f.query("WIDGETS"))).length, 1);
      assert.equal((await f.search.searchText(f.query("résumés"))).length, 1);
    }],
    ["06 unrelated, short, generic, mixed-script and identifier fragments do not fuzz", async () => {
      const f = fixture([file("src/a.ts", { textHints: ["проверочный", "отправки", "книги", "update", "настрoйки", "проверки_cache"] })]);
      for (const query of ["проверку", "настройку", "книгу", "updates", "проверку профиля"]) {
        assert.deepEqual(await f.search.searchText(f.query(query)), []);
      }
    }],
    ["07 any exact lead suppresses approximate leads, regardless of path order", async () => {
      const f = fixture([file("a.ts", { textHints: ["настройки"] }), file("z.ts", { textHints: ["настройку"] })]);
      assert.deepEqual((await f.search.searchText(f.query("настройку", 100))).map((x) => x.path), ["z.ts"]);
    }],
    ["08 deterministic code-unit ordering, no duplicate paths and hard/caller limits", async () => {
      const entries = Array.from({ length: 120 }, (_, i) => file(`src/${String(119 - i).padStart(3, "0")}.ts`, { textHints: ["marker"] }));
      const f = fixture([...entries, entries[0]!]);
      const before = JSON.stringify(f.input);
      const first = await f.search.searchText(f.query("marker", 999));
      assert.equal(first.length, 100);
      assert.equal(new Set(first.map((x) => x.path)).size, 100);
      assert.deepEqual(first, await f.search.searchText(f.query("marker", 999)));
      assert.deepEqual((await f.search.searchText(f.query("marker", 2))).map((x) => x.path), ["src/000.ts", "src/001.ts"]);
      assert.equal(JSON.stringify(f.input), before);
      f.input.inventory.files.reverse();
      assert.deepEqual(first, await f.search.searchText(f.query("marker", 999)));
      const ordered = fixture(["Я.ts", "z.ts", "a.ts", "A.ts"].map((name) => file(name, { textHints: ["marker"] })));
      assert.deepEqual((await ordered.search.searchText(ordered.query("marker"))).map((x) => x.path), ["A.ts", "a.ts", "z.ts", "Я.ts"]);
      const approximate = fixture(["z.ts", "a.ts"].map((name) => file(name, { textHints: ["проверки"] })));
      assert.deepEqual((await approximate.search.searchText(approximate.query("проверку", 1))).map((x) => x.path), ["a.ts"]);
    }],
    ["09 negative paths and exact snapshot/descriptor grounding remain authoritative", async () => {
      const f = fixture([file("blocked/a.ts", { textHints: ["marker", "настройки"] }), file("src/b.ts", { textHints: ["marker", "настройки"] })]);
      f.input.negativeConstraints = [{ kind: "path", pattern: "blocked/*" }];
      assert.deepEqual((await f.search.searchText(f.query("marker"))).map((x) => x.path), ["src/b.ts"]);
      assert.deepEqual((await f.search.searchText(f.query("настройку"))).map((x) => x.path), ["src/b.ts"]);
      assert.deepEqual(await f.search.searchText({ ...f.query("marker"), snapshotId: "foreign" as typeof f.input.snapshot.id }), []);
      f.input.snapshot.files[1]!.snapshotId = "foreign" as typeof f.input.snapshot.id;
      assert.deepEqual(await f.search.searchText(f.query("marker")), []);
    }],
    ["10 cancellation and AbortSignal discard partial leads including after the async yield", async () => {
      const f = fixture([file("src/a.ts", { textHints: ["marker"] })]);
      f.cancel();
      assert.deepEqual(await f.search.searchText(f.query("marker")), []);
      const g = fixture(Array.from({ length: 270 }, (_, i) => file(`src/${i}.ts`, { textHints: ["marker"] })));
      const pending = g.search.searchText(g.query("marker")); // yields at inventory index 256
      g.controller.abort();
      assert.deepEqual(await pending, []);
      assert.deepEqual(await g.search.searchPaths(g.query("src")), []);
    }],
    ["11 malformed objects, accessors, cycles and oversized strings are not flattened", async () => {
      let getterCalls = 0;
      const malformed = { declarations: [42, { text: "hiddenMarker" }], references: "hiddenMarker",
        stringLiterals: ["x".repeat(2049) + "oversizedMarker"] };
      Object.defineProperty(malformed, "routePaths", { get() { getterCalls += 1; return ["hiddenMarker"]; } });
      Object.assign(malformed, { symbolSyntax: malformed });
      const f = fixture([file("src/a.ts", { semanticFacts: malformed as unknown as ProjectInventorySemanticFacts })]);
      assert.deepEqual(await f.search.searchText(f.query("hiddenMarker")), []);
      assert.deepEqual(await f.search.searchText(f.query("oversizedMarker")), []);
      assert.equal(getterCalls, 0);
    }],
    ["12 secret-like complete literals, sensitive pairs and credential queries are omitted", async () => {
      const f = fixture([file("src/a.ts", { semanticFacts: facts({
        stringLiterals: ["password=fixtureCredential2468", "Bearer fixtureBearer2468"],
        translationEntries: [{ key: "authorization", value: "fixtureAuth2468" }],
        structuredEntries: [{ values: [{ key: "client_secret", value: "fixtureClient2468" }] }],
      }) })]);
      for (const query of ["fixtureCredential2468", "fixtureBearer2468", "fixtureAuth2468", "fixtureClient2468", "password=fixtureCredential2468"]) {
        assert.deepEqual(await f.search.searchText(f.query(query)), []);
      }
    }],
    ["13 path/name and symbols/imports/exports stay exact-only with production scanner volumes", async () => {
      const f = fixture([file("src/a.ts", { name: "HumanIndex", symbols: Array.from({ length: 40 }, (_, i) => `symbol${i}`),
        imports: Array.from({ length: 128 }, (_, i) => `module${i}`), exports: ["widget"], textHints: ["notASymbol"] })]);
      for (const query of ["symbol39", "module127", "widget"]) assert.equal((await f.search.searchSymbols(f.query(query))).length, 1);
      assert.equal((await f.search.searchPaths(f.query("HumanIndex"))).length, 1);
      assert.deepEqual(await f.search.searchSymbols(f.query("widgets")), []);
      assert.deepEqual(await f.search.searchPaths(f.query("widgets")), []);
      assert.deepEqual(await f.search.searchSymbols(f.query("notASymbol")), []);
    }],
    ["14 metadata and lexical work ceilings intentionally leave late entries unindexed", async () => {
      const hints = Array.from({ length: 32 }, () => "filler");
      const f = fixture([file("src/a.ts", { textHints: [...hints, "lateSentinel"] })]);
      assert.deepEqual(await f.search.searchText(f.query("lateSentinel")), []);
      const g = fixture([file("src/a.ts", { textHints: Array.from({ length: 4 }, () => "filler ".repeat(150)),
        semanticFacts: facts({ stringLiterals: ["проверки"] }) })]);
      assert.deepEqual(await g.search.searchText(g.query("проверку")), []); // beyond 512 visited tokens
      assert.deepEqual(await g.search.searchText(g.query("x".repeat(2049))), []);
    }],
    ["15 invalid limits and absent text produce no leads", async () => {
      const f = fixture([file("src/a.ts", { textHints: ["marker"] })]);
      for (const limit of [0, -1, NaN, Infinity, 1.5]) assert.deepEqual(await f.search.searchText(f.query("marker", limit)), []);
      for (const query of ["", "   "]) assert.deepEqual(await f.search.searchText(f.query(query)), []);
    }],
    ["16 leads contain only genuine descriptor identity; no reads, sources, facts or owner projection", async () => {
      const f = fixture([file("src/a.ts", { semanticFacts: facts({ declarations: ["marker"] }) })]);
      const before = JSON.stringify(f.input);
      const result = await f.search.searchText(f.query("marker"));
      assert.equal(result.length, 1);
      assert.deepEqual(result[0], { kind: "lead", snapshotId: f.input.snapshot.id, path: "src/a.ts", entityId: f.input.snapshot.files[0]!.id });
      assert.equal(JSON.stringify(f.input), before);
      assert.deepEqual(Object.keys(f.search).sort(), ["searchPaths", "searchSymbols", "searchText"]);
    }],
  ];
  for (const [name, check] of cases) {
    try { await check(); } catch {
      process.stderr.write(`FAIL ${name}\n`); process.exitCode = 1; return;
    }
    process.stdout.write(`PASS ${name}\n`);
  }
  process.stdout.write("repository_search_recall_complete 16/16\n");
}

// Importing this module performs no fixture, search, scanner, parser or Runner
// work. The CLI flag is an opt-in guard, never proof of owner authorization.
if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3 || process.argv[2] !== "--separately-authorized-repository-search-regression-test") {
    process.stderr.write("separate_owner_authorization_required\n"); process.exitCode = 1;
  } else { void main().catch(() => { process.stderr.write("repository_search_regression_failed\n"); process.exitCode = 1; }); }
}
