/**
 * control.target = "cursor": the ot uses a mouse and keyboard of its own on your X11 screen (MPX), so yours stay
 * yours — you keep typing in your window while it clicks in another.
 *
 *   start(): xinput create-master 7ots → a second cursor + keyboard focus, and cli/lib/mpx.py (ctypes Xlib) drives
 *            their XTEST devices: XIWarpPointer, XTestFakeDevice{Button,Key}Event
 *   close(): the helper exits and removes the master (it also does when the pet dies: its stdin closes)
 *
 * The screenshot and the screen size come from the normal X11 desktop (import, xdotool). Keys go where the ot's
 * keyboard focus is: the window it clicked. X11 only (Wayland has no MPX).
 */
import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createDesktop } from './control.mjs';

const HELPER = fileURLToPath(new URL('./mpx.py', import.meta.url));
const NAME = '7ots';
const xinput = (args) => new Promise((res) => execFile('xinput', args, { timeout: 5000 }, (e, out) => res(e ? null : String(out).trim())));
const BTN = { left: 1, middle: 2, right: 3 };
const WHEEL = { up: 4, down: 5, left: 6, right: 7 };

/** Removes a second cursor left by a pet that died mid-task (the helper normally does it). */
export async function cleanupCursor() {
  const id = await xinput(['list', '--id-only', `${NAME} pointer`]);
  if (id && /^\d+$/.test(id)) await xinput(['remove-master', id]);
}

export function createCursorDesktop({ base = createDesktop({ kind: 'x11' }), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} } = {}) {
  let child = null;
  let lines = null;
  let master = null;
  let queue = Promise.resolve();
  const waiting = [];
  const send = (cmd) =>
    (queue = queue.then(
      () =>
        new Promise((resolve) => {
          if (!child) return resolve({ ok: false, err: 'cursor not started' });
          const t = setTimeout(() => resolve({ ok: false, err: 'cursor timeout' }), 60000);
          waiting.push((r) => (clearTimeout(t), resolve(r)));
          child.stdin.write(`${JSON.stringify(cmd)}\n`);
        }),
    ));

  async function start() {
    if (child) return { ok: true };
    await cleanupCursor();
    if ((await xinput(['create-master', NAME])) === null) return { ok: false, err: 'xinput create-master failed' };
    const [m, p, k] = await Promise.all([`${NAME} pointer`, `${NAME} XTEST pointer`, `${NAME} XTEST keyboard`].map((n) => xinput(['list', '--id-only', n])));
    if (![m, p, k].every((x) => /^\d+$/.test(x || ''))) {
      await cleanupCursor();
      return { ok: false, err: 'no 7ots devices' };
    }
    master = m;
    child = spawn('python3', [HELPER, m, p, k], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr.on('data', (d) => log(`cursor: ${String(d).trim().slice(0, 200)}`));
    const ready = new Promise((resolve) => {
      lines = createInterface({ input: child.stdout });
      lines.once('line', (l) => resolve(JSON.parse(l)));
      child.once('exit', () => resolve({ ok: false, err: 'helper exited' }));
    });
    const r = await ready;
    if (!r.ok) {
      await close();
      return r;
    }
    lines.on('line', (l) => {
      let v;
      try {
        v = JSON.parse(l);
      } catch {
        v = { ok: false, err: l };
      }
      waiting.shift()?.(v);
    });
    child.once('exit', () => {
      child = null;
      while (waiting.length) waiting.shift()({ ok: false, err: 'helper exited' });
    });
    // it starts in the middle of the screen, away from yours
    const s = await base.size();
    if (s) await send({ op: 'move', x: Math.round(s.w / 2), y: Math.round(s.h / 2) });
    return { ok: true };
  }

  async function close() {
    const c = child;
    child = null;
    if (c) {
      c.stdin.end();
      await new Promise((r) => (c.exitCode != null ? r() : (c.once('exit', r), setTimeout(r, 2000))));
    }
    if (master) await xinput(['remove-master', master]);
    master = null;
  }

  const click = async (b, double = false) => {
    for (let i = 0; i < (double ? 2 : 1); i++) {
      await send({ op: 'button', b, down: true });
      await send({ op: 'button', b, down: false });
      if (double) await sleep(80);
    }
    return { ok: true };
  };

  return {
    kind: 'cursor',
    onScreen: true,
    start,
    close,
    async missing() {
      if (process.platform !== 'linux' || !process.env.DISPLAY) return 'X11';
      for (const t of ['xinput', 'python3']) if ((await new Promise((r) => execFile('sh', ['-c', `command -v ${t}`], (e) => r(!e)))) === false) return t;
      return base.missing();
    },
    size: () => base.size(),
    screenshot: () => base.screenshot(),
    drop: () => base.drop(),
    async mouse() {
      const r = await send({ op: 'where' });
      return r.ok ? { x: r.x, y: r.y } : null;
    },
    async activeApp() {
      // its keyboard follows its cursor: the window under it is where keys land
      const r = await send({ op: 'where' });
      return r.ok ? r.app || 'unknown window' : '';
    },
    async act(a) {
      const go = (p) => send({ op: 'move', x: p.x, y: p.y });
      if (a.type === 'move') return go(a);
      if (a.type === 'click') {
        await go(a);
        await sleep(50);
        return click(BTN[a.button] || 1, a.double);
      }
      if (a.type === 'drag') {
        await go(a);
        await send({ op: 'button', b: 1, down: true });
        for (let i = 1; i <= 8; i++) {
          await go({ x: Math.round(a.x + ((a.to.x - a.x) * i) / 8), y: Math.round(a.y + ((a.to.y - a.y) * i) / 8) });
          await sleep(20);
        }
        return send({ op: 'button', b: 1, down: false });
      }
      if (a.type === 'scroll') {
        if (a.x != null) await go(a);
        for (let i = 0; i < a.amount; i++) await click(WHEEL[a.dir]), await sleep(40);
        return { ok: true };
      }
      if (a.type === 'type') {
        const r = await send({ op: 'type', text: a.text });
        return r.ok && r.missed ? { ok: true, err: `${r.missed} characters could not be typed` } : r;
      }
      if (a.type === 'key') return send({ op: 'keys', keys: a.keys });
      return { ok: false, err: `${a.type}: not supported` };
    },
  };
}
