import { pathMatchesNegativeConstraints } from "../../domain/negativeConstraintMatcher.js";
import { hasLexicalMatch, lexicalQuery, repositorySearchValues, safeSearchLiteral } from "./repositorySearchLexical.js";
import type { NegativeConstraint, RepositorySnapshot } from "../../contracts/index.js";
import type { InvestigationCancellationPort, PathSearchQuery, RepositorySearchPort, SearchResult } from "../../ports/index.js";
import type { ProjectInventory } from "../../../scanner/projectInventoryScanner.js";

export interface LiveRepositorySearchInput {
  // Only fields consumed by production search. Full production
  // inventories/snapshots still satisfy this contract; no fabricated root or
  // scanner metadata is needed by a source-bound synthetic caller.
  inventory: { files: Pick<ProjectInventory["files"][number],
    "path" | "name" | "textHints" | "semanticFacts" | "symbols" | "exports" | "imports">[] };
  snapshot: { id: RepositorySnapshot["id"]; files: Pick<RepositorySnapshot["files"][number],
    "id" | "snapshotId" | "path" | "normalizedPath" | "sizeBytes" | "contentFingerprint">[] };
  negativeConstraints: readonly NegativeConstraint[];
  cancellation: InvestigationCancellationPort;
  abortSignal?: AbortSignal;
}

function normalizePath(value: string): string {
  return value.replace(/\\/gu, "/").replace(/^\.\//u, "");
}

// Stable code-unit path order, independent of host locale. Keep only the best
// bounded leads; exact and approximate classes are never merged or reranked.
function retainLead(results: SearchResult[], lead: SearchResult, limit: number): void {
  if (results.some((result) => result.path === lead.path)) return;
  results.push(lead);
  results.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  if (results.length > limit) results.pop();
}

/** Existing production inventory search; no acquisition or execution authority. */
export function createLiveRepositorySearch(input: LiveRepositorySearchInput): RepositorySearchPort {
  const descriptorsByPath = new Map(input.snapshot.files.map((file) => [file.normalizedPath, file]));

  async function search(
    query: PathSearchQuery,
    mode: "paths" | "text" | "symbols",
  ): Promise<SearchResult[]> {
    const cancelled = () => input.cancellation.isCancellationRequested() || input.abortSignal?.aborted;
    if (cancelled() || query.snapshotId !== input.snapshot.id || !safeSearchLiteral(query.query)) return [];
    const needle = query.query.trim().toLocaleLowerCase("en-US");
    if (!needle || !Number.isSafeInteger(query.limit) || query.limit < 1) return [];
    const limit = Math.min(query.limit, 100);
    const exact: SearchResult[] = [];
    const approximate: SearchResult[] = [];
    const lexical = mode === "text" ? lexicalQuery(needle) : undefined;
    const exactPath = mode === "paths" ? query.exactPath : undefined;
    for (let index = 0; index < input.inventory.files.length; index += 1) {
      if (index % 32 === 0 && cancelled()) {
        return [];
      }
      if (index > 0 && index % 256 === 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (cancelled()) return [];
      }
      const file = input.inventory.files[index]!;
      const normalized = normalizePath(file.path);
      const descriptor = descriptorsByPath.get(normalized);
      if (!descriptor || descriptor.snapshotId !== input.snapshot.id || normalizePath(descriptor.path) !== normalized ||
        pathMatchesNegativeConstraints(normalized, input.negativeConstraints)) continue;
      const lead: SearchResult = { kind: "lead", snapshotId: input.snapshot.id, path: normalized, entityId: descriptor.id };
      if (exactPath !== undefined) {
        if (normalized === exactPath) retainLead(exact, lead, limit);
        continue;
      }
      const values = repositorySearchValues(file, mode);
      if (values.some((value) => value.toLocaleLowerCase("en-US").includes(needle))) {
        retainLead(exact, lead, limit);
      } else if (exact.length === 0 && lexical && hasLexicalMatch(values, lexical)) {
        retainLead(approximate, lead, limit);
      }
    }
    // Fallback is intentionally narrower than filling unused result slots:
    // any exact lead suppresses all approximate leads, even for a large limit.
    return cancelled() ? [] : exact.length > 0 ? exact : approximate;
  }

  return {
    searchPaths(query) { return search(query, "paths"); },
    searchText(query) { return search(query, "text"); },
    searchSymbols(query) { return search(query, "symbols"); },
  };
}
