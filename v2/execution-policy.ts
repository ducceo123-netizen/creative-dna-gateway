import { V2Error } from './core.ts';

export const EXECUTION_MODES = ['full_outcome','research_only','content_only','review_first'] as const;
export type ExecutionMode = typeof EXECUTION_MODES[number];
export function scopeFinished(mode: ExecutionMode | undefined, completed: string[]) {
  return mode === 'research_only' ? completed.includes('VALIDATE_RESEARCH_BEFORE_CONTENT')
    : mode === 'content_only' ? completed.includes('BUILD_CONTENT_MAP') : false;
}
export function assertExecutionScope(mode: ExecutionMode | undefined, action: 'plan'|'asset'|'render'|'package'|'approval'|'qc', scope?: string) {
  const researchOnly=mode==='research_only', partial=researchOnly||mode==='content_only';
  const forbidden=(researchOnly && action==='plan')
    || (partial && ['asset','render','package'].includes(action))
    || (partial && action==='approval' && (researchOnly||scope!=='content'))
    || (partial && action==='qc' && (researchOnly?scope!=='research':!['research','content'].includes(scope||'')));
  if(forbidden)throw new V2Error('OUTSIDE_REQUESTED_SCOPE','This action exceeds the explicitly requested partial outcome; start a new job for expanded scope.',409);
}

/** Host instructions describe an executable next step, never an autonomous worker. */
export function continuation(input:{jobId:string;revision:number;state:string;mode?:ExecutionMode;completed:string[];stage:string;contextLoaded:boolean;blockers:string[];sourceStatus?:string;sourceRetryable?:boolean;sourceRetryCount?:number;retryAfterSeconds?:number|null}) {
  const base={schemaVersion:'uid-brands-v2.continuation/1',executionMode:input.mode??'full_outcome',backgroundWorker:false};
  if(input.state==='CANCELLED')return {...base,status:'CANCELLED',requiresUserAction:false,instruction:'The job is cancelled. Do not execute further work.'};
  if(input.state==='COMPLETE')return {...base,status:'DELIVERY_COMPLETE',requiresUserAction:false,instruction:'Deliver the validated artifacts and recorded outcome.'};
  if(scopeFinished(input.mode,input.completed))return {...base,status:'REQUESTED_SCOPE_COMPLETE',requiresUserAction:false,instruction:'Deliver the requested research or content only. Do not generate materials, render or package beyond this scope.'};
  if(input.sourceStatus==='IN_PROGRESS')return {...base,status:'CONTINUE_SOURCE_READ',requiresUserAction:false,nextTool:{name:'onepage_advance',arguments:{jobId:input.jobId,revision:input.revision}},instruction:'Continue the bounded source read in this authorized task. The server retains the cursor; do not ask for a collection link or a separate continue message.'};
  if(input.sourceStatus==='BLOCKED'&&input.sourceRetryable&&(input.sourceRetryCount??0)<3)return {...base,status:'RETRY_SOURCE_READ',requiresUserAction:false,retryAfterSeconds:input.retryAfterSeconds??1,nextTool:{name:'onepage_advance',arguments:{jobId:input.jobId,revision:input.revision}},instruction:'Respect the source retry delay and retry this bounded read, at most three retries. Do not restart completed creative work or claim source completeness.'};
  if(input.sourceStatus && input.sourceStatus!=='RESOLVED')return {...base,status:'SOURCE_BLOCKED',requiresUserAction:false,instruction:'Report the exact source issue and any bounded recovery supplied by sourceResolution. Never claim a partial catalog or draft is the completed Onepage.'};
  if(!input.contextLoaded)return {...base,status:'LOAD_CONTEXT',requiresUserAction:false,nextTool:{name:'onepage_get_stage_context',arguments:{jobId:input.jobId}},instruction:'Load stage context and continue in the same task. A context boundary is not member approval or final delivery.'};
  const approval=input.blockers.find(x=>['EXPLICIT_CONTENT_APPROVAL_REQUIRED','FINAL_OUTCOME_APPROVAL_REQUIRED','PACKAGE_APPROVAL_AND_VALIDATED_ARCHIVE_REQUIRED'].includes(x));
  if(approval)return {...base,status:'APPROVAL_REQUIRED',requiresUserAction:true,reason:approval,instruction:'Present the exact reviewable outcome for the required approval. Never fabricate approval or waive final review.'};
  return {...base,status:'CONTINUE_AUTHORIZED_WORK',requiresUserAction:false,stage:input.stage,blockers:input.blockers,instruction:'Use the issued stage context; reload it if lost or starting a new session. Complete this step with actual evidence and host tools, submit it, then advance. Continue within scope and report genuine blockers.'};
}
