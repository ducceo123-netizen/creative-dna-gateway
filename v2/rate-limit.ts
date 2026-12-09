import type { Principal } from './auth.ts';

export type PublicLane = 'protocol' | 'context' | 'work' | 'artifact' | 'preview' | 'intake' | 'other';
export type RequestClass = { lane: PublicLane; jobId?: string };
export type RateDenial = { scope: string; retryAfterMs: number; retryAfterSeconds: number };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const contextTools = new Set(['onepage_get_state', 'onepage_get_stage_context', 'onepage_get_rule_or_evidence', 'onepage_get_full_context', 'onepage_get_telemetry']);
const artifactTools = new Set(['onepage_upload_artifact', 'onepage_read_artifact']);
const workTools = new Set(['onepage_submit_research', 'onepage_submit_plan', 'onepage_submit_asset', 'onepage_submit_qc', 'onepage_advance', 'onepage_revision', 'onepage_render', 'onepage_approve', 'onepage_package']);
const protocolMethods = new Set(['initialize', 'notifications/initialized', 'ping', 'tools/list', 'resources/list', 'resources/templates/list', 'prompts/list']);
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function validJob(value: unknown): string | undefined {
  return typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : undefined;
}
/** Scheduling only: a claimed job ID is never an access credential. No client IP headers are trusted. */
export function classifyPublicRequest(request: { method: string; path: string; body?: unknown }): RequestClass {
  const path = request.path.replace(/\/$/, '');
  const preview=/^\/v2\/jobs\/([^/]+)\/previews\/[a-f0-9]{64}\/(?:review\.html|styles\.css|assets\/[a-f0-9]{64}\.webp)$/.exec(path);
  if(request.method==='GET'&&preview){const jobId=validJob(preview[1]);if(jobId)return {lane:'preview',jobId};}
  const artifact = /^\/v2\/jobs\/([^/]+)\/artifacts(?:\/([a-f0-9]{64}))?$/.exec(path);
  if (artifact && ((request.method === 'POST' && !artifact[2]) || (request.method === 'GET' && artifact[2]))) {
    const jobId = validJob(artifact[1]);
    if (jobId) return { lane: 'artifact', jobId };
  }
  if (path !== '/api/mcp') return { lane: 'other' };
  if (request.method !== 'POST') return { lane: 'other' };
  const body = record(request.body);
  if (!body || body.jsonrpc !== '2.0') return { lane: 'other' };
  if (typeof body.method === 'string' && protocolMethods.has(body.method)) return { lane: 'protocol' };
  const params = record(body.params);
  if (body.method === 'resources/read' && typeof params?.uri === 'string') {
    const match = /^uid-v2:\/\/artifacts\/([^/]+)\/[a-f0-9]{64}$/.exec(params.uri);
    const jobId = validJob(match?.[1]);
    if (jobId) return { lane: 'artifact', jobId };
  }
  if (body.method !== 'tools/call' || typeof params?.name !== 'string') return { lane: 'other' };
  if (params.name === 'onepage_start') return { lane: 'intake' };
  const jobId = validJob(record(params.arguments)?.jobId);
  if (!jobId) return { lane: 'other' };
  if (contextTools.has(params.name)) return { lane: 'context', jobId };
  if (artifactTools.has(params.name)) return { lane: 'artifact', jobId };
  if (workTools.has(params.name)) return { lane: 'work', jobId };
  return { lane: 'other' };
}

type Bucket = { count: number; reset: number };
type Options = { now?: () => number; windowMs?: number; maxBuckets?: number; publicLimits?: Partial<Record<PublicLane, number>>; jobLimit?: number; privateLimit?: number };
/** Finite per-process windows. Global lane ceilings bound rotation of untrusted job IDs.
 * Reserved context capacity prevents handshake, invalid-route or image traffic from exhausting rules.
 * These are admission budgets, not performance or throughput guarantees. */
export class RequestRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly globals = new Map<PublicLane, Bucket>();
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly jobLimit: number;
  private readonly privateLimit: number;
  private readonly publicLimits: Record<PublicLane, number>;
  constructor(options: Options = {}) {
    this.now = options.now ?? Date.now;
    this.windowMs = options.windowMs ?? 60_000;
    this.maxBuckets = options.maxBuckets ?? 1000;
    this.jobLimit = options.jobLimit ?? 60;
    this.privateLimit = options.privateLimit ?? 120;
    this.publicLimits = { protocol: 120, context: 240, work: 120, artifact: 120, preview: 240, intake: 30, other: 30, ...options.publicLimits };
    for (const value of [this.windowMs, this.maxBuckets, this.jobLimit, this.privateLimit, ...Object.values(this.publicLimits)]) {
      if (!Number.isSafeInteger(value) || value < 1) throw new Error('RATE_LIMIT_CONFIG');
    }
  }
  consume(principal: Principal, request: RequestClass): RateDenial | null {
    const now = this.now();
    for (const [key, bucket] of this.buckets) if (bucket.reset <= now) this.buckets.delete(key);
    for (const [key, bucket] of this.globals) if (bucket.reset <= now) this.globals.delete(key);
    const denial = (scope: string, reset: number): RateDenial => {
      const retryAfterMs = Math.max(1, reset - now);
      return { scope, retryAfterMs, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
    };
    const isPublic = principal.auth === 'public-test';
    const global = isPublic ? this.globals.get(request.lane) : undefined;
    if (global && global.count >= this.publicLimits[request.lane]) return denial('public_' + request.lane, global.reset);
    const jobId = validJob(request.jobId);
    const key = isPublic ? jobId ? JSON.stringify(['public', request.lane, jobId]) : undefined : JSON.stringify(['private', principal.owner, principal.subject]);
    const bucket = key ? this.buckets.get(key) : undefined;
    if (bucket && bucket.count >= (isPublic ? this.jobLimit : this.privateLimit)) return denial(isPublic ? 'job_' + request.lane : 'private_principal', bucket.reset);
    if (key && !bucket && this.buckets.size >= this.maxBuckets) {
      const reset = Math.min(...[...this.buckets.values()].map(value => value.reset));
      return denial('active_buckets', reset);
    }
    // Charge only admitted requests. A rejected busy job cannot consume another job's reserve.
    if (isPublic) this.globals.set(request.lane, { count: (global?.count ?? 0) + 1, reset: global?.reset ?? now + this.windowMs });
    if (key) this.buckets.set(key, { count: (bucket?.count ?? 0) + 1, reset: bucket?.reset ?? now + this.windowMs });
    return null;
  }
}
