import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  type AspectRatio,
  type Avatar,
  type AvatarProduct,
  type ControlClientEvent,
  IcosiaApiError,
  type IcosiaErrorBody,
  type OutputSpec,
  type Session,
  type SessionQuality,
} from './types.js';

export interface IcosiaClientOptions {
  apiKey?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface CreateAvatarParams {
  filePath: string;
  name: string;
  subj?: 'female_host' | 'male_host';
  setting?: 'stand' | 'desk' | 'seat' | 'out';
  lang?: 'en' | 'zh' | 'id' | 'ms' | 'vi' | 'th' | 'ja';
  aspect_ratio?: AspectRatio;
  script?: 'none' | 'auto';
  desc?: string;
}

export interface AddProductParams {
  filePath: string;
  label: string;
  desc?: string;
}

export interface CreateSessionParams {
  quality?: SessionQuality;
  wait_s?: number;
  idle_timeout_s?: number;
  max_duration_s?: number;
  start?: {
    avatar?: string;
    profile?: 'buffered_timeline' | 'interactive_stream';
    idle_mode?: 'script_loop' | 'silent_listen';
    aspect_ratio?: AspectRatio;
    scene_prompt?: string;
    outputs?: OutputSpec[];
  };
}

function inferMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    default:
      return 'application/octet-stream';
  }
}

export class IcosiaClient {
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;

  constructor(options: IcosiaClientOptions = {}) {
    const key = (options.apiKey ?? process.env.ICOSIA_API_KEY ?? '').trim();
    if (!key) {
      throw new Error(
        'Missing ICOSIA_API_KEY. Create a free test key (ik_test_...) or live key at https://console.icosia.ai/platform/keys and pass it via the ICOSIA_API_KEY environment variable.',
      );
    }
    this.apiKey = key;
    this.baseUrl = (options.baseUrl ?? process.env.ICOSIA_BASE_URL ?? 'https://api.icosia.ai')
      .trim()
      .replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  wsUrlForSession(sessionId: string): string {
    const wsBase = this.baseUrl.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
    return `${wsBase}/v1/sessions/${encodeURIComponent(sessionId)}/control`;
  }

  playbackUrl(sessionId: string, streamToken: string): string {
    return `${this.baseUrl}/v1/sessions/${encodeURIComponent(sessionId)}/live.ts?token=${encodeURIComponent(streamToken)}`;
  }

  private async request<T>(
    method: string,
    endpoint: string,
    opts: {
      body?: unknown;
      formData?: FormData;
      idempotent?: boolean;
      idempotencyKey?: string;
    } = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${endpoint}`;
    const idempotencyKey = opts.idempotent ? (opts.idempotencyKey ?? randomUUID()) : undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: 'application/json',
      };
      if (idempotencyKey) {
        headers['Idempotency-Key'] = idempotencyKey;
      }

      let body: FormData | string | undefined;
      if (opts.formData) {
        body = opts.formData;
      } else if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(opts.body);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await fetch(url, {
          method,
          headers,
          body,
          signal: controller.signal,
        });

        const text = await res.text();
        let parsed: unknown = undefined;
        if (text) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = { raw: text };
          }
        }

        if (res.ok) {
          return parsed as T;
        }

        const retryable = (res.status === 429 || res.status === 502 || res.status === 503) && attempt < this.maxRetries;
        if (retryable) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 400 * 2 ** attempt;
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }

        const errBody = (parsed ?? {}) as IcosiaErrorBody;
        const code = errBody.error?.code ?? errBody.code ?? `http_${res.status}`;
        const message =
          errBody.error?.message ??
          errBody.message ??
          `Icosia API ${method} ${endpoint} failed with HTTP ${res.status}`;
        throw new IcosiaApiError({
          status: res.status,
          code,
          type: errBody.error?.type,
          requestId: errBody.error?.request_id ?? res.headers.get('x-request-id') ?? '',
          message,
        });
      } finally {
        clearTimeout(timer);
      }
    }

    throw new IcosiaApiError({
      status: 503,
      code: 'retries_exhausted',
      message: `Icosia API ${method} ${endpoint} failed after ${this.maxRetries + 1} attempts`,
    });
  }

  getAccount(): Promise<Record<string, unknown>> {
    return this.request('GET', '/v1/account');
  }

  getLimits(): Promise<Record<string, unknown>> {
    return this.request('GET', '/v1/limits');
  }

  getUsage(): Promise<Record<string, unknown>> {
    return this.request('GET', '/v1/usage');
  }

  listModels(): Promise<Record<string, unknown>> {
    return this.request('GET', '/v1/models');
  }

  async listAvatars(): Promise<Avatar[]> {
    const res = await this.request<{ avatars: Avatar[] }>('GET', '/v1/avatars');
    return res.avatars ?? [];
  }

  getAvatar(avatarId: string): Promise<Avatar> {
    return this.request('GET', `/v1/avatars/${encodeURIComponent(avatarId)}`);
  }

  async createAvatar(params: CreateAvatarParams): Promise<Avatar> {
    const bytes = await readFile(params.filePath);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: inferMimeType(params.filePath) }), path.basename(params.filePath));
    form.append('name', params.name);
    if (params.subj) form.append('subj', params.subj);
    if (params.setting) form.append('setting', params.setting);
    if (params.lang) form.append('lang', params.lang);
    if (params.aspect_ratio) form.append('aspect_ratio', params.aspect_ratio);
    if (params.script) form.append('script', params.script);
    if (params.desc) form.append('desc', params.desc);
    const res = await this.request<Avatar | { avatar?: Avatar }>('POST', '/v1/avatars', {
      formData: form,
      idempotent: true,
    });
    return 'avatar' in res && res.avatar ? res.avatar : (res as Avatar);
  }

  async addAvatarProduct(avatarId: string, params: AddProductParams): Promise<AvatarProduct> {
    const bytes = await readFile(params.filePath);
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: inferMimeType(params.filePath) }), path.basename(params.filePath));
    form.append('label', params.label);
    if (params.desc) form.append('desc', params.desc);
    const res = await this.request<AvatarProduct | { product?: AvatarProduct }>(
      'POST',
      `/v1/avatars/${encodeURIComponent(avatarId)}/products`,
      {
        formData: form,
      },
    );
    return 'product' in res && res.product ? res.product : (res as AvatarProduct);
  }

  createSession(params: CreateSessionParams = {}): Promise<Session> {
    return this.request<Session>('POST', '/v1/sessions', {
      body: { quality: '720p', wait_s: 2, ...params },
      idempotent: true,
    });
  }

  async listSessions(): Promise<Session[]> {
    const res = await this.request<{ sessions: Session[] }>('GET', '/v1/sessions');
    return res.sessions ?? [];
  }

  getSession(sessionId: string): Promise<Session> {
    return this.request<Session>('GET', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  async waitForSessionSlot(sessionId: string, timeoutMs = 60_000, pollIntervalMs = 1_000): Promise<Session> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const session = await this.getSession(sessionId);
      if (session.state !== 'queued') {
        return session;
      }
      if (Date.now() >= deadline) {
        throw new IcosiaApiError({
          status: 504,
          code: 'queue_timeout',
          message: `Session ${sessionId} remained queued after ${timeoutMs}ms`,
        });
      }
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }

  keepaliveSession(sessionId: string): Promise<Record<string, unknown>> {
    return this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/keepalive`, { body: {} });
  }

  async resumeSession(sessionId: string): Promise<Session> {
    const res = await this.request<Session | { session?: Session }>(
      'POST',
      `/v1/sessions/${encodeURIComponent(sessionId)}/resume`,
      { body: {} },
    );
    return 'session' in res && res.session ? res.session : (res as Session);
  }

  endSession(sessionId: string): Promise<Record<string, unknown>> {
    return this.request('DELETE', `/v1/sessions/${encodeURIComponent(sessionId)}`);
  }

  sendControlEventHttp(sessionId: string, event: ControlClientEvent): Promise<Record<string, unknown>> {
    return this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/control`, { body: event });
  }

  listOutputs(sessionId: string): Promise<Record<string, unknown>> {
    return this.request('GET', `/v1/sessions/${encodeURIComponent(sessionId)}/outputs`);
  }

  addOutput(sessionId: string, spec: OutputSpec): Promise<Record<string, unknown>> {
    return this.request('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/outputs`, { body: spec });
  }

  removeOutput(sessionId: string, outputId: string): Promise<Record<string, unknown>> {
    return this.request(
      'DELETE',
      `/v1/sessions/${encodeURIComponent(sessionId)}/outputs/${encodeURIComponent(outputId)}`,
    );
  }
}
