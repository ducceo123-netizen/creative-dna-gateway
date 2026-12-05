import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createPrimaryAwareServer, createV2ForwardHandler, V2_MCP_CONTRACT } from '../mcp-v2-facade.ts';
import { forwardV2Request, V2_MCP_URL } from '../mcp-v2-upstream.ts';
import { createV2App, BASELINE_COMMIT } from './server.ts';
import { verifierFromEnv, PUBLIC_TEST_ORIGIN, PUBLIC_TEST_OWNER, PUBLIC_TEST_SUBJECT } from './auth.ts';
import { SqliteStore } from './store.ts';
import { OnepageOrchestrator } from './orchestrator.ts';
import { OBSERVED_EXECUTION } from './rules.ts';
import { hash } from './core.ts';

// Only synthetic credentials, in-memory storage and loopback HTTP are used.
// The injected fetcher requires the real fixed target before routing to local V2.
const ownerA = 'synthetic:facade-private-a', ownerB = 'synthetic:facade-private-b';
const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=', 'base64');
const startArgs = (key: string) => ({ brand: 'pawfecthouse', brief: 'Synthetic facade transport only', sourceUrl: 'https://pawfecthouse.com/products/synthetic-facade', idempotencyKey: key, capabilities: { artifactTransfer: true, imageInspection: true } });
function packet(input: any) {
  return {
    resolved: { brand: input.brand, branch: 'onepage-system' },
    dynamic_job: { source_url: input.source_url, source_type: input.source_type },
    execution: [...OBSERVED_EXECUTION], assets: [{ slot: 'banner_desktop', size: '2560x960' }],
    hard_gates: { product_physical_truth: 'HARD' },
    creative_quality_contract: { status: 'COMPILED', errors: [], rules: [{ id: 'synthetic:facade-boundary', instruction: 'Synthetic transport fixture, not creative evidence.', sources: [], scope: { brands: [input.brand] } }] },
    research_validation: { status: 'AWAITING_RESEARCH' },
  };
}
function jsonPacket(text: string) {
  const raw = text.startsWith('{') ? text : text.split('\n').filter(line => line.startsWith('data: ')).at(-1)?.slice(6);
  assert.ok(raw, 'Expected one real JSON or SSE MCP response');
  return JSON.parse(raw);
}
function payload(result: { packet: any }) { return JSON.parse(result.packet.result.content[0].text); }
function toolDenied(result: { packet: any }, code = 'NOT_FOUND') {
  assert.equal(result.packet.result.isError, true);
  assert.equal(payload(result).error.code, code);
}
async function listen(app: express.Express) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  return { server, origin: `http://127.0.0.1:${(server.address() as any).port}` };
}
async function close(server: ReturnType<express.Express['listen']>) {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
async function fixture() {
  const store = new SqliteStore(':memory:');
  let compilerCalls = 0, nextId = 0;
  const tokens = [randomBytes(32), randomBytes(32)].map(bytes => 'uidv2_' + bytes.toString('base64url'));
  const authorizationA = 'Bearer ' + tokens[0], authorizationB = 'Bearer ' + tokens[1];
  const verify = verifierFromEnv({ V2_MODE: 'isolated-test', V2_PUBLIC_ORIGIN: PUBLIC_TEST_ORIGIN, V2_AUTH_MODE: 'public-test',
    V2_TEST_PRINCIPALS_JSON: JSON.stringify([ownerA, ownerB].map((owner, index) => ({ owner, subject: `synthetic:facade-reviewer-${index}`, role: 'reviewer', tokenSha256: hash(tokens[index]) }))),
  });
  const orchestrator = new OnepageOrchestrator({ store, artifacts: { get: (o, j, h) => store.getArtifact(o, j, h), put: (o, j, b, m) => store.putArtifact(o, j, b, m) }, compile: async input => { compilerCalls++; return packet(input); }, baselineCommit: BASELINE_COMMIT });
  const deps = { store, orchestrator, verify, origin: 'http://127.0.0.1', publicTest: true };
  const upstream = await listen(createV2App(deps));
  deps.origin = upstream.origin;
  const forwarded: Array<{ id: number; headerPresent: boolean; authorization: string | null }> = [];
  const fetcher: typeof fetch = async (target, init) => {
    assert.equal(String(target), V2_MCP_URL);
    const headers = new Headers(init?.headers);
    const body = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
    forwarded.push({ id: body.id, headerPresent: headers.has('authorization'), authorization: headers.get('authorization') });
    assert.equal(headers.has('cookie'), false);
    const response = await fetch(upstream.origin + '/api/mcp', init);
    // A loopback response has a different URL; retain the actual body stream and
    // headers while representing the fixed endpoint already asserted above.
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
  const adapter = toNodeHandler(createV2ForwardHandler(request => forwardV2Request(request, { fetcher })));
  const facadeApp = express();
  facadeApp.use(express.json({ limit: '2mb' }));
  facadeApp.all('/api/mcp', (req, res) => { void adapter(req, res, req.body); });
  const facade = await listen(facadeApp);
  async function rpc(method: string, params: unknown, authorization?: string, direct = false) {
    const id = ++nextId;
    const response = await fetch((direct ? upstream.origin : facade.origin) + '/api/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', ...(authorization === undefined ? {} : { Authorization: authorization }) },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await response.text();
    for (const token of tokens) assert.equal(text.includes(token), false, 'Credential must never appear in a response');
    return { id, response, text, packet: jsonPacket(text) };
  }
  const call = (name: string, args: unknown, authorization?: string, direct = false) => rpc('tools/call', { name, arguments: args }, authorization, direct);
  return { store, call, rpc, forwarded, authorizationA, authorizationB, calls: () => compilerCalls,
    close: async () => { await close(facade.server); await close(upstream.server); store.close(); },
  };
}

test('facade preserves an existing anonymous V2 job, idempotency and exact artifact streams', async () => {
  const f = await fixture();
  try {
    const args = startArgs('existing-public-facade-job');
    const direct = payload(await f.call('onepage_start', args, undefined, true));
    const before = f.store.read(PUBLIC_TEST_OWNER, direct.jobId);
    const forwarded = await f.call('onepage_start', args);
    const resumed = payload(forwarded);
    assert.equal(resumed.jobId, direct.jobId); assert.equal(resumed.storageRevision, direct.storageRevision);
    assert.deepEqual(f.store.read(PUBLIC_TEST_OWNER, direct.jobId), before);
    assert.equal(f.calls(), 1);
    assert.deepEqual(resumed.access, { mode: 'public-test', sharedSandbox: true, actor: PUBLIC_TEST_SUBJECT, identityVerified: false });
    assert.deepEqual(f.forwarded, [{ id: forwarded.id, headerPresent: false, authorization: null }]);
    const artifact = f.store.putArtifact(PUBLIC_TEST_OWNER, direct.jobId, imageBytes, 'image/png');
    const image = await f.call('onepage_read_artifact', { jobId: direct.jobId, sha256: artifact.sha256 });
    assert.equal(image.packet.result.content[0].type, 'image');
    assert.deepEqual(Buffer.from(image.packet.result.content[0].data, 'base64'), imageBytes);
    const uri = `uid-v2://artifacts/${direct.jobId}/${artifact.sha256}`;
    const resource = await f.rpc('resources/read', { uri });
    assert.equal(resource.packet.result.contents[0].uri, uri);
    assert.deepEqual(Buffer.from(resource.packet.result.contents[0].blob, 'base64'), imageBytes);
    const context = payload(await f.call('onepage_get_stage_context', { jobId: direct.jobId, detail: 'full' }));
    assert.equal(context.receipt.snapshotHash, direct.canonicalHash);
    assert.ok(context.receipt.requiredRuleIds.includes('synthetic:facade-boundary'));
  } finally { await f.close(); }
});

test('empty, invalid and V1-style supplied credentials reach V2 once and never downgrade to anonymous', async () => {
  const f = await fixture();
  try {
    const headers = ['', 'Basic synthetic', 'Bearer uidv2_' + 'x'.repeat(43), 'Bearer ' + ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ2MS1tZW1iZXIifQ', 'c3ludGhldGljLXNpZ25hdHVyZQ'].join('.')];
    for (const [index, authorization] of headers.entries()) {
      const key = `denied-facade-${index}`, before = f.forwarded.length;
      const result = await f.call('onepage_start', startArgs(key), authorization);
      assert.equal(result.response.status, 401); assert.deepEqual(result.packet, { error: 'UNAUTHORIZED' });
      assert.match(result.response.headers.get('www-authenticate') || '', /^Bearer /);
      assert.equal(f.forwarded.length, before + 1, 'No hidden retry or anonymous fallback');
      const captured = f.forwarded.at(-1)!;
      assert.equal(captured.id, result.id); assert.equal(captured.headerPresent, true);
      assert.equal(captured.authorization === authorization, true, 'Supplied header must remain unchanged');
      assert.equal(f.store.findByKey(PUBLIC_TEST_OWNER, key), undefined);
    }
    assert.equal(f.calls(), 0);
    const publicResult = payload(await f.call('onepage_start', startArgs('public-after-invalid')));
    assert.equal(publicResult.access.actor, PUBLIC_TEST_SUBJECT);
    assert.equal(f.forwarded.at(-1)!.headerPresent, false);
  } finally { await f.close(); }
});

test('facade keeps private owners and resources isolated while accepting the original V2 bearer', async () => {
  const f = await fixture();
  try {
    const args = startArgs('same-key-private-and-public');
    const privateJob = payload(await f.call('onepage_start', args, f.authorizationA));
    const publicJob = payload(await f.call('onepage_start', args));
    assert.notEqual(publicJob.jobId, privateJob.jobId);
    assert.equal(f.store.read(ownerA, privateJob.jobId).owner, ownerA);
    const artifact = f.store.putArtifact(ownerA, privateJob.jobId, imageBytes, 'image/png');
    const before = f.store.read(ownerA, privateJob.jobId), telemetry = f.store.telemetry(ownerA, privateJob.jobId);
    const uri = `uid-v2://artifacts/${privateJob.jobId}/${artifact.sha256}`;
    for (const authorization of [undefined, f.authorizationB]) {
      toolDenied(await f.call('onepage_get_state', { jobId: privateJob.jobId }, authorization));
      toolDenied(await f.call('onepage_read_artifact', { jobId: privateJob.jobId, sha256: artifact.sha256 }, authorization));
      toolDenied(await f.call('onepage_revision', { jobId: privateJob.jobId, revision: before.storageRevision, scope: 'cancel', reason: 'Synthetic denied cross-owner mutation' }, authorization));
      const resource = await f.rpc('resources/read', { uri }, authorization);
      assert.ok(resource.packet.error); assert.equal(resource.packet.result, undefined);
    }
    assert.deepEqual(f.store.read(ownerA, privateJob.jobId), before);
    assert.deepEqual(f.store.telemetry(ownerA, privateJob.jobId), telemetry);
    assert.deepEqual(f.store.getArtifact(ownerA, privateJob.jobId, artifact.sha256), imageBytes);
    const state = payload(await f.call('onepage_get_state', { jobId: privateJob.jobId }, f.authorizationA));
    assert.equal(state.jobId, privateJob.jobId); assert.equal(state.storageRevision, before.storageRevision);
    const ownResource = await f.rpc('resources/read', { uri }, f.authorizationA);
    assert.deepEqual(Buffer.from(ownResource.packet.result.contents[0].blob, 'base64'), imageBytes);
    toolDenied(await f.call('onepage_get_state', { jobId: publicJob.jobId }, f.authorizationA));
  } finally { await f.close(); }
});

test('one shared facade handler never retains credentials across concurrent private and anonymous calls', async () => {
  const f = await fixture();
  try {
    const actors = [{ auth: f.authorizationA, owner: ownerA }, { auth: undefined, owner: PUBLIC_TEST_OWNER }, { auth: f.authorizationB, owner: ownerB }];
    const calls = Array.from({ length: 4 }, () => actors).flat().map(actor => ({ actor, pending: f.call('onepage_start', startArgs('concurrent-same-key'), actor.auth) }));
    const results = await Promise.all(calls.map(async ({ actor, pending }) => ({ actor, result: await pending })));
    const jobs = new Map<string, Set<string>>();
    for (const { actor, result } of results) {
      const job = payload(result), captured = f.forwarded.find(row => row.id === result.id)!;
      assert.equal(result.response.status, 200); assert.equal(result.packet.result.isError, false);
      assert.equal(captured.headerPresent, actor.auth !== undefined);
      assert.equal(captured.authorization === (actor.auth ?? null), true, 'Request-local credential changed');
      assert.equal(f.store.read(actor.owner, job.jobId).owner, actor.owner);
      if (!jobs.has(actor.owner)) jobs.set(actor.owner, new Set());
      jobs.get(actor.owner)!.add(job.jobId);
    }
    assert.equal(f.forwarded.length, calls.length);
    assert.equal(jobs.size, 3); assert.ok([...jobs.values()].every(ids => ids.size === 1));
    assert.equal(new Set([...jobs.values()].flatMap(ids => [...ids])).size, 3);
    const anonymous = payload(await f.call('onepage_start', startArgs('concurrent-same-key')));
    assert.ok(jobs.get(PUBLIC_TEST_OWNER)!.has(anonymous.jobId));
    assert.equal(f.forwarded.at(-1)!.headerPresent, false);
  } finally { await f.close(); }
});

test('discovery advertises exact upstream schemas without granting local execution or verified identity', async () => {
  const handler = createMcpHandler(() => createPrimaryAwareServer(true, { name: 'synthetic-legacy', version: '1' }, { instructions: 'Synthetic legacy guidance.' }), { legacy: 'stateless' });
  let id = 0;
  async function request(method: string, params: unknown) {
    const response = await handler.fetch(new Request('https://uid-brands-gateway-preview.onrender.com/api/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }));
    return jsonPacket(await response.text());
  }
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'synthetic-facade-test', version: '1' } });
  assert.match(init.result.instructions, /shared public test storage/);
  assert.match(init.result.instructions, /anonymous approvals are not verified member identity/);
  const listed = await request('tools/list', {});
  assert.equal(listed.result.tools.length, 17);
  for (const tool of V2_MCP_CONTRACT.tools) {
    const advertised = listed.result.tools.find((value: any) => value.name === tool.name);
    assert.deepEqual(advertised.inputSchema, tool.inputSchema);
    assert.deepEqual(advertised.annotations, tool.annotations);
  }
  const accidental = await request('tools/call', { name: 'onepage_start', arguments: startArgs('no-local-execution') });
  assert.equal(accidental.result.isError, true);
  assert.match(JSON.stringify(accidental), /V2_UPSTREAM_DISPATCH_REQUIRED/);
});
