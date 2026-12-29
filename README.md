# ICOSIA MCP Server (`@icosia/mcp-server`)

[![CI](https://github.com/icosia-ai/icosia-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/icosia-ai/icosia-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-icosia-ai-icosia-mcp-218206c9/badge.svg)](https://www.tensorblock.co/mcp/servers/github-icosia-ai-icosia-mcp-218206c9)


Official [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for **[ICOSIA (ICO-1)](https://icosia.ai)** — real-time interactive AI avatars and live video streaming API.

Connect Claude Desktop, Cursor, Windsurf, or any MCP-compatible AI agent to ICOSIA so your assistant can create avatars from a single photo, launch live 24 fps sessions, direct speech/gestures/product demonstrations in real time, manage RTMP or LiveKit outputs, and end sessions cleanly.

- **Website**: [https://icosia.ai](https://icosia.ai)
- **Developer Docs**: [https://developers.icosia.ai](https://developers.icosia.ai)
- **API Keys Console**: [https://console.icosia.ai/platform/keys](https://console.icosia.ai/platform/keys)

---

## Features

- **12 MCP Tools** covering the full ICO-1 REST + `icosia.v1` WebSocket lifecycle:
  - Account status, limits, usage, models, and gesture presets
  - Avatar listing, inspection, single-photo avatar creation, and 1:1 product photo uploads
  - End-to-end live session creation, slot polling, `session.start` handshake, and playback URL generation
  - Real-time avatar direction: `speak`, `perform` (presets, natural language, product showcase, pose pin), `state`, `interrupt`, `set_anchor`, `reset_anchor`
  - Live RTMP & BYO LiveKit output management
  - Clean session teardown (`DELETE /v1/sessions/{id}`) to stop per-second metering
- **Built-in MCP Resource & Prompt**: `icosia://docs/quickstart` and `direct-live-commerce-demo`
- **Reusable TypeScript SDK**: Export `IcosiaClient`, `IcosiaControlSession`, and `createIcosiaMcpServer` directly in your own Node 20+ apps (including 24 kHz PCM16 audio streaming).

---

## Quick Start

### 1. Get an ICOSIA API Key

Create a free test key (`ik_test_...`) or live key (`ik_live_...`) at [console.icosia.ai/platform/keys](https://console.icosia.ai/platform/keys).

### 2. Build from Source (Node 20+)

```bash
git clone https://github.com/icosia-ai/icosia-mcp.git
cd icosia-mcp
npm install
npm run build
```

### 3. Configure Your MCP Client

#### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "icosia": {
      "command": "node",
      "args": ["/absolute/path/to/icosia-mcp/dist/cli.js"],
      "env": {
        "ICOSIA_API_KEY": "ik_test_your_key_here"
      }
    }
  }
}
```

#### Cursor / Windsurf (`.cursor/mcp.json` or MCP settings)

```json
{
  "mcpServers": {
    "icosia": {
      "command": "node",
      "args": ["/absolute/path/to/icosia-mcp/dist/cli.js"],
      "env": {
        "ICOSIA_API_KEY": "ik_test_your_key_here"
      }
    }
  }
}
```

Optional environment variable:
- `ICOSIA_BASE_URL` (default: `https://api.icosia.ai`)

---

## Available MCP Tools

| Tool | Description |
| --- | --- |
| `icosia_account_status` | Fetch account profile, concurrency/quality limits, and usage metering |
| `icosia_list_models_and_presets` | List ICO-1 models and valid gesture presets by body part |
| `icosia_list_avatars` | List built-in and custom avatars (`av_...`), poses (`kf_...`), and products (`pr_...`) |
| `icosia_get_avatar` | Inspect a single avatar's references, poses, and products |
| `icosia_create_avatar` | Create a reusable real-time avatar from a single local portrait photo |
| `icosia_add_avatar_product` | Upload a product photo so the avatar can hold & showcase it live |
| `icosia_start_session` | Create a session, wait for a render slot, start the avatar on WebSocket, and return playback URL |
| `icosia_get_session` | Get a single session (with fresh `stream_token`) or list all active sessions |
| `icosia_keepalive_or_resume` | Send keepalive to prevent auto-pause or resume a paused session |
| `icosia_direct_avatar` | Direct the live avatar: `speak`, `perform`, `state`, `interrupt`, `set_anchor`, `reset_anchor` |
| `icosia_manage_outputs` | List, add, or remove RTMP and BYO LiveKit outputs on a live session |
| `icosia_end_session` | Close the control WebSocket and end the session to stop billing |

---

## Standalone JavaScript Quickstart

Run a full live session without MCP using [examples/quickstart.mjs](examples/quickstart.mjs):

```bash
ICOSIA_API_KEY=ik_test_your_key_here node examples/quickstart.mjs
```

---

## TypeScript SDK & External TTS (24 kHz PCM16)

You can also import `IcosiaClient` and `IcosiaControlSession` directly in Node 20+ to drive an avatar with raw **24 kHz, 16-bit signed little-endian mono PCM** audio from any TTS provider (for example OpenAI TTS with `response_format: "pcm"`, ElevenLabs with `output_format: "pcm_24000"`, or Cartesia `pcm_s16le` at 24 kHz):

```ts
import { IcosiaClient, IcosiaControlSession } from '@icosia/mcp-server';

const client = new IcosiaClient({ apiKey: process.env.ICOSIA_API_KEY });
const session = await client.createSession({ quality: '720p' });
const ctrl = new IcosiaControlSession(client, session.id);

try {
  await ctrl.startAvatar({ avatarId: 'av_...', profile: 'interactive_stream' });
  // pcm: Buffer containing 24 kHz 16-bit signed LE mono PCM from your TTS engine
  await ctrl.streamPcmAudio({ pcm, text: 'Hello from external TTS!', when: 'now', waitFor: 'done' });
} finally {
  await ctrl.close();
  await client.endSession(session.id);
}
```

## Development & Testing

```bash
npm run typecheck
npm run build
npm test
```

All tests run locally against a deterministic in-process mock ICOSIA HTTP + `icosia.v1` WebSocket server (no external network or API key required). Build before running `npm test` because the stdio E2E test spawns `dist/cli.js`.

## Related

- **[icosia-livekit-agent](https://github.com/icosia-ai/icosia-livekit-agent)** — Official LiveKit Agents 1.x Python plugin (`livekit-plugins-icosia`) with automatic audio resampling from any TTS rate/channel layout and native BYO LiveKit WebRTC publishing.

---

## License

MIT © [ICOSIA](https://icosia.ai)
