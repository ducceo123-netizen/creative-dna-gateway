# Current Onepage HTML review

V2 0.7 returns `render.previewUrl` for a current rendered job in the shared public test namespace. Open it to select the actual images, text or sections and compose separate feedback groups. Copy the resulting prompt into the same conversation. The fixed admin plugin ZIP and its endpoint remain unchanged; no additional MCP tool is required.

The read-only route is `/v2/jobs/{jobId}/previews/{inputHash}/review.html`. It serves the existing canonical HTML/CSS and generated images from the verified preview archive, adding the existing V1 review controls. Layout, brand materials, research, QC and production ZIPs are unchanged. Existing valid V2 renders work without regenerating or rewriting jobs.

Every read checks the current owner, expiry, job/content revision, render identity, pinned templates, plan and exact image hashes. Archive SHA-256, CRC and its complete file manifest are checked before use. Stale renders, cancelled jobs, unknown files and cross-owner access fail closed. No arbitrary uploaded HTML is executable. A bounded in-memory cache coalesces archive reads; no new durable image or HTML copy is created.

Only `review.html`, its exact `styles.css` and verified `assets/{hash}.webp` files are served inline. The script is hash-pinned, sandboxed without same-origin privileges, and cannot make connections, submit forms, approve, train or publish. Generic artifact downloads retain attachment disposition and script-disabled CSP. Preview requests have a separate bounded admission lane so image loading does not consume canonical rule capacity.

The copied feedback binds the V2 job, content revision, render hash, template aliases and all current image hashes. The receiving host reloads current state and plan, checks those identities, and applies only the selected scope using `onepage_revision`. A V2 job is never passed to the V1 registered-task index. Opening a page or copying feedback is not user approval or visual QC. The unchanged copy-only controls offer manual selection/copy when sandboxed clipboard access is unavailable.

Private jobs continue to require their existing bearer. Public links are not advertised for private jobs, and credentials never appear in URLs. The authenticated offline preview bundle remains available. Public test links expire with their jobs and stop serving when their render is replaced. The renderer must have produced an actual preview before a link is available; there is no fabricated placeholder outcome.

Deployment needs only the existing V2 runtime and refreshed primary discovery contract, with no database migration or environment change. Keep the fixed plugin ZIP, production canonical database, main branch, V1 backup and service plans unchanged.
