import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IcosiaClient } from '../src/client.js';
import { IcosiaControlSession } from '../src/realtime.js';
import { IcosiaApiError, IcosiaCommandError } from '../src/types.js';
import { MockIcosiaServer } from './mock-icosia-server.js';

describe('IcosiaClient & IcosiaControlSession', () => {
  let mock: MockIcosiaServer;
  let baseUrl: string;
  let client: IcosiaClient;
  let tmpDir: string;

  beforeEach(async () => {
    mock = new MockIcosiaServer();
    baseUrl = await mock.start();
    client = new IcosiaClient({ apiKey: mock.expectedApiKey, baseUrl, maxRetries: 2 });
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'icosia-mcp-test-'));
  });

  afterEach(async () => {
    await mock.stop();
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('requires ICOSIA_API_KEY', () => {
    const prev = process.env.ICOSIA_API_KEY;
    delete process.env.ICOSIA_API_KEY;
    try {
      expect(() => new IcosiaClient({ baseUrl })).toThrow(/Missing ICOSIA_API_KEY/);
    } finally {
      if (prev !== undefined) process.env.ICOSIA_API_KEY = prev;
    }
  });

  it('retries 429 on createSession with the same Idempotency-Key', async () => {
    mock.failNextCreateSession429 = true;
    const session = await client.createSession({ quality: '720p' });
    expect(session.id).toBe('sess_1');

    const postReqs = mock.requests.filter((r) => r.method === 'POST' && r.url === '/v1/sessions');
    expect(postReqs).toHaveLength(2);
    expect(postReqs[0]!.headers['idempotency-key']).toBeTruthy();
    expect(postReqs[0]!.headers['idempotency-key']).toBe(postReqs[1]!.headers['idempotency-key']);
  });

  it('polls queued session until slot is ready', async () => {
    mock.queueFirstPoll = true;
    const created = await client.createSession();
    expect(created.state).toBe('queued');

    const ready = await client.waitForSessionSlot(created.id, 5_000, 15);
    expect(ready.state).toBe('ready');
  });

  it('uploads avatar and product photos via multipart/form-data', async () => {
    const imgPath = path.join(tmpDir, 'portrait.jpg');
    await writeFile(imgPath, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

    const avatar = await client.createAvatar({
      filePath: imgPath,
      name: 'Studio Host',
      subj: 'female_host',
      setting: 'desk',
      lang: 'en',
      aspect_ratio: '16:9',
      script: 'none',
    });
    expect(avatar.id).toBe('av_created_99');

    const product = await client.addAvatarProduct(avatar.id, {
      filePath: imgPath,
      label: 'Matcha Bottle',
      desc: 'Ceramic bottle',
    });
    expect(product.id).toBe('pr_created_77');
  });

  it('surfaces structured IcosiaApiError on 404 and 401', async () => {
    await expect(client.getAvatar('av_missing')).rejects.toMatchObject({
      name: 'IcosiaApiError',
      status: 404,
      code: 'not_found',
    });

    const badClient = new IcosiaClient({ apiKey: 'ik_test_wrong', baseUrl });
    try {
      await badClient.getAccount();
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(IcosiaApiError);
      const apiErr = err as IcosiaApiError;
      expect(apiErr.status).toBe(401);
      expect(apiErr.code).toBe('unauthorized');
      expect(apiErr.requestId).toBe('req_auth_401');
    }
  });

  it('starts avatar over WebSocket, retries busy command, streams PCM audio, and closes cleanly', async () => {
    const session = await client.createSession();
    const ctrl = new IcosiaControlSession(client, session.id);

    const ready = await ctrl.startAvatar({
      avatarId: 'av_demo_01',
      profile: 'interactive_stream',
      idleMode: 'silent_listen',
    });
    expect(ready.avatar).toBe('av_demo_01');
    expect(ready.fps).toBe(25);
    expect(ctrl.isConnected).toBe(true);

    // Retry busy command automatically and wait until done
    mock.failFirstCommandBusy = true;
    const receipt = await ctrl.sendCommand(
      { event: 'drive.speech.text', id: 'cmd-busy-1', text: 'Welcome to ICOSIA live!' },
      { waitFor: 'done' },
    );
    expect(receipt.accepted.event).toBe('command.accepted');
    expect(receipt.onAir?.event).toBe('command.on_air');
    expect(receipt.done?.event).toBe('command.done');

    // Non-retryable command rejection throws IcosiaCommandError
    await expect(
      ctrl.sendCommand({ event: 'drive.speech.text', id: 'cmd-reject-1', text: '__REJECT__' }),
    ).rejects.toBeInstanceOf(IcosiaCommandError);

    // Stream 24 kHz PCM16 audio in binary frames
    const pcm = Buffer.alloc(9600, 0x11); // 200ms at 24kHz mono int16le
    const audioReceipt = await ctrl.streamPcmAudio({
      pcm,
      text: 'Streaming PCM clip',
      when: 'now',
      chunkBytes: 3200,
      waitFor: 'done',
    });
    expect(audioReceipt.done?.event).toBe('command.done');
    const received = Buffer.concat(mock.audioBuffers.get(audioReceipt.id) ?? []);
    expect(received.equals(pcm)).toBe(true);

    // Reject odd-length PCM buffer
    await expect(ctrl.streamPcmAudio({ pcm: Buffer.alloc(3) })).rejects.toThrow(/even byte length/);

    await ctrl.close();
    expect(ctrl.isConnected).toBe(false);
  });
});
