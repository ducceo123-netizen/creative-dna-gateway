/** Response-only links. No new artifact, job mutation, publication or approval. */
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sha=/^[0-9a-f]{64}$/;
const stateTools=new Set(['onepage_start','onepage_get_state','onepage_submit_research','onepage_submit_plan','onepage_submit_asset','onepage_submit_qc','onepage_advance','onepage_revision','onepage_render','onepage_approve','onepage_package','onepage_get_stage_context']);
export function previewLinks(state:any,origin:string,publicSandbox:boolean) {
  if(!state||state.state==='CANCELLED'||!uuid.test(state.jobId)||!state.render||!sha.test(state.render.inputHash)||!state.render.previewBundle||state.render.previewBundle.inputHash!==state.render.inputHash||state.render.contentRevision!==state.contentRevision||state.render.previewBundle.contentRevision!==state.contentRevision)return undefined;
  const route=`${origin}/v2/jobs/${state.jobId}/previews/${state.render.inputHash}/review.html`;
  return publicSandbox ? {previewUrl:route,previewAccess:'shared-public-test',feedbackInstruction:'Open previewUrl to review the actual Onepage and select images, text or sections directly. Add separate feedback groups, copy the prompt and paste into this same conversation. Before edits reload this job, compare contentRevision, render inputHash, boundHtmlHash and exact asset hashes, then use onepage_revision only for the selected scope. Opening or copying feedback does not approve, train, publish or submit anything. Show this clickable preview link to the user; a ZIP download is an optional offline fallback.'}
    : {previewAccess:'same-owner-bearer-required',feedbackInstruction:'This preview remains private. The preview route requires the same bearer as the job; do not put credentials in a URL or claim a public link. Use the authenticated preview bundle as an offline fallback. Feedback requires current job/version/hash verification before edits.'};
}
export function presentPreview(name:string,value:any,origin:string,publicSandbox:boolean):any {
  if(!stateTools.has(name)||!value||typeof value!=='object')return value;
  if(value.state&&typeof value.state==='object')return {...value,state:presentPreview('onepage_get_state',value.state,origin,publicSandbox)};
  const links=previewLinks(value,origin,publicSandbox);
  return links?{...value,render:{...value.render,...links}}:value;
}
