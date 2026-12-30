import { validEoReferencePage } from "./uid-eo-reference-library.ts";
import { trustedEoImageUrl } from "./uid-eo-pixel-audit.ts";
import { evaluateOnepageEoStoreReferences } from "./supabase/functions/_shared/onepage-eo-store-reference.ts";

// V1 execution guidance only. The trust strip at soulprise.co (sp26-icon-care-2,
// sp26-icon-happy-face-2, sp26-icon-hand-heart-2) is a style cue, never EO proof.
const direction = {
  scope: "SoulPrise Onepage generated materials only. Apply brand.soulprise.v1 and brand.scope.v1 in each relevant image prompt and the existing visual review. Preserve layout, UI, approved copy, product truth and required gates.",
  photography: "Lead with readable personalization and the small human gesture it prompts, like fingers tracing a name or a shared glance. Use soft window light, open midtones, tangible texture and contact shadows on ivory textiles or pale wood where relevant. Let actual product colors lead. Avoid tinted filters, stock smiles and forced pink or seasonal motifs.",
  banner: "Show the moment someone recognizes their gift or a trace of its owner in use. Favor warm editorial serif and quiet sans support in the artwork when appropriate. Keep the line promise independent of the pictured SKU. Recompose mobile with title only.",
  wyl_detail_gtk: "Show a different real action for each benefit. Keep one detail anchor, show distinct tactile evidence up close. Show practical context only where applicable. No invented accessories.",
  occasion: "Show a candid exchange and a different everyday use or personal ritual. Vary verified designs and framing. In product-only scenes suggest the person through context.",
  occasion_icon: "Draw four separate, distinct raster symbols as one family. Use a single bold gesture per meaning, rounded ends and joins, consistent weight, generous space and a ringless disc with clean transparent exterior. Keep proof.icon-clean.v1 craftsmanship. Per portable_quality_playbook.rules.icons exclude the PawfectHouse peach/brown palette.",
  style_reference: "https://soulprise.co/ — Here For You / Happiness First / Made With Care. Use plum #5B1A47 on blush #F9EFF6 as the storefront direction for icon candidates. Never count homepage SVGs or reused legacy badges as approved style. Inspected current SoulPrise approvals and active DNA take precedence.",
  review: "Start with occasion_icon_candidates where available. Inspect at least two distinct actual SoulPrise Onepage icon images at full and mobile sizes before icons. Use evaluate_onepage_eo_store_references. If insufficient, continue with grounded candidates and mark EO_VISUAL_PARITY_UNVERIFIED. Check all four together and both previews. With logos hidden, look for a personal moment and a recognizable icon family. Keep passing assets.",
};

const soul = (value: unknown) => typeof value === "string" && value.trim().toLowerCase() === "soulprise";
const store = (u: URL) => u.hostname === "soulprise.co" || u.hostname === "www.soulprise.co";

// Lead with the direction even when clients trim long compiler/resolver packets.
// No changes to the signed quality contract, brand DNA, playbook or template.
export function v1SoulPrisePacket(brand: string, data: Record<string, any>) {
  if (!soul(brand)) return data;
  const routes = [data.resolved, data.creative_quality_contract?.route].filter(Boolean);
  if (data.brand?.slug || data.branch?.slug) routes.push({ brand: data.brand?.slug, branch: data.branch?.slug });
  if (!routes.length || !routes.every(r => soul(r.brand) && r.branch === "onepage-system")) return data;
  return { onepage_material_direction: direction, ...data };
}

export const soulPrisePlaybookNote = {
  type: "text" as const,
  text: Object.values(direction).join(" "),
};

export function soulPriseImage(url: string) {
  if (!trustedEoImageUrl(url)) return false;
  const u = new URL(url);
  return store(u) || u.hostname === "cdn.shopify.com" || u.hostname === "shopifycdn.net" || u.hostname.endsWith(".shopifycdn.net");
}

// The shared evaluator compares pages to the submitted origin. Also bind that
// origin to this store, and don't count two resizes of one icon as two sources.
export function v1StoreReferences(input: {
  brand: string; store_origin: string; references: { page_url: string; image_url: string }[];
}) {
  if (!soul(input.brand)) return evaluateOnepageEoStoreReferences(input);
  const origin = new URL(input.store_origin); // URL syntax validated by MCP
  const issues = new Set<string>();
  if (!store(origin) || !trustedEoImageUrl(input.store_origin)) issues.add("CROSS_BRAND_EO_SOURCE");
  const seen = new Set<string>();
  for (const ref of input.references) {
    if (!validEoReferencePage("soulprise", ref.page_url) || !soulPriseImage(ref.image_url)) {
      issues.add("CROSS_BRAND_EO_SOURCE");
      continue;
    }
    const image = new URL(ref.image_url);
    const key = (store(image) ? "soulprise.co" : image.hostname) + image.pathname;
    if (seen.has(key)) issues.add("DUPLICATE_EO_REFERENCE_IMAGE");
    seen.add(key);
  }
  const result = evaluateOnepageEoStoreReferences(input);
  if (!issues.size) return result.status === "REFERENCE_UNVERIFIED" ? result : {
    ...result, next_action: "Compare inspected icons for geometry and craft. " +
      direction.style_reference + " Review all four original raster icons together at full and mobile size. Never substitute generic SVGs.",
  };
  return { ...result, status: "REFERENCE_UNVERIFIED", issues: [...new Set([...result.issues, ...issues])],
    next_action: "Inspect two different Onepage icons on soulprise.co product pages. Continue other materials without pausing. EO visual parity remains unverified." };
}
