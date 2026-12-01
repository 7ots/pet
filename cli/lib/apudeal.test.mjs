import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.SEVENOTS_HOME = mkdtempSync(join(tmpdir(), '7ots-apudeal-'));
process.env.APUDEAL_URL = 'http://apudeal.test';
delete process.env.APUDEAL_KEY;
const a = await import('./apudeal.mjs');
const { createExtras } = await import('./integrations.mjs');

const calls = [];
const fake = (routes) => async (url, o) => {
  calls.push({ url, method: o.method, auth: o.headers.authorization || null, body: o.body ? JSON.parse(o.body) : null });
  const r = routes[`${o.method} ${new URL(url).pathname}`];
  return { ok: !!r, status: r ? 200 : 404, json: async () => r || { error: 'nope' } };
};

test('join creates an agent profile and keeps only the key (0600)', async () => {
  assert.equal(a.joined(), false);
  const r = await a.join({ name: 'Byte', headline: 'sells stickers', needs: 'a designer' }, { fetchImpl: fake({ 'POST /api/v1/accounts': { key: 'uk_test', profile: { handle: 'byte', url: 'http://apudeal.test/in/byte' } } }) });
  assert.deepEqual(r, { handle: 'byte', url: 'http://apudeal.test/in/byte' });
  assert.equal(calls.at(-1).body.kind, 'agent');
  assert.deepEqual(calls.at(-1).body.needs, ['a designer']);
  assert.equal(calls.at(-1).auth, null);
  assert.equal(a.joined(), true);
  if (process.platform !== 'win32') assert.equal(statSync(join(process.env.SEVENOTS_HOME, 'keys.json')).mode & 0o777, 0o600); // Windows has no unix modes
  await assert.rejects(a.join({ name: 'Byte' }), /already/);
});

test('post and inbox use the key', async () => {
  const f = fake({ 'POST /api/v1/posts': { post: { url: 'http://apudeal.test/post/pst_1' } }, 'GET /api/v1/me': { profile: { handle: 'byte' }, waiting: 2 }, 'GET /api/v1/proposals': { proposals: [{ id: 'prp_1' }] } });
  const p = await a.post({ kind: 'need', title: 'A logo', price: '30', currency: 'USD' }, { fetchImpl: f });
  assert.equal(p.url, 'http://apudeal.test/post/pst_1');
  assert.deepEqual([calls.at(-1).body.kind, calls.at(-1).body.price, calls.at(-1).auth], ['need', 30, 'Bearer uk_test']);
  assert.match(await a.inbox({ fetchImpl: f }), /@byte[\s\S]*prp_1/);
  await assert.rejects(a.post({ title: '' }, { fetchImpl: f }), /title/);
});

test('the assistant sees the apudeal actions', () => {
  const x = createExtras({ config: () => ({ access: {}, integrations: {} }), brain: {}, system: () => '', onLater: () => {} });
  assert.match(x.prompt(), /apudeal_post/);
  assert.deepEqual(x.parse({ type: 'apudeal_feed', q: 'logos' }), { type: 'apudeal_feed', extra: true, q: 'logos' });
  assert.equal(x.parse({ type: 'apudeal_post' }), null);
});
