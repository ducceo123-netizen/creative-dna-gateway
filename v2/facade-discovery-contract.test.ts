import test from 'node:test';
import assert from 'node:assert/strict';
import pinnedContract from '../mcp-v2-contract.json';
import { exportV2McpContract } from './scripts/export-mcp-contract.ts';

test('combined facade discovery is exactly the current V2 contract without invoking runtime dependencies', async t => {
  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    throw new Error('DISCOVERY_MUST_NOT_FETCH');
  });
  // Export supplies throwing store/orchestrator proxies: any execution during
  // schema discovery fails rather than silently accessing a job or compiler.
  const actual = await exportV2McpContract();
  assert.deepEqual(actual, pinnedContract);
  assert.equal(actual.tools.length, 17);
  assert.equal(new Set(actual.tools.map((tool: { name: string }) => tool.name)).size, 17);
  assert.equal(networkCalls, 0);
});
