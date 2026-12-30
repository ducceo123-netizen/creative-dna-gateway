// V1 packaging runs on the host. Never send a local path to the gateway or
// manufacture a directory URL from the preview, ZIP name or canonical layout.
export const MATERIALS_HANDOFF = {
  type: "text" as const,
  text: "After authorized Onepage packaging and all final checks, always send “Mở thư mục materials” as a clickable link per product line alongside the ZIP and separate HTML preview. In Codex keep the final folder, check its files match the current ZIP and link the absolute folder path locally in Markdown. Only put existing user-accessible HTTPS folder links in result_links under that label. Never upload, change access or guess URLs to create links. If folder access is unavailable, say so and link the actual ZIP with its internal folder name.",
};

type Link = {label: string, url: string};
type Review = {
  branch?: string, stage: string, task_id?: string, content_version?: string,
  workflow_state?: {status: string}, feedback_request?: unknown, result_links?: Link[],
};

/** Project host-supplied links. This neither executes nor certifies packaging. */
export function v1MaterialsHandoff(input: Review, onepageV2 = false) {
  if (onepageV2 || input.branch !== "onepage-system" || input.feedback_request ||
      (input.workflow_state && input.workflow_state.status !== "ready") ||
      !["asset_review", "packaging", "complete"].includes(input.stage)) return undefined;

  const links: Link[] = [];
  if (input.stage === "complete" && input.task_id && input.content_version) {
    for (const link of input.result_links ?? []) {
      // result_links has already passed the HTTPS-only, no-credentials schema.
      const path = new URL(link.url).pathname;
      if (/\.(?:html?|png|webp|jpe?g|pdf)$/i.test(path)) continue;
      if (/\.zip$/i.test(path) || /\bzip\b/i.test(link.label)) {
        links.push({label: "Tải ZIP", url: link.url});
      } else if (/^(?:(?:mở )?thư mục materials|(?:open )?materials folder|folder materials)$/iu.test(link.label)) {
        links.push({label: "Mở thư mục materials", url: link.url});
      }
    }
  }
  const supplied = links.map(link => "[" + link.label + "](<" + new URL(link.url).href + ">)");
  return {
    guide: {type: "text" as const, text: [MATERIALS_HANDOFF.text, ...(links.length
      ? ["Host-supplied links. Verify access and current revision before handoff.", ...supplied] : [])].join("\n")},
    materials_handoff: {links, verified_by_gateway: false},
  };
}
