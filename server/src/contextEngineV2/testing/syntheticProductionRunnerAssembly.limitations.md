# S3 — source-only design hold

Status: `DESIGN_HOLD`, not `SOURCE_READY_FOR_TARGETED_TEST`.

No S3 adapter or receipt issuer was implemented. No Runner or extractor was
constructed. The companion specification is inert data, not an executable smoke
or a passing test. Runtime, type, architecture-smoke and emitted-closure checks
are `NOT_RUN`.

The actual production factory chain is:

`createTypeScriptJavaScriptFactExtractor` →
`createGenuineTypeScriptParserCustodian` → `verifyInstalledParser` →
`createRequire` / resolution / two `readFileSync` calls. Admission also statically
imports `typescript` before verification. Thus using the genuine factory cannot
satisfy S3's no-filesystem construction boundary. A fake/core-injected parser,
manifest-only assembly, mocked filesystem or skipped admission is not a solution.
The production wrapper does not return custody handles for explicit revocation.

`createProductionInvestigationRunner` is a separate low-level constructor and
does not itself invoke the supplied ports; its returned Runner remains runnable.
The high-level live facade is unsuitable: it builds a physical repository adapter,
imports configured-provider dependencies and directly invokes the returned Runner.
The provider import chain reaches settings and eager storage-adapter construction;
deterministic mode does not erase those static imports.

S2 retains three distinct domains: canonical metadata snapshot/file identity,
authenticated synthetic snapshot/file identity, and SHA-256 of actual bytes. Its
private `witnesses` registry is owned by the binding closure. Any future S3 adapter
must own that genuine issuer or use a separately reviewed authenticated verifier;
an arbitrary caller's `verify` method is not sufficient. Bidirectional mapping
would need to translate both request and result envelopes through the verified
witness without replacing metadata fingerprints with byte seals. No remapping is
implemented here.

The existing B1 rejection `production_adapter_not_connected` is unchanged. S1
search remains path/name metadata only; unavailable semantic/symbol/text-hint data
cannot become absence evidence. Primary policy stays 1500/1750 ms with seven
parsed files, not the separate shadow default of six.

Smallest next action: separately review/authorize an import-safe, genuinely-issued
parser custody/assembly boundary, with explicit issuer/lifetime handling. It must
preserve B9 admission and production extraction semantics; this note authorizes
no production change, carrier work or execution. Execution confinement, hard
cancellation, complete source acquisition/seal, downstream gates and full RW-02
parity remain unresolved. No S4, Primary or benchmark authority is granted.
