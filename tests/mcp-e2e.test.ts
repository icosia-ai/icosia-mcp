import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createIcosiaMcpServer } from '../src/server.js';
import { MockIcosiaServer } from './mock-icosia-server.js';

function parseToolJson(result: { content: Array<{ type: string; text?: string }> }) {
  const text = result.content[0]?.text ?? '{}';
  return JSON.parse(text) as Record<string, unknown>;
}

describe('ICOSIA MCP Server End-to-End', () => {
  let mock: MockIcosiaServer;
  let baseUrl: string;
  let mcpClient: Client;
  let cleanupServer: () => Promise<void>;
  let tmpDir: string;

  beforeEach(async () => {
    mock = new MockIcosiaServer();
    baseUrl = await mock.start();
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'icosia-mcp-e2e-'));

    const { server, sessions } = createIcosiaMcpServer({
      apiKey: mock.expectedApiKey,
      baseUrl,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    mcpClient = new Client({ name: 'vitest-mcp-client', version: '0.1.0' });

    await Promise.all([server.connect(serverTransport), mcpClient.connect(clientTransport)]);
    cleanupServer = async () => {
      await sessions.closeAll();
      await mcpClient.close();
      await server.close();
    };
  });

  afterEach(async () => {
    await cleanupServer();
    await mock.stop();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('registers all 12 tools, quickstart resource, and prompt', async () => {
    const tools = await mcpClient.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'icosia_account_status',
      'icosia_add_avatar_product',
      'icosia_create_avatar',
      'icosia_direct_avatar',
      'icosia_end_session',
      'icosia_get_avatar',
      'icosia_get_session',
      'icosia_keepalive_or_resume',
      'icosia_list_avatars',
      'icosia_list_models_and_presets',
      'icosia_manage_outputs',
      'icosia_start_session',
    ]);

    const resources = await mcpClient.listResources();
    expect(resources.resources.some((r) => r.uri === 'icosia://docs/quickstart')).toBe(true);
    const resRead = await mcpClient.readResource({ uri: 'icosia://docs/quickstart' });
    const first = resRead.contents[0]!;
    expect('text' in first ? first.text : '').toContain('https://developers.icosia.ai');

    const prompts = await mcpClient.listPrompts();
    expect(prompts.prompts.some((p) => p.name === 'direct-live-commerce-demo')).toBe(true);
    const promptRes = await mcpClient.getPrompt({
      name: 'direct-live-commerce-demo',
      arguments: { product_name: 'Hydra Serum', avatar_id: 'av_demo_01' },
    });
    expect(promptRes.messages[0]!.content).toMatchObject({ type: 'text' });
  });

  it('executes full live avatar lifecycle across all tools', async () => {
    // 1. Account status & models
    const statusRes = await mcpClient.callTool({ name: 'icosia_account_status', arguments: {} });
    expect(statusRes.isError).toBeFalsy();
    const statusJson = parseToolJson(statusRes as never);
    expect((statusJson.account as { tier: string }).tier).toBe('developer');

    const modelsRes = await mcpClient.callTool({ name: 'icosia_list_models_and_presets', arguments: {} });
    expect(parseToolJson(modelsRes as never).presets).toBeTruthy();

    // 2. Avatars & uploads
    const avatarsRes = await mcpClient.callTool({ name: 'icosia_list_avatars', arguments: {} });
    expect(parseToolJson(avatarsRes as never).count).toBe(1);

    const avatarRes = await mcpClient.callTool({
      name: 'icosia_get_avatar',
      arguments: { avatar_id: 'av_demo_01' },
    });
    expect(parseToolJson(avatarRes as never).id).toBe('av_demo_01');

    const imgPath = path.join(tmpDir, 'item.png');
    await writeFile(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    const createAvRes = await mcpClient.callTool({
      name: 'icosia_create_avatar',
      arguments: { file_path: imgPath, name: 'Demo Avatar', lang: 'en' },
    });
    expect(parseToolJson(createAvRes as never).id).toBe('av_created_99');

    const addProdRes = await mcpClient.callTool({
      name: 'icosia_add_avatar_product',
      arguments: { avatar_id: 'av_demo_01', file_path: imgPath, label: 'Matcha Bottle' },
    });
    expect(parseToolJson(addProdRes as never).id).toBe('pr_created_77');

    // 3. Start live session (auto-picks first ready avatar)
    const startRes = await mcpClient.callTool({
      name: 'icosia_start_session',
      arguments: { quality: '720p', profile: 'interactive_stream', idle_mode: 'silent_listen' },
    });
    expect(startRes.isError).toBeFalsy();
    const started = parseToolJson(startRes as never);
    const sessionId = String(started.session_id);
    expect(started.avatar_id).toBe('av_demo_01');
    expect(String(started.playback_url)).toContain('/live.ts?token=');

    // 4. Get session & keepalive/resume
    const getSessRes = await mcpClient.callTool({
      name: 'icosia_get_session',
      arguments: { session_id: sessionId },
    });
    expect(parseToolJson(getSessRes as never).state).toBe('live');

    const kaRes = await mcpClient.callTool({
      name: 'icosia_keepalive_or_resume',
      arguments: { session_id: sessionId, action: 'keepalive' },
    });
    expect(parseToolJson(kaRes as never).keepalive).toBe(true);

    // 5. Direct avatar over active WebSocket (speak, perform, state, interrupt, anchor)
    const speakRes = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: {
        session_id: sessionId,
        action: 'speak',
        text: 'Hello from MCP!',
        presets: ['wave', 'warm_smile'],
        wait_for: 'done',
      },
    });
    const speakJson = parseToolJson(speakRes as never);
    expect(speakJson.transport).toBe('websocket');
    expect((speakJson.done as { event: string }).event).toBe('command.done');

    const perfRes = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: {
        session_id: sessionId,
        action: 'perform',
        item: 'pr_serum_01',
        hold_windows: 2,
        text: 'Hold the serum bottle up toward the camera',
      },
    });
    expect(perfRes.isError).toBeFalsy();

    const stateRes = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: { session_id: sessionId, action: 'state', state: 'listening' },
    });
    expect(stateRes.isError).toBeFalsy();

    const intRes = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: { session_id: sessionId, action: 'interrupt', mode: 'soft', fade_ms: 120 },
    });
    expect(intRes.isError).toBeFalsy();

    const anchorRes = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: { session_id: sessionId, action: 'set_anchor', keyframe: 'kf_stand_01' },
    });
    expect(anchorRes.isError).toBeFalsy();

    const resetRes = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: { session_id: sessionId, action: 'reset_anchor' },
    });
    expect(resetRes.isError).toBeFalsy();

    // 6. Manage outputs (add LiveKit BYO, list, remove)
    const addOutRes = await mcpClient.callTool({
      name: 'icosia_manage_outputs',
      arguments: {
        session_id: sessionId,
        action: 'add',
        output_id: 'lk-main',
        type: 'livekit',
        url: 'wss://example.livekit.cloud',
        token: 'jwt_placeholder',
        identity: 'ico-avatar',
        data_channel: true,
      },
    });
    expect(parseToolJson(addOutRes as never).id).toBe('lk-main');

    const listOutRes = await mcpClient.callTool({
      name: 'icosia_manage_outputs',
      arguments: { session_id: sessionId, action: 'list' },
    });
    expect((parseToolJson(listOutRes as never).outputs as unknown[]).length).toBe(1);

    const remOutRes = await mcpClient.callTool({
      name: 'icosia_manage_outputs',
      arguments: { session_id: sessionId, action: 'remove', output_id: 'lk-main' },
    });
    expect(parseToolJson(remOutRes as never).removed).toBe(true);

    // 7. End session
    const endRes = await mcpClient.callTool({
      name: 'icosia_end_session',
      arguments: { session_id: sessionId },
    });
    expect(parseToolJson(endRes as never).state).toBe('ended');
  });

  it('returns structured tool error on invalid parameters or missing avatar', async () => {
    const missingText = await mcpClient.callTool({
      name: 'icosia_direct_avatar',
      arguments: { session_id: 'sess_1', action: 'speak' },
    });
    expect(missingText.isError).toBe(true);

    const notFound = await mcpClient.callTool({
      name: 'icosia_get_avatar',
      arguments: { avatar_id: 'av_missing' },
    });
    expect(notFound.isError).toBe(true);
    expect(parseToolJson(notFound as never).error).toBe('not_found');
  });

  it('spawns built CLI over stdio transport and serves live tool calls', async () => {
    const cliPath = path.resolve(process.cwd(), 'dist/cli.js');
    const stdioClient = new Client({ name: 'vitest-stdio-client', version: '0.1.0' });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath],
      env: {
        ...process.env,
        ICOSIA_API_KEY: mock.expectedApiKey,
        ICOSIA_BASE_URL: baseUrl,
      },
    });
    await stdioClient.connect(transport);
    try {
      const tools = await stdioClient.listTools();
      expect(tools.tools).toHaveLength(12);
      const res = await stdioClient.callTool({ name: 'icosia_list_avatars', arguments: {} });
      expect(res.isError).toBeFalsy();
      expect(parseToolJson(res as never).count).toBe(1);
    } finally {
      await stdioClient.close();
    }
  });
});
