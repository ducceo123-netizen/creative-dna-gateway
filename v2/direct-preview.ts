import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { getOnepageUiTemplate } from '../onepage-ui-template.ts';
import { V2Error, safeJson } from './core.ts';
import type { PreviewIdentity } from './preview-review.ts';

export type DirectPreviewInput = {
  html: string; identity: PreviewIdentity; templateAssetBindings: Record<string, string>; brand: string;
};
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const digest = /^[a-f0-9]{64}$/;
const slotName = /^[a-z][a-z0-9_]{0,99}$/;
const invalid = (reason: string): never => { throw new V2Error('DIRECT_PREVIEW_INVALID', reason, 409); };

/** Fixed deployment paths only; supports source execution and v2/dist/server.js.
 * No network fetch, caller-selected runtime or filesystem search is permitted. */
function reviewAssets() {
  const root = [new URL('../public/', import.meta.url), new URL('../../public/', import.meta.url)]
    .find(url => ['onepage-review-pack.mjs', 'onepage-review.js', 'onepage-review.css'].every(name => existsSync(new URL(name, url))));
  if (!root) throw new V2Error('DIRECT_PREVIEW_UNAVAILABLE', 'The vetted review runtime is not installed.', 503);
  const { packageOnepageReview } = createRequire(import.meta.url)(fileURLToPath(new URL('onepage-review-pack.mjs', root))) as {
    packageOnepageReview: (html: string, manifest: Record<string, unknown>, runtime: string, css: string) => {html: string; manifest: Record<string, unknown>};
  };
  return { packageOnepageReview, runtime: readFileSync(new URL('onepage-review.js', root), 'utf8'), css: readFileSync(new URL('onepage-review.css', root), 'utf8') };
}

const oldPrompt = 'Verify exact task or outcome identity, content version, render hash, template version and current element/asset inventory before editing. Stop on stale or missing mappings. Apply each group only to its selected elements and recorded viewport. Preserve canonical DOM, classes, dimensions, layout, unrelated content and brand rules. This feedback does not authorize Train, publication, canonical changes or automatic sending. Return the updated actual HTML/CSS output and exact asset mapping.';
const v2Prompt = 'Apply this feedback only to the existing Onepage V2 job in v2_identity; task_id is that job ID, not a V1 registered task. First call onepage_get_state with detail=full, then onepage_get_rule_or_evidence for the current plan and needed rules. Compare jobId, contentRevision, render.inputHash, render.boundHtmlHash, templateVersion and EVERY current asset SHA-256 against v2_identity. Stop on any missing or stale identity, render, mapping or hash and obtain a fresh preview. Asset IDs are content-addressed canonical slot/hash references, not V1 registered asset IDs. Resolve each image template alias through v2_identity.templateAssetBindings to its canonical slot. Use onepage_revision with the freshly read storage revision: scope=asset and exact canonical slots for image-only changes, or scope=content for authorized copy changes; mixed/section feedback requires explicit affected-slot and dependency analysis. Respect locked copy and existing review requirements. Reload affected stage context, preserve all canonical rules, rerun affected QA/render/review gates and return a new current preview. Apply each group only to its selected elements and recorded viewport. Preserve canonical DOM, classes, dimensions, layout, unrelated content and brand rules. This feedback authorizes only the described revision after the user sends it; it does not authorize approval, Train, publication, canonical changes, automatic sending or a V1 task-index fallback. Never handcraft replacement HTML or bypass missing rules.';
function replaceOnce(source: string, from: string, to: string) {
  const offset = source.indexOf(from);
  if (offset < 0 || source.indexOf(from, offset + from.length) >= 0) throw new V2Error('DIRECT_PREVIEW_RUNTIME_DRIFT', 'The vetted review runtime adapter requires revalidation.', 503);
  return source.slice(0, offset) + to + source.slice(offset + from.length);
}

/** Input must come from the owner-authorized, hash-verified current preview loader.
 * This adapter adds copy-only controls. It neither validates artistic quality nor
 * stores a revision, grants approval, registers V1 assets or changes canonical UI. */
export function createDirectPreview(input: DirectPreviewInput) {
  const { html } = input;
  const identity = safeJson(input.identity), bindings = safeJson(input.templateAssetBindings);
  if (!identity || !/^[a-zA-Z0-9_-]{1,128}$/.test(identity.jobId) || !Number.isSafeInteger(identity.contentRevision) || identity.contentRevision < 1 ||
      !digest.test(identity.inputHash) || !digest.test(identity.boundHtmlHash) || typeof html !== 'string' || sha(html) !== identity.boundHtmlHash ||
      !['pawfecthouse', 'giftsoul', 'soulprise'].includes(input.brand)) invalid('Current job, brand and exact bound HTML identity are required.');
  if (!identity.assetHashes || Array.isArray(identity.assetHashes) || !identity.text || Array.isArray(identity.text) || !bindings || Array.isArray(bindings) ||
      Object.entries(identity.assetHashes).some(([key, value]) => !slotName.test(key) || !digest.test(value)) ||
      Object.entries(identity.text).some(([key, value]) => !slotName.test(key) || typeof value !== 'string') ||
      Object.entries(bindings).some(([key, value]) => !slotName.test(key) || typeof value !== 'string' || !slotName.test(value))) invalid('Exact asset, copy and alias maps are required.');
  let template: ReturnType<typeof getOnepageUiTemplate>;
  try { template = getOnepageUiTemplate(identity.templateVersion); } catch { return invalid('Unknown pinned template version.'); }
  const canonicalSlots = new Set<string>();
  const asset_manifest = template.asset_slots.map(slot => {
    const canonicalSlot = Object.hasOwn(bindings, slot) ? bindings[slot] : slot;
    const assetHash = identity.assetHashes[canonicalSlot];
    if (!assetHash) invalid('A current canonical asset hash is missing.');
    canonicalSlots.add(canonicalSlot);
    return { slot, canonical_slot: canonicalSlot, asset_id: canonicalSlot + '@sha256:' + assetHash,
      asset_identity_type: 'v2_content_addressed_slot', registered_asset_id: null,
      source_asset_reference: 'uid-v2://artifacts/' + identity.jobId + '/' + assetHash,
      file_url: 'assets/' + assetHash + '.webp', checksum: 'sha256:' + assetHash };
  });
  if (Object.keys(identity.assetHashes).some(slot => !canonicalSlots.has(slot))) invalid('The asset inventory contains unused canonical slots.');
  const { runtime: original, css, packageOnepageReview } = reviewAssets();
  let runtime = replaceOnce(original, oldPrompt, v2Prompt);
  runtime = replaceOnce(runtime, ")), groups}, null, 2)", ")), v2_identity: manifest.v2_identity, groups}, null, 2)");
  const { text: _copy, ...versionIdentity } = identity;
  const v2Identity = { schemaVersion: 'uid-v2.direct-preview/1', ...versionIdentity, templateAssetBindings: bindings };
  const packaged = packageOnepageReview(html, {
    schema_version: 'uid-onepage-preview/1', identity_type: 'task', task_id: identity.jobId,
    content_version: String(identity.contentRevision), render_hash: identity.boundHtmlHash,
    brand: input.brand, template_version: identity.templateVersion, asset_manifest,
    v2_identity: v2Identity, feedback_mode: 'COPY_PROMPT_ONLY', visual_qc_performed: false,
  }, runtime, css);
  const scriptHash = createHash('sha256').update(runtime).digest('base64');
  const csp = `sandbox allow-scripts; default-src 'none'; script-src 'sha256-${scriptHash}'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`;
  return { ...packaged, csp };
}
