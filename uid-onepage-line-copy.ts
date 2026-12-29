import { classifySource, type ResearchContext } from "./supabase/functions/_shared/product-research.ts";

// V1 MCP only. No new tool, storage, approval step or change to the shared REST compiler.
export const LINE_COPY_CHECK =
  "For Onepage line or collection briefs, mentally swap the pictured SKU for contrasting verified designs. If the desktop pretext or any section stops making sense, rewrite that draft copy for the whole line before rendering.";
export const LINE_COPY_GUIDANCE = {
  type: "text" as const,
  text: "For a line brief, write concrete shared benefits in the brand voice BEFORE picking hero artwork. A sample SKU illustrates the line. Never infer a recipient, relationship, hobby, occasion, motif or customization option from it. Use the line keyword, desktop_support (mobile title only), benefits, details, occasion cards and GTK/FAQ consistently. Prefer shared specs, keep one detail photo anchor and qualify variations. Respect exact user copy, explicit themes and single-product briefs. " + LINE_COPY_CHECK,
};

type Row = Record<string, any>;
type Brief = ResearchContext & { product_line?: string };
const record = (x: unknown): x is Row => !!x && typeof x === "object" && !Array.isArray(x);
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const connectors = new Set("and are for from has its the their this that with you your".split(" "));
const words = (s: string) => normalize(s).split(" ").filter(w => w.length >= 3 && !connectors.has(w))
  .map(w => w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

// The same topic can be appropriate on one line and SKU-specific on another.
// Vocabulary overlap only prompts a semantic check. It never vetoes copy.
function designCues(research: Row, brief: Brief) {
  const shared = new Set(words([brief.product_line, brief.theme].filter(Boolean).join(" ")));
  const products = new Map<string, Set<string>>();
  for (const product of research.scope.products) {
    const handle = new URL(product.url).pathname.split("/").pop() || "";
    const title = typeof product.title === "string" ? product.title : "";
    products.set(product.id, new Set(words(handle + " " + product.variant + " " + title)));
  }
  for (const fact of research.claims) {
    if (fact.kind !== "product_fact") continue;
    const tokens = words(fact.text);
    if (fact.scope === "collection") for (const word of tokens) shared.add(word);
    else for (const id of fact.product_ids) for (const word of tokens) products.get(id)?.add(word);
  }
  const counts = new Map<string, number>();
  for (const tokens of products.values()) for (const word of tokens) {
    if (!shared.has(word)) counts.set(word, (counts.get(word) || 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count < products.size).map(([word]) => word));
}

// Only use structurally checked research. Keep a separate optional map outside
// the strict content_plan so older callers and early drafts remain compatible.
function reviewDraft(research: Row, brief: Brief) {
  const { content_plan: plan, copy_claim_ids: links } = research.analysis;
  const copy: Record<string, string> = {
    product_keyword: plan.banner.product_keyword, desktop_support: plan.banner.desktop_support,
    ...plan.ui_copy,
  };
  const shared = new Set(plan.collection.shared_claim_ids);
  const facts = new Map<string, Row>(research.claims.map((c: Row) => [c.id, c]));
  const verbatim = new Map<string, Row[]>();
  for (const fact of facts.values()) {
    if (fact.kind !== "product_fact") continue;
    const key = normalize(fact.text);
    if (key) verbatim.set(key, [...(verbatim.get(key) ?? []), fact]);
  }
  const cues = designCues(research, brief);
  const review: string[] = [], revise: string[] = [];
  for (const [slot, text] of Object.entries(copy)) {
    if (!text.trim() || slot === "faq_heading") continue;
    if (words(text).some(w => cues.has(w))) review.push(slot);
    // Anchor-specific evidence is checked by the existing details gate. The
    // surrounding language still receives the same cross-design review.
    if (/^(?:title|description)_0[456]$/.test(slot)) continue;
    // Legacy hosts can supply verbatim proposed claims without a slot map.
    // Never reject a paraphrase on word overlap alone.
    const normalized = normalize(text);
    const matches = verbatim.get(normalized) ?? [];
    const linked = record(links) && Object.hasOwn(links, slot);
    if (!linked && !matches.length) continue;
    const applies = (fact?: Row) => {
      if (fact?.kind !== "product_fact" || !shared.has(fact.id)) return false;
      if (fact.scope === "collection") return true;
      // A subset can explain a variation in the body, never the hero promise.
      const qualifier = normalize(fact.qualification || "");
      return fact.scope === "shared_subset" && slot !== "desktop_support" && slot !== "product_keyword" &&
        qualifier.length > 0 && (" " + normalized + " ").includes(" " + qualifier + " ");
    };
    const ids = linked ? links[slot] : undefined;
    if ((matches.length && !matches.some(applies)) ||
        (linked && (!Array.isArray(ids) || !ids.length || ids.length > 100 || !ids.every(id => applies(facts.get(id)))))) {
      revise.push(slot);
    }
  }
  return { review, revise };
}

export function v1OnepageCopy(data: Row, brief: Brief) {
  const research = brief.research;
  const source = classifySource(brief.source_url, brief.source_type);
  const collection = source === "collection" || (source === "unknown" && record(research) && research.scope?.source_type === "collection");
  if (!collection && !brief.product_line) return data;
  const assessment = data.content_plan_assessment;
  const { review, revise } = collection && record(research) && research.scope?.source_type === "collection" &&
    assessment?.status === "READY_FOR_HOST_REVIEW" && ["READY", "READY_WITH_LIMITATIONS"].includes(data.research_validation?.status)
    ? reviewDraft(research, brief) : { review: [], revise: [] };
  const line_copy_review = {
    instruction: LINE_COPY_GUIDANCE.text,
    evidence: "In the same research submission, map factual line copy in analysis.copy_claim_ids from desktop_support or ui_copy slot to an array of content_plan.collection.shared_claim_ids. Keep subset qualifications visible in body copy. Omit links for nonfactual prose.",
    ...(review.length ? { check_across_designs: review, note: "Possible SKU wording only. Check meaning against the requested scope. Keep valid copy." } : {}),
    ...(revise.length ? { revise_slots: revise, recovery: "Correct only the indicated claim links or wording from verified shared evidence. Continue internally without pausing for approval." } : {}),
  };
  if (!revise.length) return { line_copy_review, ...data };
  return { line_copy_review, ...data,
    content_plan_assessment: { ...assessment, status: "NEEDS_REVISION", selected_mode: null,
      issues: [...assessment.issues, ...revise.map(slot => "LINE_COPY_REQUIRES_SHARED_EVIDENCE:" + slot)] },
    readiness: { ...data.readiness, content_plan: "NEEDS_REVISION",
      content_authoring: data.readiness?.content_authoring === "BLOCKED" ? "BLOCKED" : "REQUIRES_VALID_CONTENT_PLAN" },
  };
}
