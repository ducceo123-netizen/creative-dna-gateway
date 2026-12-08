# Onepage V2 at the existing UID Brands endpoint

The combined endpoint and brand-materials release were verified live on 2026-12-08 at commit `a405afb3b6db38b80ac55715ed9702104a84f450`. The user's authorization permits replacing Onepage at the V1 endpoint while retaining Creative DNA, LDP and Train there. It does not authorize production database changes or weaker authentication. The fixed-package compatibility revision described below requires its own tested commit and deployment attestation.

## Routing and retained behavior

- Primary remains `https://uid-brands-gateway-preview.onrender.com/api/mcp`. The migration branch defaults `UID_MCP_PRIMARY` to `v2`; an explicit `v1` restores the original primary handler.
- Primary advertises 17 V2 Onepage tools and all 25 V1 tool descriptors. The legacy `compile_onepage_job` returns a successful read-only bootstrap, with `jobCreated:false`, `executionStarted:false` and `rulesLoaded:false`. Its next action uses the actual V2 tools; it does not run an old Onepage flow. Its REST route remains unchanged for the V2 canonical compiler.
- `/api/mcp-v1` serves the complete original V1 MCP handler, tools and resources. This backup route shares the V1 service's failure domain; it is not a separate high-availability service. The exact original source is also backed up independently.
- `/api/mcp-member`, member admission, private-reference/EO checks, Creative DNA, LDP, explicit Train-to-Pending, admin routes, templates and all other REST routes retain their original behavior.
- V2 calls go only to `https://uid-brands-architecture-v2-test.onrender.com/api/mcp`. Its origin, Docker runtime, compiler dependency, durable storage and credentials are not transplanted into V1. No database migration or production database write is needed.
- Fixed plugin packages continue to use the same endpoint and legacy input schema. Cached compiler calls receive successful continuation guidance instead of an error or a hidden mutating start.

## Fixed admin-installed package

`UID_Brands_Happyuid_Plugin.zip` remains unchanged, SHA-256 `9de5a5aab6072d43e8e1198c931ae265fe0c4f49de429fabe9ffdc958a1b6132`. It contains a remote endpoint and instructions, not a bundled backend or tool inventory. Future compatible server upgrades require no replacement ZIP. The package itself already identifies the MCP server as the source of truth.

Its legacy compiler call now returns a compact transition contract. Recognized brands and supplied source/product-line fields are mapped to partial V2 inputs. The host supplies the actual user brief, authorized scope, real capabilities and a stable per-task idempotency key, or resumes a known job. Supplied research remains in the host context for validated submission; the bootstrap neither echoes large research bodies nor accepts them as inspected evidence. No canonical read, job creation, approval or execution is implied by bootstrap success. Current pinned rules must be loaded after start/resume, preserving all source, brand-materials, fixed-layout, QC and approval gates.

Primary instructions remove the old compiler-first/packaging-refresh execution directives. Backup instructions and schemas remain unchanged. The compiler is still marked read-only and is never used to tunnel writes through its `research` field.

An existing chat exposing only the cached 25 legacy tools still needs fresh tool discovery, usually in a new chat with the same installed package. The server cannot add callable tools to an already-cached host inventory. If V2 tools are absent, report this specific discovery limitation; do not invent execution, route mutations through a legacy read-only tool, or create independent HTML. No ZIP change is required for this condition, but automatic refresh of every host session is not guaranteed.

## Transport and access

The primary validates Host and Origin before translating an allowed Origin for the fixed V2 backend. Supplied Authorization remains request-scoped and unchanged, including an empty value. Invalid or V1 member credentials are never stripped or retried anonymously. Existing V2 private credentials remain separate from V1 membership.

Onepage keeps the existing **shared public test namespace**, anonymous review identity, seven-day expiry and shared quota. This cutover does not introduce private member storage or extend retention. Existing public jobs continue with their current IDs, revisions, hashes and expiry. No new identity mapping is inferred.

The exact V2 descriptors and instructions are pinned in `mcp-v2-contract.json`, exported by `v2/scripts/export-mcp-contract.ts` using discovery-only dependencies. Tests compare the snapshot against the V2 SDK. Discovery and V1 features remain available if V2 is unavailable; a failed Onepage call does not fall back to V1 execution or standalone HTML.

V2 calls bypass the old V1 shared-IP admission bucket but retain V2's authenticated admission and separate context/work/artifact limits. Actual HTTP statuses, Retry-After, explicit request-admission markers, tool errors, SSE and artifact bytes are preserved. POSTs are never replayed by the bridge. After an ambiguous mutation failure, reload the existing job before deciding whether to retry.

The V1 JSON parser preserves request meaning, IDs, revision and idempotency values, not original JSON whitespace. The upstream transport preserves the serialized request it receives. It bounds requests at 2 MiB, streams responses up to 192 MiB, and applies a 120-second whole-request deadline with cancellation. Primary JSON-RPC arrays are rejected, including mixed V1/V2 batches; exact evidence-path batching remains supported inside the V2 lookup tool. The backup retains legacy transport behavior.

## Verified before deployment

- V1 source backup: Git main `87bf39d1f38eb1d0baee159b921efbd7e3aaf923`, 673 tracked files, independently verified archive SHA-256 `ca4745b138ccd7acf857ee4b7b610dd2b7b7a7f4baf02461b3662daf146987f4`. Actual current Render deploy still needs fresh confirmation.
- Read-only canonical baseline: 32 rules, 23 steps, snapshot SHA-256 `70659da9afa98039bacd3c27e9c6a0359f24ef2b4009a1636b0ad52006f35528`.
- Local production CJS facade with the **actual public V2 backend** passed combined discovery, V1 backup compiler, unchanged REST compiler/hash, DNA routes and actual synthetic artifact tool/resource byte reads with unchanged job state. No jobs, uploads, approvals or Train submissions were created for this check.
- Offline transport, SDK discovery, rollback, auth separation, host/origin, rate admission and cancellation tests pass. The existing 323-test V2 suite passes; new boundary/contract tests are run in the V2 package so root-only installs do not need its renderer/database dependencies.
- Root production build passes. V2 lint passes. Root lint retains 13 independently confirmed pre-existing diagnostics; no new diagnostics from this migration. The original V1 ESM source has a pre-existing declaration-order issue, so facade integration tests use its actual production CJS bundle.

This is routing/transport validation, not complete real-GPT execution, a real-product visual EO comparison, measured model-token/cost savings or end-to-end creative latency acceptance. Those remain unverified.

## Deployment and rollback

1. Restore Render access and freshly confirm V1 service `srv-db4iti2j9qps73cnf6qg` actual live commit, current Node build/start commands, health check and auto-deploy setting. Confirm V2 service `srv-dc53i6vf3r2c73dd34ig` remains on its verified application release. Record configuration without revealing secrets.
2. Retain the V1 deployment and exact source backup. Deploy the final tested migration commit only to the existing V1 service, preserving native runtime and existing environment. Do not apply `render.yaml`: its auto-deploy declaration differs from the historical Dashboard setting. Do not deploy unrelated commits or change main, V2 service, databases or other services.
3. Wait for healthy/live status; then run `work/check-combined-cutover-2026-12-05.mjs` against the real primary URL using the pre-cutover compiler baseline and an unexpired synthetic artifact fixture. Verify 42 primary tools, 25 backup tools, unchanged canonical hashes, actual artifact bytes, reconnect, invalid credential rejection and existing member behavior.
4. Roll back immediately for auth downgrade, lost canonical compiler, descriptor/transport mismatch, corrupted bytes or changed canonical state. Restore the pinned original V1 deployment, or deploy this same bridge with `UID_MCP_PRIMARY=v1`. Do not roll back either database or delete V2 jobs. A Render rollback record must be confirmed in the Dashboard, not inferred from a source commit label.
5. Refresh the installed plugin's tools and verify `onepage_start` is available at the same URL. Keep the V1 backup URL for explicit legacy use; never silently route a failed V2 mutation to it.
