// Standalone Node.js 22+ quickstart: go live, speak + wave, print stream URL, and stop billing.
// Usage: ICOSIA_API_KEY="ik_test_..." node examples/quickstart.mjs
import { randomUUID } from 'node:crypto';

const API = (process.env.ICOSIA_BASE_URL || 'https://api.icosia.ai').replace(/\/+$/, '');
const KEY = process.env.ICOSIA_API_KEY;
if (!KEY) {
  console.error('Set ICOSIA_API_KEY first (get a free test key at https://console.icosia.ai/platform/keys)');
  process.exit(1);
}

const H = { Authorization: `Bearer ${KEY}` };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const { avatars } = await (await fetch(`${API}/v1/avatars`, { headers: H })).json();
const avatar = avatars.find((a) => a.status === 'ready');
if (!avatar) throw new Error('No ready avatar found');

let session = await (
  await fetch(`${API}/v1/sessions`, {
    method: 'POST',
    headers: { ...H, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ quality: '720p', wait_s: 2, start: { avatar: avatar.id } }),
  })
).json();

while (session.state === 'queued') {
  await sleep(1500);
  session = await (await fetch(`${API}/v1/sessions/${session.id}`, { headers: H })).json();
}

const wsUrl = `${API.replace(/^http/, 'ws')}/v1/sessions/${session.id}/control`;
try {
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, ['icosia.v1', `auth.${KEY}`]);
    ws.onmessage = async ({ data }) => {
      const evt = JSON.parse(String(data));
      if (evt.event === 'session.ready') {
        const fresh = await (await fetch(`${API}/v1/sessions/${session.id}`, { headers: H })).json();
        console.log(`Live! Watch with: ffplay "${API}/v1/sessions/${session.id}/live.ts?token=${fresh.stream_token}"`);
        ws.send(
          JSON.stringify({
            event: 'drive.speech.text',
            id: 'say-1',
            text: 'Hi! Welcome to ICOSIA ICO-1.',
            perform: { presets: ['wave'] },
          }),
        );
      } else if (evt.event === 'command.done' && evt.id === 'say-1') {
        ws.close();
        resolve();
      } else if (evt.event === 'command.rejected' || evt.event === 'error') {
        reject(new Error(`${evt.code}: ${evt.message}`));
      }
    };
    ws.onerror = reject;
  });
} finally {
  const { session: ended } = await (
    await fetch(`${API}/v1/sessions/${session.id}`, { method: 'DELETE', headers: H })
  ).json();
  console.log(`Session ended after ${Math.round(ended?.live_seconds ?? 0)}s live.`);
}
