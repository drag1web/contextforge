import { createNumericGuardFactExtractorCore } from "./numericGuardFactExtractorCore.js";
import type { GenuineTypeScriptParserCustodian, GenuineParserSessionHandle,
  GenuineParserCustodyHandle } from "./genuineTypeScriptParserAdmission.js";
import type { ClockPort } from "../../ports/clockPort.js";
import type { ExtractorInput, FactExtractorPort } from "../../ports/factExtractorPort.js";

// Explicit production opt-in assembly; never re-exported by the default barrels.
export { createOwnedNumericWitnessRunner, createOwnedNumericContinuationRunner, createOwnedNumericDecisionContinuationRunner,
  createOwnedNumericDecisionDiscoveryRunner } from "../../assembly/ownedNumericWitnessRunner.js";

/** Explicit selection, never a default assembly/registry dependency.
 * The owner supplies its existing genuine custodian/handles and owned clock.
 * This adapter does NOT authenticate a structurally compatible custodian object,
 * source bytes, repository permission or completed Runner provenance. Those are
 * separate owner qualifications. No parser runtime, loader or new lifetime is
 * selected here; the genuine issuer remains the only parser authority.
 */
export function createOptInNumericGuardExtractor(
  custodian: GenuineTypeScriptParserCustodian,
  session: GenuineParserSessionHandle,
  custody: GenuineParserCustodyHandle,
  clock: ClockPort,
): FactExtractorPort {
  function active(): void {
    // Existing capabilities() authenticates the private pair AND enforces the
    // active state, throwing the original invalid/revoked/expired errors. Do not
    // replace it with a caller label or a separately maintained state/token.
    custodian.capabilities(session, custody);
  }
  active();
  const capabilities = custodian.numericGuardCapabilities(session, custody);
  const core = createNumericGuardFactExtractorCore(clock, capabilities);
  return Object.freeze({
    id: core.id, version: core.version,
    supports(input: ExtractorInput) { active(); return core.supports(input); },
    async extract(input: ExtractorInput) {
      active();
      const result = await core.extract(input);
      active(); // A revoked/expired owner cannot publish a late result.
      return result;
    },
  } satisfies FactExtractorPort);
}
