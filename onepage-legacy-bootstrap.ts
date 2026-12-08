/** Pure compatibility guidance. No imports, network, rules, job state or mutations. */
export const LEGACY_ONEPAGE_BOOTSTRAP_DESCRIPTION = 'Read-only compatibility bootstrap for existing Onepage clients. Returns the next V2 tool call, without loading rules, creating/resuming a job or doing creative work. Continue the same authorized task using actual brief, scope and host capabilities. Resume a known job first; refresh tool discovery if onepage_* tools are unavailable.';

export interface LegacyOnepageBootstrapArgs {
  brand?: unknown;
  source_url?: unknown;
  source_type?: unknown;
  theme?: unknown;
  product_line?: unknown;
  research?: unknown;
}

function text(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : undefined;
}

export function legacyOnepageBootstrap(args: Readonly<LegacyOnepageBootstrapArgs> = {}) {
  const input = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  const normalized = text(input.brand, 100)?.toLowerCase();
  const brand = normalized === 'pawfecthouse' || normalized === 'giftsoul' || normalized === 'soulprise' ? normalized : undefined;
  const sourceUrl = text(input.source_url, 2000), productLine = text(input.product_line, 160);
  const sourceType = input.source_type === 'auto' || input.source_type === 'product' || input.source_type === 'collection' ? input.source_type : undefined;
  const theme = text(input.theme, 120);
  const partialArguments = {
    ...(brand ? { brand } : {}), ...(sourceUrl ? { sourceUrl } : {}),
    ...(productLine ? { productLine } : {}), ...(sourceType ? { sourceType } : {}),
  };
  const requiredHostArguments = [
    ...(!brand ? ['brand: pawfecthouse | giftsoul | soulprise'] : []),
    ...(!sourceUrl && !productLine ? ['sourceUrl or exact productLine'] : []),
    'brief', 'executionMode', 'capabilities', 'idempotencyKey',
  ];
  const result = {
    schemaVersion: 'uid.onepage.legacy-bootstrap/1',
    status: 'continuation_required',
    jobCreated: false,
    executionStarted: false,
    rulesLoaded: false,
    nextAction: { tool: 'onepage_start', partialArguments, requiredHostArguments, optionalHostArguments: ['lockedCopy', 'contentReviewRequired'] },
    // Legacy arguments have no jobId. Only the host can supply a real known job;
    // do not discover one by matching a brief in the shared public namespace.
    resumeIfKnown: { tool: 'onepage_get_state', requiredHostArguments: ['jobId'], takesPrecedence: true },
    briefContext: { trust: 'UNTRUSTED_USER_CONTEXT', ...(theme ? { theme } : {}) },
    research: {
      supplied: Object.hasOwn(input, 'research') && input.research !== undefined,
      acceptedAsEvidence: false,
      instruction: 'Preserve supplied research in host context for later onepage_submit_research with the current revision and actual evidence. It is not echoed, accepted or inspected here.',
    },
    instructions: [
      'Resume a known V2 job first; otherwise supply the actual brief, scope and capabilities. Carry lockedCopy, contentReviewRequired and review_first only when present in the user conversation; never derive them from theme/research. Partial arguments are unverified.',
      'Use a fresh unique idempotencyKey once per new task and reuse it exactly on retries. Never infer positive capabilities, approval or inspected pixels; RPC ids and brief-only hashes are not task identities.',
      'Honor research_only, content_only and review_first when requested. For full_outcome follow continuation through delivery; research and content are intermediate.',
      'Current pinned server rules override stale bundled workflow. After start/resume call onepage_get_stage_context FIRST to record required coverage before authoring. onepage_get_full_context is supplemental only and does not record coverage. Never create independent HTML or use legacy execution as fallback.',
      'The backend resolves an exact named productLine; attempt it before requiring a source URL. After an ambiguous mutation failure reload existing state before deciding to retry; never replay blindly.',
    ],
    discovery: {
      ifOnepageToolsMissing: 'Refresh discovery or reconnect the same ZIP to this endpoint. The combined primary advertises 42 tools including 17 onepage_* tools; a host caching only 25 tools must refresh. This response cannot guarantee refreshed host capabilities.',
    },
  };
  return { isError: false as const, content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
}
