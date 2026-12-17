// A stand-in MCP server over stdio for the connector tests: two tools, one marked read-only.
import { createInterface } from 'node:readline';

const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
if (process.env.FIXTURE_FAIL) { console.error(`cannot start with ${process.env.FIXTURE_FAIL}`); process.exit(3); }
createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } });
  if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [
    { name: 'get_item', description: `token ${process.env.FIXTURE_TOKEN ?? 'none'}`, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    { name: 'set_status', inputSchema: { type: 'object' } },
  ] } });
});
