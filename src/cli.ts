#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createIcosiaMcpServer } from './server.js';

async function main() {
  const { server, sessions } = createIcosiaMcpServer();
  const transport = new StdioServerTransport();

  const shutdown = async () => {
    await sessions.closeAll();
    await server.close();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());

  await server.connect(transport);
}

main().catch((err) => {
  console.error('[icosia-mcp] fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
