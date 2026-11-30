# V2 canonical-rule rate recovery

Scope: isolated `experiment/uid-brands-architecture-v2` only. Endpoint and public access mode remain unchanged. Server discovery version is 0.5.0; portable plugin package is 0.6.0. This describes code behavior, not a workspace plugin installation or a completed creative acceptance run.

## Verified failure mechanism

Previously every anonymous request used the same subject bucket: 120 requests per minute across all members, protocol discovery, rules, artifacts and unmatched routes. Offline HTTP reproduction exhausted it using unrelated routes and then denied tool discovery. Admission denials occurred before job telemetry, so successful telemetry cannot establish the exact cause of the reported member incident. The upstream canonical V1 reader has an independent limit and can also return429. V1 is read-only and unchanged.

## Admission and recovery

Public traffic uses distinct process-local global ceilings per minute: protocol120, context240, work120, artifacts120, intake30, invalid/other30. Job-associated context/work/artifact requests also have a60-request per-job/per-lane ceiling. Job IDs only partition traffic; they do not grant authorization. Rotating job IDs cannot bypass the global lane ceilings. Client-supplied forwarding headers are never trusted. Private identities retain120 requests/minute, scoped by owner and subject. Active dynamic buckets are bounded at1000 and expire after one minute. These limits are workload guards, not a throughput guarantee or a distributed multi-instance quota.

A denied request has not entered a tool/REST handler. HTTP429 returns `Retry-After`, `X-UID-Request-Accepted:false`, and an error with `requestAccepted:false`, retry timing, scope and explicit no-bypass recovery instructions. Denied requests do not consume another job's reserve. Public JSON parser failures use the invalid-traffic lane. JSON-RPC transport arrays are rejected before SDK dispatch; the existing bounded1–12 exact rule/evidence lookup tool remains supported. Structured admission logs contain only the limit scope and wait, once per scope/minute.

The canonical adapter retries only its fixed read-only upstream POST, at most once, with identical serialized input. It respects integer/date `Retry-After` up to60seconds within the same90-second overall deadline, including response streaming.429/502/503/504 and transport failures can retry; invalid canonical packets never do. A requested delay that exceeds bounds or cannot fit the deadline is returned without an early retry. No stale rules cache, cross-job evidence reuse or modified canonical content is introduced.

Canonical dependency failures are structured MCP tool errors. They do not claim the whole V2 operation was unexecuted. A host must reconcile existing job state before deciding to retry a mutation. The dependency-free test client only automatically replays an identical JSON-RPC request after explicit pre-admission429 proof, up to three retries, and never replays ambiguous mutations after network/timeout/5xx/MCP tool errors. Artifact GET retries are read-only; uploads never auto-replay.

The V2 catalog reader also paces from actual dispatch, with only one undispatched reservation when pacing is enabled. Event-loop delays cannot compress two queued starts into a burst. Its four-request concurrency ceiling and original per-call deadlines remain enforced. Three deterministic regressions cover delayed dispatch, delayed reservation and deadline expiry; the original real-time pacing assertion remains unchanged.

## Workflow and quality

Server initialize instructions and plugin guidance require the complete pinned stage rules before creative work.429 or missing standards never authorizes independent HTML, guessed templates, skipped gates or an unsupported completion claim. Resume the original job and inputs, respecting actual blockers. Final Onepage work still uses canonical rendering plus actual full-page desktop/mobile inspection; checking embedded images and links alone is insufficient. Research,23 canonical steps, Creative DNA, EO and approvals remain unchanged.

## Validation boundaries

Offline tests cover job fairness, lane ceilings, rotation, private ownership, parser/batch rejection, exact pre-admission replay, upstream deadlines and packet identity. Live verification separately confirms the deployed commit, initialize instructions, complete pinned rule retrieval, existing-job persistence and private isolation. No live stress test is performed. A successful technical smoke does not prove a member's GPT host obeyed the new instructions, creative parity, full visual QA, actual billed token savings or end-to-end Onepage speed. Refresh/reconnect behavior of a particular host must be verified in that host.
