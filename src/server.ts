import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { IcosiaClient, type IcosiaClientOptions } from './client.js';
import { IcosiaControlSession, SessionManager } from './realtime.js';
import {
  type ControlClientEvent,
  IcosiaApiError,
  IcosiaCommandError,
  type OutputSpec,
} from './types.js';

function jsonResult(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(err: unknown) {
  if (err instanceof IcosiaApiError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(
            {
              error: err.code,
              status: err.status,
              type: err.type,
              request_id: err.requestId,
              message: err.message,
            },
            null,
            2,
          ),
        },
      ],
    };
  }
  if (err instanceof IcosiaCommandError) {
    return {
      isError: true,
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(
            {
              error: err.code,
              command_id: err.commandId,
              message: err.message,
            },
            null,
            2,
          ),
        },
      ],
    };
  }
  return {
    isError: true,
    content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }],
  };
}

export interface CreateServerOptions extends IcosiaClientOptions {
  client?: IcosiaClient;
  sessionManager?: SessionManager;
}

export function createIcosiaMcpServer(options: CreateServerOptions = {}) {
  const client = options.client ?? new IcosiaClient(options);
  const sessions = options.sessionManager ?? new SessionManager();

  const server = new McpServer({
    name: 'icosia-mcp',
    version: '0.1.0',
  });

  // 1. Account status, limits & usage
  server.tool(
    'icosia_account_status',
    'Retrieve ICOSIA account profile, concurrency/quality limits, and current usage metering.',
    {},
    async () => {
      try {
        const [account, limits, usage] = await Promise.all([
          client.getAccount(),
          client.getLimits(),
          client.getUsage(),
        ]);
        return jsonResult({ account, limits, usage });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 2. Models & presets
  server.tool(
    'icosia_list_models_and_presets',
    'List ICO-1 models and valid action presets grouped by body part (hands, head, expression, camera). Pick at most one preset per body part.',
    {},
    async () => {
      try {
        return jsonResult(await client.listModels());
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3. List avatars
  server.tool(
    'icosia_list_avatars',
    'List built-in and custom ICOSIA avatars with their IDs (av_...), preparation status, language, poses (kf_...), and products (pr_...).',
    {},
    async () => {
      try {
        const avatars = await client.listAvatars();
        return jsonResult({ count: avatars.length, avatars });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 4. Get avatar
  server.tool(
    'icosia_get_avatar',
    'Retrieve full details for a single ICOSIA avatar including references, keyframes (poses), and products.',
    {
      avatar_id: z.string().min(1).describe('Avatar ID (e.g. av_...)'),
    },
    async ({ avatar_id }) => {
      try {
        return jsonResult(await client.getAvatar(avatar_id));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5. Create avatar from a single photo
  server.tool(
    'icosia_create_avatar',
    'Create a new reusable real-time AI avatar from a single local portrait image file.',
    {
      file_path: z.string().min(1).describe('Absolute path to a local portrait image (.jpg, .png, .webp)'),
      name: z.string().min(1).describe('Display name for the avatar'),
      subj: z.enum(['female_host', 'male_host']).optional().describe('Subject type'),
      setting: z.enum(['stand', 'desk', 'seat', 'out']).optional().describe('Camera framing preset'),
      lang: z.enum(['en', 'zh', 'id', 'ms', 'vi', 'th', 'ja']).optional().describe('Primary speech language'),
      aspect_ratio: z.enum(['9:16', '16:9', '1:1', '3:4', '4:3']).optional().describe('Output aspect ratio'),
      script: z.enum(['none', 'auto']).optional().describe('Use "none" for silent-listen conversational agents'),
      desc: z.string().optional().describe('Optional English scene prompt describing background/lighting'),
    },
    async (args) => {
      try {
        const avatar = await client.createAvatar({
          filePath: args.file_path,
          name: args.name,
          subj: args.subj,
          setting: args.setting,
          lang: args.lang,
          aspect_ratio: args.aspect_ratio,
          script: args.script,
          desc: args.desc,
        });
        return jsonResult(avatar);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 6. Add product photo for live commerce demos
  server.tool(
    'icosia_add_avatar_product',
    'Upload a product photo to an avatar so it can pick up and demonstrate the item 1:1 on live video.',
    {
      avatar_id: z.string().min(1).describe('Target avatar ID (av_...)'),
      file_path: z.string().min(1).describe('Absolute path to a local product image (.jpg, .png, .webp)'),
      label: z.string().min(1).describe('Short product label'),
      desc: z.string().optional().describe('Optional product description'),
    },
    async ({ avatar_id, file_path, label, desc }) => {
      try {
        const product = await client.addAvatarProduct(avatar_id, { filePath: file_path, label, desc });
        return jsonResult(product);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 7. Start a live session end-to-end
  server.tool(
    'icosia_start_session',
    'Create an ICOSIA live session, wait for a render slot, put an avatar on air over the control WebSocket, and return playback URL + ffplay command. Metering starts once live; remember to call icosia_end_session when finished.',
    {
      avatar_id: z.string().min(1).optional().describe('Avatar ID (av_...). Defaults to the first ready avatar.'),
      quality: z.enum(['720p', '1080p']).default('720p').describe('Stream quality tier (test keys support 720p)'),
      profile: z
        .enum(['interactive_stream', 'buffered_timeline'])
        .default('interactive_stream')
        .describe('interactive_stream for low-latency conversation; buffered_timeline for broadcast smoothness'),
      idle_mode: z.enum(['silent_listen', 'script_loop']).optional().describe('Behavior between commands'),
      aspect_ratio: z.enum(['9:16', '16:9', '1:1', '3:4', '4:3']).optional(),
      scene_prompt: z.string().optional().describe('Optional scene/lighting prompt'),
      idle_timeout_s: z.number().int().min(30).optional().describe('Seconds of inactivity before auto-pause'),
      max_duration_s: z.number().int().min(30).optional().describe('Maximum session duration in seconds'),
      outputs: z
        .array(
          z.object({
            type: z.enum(['rtmp', 'livekit']),
            id: z.string().optional(),
            url: z.string().min(1),
            token: z.string().optional(),
            identity: z.string().optional(),
            data_channel: z.boolean().optional(),
          }),
        )
        .optional()
        .describe('Optional RTMP or BYO LiveKit outputs to attach at start'),
    },
    async (args) => {
      try {
        let avatarId = args.avatar_id;
        if (!avatarId) {
          const avatars = await client.listAvatars();
          const ready = avatars.find((a) => a.status === 'ready');
          if (!ready) {
            return errorResult(new Error('No ready avatars found on this account. Create one with icosia_create_avatar first.'));
          }
          avatarId = ready.id;
        }

        let session = await client.createSession({
          quality: args.quality,
          wait_s: 2,
          idle_timeout_s: args.idle_timeout_s,
          max_duration_s: args.max_duration_s,
        });
        if (session.state === 'queued') {
          session = await client.waitForSessionSlot(session.id);
        }

        const ctrl = new IcosiaControlSession(client, session.id);
        const ready = await ctrl.startAvatar({
          avatarId,
          profile: args.profile,
          idleMode: args.idle_mode,
          aspectRatio: args.aspect_ratio,
          scenePrompt: args.scene_prompt,
          outputs: args.outputs as OutputSpec[] | undefined,
        });
        sessions.set(session.id, ctrl);

        const refreshed = await client.getSession(session.id);
        const playUrl = refreshed.stream_token
          ? client.playbackUrl(session.id, refreshed.stream_token)
          : undefined;

        return jsonResult({
          session_id: session.id,
          avatar_id: ready.avatar,
          state: refreshed.state,
          resolution: ready.resolution,
          output: ready.output,
          fps: ready.fps,
          cut_insert: ready.cut_insert,
          play_url: refreshed.play_url,
          playback_url: playUrl,
          ffplay_command: playUrl ? `ffplay "${playUrl}"` : undefined,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 8. Get session(s)
  server.tool(
    'icosia_get_session',
    'Retrieve a specific live session (including a fresh short-lived stream_token and playback URL) or list all active sessions when session_id is omitted.',
    {
      session_id: z.string().optional().describe('Session UUID; omit to list sessions'),
    },
    async ({ session_id }) => {
      try {
        if (!session_id) {
          const list = await client.listSessions();
          return jsonResult({ count: list.length, sessions: list });
        }
        const session = await client.getSession(session_id);
        const playUrl = session.stream_token
          ? client.playbackUrl(session.id, session.stream_token)
          : undefined;
        return jsonResult({ ...session, playback_url: playUrl });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 9. Keepalive or resume
  server.tool(
    'icosia_keepalive_or_resume',
    'Keep a live session from auto-pausing (action="keepalive") or resume a paused session (action="resume").',
    {
      session_id: z.string().min(1),
      action: z.enum(['keepalive', 'resume']).default('keepalive'),
    },
    async ({ session_id, action }) => {
      try {
        if (action === 'resume') {
          return jsonResult(await client.resumeSession(session_id));
        }
        return jsonResult(await client.keepaliveSession(session_id));
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 10. Direct avatar (speak, perform, state, interrupt, anchor)
  server.tool(
    'icosia_direct_avatar',
    'Direct a live ICOSIA avatar in real time: speak text, trigger gesture presets or natural-language actions, showcase a product (pr_...), change conversational state, interrupt speech, or change/reset the idle anchor.',
    {
      session_id: z.string().min(1).describe('Active session UUID'),
      action: z.enum(['speak', 'perform', 'state', 'interrupt', 'set_anchor', 'reset_anchor']),
      text: z.string().optional().describe('Speech text (for speak) or free-text action prompt (for perform)'),
      lang: z.string().optional().describe('Speech language code (e.g. en, zh) for speak'),
      presets: z.array(z.string()).optional().describe('Preset IDs, at most one per body part'),
      item: z.string().optional().describe('Product ID (pr_...) to hold or showcase'),
      keyframe: z.string().optional().describe('Pose keyframe ID (kf_...) for perform end pin or set_anchor'),
      hold_windows: z.number().int().min(1).optional().describe('Number of ~3s windows to showcase product'),
      state: z
        .enum(['listening', 'thinking', 'warm', 'empathetic', 'excited', 'calm', 'idle'])
        .optional()
        .describe('Conversational state (for action="state")'),
      intensity: z.enum(['normal', 'subtle']).optional(),
      mode: z.enum(['hard', 'soft']).optional().describe('Interrupt mode (for action="interrupt")'),
      fade_ms: z.number().int().min(0).max(1000).optional(),
      when: z.enum(['queue', 'now']).optional().describe('queue (default) or now (cut in immediately)'),
      camera: z.enum(['locked', 'free']).optional(),
      wait_for: z
        .enum(['accepted', 'on_air', 'done'])
        .default('accepted')
        .describe('Wait level when an active WebSocket connection is held'),
    },
    async (args) => {
      try {
        const id = `${args.action}-${randomUUID().slice(0, 8)}`;
        let event: Exclude<ControlClientEvent, { event: 'session.start' | 'session.end' }>;

        switch (args.action) {
          case 'speak': {
            if (!args.text) return errorResult(new Error('action="speak" requires "text"'));
            const perform =
              args.presets || args.item
                ? {
                    ...(args.presets ? { presets: args.presets } : {}),
                    ...(args.item ? { item: args.item } : {}),
                  }
                : undefined;
            event = {
              event: 'drive.speech.text',
              id,
              text: args.text,
              ...(args.lang ? { lang: args.lang } : {}),
              ...(args.when ? { when: args.when } : {}),
              ...(perform ? { perform } : {}),
            };
            break;
          }
          case 'perform': {
            if (!args.text && !args.presets?.length && !args.item && !args.keyframe) {
              return errorResult(
                new Error('action="perform" requires at least one of text, presets, item, or keyframe'),
              );
            }
            event = {
              event: 'intervene.perform',
              id,
              ...(args.text ? { text: args.text } : {}),
              ...(args.presets?.length ? { presets: args.presets } : {}),
              ...(args.item ? { item: args.item } : {}),
              ...(args.hold_windows ? { hold_windows: args.hold_windows } : {}),
              ...(args.keyframe ? { pin: { end: { keyframe: args.keyframe } } } : {}),
              ...(args.when ? { when: args.when } : {}),
              ...(args.camera ? { camera: args.camera } : {}),
            };
            break;
          }
          case 'state': {
            if (!args.state) return errorResult(new Error('action="state" requires "state"'));
            event = {
              event: 'intervene.state',
              id,
              state: args.state,
              ...(args.intensity ? { intensity: args.intensity } : {}),
              ...(args.camera ? { camera: args.camera } : {}),
            };
            break;
          }
          case 'interrupt': {
            event = {
              event: 'intervene.interrupt',
              id,
              mode: args.mode ?? 'hard',
              ...(args.fade_ms !== undefined ? { fade_ms: args.fade_ms } : {}),
            };
            break;
          }
          case 'set_anchor': {
            if (!args.keyframe && !args.item) {
              return errorResult(new Error('action="set_anchor" requires either keyframe or item'));
            }
            event = {
              event: 'anchor.set',
              id,
              state: {
                ...(args.keyframe ? { keyframe: args.keyframe } : {}),
                ...(args.item ? { item: args.item } : {}),
              },
              ...(args.camera ? { camera: args.camera } : {}),
            };
            break;
          }
          case 'reset_anchor': {
            event = { event: 'anchor.reset', id };
            break;
          }
        }

        const wsConn = sessions.get(args.session_id);
        if (wsConn) {
          const receipt = await wsConn.sendCommand(event, { waitFor: args.wait_for });
          return jsonResult({ transport: 'websocket', ...receipt });
        }
        const ack = await client.sendControlEventHttp(args.session_id, event);
        return jsonResult({ transport: 'http', ...ack });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 11. Manage RTMP / LiveKit outputs
  server.tool(
    'icosia_manage_outputs',
    'List, add, or remove RTMP or BYO LiveKit outputs on a live session.',
    {
      session_id: z.string().min(1),
      action: z.enum(['list', 'add', 'remove']),
      output_id: z.string().optional().describe('Output ID (for add or remove)'),
      type: z.enum(['rtmp', 'livekit']).optional().describe('Output type (for add)'),
      url: z.string().optional().describe('RTMP ingest URL or LiveKit server URL (for add)'),
      token: z.string().optional().describe('LiveKit publisher JWT (for type="livekit")'),
      identity: z.string().optional().describe('LiveKit participant identity'),
      data_channel: z.boolean().optional().describe('Publish subtitles on ico.subtitle data channel'),
    },
    async (args) => {
      try {
        if (args.action === 'list') {
          return jsonResult(await client.listOutputs(args.session_id));
        }
        if (args.action === 'remove') {
          if (!args.output_id) return errorResult(new Error('action="remove" requires output_id'));
          return jsonResult(await client.removeOutput(args.session_id, args.output_id));
        }
        if (!args.type || !args.url) {
          return errorResult(new Error('action="add" requires type and url'));
        }
        return jsonResult(
          await client.addOutput(args.session_id, {
            ...(args.output_id ? { id: args.output_id } : {}),
            type: args.type,
            url: args.url,
            ...(args.token ? { token: args.token } : {}),
            ...(args.identity ? { identity: args.identity } : {}),
            ...(args.data_channel !== undefined ? { data_channel: args.data_channel } : {}),
          }),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 12. End session & stop metering
  server.tool(
    'icosia_end_session',
    'End an ICOSIA live session immediately to release the render slot and stop per-second billing.',
    {
      session_id: z.string().min(1).describe('Session UUID to terminate'),
    },
    async ({ session_id }) => {
      try {
        await sessions.close(session_id);
        const res = await client.endSession(session_id);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // Resource: Quickstart & protocol summary
  server.resource(
    'icosia-quickstart',
    'icosia://docs/quickstart',
    {
      description: 'Quick reference for ICOSIA ICO-1 API workflows, presets, and links to full docs.',
      mimeType: 'text/markdown',
    },
    async () => ({
      contents: [
        {
          uri: 'icosia://docs/quickstart',
          mimeType: 'text/markdown',
          text: [
            '# ICOSIA ICO-1 Real-Time Interactive AI Avatar API',
            '',
            '- Website: https://icosia.ai',
            '- Developer Docs: https://developers.icosia.ai',
            '- LLM Docs Index: https://developers.icosia.ai/llms.txt',
            '- OpenAPI Spec: https://developers.icosia.ai/openapi.json',
            '- API Keys Console: https://console.icosia.ai/platform/keys',
            '',
            '## Standard Workflow',
            '1. Call `icosia_list_avatars` (or `icosia_create_avatar` with a single portrait photo).',
            '2. Call `icosia_start_session` to allocate a render slot and go live.',
            '3. Call `icosia_direct_avatar` to speak, perform gestures/expressions, hold products (`pr_...`), or interrupt.',
            '4. Call `icosia_end_session` as soon as you finish to stop per-second billing.',
          ].join('\n'),
        },
      ],
    }),
  );

  // Prompts
  server.prompt(
    'direct-live-commerce-demo',
    'Guide the agent to run a live shopping product demonstration with an ICOSIA avatar.',
    {
      product_name: z.string().describe('Name of the product to demonstrate'),
      avatar_id: z.string().optional().describe('Optional avatar ID (av_...)'),
    },
    ({ product_name, avatar_id }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Start an ICOSIA live session${avatar_id ? ` with avatar ${avatar_id}` : ''}, check if a product photo for "${product_name}" is registered on the avatar, have the avatar greet viewers with a wave, showcase "${product_name}" up close while describing its key features, and remember to end the session when done.`,
          },
        },
      ],
    }),
  );

  return { server, client, sessions };
}
