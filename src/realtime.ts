import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { IcosiaClient } from './client.js';
import {
  type AspectRatio,
  type CommandAcceptedEvent,
  type CommandDoneEvent,
  type CommandOnAirEvent,
  type CommandRejectedEvent,
  type ControlClientEvent,
  IcosiaCommandError,
  type IdleMode,
  type OutputSpec,
  type PerformSpec,
  type ServerErrorEvent,
  type ServerEvent,
  type SessionProfile,
  type SessionReadyEvent,
} from './types.js';

export type WaitLevel = 'accepted' | 'on_air' | 'done';

interface PendingCommand {
  waitFor: WaitLevel;
  accepted?: CommandAcceptedEvent;
  onAir?: CommandOnAirEvent;
  resolve: (result: CommandReceipt) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export interface CommandReceipt {
  id: string;
  accepted: CommandAcceptedEvent;
  onAir?: CommandOnAirEvent;
  done?: CommandDoneEvent;
}

export interface StartAvatarOptions {
  avatarId?: string;
  profile?: SessionProfile;
  idleMode?: IdleMode;
  aspectRatio?: AspectRatio;
  scenePrompt?: string;
  outputs?: OutputSpec[];
  timeoutMs?: number;
}

export interface StreamPcmOptions {
  pcm: Buffer;
  text?: string;
  when?: 'queue' | 'now';
  perform?: PerformSpec;
  chunkBytes?: number;
  waitFor?: WaitLevel;
  timeoutMs?: number;
}

export class IcosiaControlSession {
  readonly sessionId: string;
  private readonly client: IcosiaClient;
  private ws: WebSocket | null = null;
  private readyInfo: SessionReadyEvent | null = null;
  private readonly pending = new Map<string, PendingCommand>();
  private readyWaiter: {
    resolve: (ev: SessionReadyEvent) => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private audioClipOpen = false;

  constructor(client: IcosiaClient, sessionId: string) {
    this.client = client;
    this.sessionId = sessionId;
  }

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  get readyState(): SessionReadyEvent | null {
    return this.readyInfo;
  }

  async connect(timeoutMs = 15_000): Promise<void> {
    if (this.isConnected) return;

    const url = this.client.wsUrlForSession(this.sessionId);
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(url, ['icosia.v1'], {
        headers: { Authorization: `Bearer ${this.client.apiKey}` },
      });
      const timer = setTimeout(() => {
        ws.terminate();
        reject(new Error(`Timed out connecting to control WebSocket for session ${this.sessionId}`));
      }, timeoutMs);

      ws.once('open', () => {
        clearTimeout(timer);
        this.ws = ws;
        this.attachHandlers(ws);
        resolve();
      });

      ws.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  private attachHandlers(ws: WebSocket): void {
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let ev: ServerEvent;
      try {
        ev = JSON.parse(data.toString('utf8')) as ServerEvent;
      } catch {
        return;
      }
      this.handleServerEvent(ev);
    });

    ws.on('close', (code, reason) => {
      const msg = `Control WebSocket closed (code=${code}${reason.length ? `, reason=${reason.toString('utf8')}` : ''})`;
      if (this.readyWaiter) {
        clearTimeout(this.readyWaiter.timer);
        this.readyWaiter.reject(new Error(msg));
        this.readyWaiter = null;
      }
      for (const [id, entry] of this.pending.entries()) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`${msg} while waiting for command ${id}`));
        this.pending.delete(id);
      }
      this.audioClipOpen = false;
      this.ws = null;
    });
  }

  private handleServerEvent(ev: ServerEvent): void {
    switch (ev.event) {
      case 'session.ready': {
        const ready = ev as unknown as SessionReadyEvent;
        this.readyInfo = ready;
        if (this.readyWaiter) {
          clearTimeout(this.readyWaiter.timer);
          this.readyWaiter.resolve(ready);
          this.readyWaiter = null;
        }
        return;
      }
      case 'error': {
        const errEv = ev as unknown as ServerErrorEvent;
        const err = new IcosiaCommandError(errEv.id ?? '', errEv.code, errEv.message);
        if (this.readyWaiter) {
          clearTimeout(this.readyWaiter.timer);
          this.readyWaiter.reject(err);
          this.readyWaiter = null;
        } else if (errEv.id && this.pending.has(errEv.id)) {
          const entry = this.pending.get(errEv.id)!;
          clearTimeout(entry.timer);
          this.pending.delete(errEv.id);
          entry.reject(err);
        }
        return;
      }
      case 'command.accepted': {
        const acc = ev as unknown as CommandAcceptedEvent;
        const entry = this.pending.get(acc.id);
        if (!entry) return;
        entry.accepted = acc;
        if (entry.waitFor === 'accepted') {
          clearTimeout(entry.timer);
          this.pending.delete(acc.id);
          entry.resolve({ id: acc.id, accepted: acc });
        }
        return;
      }
      case 'command.rejected': {
        const rej = ev as unknown as CommandRejectedEvent;
        const entry = this.pending.get(rej.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(rej.id);
        entry.reject(new IcosiaCommandError(rej.id, rej.code, rej.message));
        return;
      }
      case 'command.on_air': {
        const onAir = ev as unknown as CommandOnAirEvent;
        const entry = this.pending.get(onAir.id);
        if (!entry) return;
        entry.onAir = onAir;
        if (entry.waitFor === 'on_air' && entry.accepted) {
          clearTimeout(entry.timer);
          this.pending.delete(onAir.id);
          entry.resolve({ id: onAir.id, accepted: entry.accepted, onAir });
        }
        return;
      }
      case 'command.done': {
        const done = ev as unknown as CommandDoneEvent;
        const entry = this.pending.get(done.id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.pending.delete(done.id);
        entry.resolve({
          id: done.id,
          accepted: entry.accepted ?? { event: 'command.accepted', id: done.id },
          onAir: entry.onAir,
          done,
        });
        return;
      }
      default:
        return;
    }
  }

  async startAvatar(options: StartAvatarOptions = {}): Promise<SessionReadyEvent> {
    await this.connect();
    const timeoutMs = options.timeoutMs ?? 45_000;
    const payload: Record<string, unknown> = {
      event: 'session.start',
      id: `start-${randomUUID().slice(0, 8)}`,
    };
    if (options.avatarId) {
      payload.references = [{ role: 'identity', asset: options.avatarId }];
    }
    if (options.profile) payload.profile = options.profile;
    if (options.idleMode) payload.idle_mode = options.idleMode;
    if (options.aspectRatio) payload.aspect_ratio = options.aspectRatio;
    if (options.scenePrompt) payload.scene_prompt = options.scenePrompt;
    if (options.outputs?.length) payload.outputs = options.outputs;

    return await new Promise<SessionReadyEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.readyWaiter = null;
        reject(new Error(`Timed out waiting for session.ready after ${timeoutMs}ms`));
      }, timeoutMs);
      this.readyWaiter = { resolve, reject, timer };
      this.ws!.send(JSON.stringify(payload));
    });
  }

  async sendCommand(
    event: Exclude<ControlClientEvent, { event: 'session.start' | 'session.end' }>,
    options: { waitFor?: WaitLevel; timeoutMs?: number; retryOnBusy?: number } = {},
  ): Promise<CommandReceipt> {
    if (!this.isConnected) {
      throw new Error(`Control WebSocket is not connected for session ${this.sessionId}`);
    }
    const waitFor = options.waitFor ?? 'accepted';
    const timeoutMs = options.timeoutMs ?? 30_000;
    const maxBusyRetries = options.retryOnBusy ?? 2;
    const cmdId = ('id' in event && event.id ? event.id : `cmd-${randomUUID().slice(0, 8)}`) as string;
    const wire = { ...event, id: cmdId };

    for (let attempt = 0; attempt <= maxBusyRetries; attempt++) {
      try {
        return await new Promise<CommandReceipt>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.pending.delete(cmdId);
            reject(new Error(`Timed out waiting (${waitFor}) for command ${cmdId}`));
          }, timeoutMs);
          this.pending.set(cmdId, { waitFor, resolve, reject, timer });
          this.ws!.send(JSON.stringify(wire));
        });
      } catch (err) {
        if (err instanceof IcosiaCommandError && err.code === 'busy' && attempt < maxBusyRetries) {
          await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
          continue;
        }
        throw err;
      }
    }

    throw new Error(`Command ${cmdId} exhausted busy retries`);
  }

  async streamPcmAudio(options: StreamPcmOptions): Promise<CommandReceipt> {
    if (!this.isConnected) {
      throw new Error(`Control WebSocket is not connected for session ${this.sessionId}`);
    }
    if (options.pcm.length === 0) {
      throw new Error('PCM audio buffer must not be empty');
    }
    if (options.pcm.length % 2 !== 0) {
      throw new Error('PCM audio buffer must contain whole 16-bit samples (even byte length)');
    }
    if (this.audioClipOpen) {
      throw new Error('An audio clip is already open on this control connection');
    }

    const cmdId = `audio-${randomUUID().slice(0, 8)}`;
    const waitFor = options.waitFor ?? 'accepted';
    const timeoutMs = options.timeoutMs ?? 45_000;
    const chunkBytes = Math.max(2, (options.chunkBytes ?? 4800) - ((options.chunkBytes ?? 4800) % 2));

    this.audioClipOpen = true;
    const receiptPromise = new Promise<CommandReceipt>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(cmdId);
        reject(new Error(`Timed out waiting (${waitFor}) for audio clip ${cmdId}`));
      }, timeoutMs);
      this.pending.set(cmdId, { waitFor, resolve, reject, timer });
    });

    try {
      const startEvent: Record<string, unknown> = {
        event: 'drive.speech.audio.start',
        id: cmdId,
      };
      if (options.text) startEvent.text = options.text;
      if (options.when) startEvent.when = options.when;
      if (options.perform) startEvent.perform = options.perform;

      this.ws!.send(JSON.stringify(startEvent));
      for (let offset = 0; offset < options.pcm.length; offset += chunkBytes) {
        const slice = options.pcm.subarray(offset, Math.min(offset + chunkBytes, options.pcm.length));
        this.ws!.send(slice, { binary: true });
      }
      this.ws!.send(JSON.stringify({ event: 'drive.speech.audio.end', id: cmdId }));
      return await receiptPromise;
    } finally {
      this.audioClipOpen = false;
    }
  }

  async close(): Promise<void> {
    if (!this.ws) return;
    const ws = this.ws;
    this.ws = null;
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ event: 'session.end', id: `end-${randomUUID().slice(0, 8)}` }));
      } catch {
        // ignore send errors during shutdown
      }
    }
    ws.close(1000, 'client closed');
  }
}

export class SessionManager {
  private readonly connections = new Map<string, IcosiaControlSession>();

  get(sessionId: string): IcosiaControlSession | undefined {
    const conn = this.connections.get(sessionId);
    return conn?.isConnected ? conn : undefined;
  }

  set(sessionId: string, conn: IcosiaControlSession): void {
    this.connections.set(sessionId, conn);
  }

  async close(sessionId: string): Promise<void> {
    const conn = this.connections.get(sessionId);
    this.connections.delete(sessionId);
    if (conn) await conn.close();
  }

  async closeAll(): Promise<void> {
    const all = [...this.connections.values()];
    this.connections.clear();
    await Promise.allSettled(all.map((c) => c.close()));
  }
}
