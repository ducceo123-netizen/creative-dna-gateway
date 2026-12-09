# Retain necessary Onepage data

V2 0.6 retains lightweight job progress, rules, research observations, QC and approval records, and the actual generated files needed for rendering and packaging. New source/reference uploads are decoded and hashed in memory; their image bytes are not copied into durable storage. A small server-created technical verification record replaces that copy. This reduces storage, not the required research or visual review.

## Compatible upload behavior

The existing `onepage_upload_artifact` tool and raw upload route remain available, with an optional `purpose` of `auto`, `evidence`, or `output`.

- Existing clients omitting purpose use evidence verification before a content plan exists and retained output storage after a plan exists.
- Use `purpose=evidence` explicitly for research/reference images, including additional research after planning.
- Use `purpose=output` for generated materials or any exact file that must later be read, rendered or packaged.
- Raw transfer uses `/v2/jobs/{jobId}/artifacts?purpose=evidence` or `?purpose=output`, preserving the same authorization mode and size limits.

The standard returned `sha256`, `byteLength` and `mime` fields remain. Evidence uploads also disclose `retention: verification-only` and `imageBytesStoredByThisUpload: false`. The same hash remains usable as `artifactHash` in existing inspection/reference schemas. No new tool or replacement plugin ZIP is required.

`onepage_read_artifact` returns actual retained bytes when available. When only verification exists, it returns clearly labelled metadata with `imageBytesAvailable:false`, no image block and no fictitious download. Raw downloads return 410; MCP resource reads fail explicitly. View source images through their original pages or host-local files. A technical record never means that the host inspected the image.

## Unchanged quality and isolation boundaries

Verification is minted only after bounded full image decoding, SHA-256 calculation and MIME checks. Records bind the exact owner, job, byte hash, dimensions, byte length, validator version and job expiry. They are immutable to the runtime role, owner-scoped, subject to the shared logical quota, and cascade with normal job expiry. Caller-provided hashes or JSON never substitute for a stored server-created record.

Research still requires genuine inspection observations, the actual source/item identities, product scope, capability checks, current canonical compilation, semantic review and all existing gates. Existing durable evidence remains supported. An invalid verification fails closed. Render, generated-slot validation, preview QC and package validation still require actual output bytes; a verification record cannot stand in for a generated image.

Source images must be supplied again if their bytes are needed after the host loses them. The system preserves technical verification and workflow progress, not a downloadable source-image archive. A future decoder-policy change must change the verification validator version and require fresh byte validation.

## Migration and release order

Migration `003_evidence_verifications.sql` is an explicit admin operation on the separately authorized isolated V2 database. Apply it before deploying 0.6. It adds an RLS-protected metadata table, grants only SELECT/INSERT to the restricted runtime role, and includes its exact UTF-8 bytes in expiry accounting. Application startup does not run migrations.

Deploy and verify the V2 service, then the primary facade with its regenerated discovery contract. Keep the admin-installed ZIP, endpoint URLs, canonical production database, Git main and infrastructure plans unchanged.

Existing source images are not automatically deleted. The separately guarded maintenance operation backs up exact target bytes and metadata, validates every image, checks the research-only job and complete inventory, then atomically replaces only those unnecessary copies with verification records. It preserves the job document, revision, research, inspection reports, history and other jobs. Concurrent changes, missing backup bytes, output bindings or quota mismatches abort conversion.

Rollback must remain verification-aware. Pre-0.6 code expects source bytes and cannot revalidate evidence whose copies were removed. Restore the exact archived bytes under the same transaction and quota guards before a legacy rollback, or deploy a compatible correction. Do not drop the new table or bypass inspection gates to recover.

This release requires live storage measurements and functional verification; it does not itself establish creative parity, GPT completion or model-token savings.
