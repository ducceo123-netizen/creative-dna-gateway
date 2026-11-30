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

## Validation and limits

Local validation: 293 tests, 8 standalone test-kit tests, TypeScript lint and build passed. Coverage includes source authority, bounded recovery, old/new compiler compatibility, execution scopes, approval boundaries, concurrent no-op submissions, corrupted artifacts, fresh package guards, and strict context reconstruction.

Thirty captured real contexts across the three brands save an additional 171,570 JSON bytes in aggregate compared with coverage-only compaction. This measures transport bytes, not model tokens or cost. The synthetic reuse benchmark checks content/artifact retention with real stored image bytes and fresh compilation on every submission; its local timing is not end-to-end Onepage latency.

Live deployment and public MCP evidence are recorded separately after the exact commit becomes live. Actual connected GPT execution, the blinded creative EO comparison, billed model tokens and complete Onepage latency remain unverified. No creative-quality parity claim follows from technical tests.

## Deployment and rollback

Only `experiment/uid-brands-architecture-v2` and Render service `srv-dc53i6vf3r2c73dd34ig` are in scope. No environment, database schema, paid plan, V1 production, main, or existing service changes are required. The public test endpoint stays `/api/mcp`; packaged plugin instructions are version 0.5.0 and server discovery is 0.4.0.

The previous application commit is `cb19bd90da3046c4b31a9810fc90b0f1948fb54e` (deploy `dep-dc54ss7f3r2c73dhmfe0`). If necessary, deploy that commit on the isolated V2 service and leave automatic deployment off. Existing pre-release jobs remain compatible. Jobs created with new named-source or partial-scope semantics should be restarted under the older application rather than assumed to have equivalent validation. A code rollback does not revert database rows or test artifacts.
