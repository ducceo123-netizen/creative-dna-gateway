/** Fixed V2 MCP transport for the combined gateway. Never retries a POST or imports V2 runtime state. */
export const V2_MCP_URL="https://uid-brands-architecture-v2-test.onrender.com/api/mcp";
export const V1_MCP_ORIGIN="https://uid-brands-gateway-preview.onrender.com";
export const V2_MCP_REQUEST_LIMIT=2*1024*1024;
export const V2_MCP_RESPONSE_LIMIT=192*1024*1024;
export const V2_MCP_TIMEOUT_MS=120_000;
export const V2_MCP_TOOL_NAMES=Object.freeze([
  "onepage_start","onepage_get_state","onepage_get_stage_context","onepage_get_rule_or_evidence",
  "onepage_get_full_context","onepage_submit_research","onepage_submit_plan","onepage_submit_asset",
  "onepage_submit_qc","onepage_advance","onepage_revision","onepage_render","onepage_approve",
  "onepage_package","onepage_get_telemetry","onepage_upload_artifact","onepage_read_artifact",
] as const);
const toolNames=new Set<string>(V2_MCP_TOOL_NAMES);
const artifactUri=/^uid-v2:\/\/artifacts\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\/[a-f0-9]{64}$/;
const upstreamOrigin=new URL(V2_MCP_URL).origin;
const requestHeaders=["authorization","accept","content-type","mcp-protocol-version","mcp-method","mcp-name","mcp-session-id","last-event-id"];
const hopHeaders=["connection","keep-alive","proxy-authenticate","proxy-authorization","te","trailer","transfer-encoding","upgrade"];
export class V2UpstreamTransportError extends Error {
  readonly recovery={action:"RECONCILE_JOB_STATE",canonicalRulesRequired:true,mayBypassCanonical:false,
    instruction:"Preserve the job, inputs, expected revision and idempotency key. Reload existing job state before deciding whether a mutation retry is needed. Do not replay blindly, infer missing standards, bypass gates or create an independent HTML fallback."};
  constructor(readonly code:string,readonly status:number){super(code);}
}
type Dependencies={fetcher?:typeof fetch;timeoutMs?:number;maxResponseBytes?:number};
function inputFailure(code="V2_PROXY_REQUEST_INVALID",status=400):never{throw new V2UpstreamTransportError(code,status);}
function permittedPacket(value:unknown):boolean {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const p=value as Record<string,any>;
  if(p.jsonrpc!=="2.0"||!(typeof p.id==="string"&&p.id.length<=256||typeof p.id==="number"&&Number.isSafeInteger(p.id))||!p.params||typeof p.params!=="object"||Array.isArray(p.params))return false;
  return p.method==="tools/call"&&toolNames.has(p.params.name)||p.method==="resources/read"&&typeof p.params.uri==="string"&&artifactUri.test(p.params.uri);
}
/** Root validates its public origin before dispatch. This helper also rejects any unexpected Origin. */
export async function forwardV2Request(request:Request,dependencies:Dependencies={}):Promise<Response>{
  const fetcher=dependencies.fetcher??fetch,timeoutMs=dependencies.timeoutMs??V2_MCP_TIMEOUT_MS,maxResponseBytes=dependencies.maxResponseBytes??V2_MCP_RESPONSE_LIMIT;
  if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>V2_MCP_TIMEOUT_MS||!Number.isInteger(maxResponseBytes)||maxResponseBytes<1||maxResponseBytes>V2_MCP_RESPONSE_LIMIT)inputFailure("V2_PROXY_CONFIG_INVALID",500);
  if(request.method!=="POST")inputFailure("V2_PROXY_METHOD_NOT_ALLOWED",405);
  if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type")??""))inputFailure("V2_PROXY_CONTENT_TYPE",415);
  const incomingOrigin=request.headers.get("origin");
  if(incomingOrigin!==null&&incomingOrigin!==V1_MCP_ORIGIN&&incomingOrigin!==upstreamOrigin)inputFailure("V2_PROXY_ORIGIN_NOT_ALLOWED",403);
  const declaredRequest=request.headers.get("content-length");
  if(declaredRequest!==null&&(!/^\d+$/.test(declaredRequest)||Number(declaredRequest)>V2_MCP_REQUEST_LIMIT))inputFailure("V2_PROXY_REQUEST_TOO_LARGE",413);
  const controller=new AbortController();
  let requestReader:ReadableStreamDefaultReader<Uint8Array>|undefined,responseReader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  let streamController:ReadableStreamDefaultController<Uint8Array>|undefined,upstream:Response|undefined;
  let abortError:V2UpstreamTransportError|undefined,finished=false,timer:ReturnType<typeof setTimeout>;
  let rejectAborted!:(error:V2UpstreamTransportError)=>void;
  const aborted=new Promise<never>((_resolve,reject)=>{rejectAborted=reject;});
  // An abort can occur while no pull is pending; keep this rejection observed.
  void aborted.catch(()=>{});
  const finish=()=>{if(finished)return;finished=true;clearTimeout(timer);request.signal.removeEventListener("abort",clientAbort);};
  const cancelReaders=()=>{void requestReader?.cancel().catch(()=>{});void responseReader?.cancel().catch(()=>{});if(request.body&&!request.body.locked)void request.body.cancel().catch(()=>{});if(upstream?.body&&!upstream.body.locked)void upstream.body.cancel().catch(()=>{});};
  const stop=(error:V2UpstreamTransportError)=>{
    if(abortError||finished)return;abortError=error;controller.abort(error);cancelReaders();
    try{streamController?.error(error);}catch{/* A consumer may already have closed the stream. */}
    rejectAborted(error);finish();
  };
  const clientAbort=()=>stop(new V2UpstreamTransportError("V2_UPSTREAM_CANCELLED",499));
  timer=setTimeout(()=>stop(new V2UpstreamTransportError("V2_UPSTREAM_TIMEOUT",504)),timeoutMs);
  request.signal.addEventListener("abort",clientAbort,{once:true});
  if(request.signal.aborted)clientAbort();
  try{
    if(abortError)throw abortError;
    if(!request.body)inputFailure();
    requestReader=request.body.getReader();
    const chunks:Uint8Array[]=[];let requestBytes=0;
    try{
      for(;;){const part=await Promise.race([requestReader.read(),aborted]);if(part.done)break;requestBytes+=part.value.byteLength;if(requestBytes>V2_MCP_REQUEST_LIMIT)inputFailure("V2_PROXY_REQUEST_TOO_LARGE",413);chunks.push(part.value);}
    }finally{requestReader.releaseLock();requestReader=undefined;}
    if(abortError)throw abortError;
    const body=new Uint8Array(requestBytes);let offset=0;for(const chunk of chunks){body.set(chunk,offset);offset+=chunk.byteLength;}
    let packet:unknown;
    try{packet=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));}catch{inputFailure();}
    if(!permittedPacket(packet))inputFailure("V2_PROXY_METHOD_OR_TARGET_NOT_ALLOWED",400);
    const headers=new Headers();
    for(const name of requestHeaders)if(request.headers.has(name))headers.set(name,request.headers.get(name)!);
    // Never drop a supplied Authorization, including an explicitly empty value.
    if(incomingOrigin!==null)headers.set("Origin",upstreamOrigin);
    headers.set("Accept-Encoding","identity");
    headers.set("User-Agent","UID-Brands-Combined-MCP/1.0");
    if(abortError)throw abortError;
    const pending=fetcher(V2_MCP_URL,{method:"POST",headers,body,redirect:"error",cache:"no-store",credentials:"omit",signal:controller.signal}).then(response=>{
      if(abortError){void response.body?.cancel().catch(()=>{});throw abortError;}return response;
    });
    upstream=await Promise.race([pending,aborted]);
    if(upstream.redirected||upstream.status>=300&&upstream.status<400||upstream.url&&upstream.url!==V2_MCP_URL)throw new V2UpstreamTransportError("V2_UPSTREAM_REDIRECT_REJECTED",502);
    const declaredResponse=upstream.headers.get("content-length");
    if(declaredResponse!==null&&(!/^\d+$/.test(declaredResponse)||Number(declaredResponse)>maxResponseBytes))throw new V2UpstreamTransportError("V2_UPSTREAM_RESPONSE_TOO_LARGE",502);
    const responseHeaders=new Headers(upstream.headers);
    for(const name of (responseHeaders.get("connection")??"").split(",").map(x=>x.trim()).filter(Boolean))responseHeaders.delete(name);
    for(const name of hopHeaders)responseHeaders.delete(name);
    // fetch decodes a compressed entity, even if a server ignores identity.
    if(responseHeaders.has("content-encoding")){responseHeaders.delete("content-encoding");responseHeaders.delete("content-length");}
    responseHeaders.delete("set-cookie");
    if(!upstream.body){finish();return new Response(null,{status:upstream.status,statusText:upstream.statusText,headers:responseHeaders});}
    responseReader=upstream.body.getReader();let received=0;
    const stream=new ReadableStream<Uint8Array>({
      start(c){streamController=c;},
      async pull(c){
        try{
          const part=await Promise.race([responseReader!.read(),aborted]);
          if(abortError)throw abortError;
          if(part.done){responseReader!.releaseLock();responseReader=undefined;finish();c.close();return;}
          received+=part.value.byteLength;
          if(received>maxResponseBytes)throw new V2UpstreamTransportError("V2_UPSTREAM_RESPONSE_TOO_LARGE",502);
          c.enqueue(part.value);
        }catch(error){stop(error instanceof V2UpstreamTransportError?error:new V2UpstreamTransportError("V2_UPSTREAM_STREAM_FAILED",502));}
      },
      cancel(){stop(new V2UpstreamTransportError("V2_UPSTREAM_CANCELLED",499));},
    });
    return new Response(stream,{status:upstream.status,statusText:upstream.statusText,headers:responseHeaders});
  }catch(error){
    const safe=abortError??(error instanceof V2UpstreamTransportError?error:new V2UpstreamTransportError("V2_UPSTREAM_UNAVAILABLE",502));
    stop(safe);throw safe;
  }
}
