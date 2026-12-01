/**
 * The web through YOUR Chrome: the 7ots extension (cli/extension, derived from Orquesta's MIT extension) drives a
 * window of its own in your browser, with your sessions, and talks to the pet over localhost by long polling:
 *
 *   POST /web/pair    {browser}         → asks you in the pet's bubble → { token } (only its sha256 is kept, ~/.7ots/web.json)
 *   GET  /web/poll    Bearer <token>    → the next command { id, method, params } (or 204 after ~20 s)
 *   POST /web/result  Bearer <token>    { id, ok, result | error }
 *
 * Only an extension may pair (Origin chrome-extension:// or moz-extension://; any other Origin is refused; the pet already refuses any
 * Host but 127.0.0.1/localhost), and a pairing needs your OK. Revoke it from settings (forget()).
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homeFile, readJson, writeJson } from './paths.mjs';

const sha = (t) => createHash('sha256').update(String(t)).digest('hex');
const HOLD = 20_000;

export function createWebBridge({ confirm, name = 'ot', log = () => {}, file = homeFile('web.json') }) {
  let saved = readJson(file) || null; // { hash, browser, at }
  let pairing = false;
  let lastSeen = 0;
  let poller = null; // { res, timer }
  const queue = [];
  const pending = new Map(); // id → { resolve, timer }

  const authed = (req) => {
    const t = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!saved?.hash || !t) return false;
    const a = Buffer.from(sha(t));
    const b = Buffer.from(saved.hash);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const send = (res, code, data) => res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(data === undefined ? '' : JSON.stringify(data));
  const deliver = () => {
    if (!poller || !queue.length) return;
    const { res, timer } = poller;
    poller = null;
    clearTimeout(timer);
    send(res, 200, queue.shift());
  };
  const readBody = async (req, max) => {
    let body = '';
    for await (const c of req) if ((body += c).length > max) return null;
    try {
      return body ? JSON.parse(body) : {};
    } catch {
      return null;
    }
  };

  /** Handles /web/pair|poll|result (true when it answered). */
  async function handle(req, res, p) {
    if (!['/web/pair', '/web/poll', '/web/result'].includes(p)) return false;
    // a POST always carries Origin: pairing must come from an extension; Chrome leaves it off an extension's GET,
    // so a poll may lack it, but a web page's never does (and it would still need the token)
    const origin = String(req.headers.origin || '');
    if ((origin || p === '/web/pair') && !/^(chrome|moz)-extension:\/\//.test(origin)) return send(res, 403, { error: 'origin' }), true;
    if (p === '/web/pair' && req.method === 'POST') {
      const d = await readBody(req, 4096);
      if (pairing) return send(res, 409, { error: 'busy' }), true;
      pairing = true;
      try {
        const browser = String(d?.browser || 'Chrome').replace(/[^\w .()/-]/g, '').slice(0, 40) || 'Chrome';
        const ok = await confirm(`Your browser (${browser}) wants to let ${name} use websites with your sessions, in a window of its own. Allow it?`);
        if (!ok) return send(res, 403, { error: 'rejected' }), true;
        const token = randomBytes(24).toString('hex');
        saved = { hash: sha(token), browser, at: Date.now() };
        writeJson(file, saved, { secret: true });
        log(`web: paired ${browser}`);
        return send(res, 200, { token, name }), true;
      } finally {
        pairing = false;
      }
    }
    if (!authed(req)) return send(res, 401, { error: 'token' }), true;
    lastSeen = Date.now();
    if (p === '/web/poll' && req.method === 'GET') {
      if (poller) send(poller.res, 204), clearTimeout(poller.timer); // a newer poll wins (the worker restarted)
      const timer = setTimeout(() => {
        if (poller?.res === res) poller = null;
        send(res, 204);
      }, HOLD);
      poller = { res, timer };
      res.on('close', () => {
        if (poller?.res === res) clearTimeout(timer), (poller = null);
      });
      deliver();
      return true;
    }
    if (p === '/web/result' && req.method === 'POST') {
      const d = await readBody(req, 12 * 1024 * 1024); // a screenshot
      if (!d) return send(res, 400, { error: 'json' }), true;
      const w = pending.get(d.id);
      if (w) pending.delete(d.id), clearTimeout(w.timer), w.resolve(d.ok ? { ok: true, ...(d.result || {}) } : { ok: false, err: String(d.error || 'failed').slice(0, 300) });
      return send(res, 200, { ok: true }), true;
    }
    return send(res, 405, { error: 'method' }), true;
  }

  /** Runs one command in the browser → { ok, ...result } | { ok:false, err }. */
  function call(method, params = {}, ms = 30_000) {
    if (!connected()) return Promise.resolve({ ok: false, err: 'browser not connected' });
    const id = randomBytes(6).toString('hex');
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        const i = queue.findIndex((c) => c.id === id);
        if (i >= 0) queue.splice(i, 1);
        resolve({ ok: false, err: `${method}: the browser did not answer` });
      }, ms);
      pending.set(id, { resolve, timer });
      queue.push({ id, method, params });
      deliver();
    });
  }

  const connected = () => !!saved?.hash && Date.now() - lastSeen < HOLD + 25_000;
  return {
    handle,
    call,
    connected,
    status: () => ({ paired: !!saved?.hash, connected: connected(), browser: saved?.browser || null }),
    forget() {
      saved = null;
      try {
        rmSync(file, { force: true });
      } catch {}
      if (poller) send(poller.res, 401, { error: 'token' }), clearTimeout(poller.timer), (poller = null);
      log('web: unpaired');
    },
  };
}

/** A desktop for control.mjs that is a window of its own in your Chrome (through the bridge above). */
export function createWebDesktop({ bridge, dir = homeFile('screen') }) {
  let view = null;
  return {
    kind: 'web',
    onScreen: false,
    hint: 'You are working in a browser window of your own inside your human\'s Chrome, logged in to their accounts: the screenshot is the web page only (no address bar). Use "open" to go to a URL; keys and typing go to the page. Their accounts are real: never post, buy, send or delete anything the goal does not ask for.',
    async start() {
      const r = await bridge.call('open', {}, 30_000);
      return r.ok ? { ok: true } : { ok: false, err: r.err };
    },
    close: () => bridge.call('release', {}, 10_000),
    async missing() {
      return bridge.connected() ? null : 'the 7ots extension in Chrome';
    },
    async size() {
      const r = await bridge.call('view');
      view = r.ok ? r : null;
      return r.ok ? { w: r.w, h: r.h } : null;
    },
    async screenshot() {
      const r = await bridge.call('shot', {}, 30_000);
      if (!r.ok || !r.data) return null;
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const f = join(dir, 'control.jpg');
      writeFileSync(f, Buffer.from(r.data, 'base64'), { mode: 0o600 });
      view = { ...view, title: r.title, url: r.url };
      return f;
    },
    drop() {
      try {
        rmSync(join(dir, 'control.jpg'), { force: true });
      } catch {}
    },
    mouse: async () => null, // your mouse is not involved: nothing to take over
    activeApp: async () => `Chrome page — ${String(view?.title || '').slice(0, 80)} (${String(view?.url || '').slice(0, 100)})`,
    act: (a) => bridge.call('input', a, 60_000),
    openUrl: (url) => bridge.call('navigate', { url }, 60_000),
  };
}
