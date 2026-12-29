import type { BannerInspection, evaluateOnepageBannerQc } from "./supabase/functions/_shared/onepage-banner-qc.ts";
import { LINE_COPY_CHECK } from "./uid-onepage-line-copy.ts";

// V1 MCP advice stays outside the canonical compiler packet consumed by V2.
export const V1_BANNER_GUIDANCE = {
  type: "text" as const,
  text: "Onepage banners. Inspect desktop and mobile separately at native and mapped sizes. Keep the first correct, balanced, legible banner through mapping and delivery. Never shrink title or support for extra margins or generate a variation for taste. Revise only for explicit user feedback or a specific observed defect. Preserve the original and compare at equal scale. Keep the valid original on a tie or regression.",
};

type Gate = ReturnType<typeof evaluateOnepageBannerQc>;
type Inspection = Pick<BannerInspection, "viewport" | "mobile_balance">;

// Called after MCP schema validation. The shared gate owns all blocking decisions.
export function v1BannerReview(gate: Gate, inspections: Inspection[]) {
  if (gate.status !== "BLOCKED") {
    return { ...gate, repair_viewports: [],
      next_action: gate.next_action + " " + LINE_COPY_CHECK + " If balanced and correct, keep these exact reviewed assets. Skip aesthetic retries and continue the existing workflow." };
  }

  const repairs = new Set<Inspection["viewport"]>();
  for (const reason of gate.reasons) {
    if (reason.startsWith("BANNER_DEFECT:desktop:")) repairs.add("desktop");
    else if (reason.startsWith("BANNER_DEFECT:mobile:")) repairs.add("mobile");
    else if (reason === "MOBILE_OVERALL_TYPE_COMPOSITION_NOT_VERIFIED" &&
      inspections.some(i => i.viewport === "mobile" && i.mobile_balance && Object.values(i.mobile_balance).includes(false))) {
      repairs.add("mobile");
    } else {
      // Missing or conflicting evidence takes priority even in a mixed report.
      return { ...gate, repair_viewports: [],
        next_action: "Keep both originals. Reinspect the actual images and reconcile the missing or conflicting evidence against their hashes and approved version. Resubmit accurate findings before any repair. Do not regenerate for a report error." };
    }
  }
  return { ...gate, repair_viewports: [...repairs],
    next_action: `Only ${[...repairs].join(" and ")} may need repair. Confirm the reported defect on the actual image first. At most one automatic repair. Preserve other assets, approved copy, product fidelity and type prominence. Reframe the scene before changing type. Compare original and candidate at identical native and mapped sizes. Replace only if the defect is fixed without loss of balance or legibility. Keep a valid original on a tie or regression. If neither passes, remain blocked. Recheck the selected integrated image and submit its actual version and hash.` };
}
