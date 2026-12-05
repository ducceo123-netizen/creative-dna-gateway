import test from "node:test";
import assert from "node:assert/strict";
import {forwardV2Request,V2_MCP_URL,V1_MCP_ORIGIN,V2_MCP_REQUEST_LIMIT,V2_MCP_RESPONSE_LIMIT,V2_MCP_TIMEOUT_MS,V2_MCP_TOOL_NAMES,V2UpstreamTransportError} from "../mcp-v2-upstream.ts";

const tool={jsonrpc:"2.0",id:"original-id",method:"tools/call",params:{name:"onepage_start",arguments:{brand:"pawfecthouse",idempotencyKey:"original-key",revision:7}}};
const resource={jsonrpc:"2.0",id:8,method:"resources/read",params:{uri:"uid-v2://artifacts/12345678-1234-1234-1234-123456789abc/"+"a".repeat(64)}};
const request=(body:unknown=tool,headers:HeadersInit={},signal?:AbortSignal)=>new Request(V1_MCP_ORIGIN+"/api/mcp",{method:"POST",headers:{"Content-Type":"application/json",Accept:"application/json, text/event-stream",...Object.fromEntries(new Headers(headers))},body:typeof body==="string"?body:JSON.stringify(body),signal});
const settle=async()=>{for(let i=0;i<30;i++)await Promise.resolve();};
const caught=(pending:Promise<unknown>)=>pending.then(()=>{throw Error("EXPECTED_FAILURE");},error=>error as V2UpstreamTransportError);
function failure(error:V2UpstreamTransportError,code:string,status:number){assert.ok(error instanceof V2UpstreamTransportError);assert.equal(error.code,code);assert.equal(error.status,status);assert.equal("requestAccepted" in error,false);assert.equal(error.recovery.mayBypassCanonical,false);assert.equal(error.recovery.canonicalRulesRequired,true);}

test("fixed upstream preserves original RPC bytes, modern metadata and authorization without importing runtime state",async()=>{
  const payload=JSON.stringify({...tool,params:{...tool.params,_meta:{"io.modelcontextprotocol/protocolVersion":"2026-07-28",unknown:{future:true}}}},null,2);
  let calls=0;
  const response=await forwardV2Request(request(payload,{Authorization:"Bearer original-member-credential","MCP-Protocol-Version":"2026-07-28","Mcp-Method":"tools/call","Mcp-Name":"onepage_start","Mcp-Session-Id":"original-session","Last-Event-ID":"event-7",Origin:V1_MCP_ORIGIN,Cookie:"must-not-forward=private","X-Forwarded-Host":"evil.example"}),{fetcher:async(url,init)=>{
    calls++;assert.equal(String(url),V2_MCP_URL);assert.equal(init?.method,"POST");assert.equal(init?.redirect,"error");assert.equal(init?.credentials,"omit");assert.equal(init?.cache,"no-store");
    assert.equal(new TextDecoder().decode(init?.body as Uint8Array),payload);
    const headers=new Headers(init?.headers);assert.equal(headers.get("authorization"),"Bearer original-member-credential");assert.equal(headers.get("origin"),new URL(V2_MCP_URL).origin);
    for(const [key,value]of Object.entries({"mcp-protocol-version":"2026-07-28","mcp-method":"tools/call","mcp-name":"onepage_start","mcp-session-id":"original-session","last-event-id":"event-7"}))assert.equal(headers.get(key),value);
    assert.equal(headers.has("cookie"),false);assert.equal(headers.has("x-forwarded-host"),false);assert.equal(headers.get("accept-encoding"),"identity");
    return Response.json({jsonrpc:"2.0",id:"original-id",result:{content:[{type:"text",text:"original result"}]}});
  }});
  assert.equal(calls,1);assert.equal((await response.json()).id,"original-id");assert.equal(V2_MCP_TOOL_NAMES.length,17);
});

test("anonymous and explicitly empty bearer headers remain distinct; V2 rejection is returned without auth fallback",async()=>{
  for(const supplied of [undefined,"", "Bearer original-credential"]){let calls=0;
    const response=await forwardV2Request(request(tool,supplied===undefined?{}:{Authorization:supplied}),{fetcher:async(_url,init)=>{
      calls++;const headers=new Headers(init?.headers);assert.equal(headers.has("authorization"),supplied!==undefined);assert.equal(headers.get("authorization"),supplied??null);
      return Response.json({error:"UNAUTHORIZED"},{status:401,headers:{"WWW-Authenticate":"Bearer realm=uid-v2"}});
    }});
    assert.equal(response.status,401);assert.equal(response.headers.get("www-authenticate"),"Bearer realm=uid-v2");assert.deepEqual(await response.json(),{error:"UNAUTHORIZED"});assert.equal(calls,1);
  }
});

test("HTTP429 status, Retry-After and explicit admission proof are preserved byte-for-byte without retry",async()=>{
  const raw=JSON.stringify({error:{code:"RATE_LIMIT",status:429,requestAccepted:false,retryable:true,retryAfterMs:45000,recovery:{action:"RETRY_SAME_REQUEST",canonicalRulesRequired:true,mayBypassCanonical:false}}},null,2);let calls=0;
  const response=await forwardV2Request(request(),{fetcher:async()=>{calls++;return new Response(raw,{status:429,headers:{"Content-Type":"application/json","Retry-After":"45","X-UID-Request-Accepted":"false"}});}});
  assert.equal(response.status,429);assert.equal(response.headers.get("retry-after"),"45");assert.equal(response.headers.get("x-uid-request-accepted"),"false");assert.equal(await response.text(),raw);assert.equal(calls,1);
});

test("ambiguous429 and MCP200 tool errors keep their original envelope and never gain admission proof",async()=>{
  for(const [status,body]of [[429,{error:"busy"}],[200,{jsonrpc:"2.0",id:tool.id,result:{isError:true,content:[{type:"text",text:JSON.stringify({error:{code:"CANONICAL_READ_HTTP_429",attempts:2,retryable:true}})}],structuredContent:{preserve:{unknown:true}}}}]] as const){
    const raw=JSON.stringify(body);let calls=0;const response=await forwardV2Request(request(),{fetcher:async()=>{calls++;return new Response(raw,{status,headers:{"Content-Type":"application/json"}});}});
    assert.equal(response.status,status);assert.equal(response.headers.get("x-uid-request-accepted"),null);assert.equal(await response.text(),raw);assert.equal(calls,1);
  }
});

test("SSE comments, progress events, exact result ID and protocol headers stream unchanged",async()=>{
  const parts=[": keepalive\n\n","event: message\ndata: {\"jsonrpc\":\"2.0\",\"method\":\"notifications/progress\",\"params\":{\"progress\":1}}\n\n","event: message\ndata: {\"jsonrpc\":\"2.0\",\"id\":\"original-id\",\"result\":{\"content\":[]}}\n\n"];
  const response=await forwardV2Request(request(tool,{"MCP-Protocol-Version":"2025-11-25"}),{fetcher:async()=>new Response(new ReadableStream({start(c){for(const part of parts)c.enqueue(new TextEncoder().encode(part));c.close();}}),{headers:{"Content-Type":"text/event-stream","MCP-Protocol-Version":"2025-11-25","Cache-Control":"private, no-store, no-transform"}})});
  assert.equal(response.headers.get("content-type"),"text/event-stream");assert.equal(response.headers.get("mcp-protocol-version"),"2025-11-25");assert.equal(await response.text(),parts.join(""));
});

test("actual V2 resource reads are streamed, while wrong tools, methods, URIs, batches and origins never reach upstream",async()=>{
  let calls=0;const fetcher:typeof fetch=async()=>{calls++;return Response.json({jsonrpc:"2.0",id:8,result:{contents:[{uri:resource.params.uri,mimeType:"application/zip",blob:"UEs="}]}});};
  assert.equal((await(await forwardV2Request(request(resource),{fetcher})).json()).result.contents[0].blob,"UEs=");assert.equal(calls,1);
  for(const body of [{...tool,params:{name:"submit_training_feedback"}},{...tool,method:"tools/list"},{...resource,params:{uri:"https://evil.example/data"}},{...resource,params:{uri:resource.params.uri+"?secret=x"}},{...tool,id:null},[tool],"{bad-json"]){await assert.rejects(forwardV2Request(request(body),{fetcher}),V2UpstreamTransportError);}
  await assert.rejects(forwardV2Request(request(tool,{Origin:"https://evil.example"}),{fetcher}),/ORIGIN_NOT_ALLOWED/);
  await assert.rejects(forwardV2Request(new Request(V1_MCP_ORIGIN+"/api/mcp"),{fetcher}),/METHOD_NOT_ALLOWED/);assert.equal(calls,1);
});

test("declared and actual request limits reject before POST and no endpoint override is available",async()=>{
  let calls=0;const fetcher:typeof fetch=async()=>{calls++;return Response.json({});};
  failure(await caught(forwardV2Request(request(tool,{"Content-Length":String(V2_MCP_REQUEST_LIMIT+1)}),{fetcher})),"V2_PROXY_REQUEST_TOO_LARGE",413);
  failure(await caught(forwardV2Request(request(" ".repeat(V2_MCP_REQUEST_LIMIT+1)),{fetcher})),"V2_PROXY_REQUEST_TOO_LARGE",413);
  await assert.rejects(forwardV2Request(request(),{fetcher,timeoutMs:V2_MCP_TIMEOUT_MS+1}),/CONFIG_INVALID/);await assert.rejects(forwardV2Request(request(),{fetcher,maxResponseBytes:V2_MCP_RESPONSE_LIMIT+1}),/CONFIG_INVALID/);assert.equal(calls,0);
});

test("response limits cover declared length and streamed actual bytes, cancelling oversized bodies",async()=>{
  let cancelled=false;
  failure(await caught(forwardV2Request(request(),{maxResponseBytes:16,fetcher:async()=>new Response(new ReadableStream({cancel(){cancelled=true;}}),{headers:{"Content-Length":"17"}})})),"V2_UPSTREAM_RESPONSE_TOO_LARGE",502);await settle();assert.equal(cancelled,true);
  cancelled=false;const response=await forwardV2Request(request(resource),{maxResponseBytes:16,fetcher:async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array(10));c.enqueue(new Uint8Array(10));},cancel(){cancelled=true;}}))});
  failure(await caught(response.arrayBuffer()),"V2_UPSTREAM_RESPONSE_TOO_LARGE",502);await settle();assert.equal(cancelled,true);
});

test("deadline includes an ignored-abort fetch; late bodies cancel and sensitive errors never escape",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});let resolve!:(response:Response)=>void,signal:AbortSignal|undefined,calls=0,cancelled=false;
  const pending=caught(forwardV2Request(request(),{timeoutMs:100,fetcher:async(_url,init)=>{calls++;signal=init!.signal!;return new Promise(r=>{resolve=r;});}}));
  await settle();assert.equal(calls,1);t.mock.timers.tick(100);failure(await pending,"V2_UPSTREAM_TIMEOUT",504);assert.equal(signal?.aborted,true);
  resolve(new Response(new ReadableStream({cancel(){cancelled=true;}})));await settle();assert.equal(cancelled,true);assert.equal(calls,1);
  const unavailable=await caught(forwardV2Request(request(),{fetcher:async()=>{throw Error("private credential detail");}}));failure(unavailable,"V2_UPSTREAM_UNAVAILABLE",502);assert.doesNotMatch(JSON.stringify(unavailable),/private credential/);
});

test("deadline remains active through a hanging response body and errors its stream",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});let cancelled=false;
  const response=await forwardV2Request(request(),{timeoutMs:100,fetcher:async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode("partial"));},cancel(){cancelled=true;}}))});
  const body=caught(response.text());await settle();t.mock.timers.tick(100);failure(await body,"V2_UPSTREAM_TIMEOUT",504);await settle();assert.equal(cancelled,true);
});

test("request-body cancellation cannot dispatch a complete JSON prefix after its deadline",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]});let calls=0,cancelled=false;
  const streamed=new Request(V1_MCP_ORIGIN+"/api/mcp",{method:"POST",headers:{"Content-Type":"application/json"},duplex:"half",body:new ReadableStream({start(c){c.enqueue(new TextEncoder().encode(JSON.stringify(tool)));},cancel(){cancelled=true;}})} as RequestInit);
  const pending=caught(forwardV2Request(streamed,{timeoutMs:100,fetcher:async()=>{calls++;return Response.json({});}}));
  await settle();t.mock.timers.tick(100);failure(await pending,"V2_UPSTREAM_TIMEOUT",504);assert.equal(calls,0);assert.equal(cancelled,true);
});

test("client abort and downstream cancellation abort upstream without replay",async()=>{
  const client=new AbortController();let calls=0,upstreamSignal:AbortSignal|undefined;
  const pending=caught(forwardV2Request(request(tool,{},client.signal),{fetcher:async(_url,init)=>{calls++;upstreamSignal=init!.signal!;return new Promise<Response>(()=>{});}}));
  await settle();client.abort(Error("private cancellation detail"));failure(await pending,"V2_UPSTREAM_CANCELLED",499);assert.equal(upstreamSignal?.aborted,true);assert.equal(calls,1);
  let cancelled=false;
  const response=await forwardV2Request(request(),{fetcher:async(_url,init)=>{upstreamSignal=init!.signal!;return new Response(new ReadableStream({cancel(){cancelled=true;}}));}});
  await response.body!.cancel("private cancellation detail");await settle();assert.equal(upstreamSignal?.aborted,true);assert.equal(cancelled,true);
});

test("redirects are rejected and transient HTTP503 is passed through once, without hidden fallback",async()=>{
  let calls=0;failure(await caught(forwardV2Request(request(),{fetcher:async()=>{calls++;return new Response(null,{status:302,headers:{Location:"https://evil.example"}});}})),"V2_UPSTREAM_REDIRECT_REJECTED",502);assert.equal(calls,1);
  calls=0;const response=await forwardV2Request(request(),{fetcher:async()=>{calls++;return new Response("service unavailable",{status:503,headers:{"Retry-After":"60"}});}});
  assert.equal(response.status,503);assert.equal(response.headers.get("retry-after"),"60");assert.equal(await response.text(),"service unavailable");assert.equal(calls,1);
});

test("transport removes hop headers, cross-origin cookies and stale compression headers while preserving payload",async()=>{
  const response=await forwardV2Request(request(),{fetcher:async()=>new Response("already-decoded",{headers:{Connection:"keep-alive, x-hop-secret","X-Hop-Secret":"hidden","Transfer-Encoding":"chunked","Content-Encoding":"gzip","Content-Length":"7","Set-Cookie":"other-origin=value","Content-Type":"application/json","Retry-After":"3"}})});
  for(const header of ["connection","x-hop-secret","transfer-encoding","content-encoding","content-length","set-cookie"])assert.equal(response.headers.has(header),false);
  assert.equal(response.headers.get("retry-after"),"3");assert.equal(await response.text(),"already-decoded");
});
