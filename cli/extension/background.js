/**
 * 7ots extension: your ot uses websites in your Chrome, with your sessions, in a window of its own.
 * Derived from the Orquesta browser extension (MIT, github.com/orquesta: packages/extension, chrome.debugger
 * on real tabs and real input events); reduced to what the pet's control loop needs (cli/lib/webext.mjs).
 *
 * Pairing: the popup's "Connect" → POST /web/pair → you say yes in the pet's bubble → a token in
 * chrome.storage.local. Then it long-polls GET /web/poll and answers POST /web/result:
 *   open · view · shot · input {type: click|move|drag|scroll|type|key, …} · navigate {url} · release
 * It only touches the window it opened; your tabs are never read.
 */
const PET = 'http://127.0.0.1:7717';
const KEEPALIVE = '7ots-keepalive';
let looping = false;
let win = null; // { windowId, tabId }
const attached = new Set();

const get = (k) => chrome.storage.local.get(k).then((v) => v[k]);
const set = (o) => chrome.storage.local.set(o);

async function loop() {
  if (looping) return;
  looping = true;
  try {
    for (;;) {
      const token = await get('token');
      if (!token) return;
      let r;
      try {
        r = await fetch(`${PET}/web/poll`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
      } catch {
        await set({ online: false });
        await new Promise((ok) => setTimeout(ok, 5000)); // the pet is not running
        continue;
      }
      if (r.status === 401) return void (await chrome.storage.local.remove(['token', 'name']), await set({ online: false }));
      await set({ online: true, seen: Date.now() }); // also keeps the service worker awake
      if (r.status !== 200) {
        if (r.status !== 204) await new Promise((ok) => setTimeout(ok, 5000)); // never spin on an error
        continue;
      }
      const cmd = await r.json().catch(() => null);
      if (!cmd?.id) continue;
      let out;
      try {
        out = { id: cmd.id, ok: true, result: (await run(cmd.method, cmd.params || {})) || {} };
      } catch (e) {
        out = { id: cmd.id, ok: false, error: String(e?.message || e) };
      }
      await fetch(`${PET}/web/result`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(out) }).catch(() => {});
    }
  } finally {
    looping = false;
  }
}

// ── the ot's window ──
async function ensureWindow(url) {
  if (win) {
    const t = await chrome.tabs.get(win.tabId).catch(() => null);
    if (t) return win;
    win = null;
  }
  const w = await chrome.windows.create({ url: url || 'about:blank', focused: false, width: 1280, height: 900, type: 'normal' });
  win = { windowId: w.id, tabId: w.tabs[0].id };
  await set({ win });
  return win;
}
async function cdp(method, params = {}) {
  const tabId = win?.tabId;
  if (tabId == null) throw new Error('no window: open first');
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, '1.3').catch((e) => {
      if (!/already attached/i.test(String(e?.message))) throw e;
    });
    attached.add(tabId);
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}
chrome.debugger.onDetach.addListener((src) => attached.delete(src.tabId));
chrome.tabs.onRemoved.addListener((id) => {
  attached.delete(id);
  if (win?.tabId === id) win = null;
});
const loaded = (tabId, ms = 30000) =>
  new Promise((ok) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      chrome.tabs.onUpdated.removeListener(on);
      ok();
    }
    function on(id, info) {
      if (id === tabId && info.status === 'complete') done();
    }
    chrome.tabs.onUpdated.addListener(on);
    chrome.tabs.get(tabId).then((tab) => tab.status === 'complete' && done(), done);
  });

const KEYS = {
  enter: ['Enter', 'Enter', 13, '\r'], return: ['Enter', 'Enter', 13, '\r'], tab: ['Tab', 'Tab', 9], escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27],
  backspace: ['Backspace', 'Backspace', 8], delete: ['Delete', 'Delete', 46], up: ['ArrowUp', 'ArrowUp', 38], down: ['ArrowDown', 'ArrowDown', 40],
  left: ['ArrowLeft', 'ArrowLeft', 37], right: ['ArrowRight', 'ArrowRight', 39], page_up: ['PageUp', 'PageUp', 33], pageup: ['PageUp', 'PageUp', 33],
  page_down: ['PageDown', 'PageDown', 34], pagedown: ['PageDown', 'PageDown', 34], home: ['Home', 'Home', 36], end: ['End', 'End', 35], space: [' ', 'Space', 32, ' '],
};
const MOD = { alt: 1, ctrl: 2, control: 2, meta: 4, super: 4, cmd: 4, shift: 8 };
const EDIT = { a: 'selectAll', c: 'copy', v: 'paste', x: 'cut', z: 'undo', y: 'redo' };
async function key(combo) {
  const parts = combo.toLowerCase().split('+');
  const k = parts.pop();
  const modifiers = parts.reduce((m, p) => m | (MOD[p] || 0), 0);
  let d = KEYS[k];
  if (!d && /^[a-z0-9]$/.test(k)) d = [k, /\d/.test(k) ? `Digit${k}` : `Key${k.toUpperCase()}`, k.toUpperCase().charCodeAt(0), modifiers & 10 ? undefined : k];
  if (!d && /^f\d{1,2}$/.test(k)) d = [k.toUpperCase(), k.toUpperCase(), 111 + Number(k.slice(1))];
  if (!d) throw new Error(`unknown key ${combo}`);
  const [keyName, code, vk, text] = d;
  const commands = modifiers & 6 && EDIT[k] ? [EDIT[k]] : undefined;
  await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: keyName, code, windowsVirtualKeyCode: vk, modifiers, ...(text ? { text } : {}), ...(commands ? { commands } : {}) });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: keyName, code, windowsVirtualKeyCode: vk, modifiers });
}
const mouse = (type, x, y, extra = {}) => cdp('Input.dispatchMouseEvent', { type, x, y, ...extra });

async function input(a) {
  const B = { left: 'left', right: 'right', middle: 'middle' }[a.button] || 'left';
  if (a.type === 'move') return mouse('mouseMoved', a.x, a.y);
  if (a.type === 'click') {
    await mouse('mouseMoved', a.x, a.y);
    for (let n = 1; n <= (a.double ? 2 : 1); n++) {
      await mouse('mousePressed', a.x, a.y, { button: B, buttons: 1, clickCount: n });
      await mouse('mouseReleased', a.x, a.y, { button: B, buttons: 0, clickCount: n });
    }
    return;
  }
  if (a.type === 'drag') {
    await mouse('mouseMoved', a.x, a.y);
    await mouse('mousePressed', a.x, a.y, { button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', a.x + ((a.to.x - a.x) * i) / 8, a.y + ((a.to.y - a.y) * i) / 8, { button: 'left', buttons: 1 });
    return mouse('mouseReleased', a.to.x, a.to.y, { button: 'left', buttons: 0, clickCount: 1 });
  }
  if (a.type === 'scroll') {
    const d = 120 * (a.amount || 3);
    const [dx, dy] = { up: [0, -d], down: [0, d], left: [-d, 0], right: [d, 0] }[a.dir] || [0, d];
    return mouse('mouseWheel', a.x ?? 400, a.y ?? 300, { deltaX: dx, deltaY: dy });
  }
  if (a.type === 'type') {
    const lines = String(a.text).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]) await cdp('Input.insertText', { text: lines[i] });
      if (i < lines.length - 1) await key('enter');
    }
    return;
  }
  if (a.type === 'key') return key(String(a.keys));
  throw new Error(`${a.type}: not supported in the browser`);
}

async function run(method, p) {
  if (method === 'open') {
    const w = await ensureWindow(p.url);
    await loaded(w.tabId);
    return { tabId: w.tabId };
  }
  if (method === 'view') {
    await ensureWindow();
    const { result } = await cdp('Runtime.evaluate', { expression: 'JSON.stringify({w: innerWidth, h: innerHeight, dpr: devicePixelRatio, title: document.title, url: location.href})', returnByValue: true });
    return JSON.parse(result.value);
  }
  if (method === 'shot') {
    await ensureWindow();
    const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 70 });
    const t = await chrome.tabs.get(win.tabId);
    return { data, title: t.title, url: t.url };
  }
  if (method === 'input') return void (await input(p));
  if (method === 'navigate') {
    if (!/^https?:\/\//i.test(String(p.url))) throw new Error('only http(s) URLs');
    const w = await ensureWindow();
    await chrome.tabs.update(w.tabId, { url: p.url });
    await loaded(w.tabId, 45000);
    return {};
  }
  if (method === 'release') {
    // the window stays (you see what it did); the debugger banner goes away
    if (win && attached.has(win.tabId)) await chrome.debugger.detach({ tabId: win.tabId }).catch(() => {});
    if (win) attached.delete(win.tabId);
    return {};
  }
  throw new Error(`unknown method ${method}`);
}

// ── pairing (from the popup) ──
chrome.runtime.onMessage.addListener((msg, _s, reply) => {
  if (msg?.type === 'pair') {
    fetch(`${PET}/web/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ browser: navigator.userAgentData?.brands?.find((b) => !/not|chromium/i.test(b.brand))?.brand || 'Chrome' }) })
      .then(async (r) => {
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.token) return reply({ ok: false, error: d.error || `HTTP ${r.status}` });
        await set({ token: d.token, name: d.name || 'ot', online: true });
        loop();
        reply({ ok: true, name: d.name });
      })
      .catch(() => reply({ ok: false, error: 'pet' }));
    return true;
  }
  if (msg?.type === 'unpair') {
    chrome.storage.local.remove(['token', 'name']).then(() => set({ online: false })).then(() => reply({ ok: true }));
    return true;
  }
});

chrome.runtime.onStartup.addListener(loop);
chrome.runtime.onInstalled.addListener(() => chrome.alarms.create(KEEPALIVE, { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener((a) => a.name === KEEPALIVE && loop());
chrome.alarms.create(KEEPALIVE, { periodInMinutes: 0.5 });
get('win').then((w) => (win = w || null));
loop();
