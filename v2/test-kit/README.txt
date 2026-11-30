UID Brands V2 public sandbox test kit

Requires Node.js 24.14 or later. No npm install or external dependency is needed.
Copy this whole directory, including fixtures. Run either script with --help.
Each output filename must be new; existing files and symlinks are refused.

The only allowed origin is:
https://uid-brands-architecture-v2-test.onrender.com
MCP endpoint: https://uid-brands-architecture-v2-test.onrender.com/api/mcp

PUBLIC MODE (default; no token or Authorization header)

node /path/test-kit/smoke.mjs --origin https://uid-brands-architecture-v2-test.onrender.com --output /path/smoke-NEW.json

The server health must explicitly report authRequired:false, publicSandbox:true,
and authMode:public-test. Public jobs, artifacts and review activity are shared
in the isolated sandbox. Use test/public data. Existing private bearer-owner jobs
remain separate; a missing token does not access those owners' jobs or assets.
An invalid or explicitly empty Authorization header is rejected rather than
silently falling back to anonymous access.

The smoke creates/resumes one isolated test job, records stage/telemetry receipts
and uploads the synthetic PNG. It checks anonymous discovery and exact public
artifact bytes. It performs no approval, packaging, generation or deployment.

Optional: append --source-commit FULL_COMMIT_SHA as a report label. This label
is not an independent deployment attestation. Each public smoke invocation gets
a fresh UUID-based idempotency key, recorded in its report and reused within
that invocation's reconnect check. Running public smoke again creates a new job;
use resume.mjs with the prior report to read the existing job. Public data is
still shared; another sandbox user's intentional revision can invalidate a
later exact-state check. Bearer smoke retains a stable key per source label.

PUBLIC RECOVERY after a separately confirmed restart or redeployment

node /path/test-kit/resume.mjs --origin https://uid-brands-architecture-v2-test.onrender.com --before /path/smoke-NEW.json --deployment dep-EXAMPLE --output /path/recovery-NEW.json

Recovery reads the prior job and exact artifact bytes. It does not deploy,
restart, create a new job, upload an artifact or change task state. Normal server
telemetry may record these reads. Keep the job unchanged between the checks.
Default jobs/artifacts expire after seven days; preserve reports before expiry.

OPTIONAL BEARER MODE (separate private identity)

Append both --auth-mode bearer --token-file /private/token.txt to either command.
No credential is included. On macOS/Linux: chmod 600 /private/token.txt.
Never paste a token into commands, reports, Git or chat. Public mode refuses a
--token-file argument, preventing accidental credential use. Bearer mode also
works on public-test servers and verifies its private artifact is unavailable
without its token (404 in a public sandbox; 401 when authentication is required).
To recover an older version-1 bearer report, explicitly select bearer mode.
Recovery refuses an auth-mode mismatch instead of changing owner scope.

Exit 0 means PASS; exit 1 means setup or a recorded check failed. Reports include
mode, health policy, timings, byte counts and hashes; no token or full canonical
packet. Free-service cold starts may delay the first request (110s timeout).
Choose a new output filename each time. A new public smoke run uses a new job;
use a passing prior smoke report with resume.mjs for recovery checks.

Coverage: 17 tools, MCP 2025/2026 envelopes, public discovery, invalid/empty
credential rejection, Origin/method rejection, 23 canonical steps, stage receipt,
full fallback, idempotent recovery, MCP image/resource bytes, REST upload/download,
MIME checks and mode-appropriate anonymous artifact access.
The current optimized endpoint also verifies compact/full state fallback,
lossless same-response coverage references, and unchanged context reads without
an additional job revision. It never omits canonical rule text across requests.
The current backend also supports 1–12 independent exact rule/evidence lookups
through paths:[...] in the existing lookup tool. The smoke verifies four exact
values, including null and arrays, returned together without changing job state.
Only the isolated endpoint is contacted; production endpoints are never called.
This kit does not establish a real GPT connection, visual inspection, complete
creative workflow, EO parity, billed token savings or all cross-owner boundaries.

RATE-LIMIT RECOVERY AND CANONICAL RULES

The client retries a JSON-RPC request only when HTTP 429 proves it was rejected
before admission: X-UID-Request-Accepted:false plus the matching structured
RATE_LIMIT receipt, requestAccepted:false and retryable:true. It keeps the exact
serialized request, ID, job, revision, idempotency key and credential headers.
There are at most three retries, respecting Retry-After and the receipt delay,
with each wait bounded to 60 seconds. Longer or malformed delays stop recovery;
they are never shortened. allowError calls return the first response unchanged.

Network failures, timeouts, 5xx and MCP tool errors do not prove a mutation was
unexecuted and never trigger automatic mutation replay. Reload and reconcile
the existing job/state before deciding the next operation. Artifact GETs may
retry a bounded 429 as read-only requests; uploads are never auto-replayed.

Missing standards or failed context loading is a real blocker. Preserve the
existing job and retry only within these bounds; never guess missing rules,
handcraft independent HTML, replace the pinned template, or bypass QC. A final
Onepage still needs canonical rendering and actual full-page desktop/mobile
inspection, including lower sections. DOM/link/image checks alone do not prove
that inspection. This kit cannot establish a GPT host's compliance with it.

Offline argument/header/health/scope, context and bounded-recovery tests:
node --test /path/test-kit/*.test.mjs

fixtures/synthetic-transport.png is a synthetic mechanical-render QA image,
not product research, a real product photograph, or an accepted creative asset.
It is included only to verify transport, MIME handling and byte integrity.
SHA-256: dd25eab4bb911529ddd74958054eaabb73325a7a1145d8f03f21ec16a9739053
