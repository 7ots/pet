/**
 * webext.mjs: the Chrome extension pairs only with your OK and from an extension origin, keeps only the token's
 * hash, gets commands by long polling and answers them; the web desktop runs control.mjs inside the browser.
 * Fake req/res: no network, no Chrome.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createWebBridge, createWebDesktop } from './webext.mjs';
import { createControl } from './control.mjs';

const dir = mkdtempSync(join(tmpdir(), '7ots-web-'));
const EXT = 'chrome-extension://abcdefghijklmnop';

function req(method, { body, token, origin = EXT } = {}) {
  const r = Readable.from(body === undefined ? [] : [JSON.stringify(body)]);
  r.method = method;
  r.headers = { ...(origin ? { origin } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) };
  return r;
}
function res() {
  const r = { code: null, body: null, listeners: {} };
  r.done = new Promise((ok) => (r.finish = ok));
  r.writeHead = (c) => ((r.code = c), r);
  r.end = (b) => ((r.body = b ? JSON.parse(b) : null), r.finish(), r);
  r.on = (ev, f) => (r.listeners[ev] = f);
  return r;
}
async function hit(bridge, path, method, opts) {
  const r = res();
  await bridge.handle(req(method, opts), r, path);
  return r;
}

test('pairing needs an extension origin and your OK; only the hash is stored', async () => {
  const file = join(dir, 'web1.json');
  let answer = false;
  const b = createWebBridge({ confirm: async () => answer, file });
  assert.equal((await hit(b, '/web/pair', 'POST', { origin: 'https://evil.example' })).code, 403);
  assert.equal((await hit(b, '/web/pair', 'POST', { origin: null })).code, 403);
  assert.equal((await hit(b, '/web/pair', 'POST', { body: {} })).code, 403, 'you said no');
  answer = true;
  const ok = await hit(b, '/web/pair', 'POST', { body: { browser: 'Chrome' } });
  assert.equal(ok.code, 200);
  assert.match(ok.body.token, /^[0-9a-f]{48}$/);
  assert.ok(!readFileSync(file, 'utf8').includes(ok.body.token), 'the token itself is never written');
  assert.equal(b.status().paired, true);
  assert.equal((await hit(b, '/web/poll', 'GET', { token: 'wrong' })).code, 401);
  assert.equal(await b.handle(req('GET'), res(), '/control'), false, 'other routes are not its business');
});

test('commands go out by long polling and come back by /web/result; forget() revokes', async () => {
  const file = join(dir, 'web2.json');
  const b = createWebBridge({ confirm: async () => true, file });
  assert.equal((await b.call('view')).err, 'browser not connected');
  const { token } = (await hit(b, '/web/pair', 'POST', { body: {} })).body;
  const poll = res();
  await b.handle(req('GET', { token }), poll, '/web/poll');
  assert.equal(b.connected(), true);
  const answer = b.call('view', {}, 2000);
  await poll.done;
  assert.equal(poll.body.method, 'view');
  await hit(b, '/web/result', 'POST', { token, body: { id: poll.body.id, ok: true, result: { w: 1280, h: 800 } } });
  assert.deepEqual(await answer, { ok: true, w: 1280, h: 800 });
  // a command queued while no poll is open waits for the next one
  const later = b.call('shot', {}, 2000);
  const poll2 = res();
  await b.handle(req('GET', { token }), poll2, '/web/poll');
  await poll2.done;
  await hit(b, '/web/result', 'POST', { token, body: { id: poll2.body.id, ok: false, error: 'tab closed' } });
  assert.deepEqual(await later, { ok: false, err: 'tab closed' });
  b.forget();
  assert.equal(existsSync(file), false);
  assert.equal((await hit(b, '/web/poll', 'GET', { token })).code, 401);
});

test('control runs inside the browser: no mouse checks, actions and URLs go to the extension', async () => {
  const calls = [];
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0x20, 0x05, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // 1280×800
  const bridge = {
    connected: () => true,
    async call(method, params) {
      calls.push([method, params]);
      if (method === 'view') return { ok: true, w: 1280, h: 800 };
      if (method === 'shot') return { ok: true, data: jpeg.toString('base64'), title: 'Inbox', url: 'https://mail.example/' };
      return { ok: true };
    },
  };
  const desktop = createWebDesktop({ bridge, dir });
  const answers = [{ action: 'open', url: 'https://mail.example/' }, { action: 'click', x: 100, y: 200 }, { action: 'done', say: 'ok' }];
  const brain = { vision: true, kind: 'api', n: 0, async think({ system }) {
    assert.match(system, /your human's Chrome/);
    return JSON.stringify(answers[this.n++]);
  } };
  const steps = [];
  const c = createControl({ brain, sleep: async () => {}, maxSteps: () => 10, onStep: (s) => steps.push(s) });
  const r = await c.run('read my mail', { desktop });
  assert.equal(r.ok, true);
  const methods = calls.map(([m]) => m);
  assert.equal(methods[0], 'open', 'start() opens its window');
  assert.ok(methods.includes('navigate'));
  assert.deepEqual(calls.find(([m]) => m === 'input')[1].x, 100);
  assert.equal(methods.at(-1), 'release', 'close() lets the tab go');
  assert.ok(steps.every((s) => !s.point), 'the sprite does not walk to points in a browser window');
});
