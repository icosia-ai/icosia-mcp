import http from 'node:http';
import { type AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface RecordedWsEvent {
  sessionId: string;
  type: 'json' | 'binary';
  data: unknown;
}

export class MockIcosiaServer {
  readonly server: http.Server;
  readonly wss: WebSocketServer;
  readonly requests: RecordedRequest[] = [];
  readonly wsEvents: RecordedWsEvent[] = [];
  readonly activeSessions = new Map<string, { state: string; avatar?: string; outputs: Record<string, unknown>[] }>();
  readonly audioBuffers = new Map<string, Buffer[]>();

  failNextCreateSession429 = false;
  queueFirstPoll = false;
  failFirstCommandBusy = false;
  expectedApiKey = 'ik_test_mock_key_123';

  private baseUrl = '';
  private sessionSeq = 0;
  private pollCounts = new Map<string, number>();

  constructor() {
    this.server = http.createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    this.wss = new WebSocketServer({ noServer: true });
    this.server.on('upgrade', (req, socket, head) => {
      const auth = req.headers.authorization;
      const protocol = req.headers['sec-websocket-protocol'];
      if (auth !== `Bearer ${this.expectedApiKey}` || !protocol?.includes('icosia.v1')) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      const match = req.url?.match(/^\/v1\/sessions\/([^/]+)\/control/);
      if (!match) {
        socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
        socket.destroy();
        return;
      }
      const sessionId = decodeURIComponent(match[1]!);
      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.handleWs(sessionId, ws);
      });
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => {
      this.server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = this.server.address() as AddressInfo;
    this.baseUrl = `http://127.0.0.1:${addr.port}`;
    return this.baseUrl;
  }

  async stop(): Promise<void> {
    for (const client of this.wss.clients) {
      client.terminate();
    }
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private sendJson(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
    const raw = JSON.stringify(body);
    res.writeHead(status, {
      'content-type': 'application/json',
      'x-request-id': 'req_mock_001',
      ...headers,
    });
    res.end(raw);
  }

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const body = Buffer.concat(chunks).toString('utf8');
    const url = req.url ?? '/';
    const method = req.method ?? 'GET';
    this.requests.push({ method, url, headers: req.headers, body });

    if (req.headers.authorization !== `Bearer ${this.expectedApiKey}`) {
      this.sendJson(res, 401, {
        error: { code: 'unauthorized', type: 'auth_error', message: 'Invalid API key', request_id: 'req_auth_401' },
      });
      return;
    }

    if (method === 'GET' && url === '/v1/account') {
      this.sendJson(res, 200, { account_id: 'acc_mock_1', tier: 'developer', balance_usd: 42.5 });
      return;
    }
    if (method === 'GET' && url === '/v1/limits') {
      this.sendJson(res, 200, { max_concurrent_sessions: 4, qualities: ['720p', '1080p'] });
      return;
    }
    if (method === 'GET' && url === '/v1/usage') {
      this.sendJson(res, 200, { billed_seconds_30d: 1200 });
      return;
    }
    if (method === 'GET' && url === '/v1/models') {
      this.sendJson(res, 200, {
        models: [{ id: 'ico', label: 'ICO-1', supports_product: true }],
        actions: [
          { id: 'wave', slot: 'hand', label_en: 'Wave' },
          { id: 'open_palms', slot: 'hand', label_en: 'Open palms' },
          { id: 'nod', slot: 'head', label_en: 'Nod' },
          { id: 'lean_in', slot: 'head', label_en: 'Lean in' },
        ],
        tts_enabled: true,
      });
      return;
    }
    if (method === 'GET' && url === '/v1/avatars') {
      this.sendJson(res, 200, {
        avatars: [
          {
            id: 'av_demo_01',
            name: 'Claire Studio',
            status: 'ready',
            lang: 'en',
            aspect_ratio: '9:16',
            keyframes: [{ id: 'kf_stand_01', label: 'Standing neutral' }],
            products: [{ id: 'pr_serum_01', label: 'Hydra Serum' }],
          },
        ],
      });
      return;
    }
    if (method === 'GET' && url.startsWith('/v1/avatars/')) {
      const id = decodeURIComponent(url.slice('/v1/avatars/'.length));
      if (id === 'av_missing') {
        this.sendJson(res, 404, { error: { code: 'not_found', message: 'Avatar not found' } });
        return;
      }
      this.sendJson(res, 200, {
        id,
        name: 'Claire Studio',
        status: 'ready',
        lang: 'en',
        aspect_ratio: '9:16',
        keyframes: [{ id: 'kf_stand_01', label: 'Standing neutral' }],
        products: [{ id: 'pr_serum_01', label: 'Hydra Serum' }],
      });
      return;
    }
    if (method === 'POST' && url === '/v1/avatars') {
      const hasName = body.includes('name="name"');
      const hasFile = body.includes('name="file"');
      if (!hasName || !hasFile) {
        this.sendJson(res, 400, { error: { code: 'bad_request', message: 'Missing file or name' } });
        return;
      }
      this.sendJson(res, 201, {
        ok: true,
        avatar: { id: 'av_created_99', name: 'Uploaded Host', status: 'preparing' },
      });
      return;
    }
    const prodMatch = url.match(/^\/v1\/avatars\/([^/]+)\/products$/);
    if (method === 'POST' && prodMatch) {
      this.sendJson(res, 201, {
        ok: true,
        product: { id: 'pr_created_77', label: 'Matcha Bottle', desc: 'Ceramic bottle' },
      });
      return;
    }
    if (method === 'POST' && url === '/v1/sessions') {
      if (this.failNextCreateSession429) {
        this.failNextCreateSession429 = false;
        this.sendJson(
          res,
          429,
          { error: { code: 'rate_limited', message: 'Too many requests' } },
          { 'retry-after': '0' },
        );
        return;
      }
      const id = `sess_${++this.sessionSeq}`;
      const initialState = this.queueFirstPoll ? 'queued' : 'ready';
      this.activeSessions.set(id, { state: initialState, outputs: [] });
      this.sendJson(res, 201, {
        id,
        state: initialState,
        quality: '720p',
        stream_token: `tok_${id}`,
      });
      return;
    }
    if (method === 'GET' && url === '/v1/sessions') {
      const sessions = [...this.activeSessions.entries()].map(([id, s]) => ({
        id,
        state: s.state,
        avatar: s.avatar,
        stream_token: `tok_${id}`,
      }));
      this.sendJson(res, 200, { sessions });
      return;
    }
    const sessMatch = url.match(/^\/v1\/sessions\/([^/]+)$/);
    if (sessMatch && method === 'GET') {
      const id = decodeURIComponent(sessMatch[1]!);
      const sess = this.activeSessions.get(id);
      if (!sess) {
        this.sendJson(res, 404, { error: { code: 'not_found', message: 'Session not found' } });
        return;
      }
      if (sess.state === 'queued') {
        const count = (this.pollCounts.get(id) ?? 0) + 1;
        this.pollCounts.set(id, count);
        if (count >= 2) sess.state = 'ready';
      }
      this.sendJson(res, 200, {
        id,
        state: sess.state,
        avatar: sess.avatar,
        stream_token: `tok_${id}`,
      });
      return;
    }
    if (sessMatch && method === 'DELETE') {
      const id = decodeURIComponent(sessMatch[1]!);
      this.activeSessions.delete(id);
      this.sendJson(res, 200, { id, state: 'ended' });
      return;
    }
    const keepaliveMatch = url.match(/^\/v1\/sessions\/([^/]+)\/keepalive$/);
    if (keepaliveMatch && method === 'POST') {
      this.sendJson(res, 200, { id: keepaliveMatch[1], keepalive: true });
      return;
    }
    const resumeMatch = url.match(/^\/v1\/sessions\/([^/]+)\/resume$/);
    if (resumeMatch && method === 'POST') {
      const id = resumeMatch[1]!;
      const sess = this.activeSessions.get(id);
      if (sess) sess.state = 'live';
      this.sendJson(res, 200, { ok: true, session: { id, state: 'live' } });
      return;
    }
    const ctrlMatch = url.match(/^\/v1\/sessions\/([^/]+)\/control$/);
    if (ctrlMatch && method === 'POST') {
      const ev = JSON.parse(body || '{}') as { id?: string; event?: string };
      this.sendJson(res, 200, { event: 'command.accepted', id: ev.id ?? 'http-cmd', kind: ev.event });
      return;
    }
    const outputsMatch = url.match(/^\/v1\/sessions\/([^/]+)\/outputs$/);
    if (outputsMatch && method === 'GET') {
      const sess = this.activeSessions.get(outputsMatch[1]!);
      this.sendJson(res, 200, { outputs: sess?.outputs ?? [] });
      return;
    }
    if (outputsMatch && method === 'POST') {
      const sess = this.activeSessions.get(outputsMatch[1]!);
      const spec = JSON.parse(body || '{}') as Record<string, unknown>;
      const out = { id: spec.id ?? 'out_1', status: 'connected', ...spec };
      sess?.outputs.push(out);
      this.sendJson(res, 201, out);
      return;
    }
    const outputDelMatch = url.match(/^\/v1\/sessions\/([^/]+)\/outputs\/([^/]+)$/);
    if (outputDelMatch && method === 'DELETE') {
      const sess = this.activeSessions.get(outputDelMatch[1]!);
      if (sess) {
        sess.outputs = sess.outputs.filter((o) => o.id !== outputDelMatch[2]);
      }
      this.sendJson(res, 200, { id: outputDelMatch[2], removed: true });
      return;
    }

    this.sendJson(res, 404, { error: { code: 'not_found', message: `Unhandled ${method} ${url}` } });
  }

  private handleWs(sessionId: string, ws: WebSocket): void {
    let currentClipId: string | null = null;
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
        this.wsEvents.push({ sessionId, type: 'binary', data: buf.length });
        if (currentClipId) {
          const arr = this.audioBuffers.get(currentClipId) ?? [];
          arr.push(buf);
          this.audioBuffers.set(currentClipId, arr);
        }
        return;
      }

      const ev = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
      this.wsEvents.push({ sessionId, type: 'json', data: ev });
      const eventName = String(ev.event ?? '');
      const id = String(ev.id ?? '');

      if (eventName === 'session.start') {
        const sess = this.activeSessions.get(sessionId);
        const refs = ev.references as Array<{ asset?: string }> | undefined;
        const avatarId = refs?.[0]?.asset ?? 'av_demo_01';
        if (sess) {
          sess.state = 'live';
          sess.avatar = avatarId;
        }
        ws.send(
          JSON.stringify({
            event: 'session.ready',
            avatar: avatarId,
            resolution: '544x960',
            output: '720x1280',
            fps: 25,
            cut_insert: true,
          }),
        );
        return;
      }

      if (eventName === 'session.end') {
        ws.close(1000, 'ended');
        return;
      }

      if (eventName === 'drive.speech.audio.start') {
        currentClipId = id;
        this.audioBuffers.set(id, []);
        ws.send(JSON.stringify({ event: 'command.accepted', id }));
        return;
      }

      if (eventName === 'drive.speech.audio.end') {
        const clipId = id || currentClipId || '';
        currentClipId = null;
        ws.send(JSON.stringify({ event: 'command.on_air', id: clipId }));
        ws.send(JSON.stringify({ event: 'command.done', id: clipId }));
        return;
      }

      if (this.failFirstCommandBusy) {
        this.failFirstCommandBusy = false;
        ws.send(JSON.stringify({ event: 'command.rejected', id, code: 'busy', message: 'Renderer busy' }));
        return;
      }

      if (ev.text === '__REJECT__') {
        ws.send(JSON.stringify({ event: 'command.rejected', id, code: 'bad_request', message: 'Invalid prompt' }));
        return;
      }

      ws.send(JSON.stringify({ event: 'command.accepted', id }));
      setTimeout(() => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ event: 'command.on_air', id }));
          ws.send(JSON.stringify({ event: 'command.done', id }));
        }
      }, 10);
    });
  }
}
