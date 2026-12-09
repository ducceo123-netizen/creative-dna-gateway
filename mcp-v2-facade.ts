import { McpServer, ResourceTemplate, type StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import contract from './mcp-v2-contract.json';
import { forwardV2Request, V2_MCP_TOOL_NAMES, V2UpstreamTransportError } from './mcp-v2-upstream.ts';

export const MCP_PRIMARY_ORIGIN = 'https://uid-brands-gateway-preview.onrender.com';
export const MCP_BACKUP_PATH = '/api/mcp-v1';
export const V2_ARTIFACT_ORIGIN = 'https://uid-brands-architecture-v2-test.onrender.com';
export const V2_ROUTING_GUIDANCE = 'UID BRANDS PRIMARY: Onepage execution uses the onepage_* V2 tools at this same endpoint. Start a new authorized Onepage with onepage_start; resume an existing V2 job with onepage_get_state. Fixed plugin packages may first call compile_onepage_job: this is a supported read-only bootstrap, not execution or a rules snapshot. Follow its next action using the actual user brief, task scope and host capabilities; do not stop at the bootstrap response or ask permission merely to continue authorized work. The current pinned V2 context governs Onepage rules and quality gates, including GTK/FAQ selection and desktop/mobile visual review, even when older bundled instructions differ. Follow continuation through the complete authorized outcome; research and content are intermediate unless the user requested partial scope. A named product line is sufficient for backend source resolution; do not ask for collection/product URLs before attempting it. Do not use the legacy compile_onepage_job tool as an alternative workflow or create standalone HTML when rules are unavailable. Creative DNA lookup, LDP, Train, launcher and supporting reference/EO tools remain available here with their existing authorization. For Onepage HTML review, return the exact render.previewUrl from current V2 state; it opens the actual page with direct image/text/section feedback. ZIP/downloadUrl remains an offline fallback. Verify V2 job/content revision/render and asset hashes before applying copied feedback with onepage_revision; do not route a V2 job through the V1 registered-task feedback resolver. Use exact tool-returned downloadUrl or uid-v2 resources/read for downloads. For uploads larger than the MCP limit, POST actual bytes to https://uid-brands-architecture-v2-test.onrender.com/v2/jobs/{jobId}/artifacts with the same credential; no credentials are translated. Onepage continues to use shared public test storage with seven-day expiry; anonymous approvals are not verified member identity. Existing V2 private credentials remain separate; V1 member credentials are never downgraded to anonymous. Canonical production data and pending-training behavior remain unchanged.';

export function primaryUsesV2(env: NodeJS.ProcessEnv = process.env) {
  // The migration branch promotes V2; an explicit v1 value restores primary V1 routing.
  const value = env.UID_MCP_PRIMARY || 'v2';
  if (value !== 'v1' && value !== 'v2') throw new Error('UID_MCP_PRIMARY must be v1 or v2');
  return value === 'v2';
}

export function combinedInstructions(legacy: string) {
  // Retain shared quality and non-Onepage guidance, but remove the three legacy
  // execution directives that would send a fixed-package host back to V1.
  // The backup receives the untouched original instructions.
  const compatibleLegacy = legacy
    .replace('Use canonical Creative DNA / compile_onepage_job / strict Onepage template binding and real image QC',
      'Use canonical Creative DNA for lookup; Onepage execution, strict template binding and real image QC follow the V2 job context')
    .replace('For Onepage execution, prefer compile_onepage_job first; use resolve_creative_dna when full canonical detail is needed.',
      'For Onepage execution, continue with onepage_start or resume the existing V2 job, then load its pinned stage context. compile_onepage_job only prepares this transition.')
    .replace('Before Onepage packaging, refresh compile_onepage_job and require a ready packaging_contract.',
      'Before Onepage packaging, resume the same V2 job and use onepage_package only when its current gates and explicit approval requirements are satisfied. The pinned V2 packaging contract controls filenames and delivery.');
  return V2_ROUTING_GUIDANCE + '\nONEPAGE V2 CONTRACT: ' + contract.instructions
    + '\nLEGACY GUIDANCE FOR CREATIVE DNA LOOKUP, LDP, TRAIN, LAUNCHER AND SUPPORTING REFERENCES ONLY (Onepage execution follows the V2 contract above): ' + compatibleLegacy;
}

export function createPrimaryAwareServer(useV2: boolean, identity: ConstructorParameters<typeof McpServer>[0], options: ConstructorParameters<typeof McpServer>[1]) {
  const server = new McpServer(useV2 ? { ...identity, name: 'UID Brands', version: '2.1.0' } : identity,
    useV2 ? { ...options, instructions: combinedInstructions(options?.instructions || '') } : options);
  if (useV2) registerV2Discovery(server);
  return server;
}

export function registerV2Discovery(server: McpServer) {
  for (const tool of contract.tools) {
    // The exact upstream schema is advertised without loading the V2 database,
    // renderer or credentials into the V1 process. Calls are streamed upstream
    // before reaching this local registry; accidental local dispatch fails closed.
    const inputSchema: StandardSchemaWithJSON = { '~standard': {
      version: 1, vendor: 'uid-v2-discovery',
      validate: () => ({ issues: [{ message: 'V2_UPSTREAM_DISPATCH_REQUIRED' }] }),
      jsonSchema: { input: () => tool.inputSchema, output: () => tool.inputSchema },
    } };
    server.registerTool(tool.name, { description: tool.description, annotations: tool.annotations, inputSchema },
      async () => ({ isError: true, content: [{ type: 'text', text: 'V2_UPSTREAM_DISPATCH_REQUIRED' }] }));
  }
  for (const template of contract.resourceTemplates) {
    server.registerResource(template.name, new ResourceTemplate(template.uriTemplate, { list: undefined }),
      { description: template.description }, async () => { throw new Error('V2_UPSTREAM_DISPATCH_REQUIRED'); });
  }
}

export function isV2McpRequest(body: unknown): boolean {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const value = body as { method?: string; params?: { name?: string; uri?: string } };
  return value.method === 'tools/call' && V2_MCP_TOOL_NAMES.includes(value.params?.name as any)
    || value.method === 'resources/read' && typeof value.params?.uri === 'string' && value.params.uri.startsWith('uid-v2://');
}

export function createV2ForwardHandler(forward: typeof forwardV2Request = forwardV2Request) {
  return { fetch: async (request: Request) => {
    try {
      const response = await forward(request);
      const headers = new Headers(response.headers);
      headers.set('X-UID-Onepage-Backend','v2');
      headers.set('Cache-Control','private, no-store, no-transform');
      headers.set('Vary',[headers.get('Vary'),'Authorization'].filter(Boolean).join(', '));
      return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
    }
    catch (error) {
      const known = error instanceof V2UpstreamTransportError;
      return Response.json({ error: { code: known ? error.code : 'V2_UPSTREAM_UNAVAILABLE',
        message: 'Onepage V2 did not return a complete response. Do not bypass canonical rules or fall back to V1 execution.',
        recovery: known ? error.recovery : 'Reload existing job state before deciding whether to retry a mutation. No automatic replay occurred.' } },
      { status: known ? error.status : 502, headers: { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' } });
    }
  } };
}

export const V2_MCP_CONTRACT = contract;
