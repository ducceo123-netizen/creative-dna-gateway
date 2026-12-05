import { createMcpHandler } from '@modelcontextprotocol/server';
import { createV2Server, type AppDependencies } from '../server.ts';
import { PUBLIC_TEST_OWNER, PUBLIC_TEST_SUBJECT, PUBLIC_TEST_ORIGIN } from '../auth.ts';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// Discovery only: handlers must never touch a database, compiler or credentials.
export async function exportV2McpContract() {
  const unavailable = new Proxy({}, { get() { throw new Error('DISCOVERY_MUST_NOT_EXECUTE'); } });
  const deps = { orchestrator: unavailable, store: unavailable, origin: PUBLIC_TEST_ORIGIN } as unknown as AppDependencies;
  const handler = createMcpHandler(() => createV2Server({ owner: PUBLIC_TEST_OWNER, subject: PUBLIC_TEST_SUBJECT, role: 'reviewer', auth: 'public-test' }, deps), { legacy: 'stateless' });
  async function read(method: string, params: object = {}) {
    const response = await handler.fetch(new Request(PUBLIC_TEST_ORIGIN + '/api/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }));
    const text = await response.text();
    const packet = JSON.parse(text.startsWith('{') ? text : text.split('\n').filter(line => line.startsWith('data:')).at(-1)!.slice(5));
    if (response.status !== 200 || packet.error) throw new Error('V2_DISCOVERY_FAILED');
    return packet.result;
  }
  try {
    const initialize = await read('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'uid-contract-export', version: '1' } });
    const { tools } = await read('tools/list');
    const { resourceTemplates } = await read('resources/templates/list');
    return { serverInfo: initialize.serverInfo, instructions: initialize.instructions, tools, resourceTemplates };
  } finally { await handler.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(new URL('../../mcp-v2-contract.json', import.meta.url), JSON.stringify(await exportV2McpContract(), null, 2) + '\n');
}
