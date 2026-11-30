# V2 continuity and exact reuse release

The isolated V2 server resolves an exact named product type itself, so a Onepage brief with a brand and product line no longer depends on the live V1 compiler exposing the newer named-source contract. Explicit product or collection links keep their requested scope. The raw canonical packet remains immutable; independently derived source and research assessments have separate hashes, labels, and lookup paths.

## Boundaries and continuation

- `source-catalog.ts` and `source-storefront.ts` port the reviewed resolver from V1 hotfix commit `a552065bce6179db183f0ff9809f37211bcfe980`. Exact public Storefront queries are preferred; bounded JSON pagination is the supported fallback. Partial scans cannot claim completeness. Cursor loss restarts a bounded read, and transient errors have a limited retry policy.
- `source-state.ts` binds server evidence to the brand, exact product type, IDs, PDP URLs, pagination receipts, and public visibility. Public catalog metadata does not count as visual inspection or private inventory parity.
- `source-research.ts` and `source-content-plan.ts` retain the verified validation logic. The compiler stores derived validation alongside the original canonical packet and blocks unknown source or content-approval policies.
- `execution-policy.ts` exposes the next operation explicitly. The default full outcome continues through research and content without inventing an intermediate member approval. Explicit `research_only`, `content_only`, and `review_first` scopes are enforced server-side. Final review and real quality gates remain required. The MCP host must execute the next operation; the service does not claim to run a background creative worker.

## Reuse and context size

An exactly repeated research or content-plan submission first performs a fresh canonical/source assessment and verifies retained artifact bytes, bindings, approvals, QC, preview and archive integrity. Atomic compare-and-swap records the submission without changing the content revision or rebuilding valid output. Changed evidence still invalidates affected work. This release does not introduce speculative reuse across changed creative allocations.

Stage-context transport also deduplicates exactly equal GTK/FAQ template metadata already present in the same response. A bounded manifest identifies each value by JSON pointer and hash; expansion reconstructs the original full context exactly. All rules and source values remain available in that response, and `detail: full` keeps the ordinary representation.

## Lossless audit history storage

Predeployment testing found the 128 MiB PostgreSQL application quota at 99.7% usage, preventing new jobs. Public job history consumed approximately 103 MB because every revision stored another complete snapshot. `history-codec.ts` adds bounded gzip encoding with an explicit version, exact UTF-8 byte count and SHA-256. Every encoded history document must reconstruct the original string exactly; incompressible records remain plain. Current job documents and idempotency receipts stay plain JSON.

New PostgreSQL history inserts account for their actual stored bytes. Existing history can be compacted by separately reviewed maintenance against the isolated public owner with a backup, the same quota lock, exact row comparison and transactional byte accounting. Runtime history access remains append-only. This changes storage representation only: rows, revisions, content, canonical rules, assets and owner boundaries remain intact. No database schema, privilege or quota increase is required. Existing pruning uses stored byte lengths, and the previous application does not read history documents during normal execution.

## Validation and limits

Local validation: 297 tests, 8 standalone test-kit tests, TypeScript lint and build passed. Coverage includes source authority, bounded recovery, old/new compiler compatibility, execution scopes, approval boundaries, concurrent no-op submissions, corrupted artifacts, fresh package guards, and strict context reconstruction.

Thirty captured real contexts across the three brands save an additional 171,570 JSON bytes in aggregate compared with coverage-only compaction. This measures transport bytes, not model tokens or cost. The synthetic reuse benchmark checks content/artifact retention with real stored image bytes and fresh compilation on every submission; its local timing is not end-to-end Onepage latency.

Live deployment and public MCP evidence are recorded separately after the exact commit becomes live. Actual connected GPT execution, the blinded creative EO comparison, billed model tokens and complete Onepage latency remain unverified. No creative-quality parity claim follows from technical tests.

## Deployment and rollback

Only `experiment/uid-brands-architecture-v2` and Render service `srv-dc53i6vf3r2c73dd34ig` are in scope. No environment, database schema, paid plan, V1 production, main, or existing service changes are required. The public test endpoint stays `/api/mcp`; packaged plugin instructions are version 0.5.0 and server discovery is 0.4.0.

The previous application commit is `cb19bd90da3046c4b31a9810fc90b0f1948fb54e` (deploy `dep-dc54ss7f3r2c73dhmfe0`). If necessary, deploy that commit on the isolated V2 service and leave automatic deployment off. Existing pre-release jobs remain compatible. Jobs created with new named-source or partial-scope semantics should be restarted under the older application rather than assumed to have equivalent validation. A code rollback does not revert database rows or test artifacts.

## Verified live release, 2026-11-30

Render deployment `dep-dc6iid15efls73904bkg` is live at application commit `ef29df23de7d7e643ee42ab11434681746aac199`. Public smoke, existing private-owner isolation and name-only intake passed. The live Oven Skirt query returned 38 exact-type public products, continued the first three canonical transitions and resumed the same job; actual research and visual inspection remain required.

A same-job comparison across all three brands preserved the exact canonical packet, 32 rules and 23 steps. The paired 26-call JSON payload decreased from 2,261,481 to 2,216,670 bytes (1.98%), including increased schema and continuation metadata. This specific mixed-call sample includes full fallback reads; it is not a token-cost or complete-workflow benchmark.

Guarded maintenance compacted all 189 existing public history rows from 103,005,671 to 33,512,048 stored bytes, freeing 69,493,623 bytes. Exact decoded-content proofs match, current jobs/receipts/artifacts remain unchanged, and an original-byte backup was retained privately. Logical quota usage fell from 133,827,592 to 64,333,969 bytes before subsequent test writes. Fresh public jobs and actual artifact byte transfers succeeded after compaction. The maintenance script separately passed seven local transactional tests.
