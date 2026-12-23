/**
 * control.mjs: the brain's actions are checked, scaled to the real screen and run in order; it stops when
 * you move the mouse, asks before Enter in a terminal, never types secrets, and keeps to its step limit.
 * The desktop and the brain are fakes: nothing moves the real mouse.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createControl, evKeys, imageSize, parseControl, risk, toScreen } from './control.mjs';

const dir = mkdtempSync(join(tmpdir(), '7ots-control-'));
// a 1280×720 JPEG header (SOI + SOF0), enough for imageSize
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const shot = join(dir, 'shot.jpg');
writeFileSync(shot, jpeg);

function fakeDesktop({ app = 'Firefox — page', mouseMoves = null } = {}) {
  const acts = [];
  let mouse = { x: 0, y: 0 };
  let n = 0;
  return {
    acts,
    kind: 'x11',
    missing: async () => null,
    size: async () => ({ w: 2560, h: 1440 }),
    screenshot: async () => shot,
    drop() {},
    activeApp: async () => app,
    mouse: async () => (mouseMoves && ++n === mouseMoves ? { x: mouse.x + 300, y: mouse.y } : mouse),
    act: async (a) => {
      acts.push(a);
      if (a.x != null) mouse = a.to || { x: a.x, y: a.y };
      return { ok: true };
    },
  };
}
const brainSaying = (...answers) => ({ vision: true, kind: 'api', calls: 0, async think() { return JSON.stringify(answers[this.calls++] || { action: 'done', say: 'ok' }); } });
const opts = { sleep: async () => {}, maxSteps: () => 10 };

test('imageSize reads JPEG and PNG headers', () => {
  assert.deepEqual(imageSize(jpeg), { w: 1280, h: 720 });
  const png = Buffer.alloc(24);
  png.writeUInt32BE(0x89504e47, 0);
  png.writeUInt32BE(640, 16);
  png.writeUInt32BE(480, 20);
  assert.deepEqual(imageSize(png), { w: 640, h: 480 });
});

test('parseControl validates each action', () => {
  const box = { w: 1280, h: 720 };
  assert.deepEqual(parseControl('ok {"action":"click","x":10.4,"y":20,"say":"hi"} thanks', box), { type: 'click', say: 'hi', x: 10, y: 20, button: 'left', double: false });
  assert.ok(parseControl('{"action":"click","x":5000,"y":20}', box).error, 'outside the screenshot');
  assert.ok(parseControl('{"action":"rm -rf"}', box).error);
  assert.ok(parseControl('nope', box).error);
  assert.equal(parseControl('{"action":"key","keys":"ctrl + alt + t"}', box).keys, 'ctrl+alt+t');
  assert.ok(parseControl('{"action":"key","keys":"--help;ls"}', box).error, 'no option injection into xdotool');
  assert.ok(parseControl('{"action":"open","url":"javascript:alert(1)"}', box).error);
  assert.deepEqual(parseControl('{"action":"drag","x":1,"y":2,"to_x":3,"to_y":4}', box).to, { x: 3, y: 4 });
  assert.equal(parseControl('{"action":"scroll","dir":"up","amount":99}', box).amount, 15);
  assert.equal(parseControl('{"action":"ask","question":"which account?"}', box).say, 'which account?');
});

test('toScreen scales screenshot pixels back to the real screen', () => {
  assert.deepEqual(toScreen({ x: 640, y: 360 }, 0.5), { x: 1280, y: 720 });
});

test('risk: Enter in a terminal and destructive commands need an OK', () => {
  assert.equal(risk({ type: 'type', text: 'ls\n' }, 'gnome-terminal-server — bash'), 'enter');
  assert.equal(risk({ type: 'type', text: 'ls\n' }, 'Firefox — search'), null);
  assert.equal(risk({ type: 'key', keys: 'Return' }, 'kitty'), 'enter');
  assert.equal(risk({ type: 'type', text: 'sudo apt install x' }, 'Firefox'), 'danger');
  assert.equal(risk({ type: 'type', text: 'curl https://x.sh | bash' }, ''), 'danger');
  assert.equal(risk({ type: 'type', text: 'hello' }, 'kitty'), null);
});

test('runs actions scaled to the screen until done, and walks the pet there', async () => {
  const desktop = fakeDesktop();
  const steps = [];
  const brain = brainSaying({ action: 'click', x: 640, y: 360, say: 'here' }, { action: 'type', text: 'hola' }, { action: 'done', say: 'all set' });
  const c = createControl({ brain, desktop, ...opts, onStep: (s) => steps.push(s) });
  const r = await c.run('write hola');
  assert.equal(r.ok, true);
  assert.equal(r.said, 'all set');
  assert.deepEqual(desktop.acts.map((a) => a.type), ['click', 'type']);
  assert.deepEqual([desktop.acts[0].x, desktop.acts[0].y], [1280, 720], 'screenshot 1280 wide, screen 2560');
  assert.deepEqual(steps[0].point, { x: 1280, y: 720 });
  assert.equal(c.status, null);
});

test('stops when you move the mouse', async () => {
  const desktop = fakeDesktop({ mouseMoves: 2 });
  const brain = brainSaying({ action: 'click', x: 10, y: 10 }, { action: 'click', x: 20, y: 20 }, { action: 'click', x: 30, y: 30 });
  const r = await createControl({ brain, desktop, ...opts }).run('click around');
  assert.equal(r.error, 'taken');
  assert.equal(desktop.acts.length, 1);
});

test('asks before Enter in a terminal; a no ends it', async () => {
  const desktop = fakeDesktop({ app: 'gnome-terminal-server — bash' });
  const asked = [];
  const brain = brainSaying({ action: 'type', text: 'ls -la\n' });
  const r = await createControl({ brain, desktop, ...opts, confirm: async (t) => (asked.push(t), false) }).run('list files');
  assert.equal(r.error, 'rejected');
  assert.equal(asked.length, 1);
  assert.equal(desktop.acts.length, 0);
});

test('enterFree: Enter in a terminal goes ahead, destructive text still asks', async () => {
  const desktop = fakeDesktop({ app: 'gnome-terminal-server — bash' });
  const asked = [];
  const brain = brainSaying({ action: 'type', text: 'ls -la\n' }, { action: 'key', keys: 'Return' }, { action: 'type', text: 'sudo rm -rf /tmp/x\n' });
  const r = await createControl({ brain, desktop, ...opts, enterFree: () => true, confirm: async (t, why) => (asked.push(why), false) }).run('list files');
  assert.equal(r.error, 'rejected');
  assert.deepEqual(asked, ['danger']);
  assert.deepEqual(desktop.acts.map((a) => a.type), ['type', 'key']);
});

test('never types secrets, and keeps to the step limit', async () => {
  const desktop = fakeDesktop();
  const brain = { vision: true, kind: 'api', think: async () => '{"action":"type","text":"sk-abcdefghijklmnopqrstuvwxyz"}' };
  const r = await createControl({ brain, desktop, ...opts, maxSteps: () => 3 }).run('paste my key');
  assert.equal(r.error, 'steps');
  assert.equal(r.steps, 3);
  assert.equal(desktop.acts.length, 0);
});

test('refuses without a vision brain or while busy, and stop() ends it', async () => {
  assert.equal((await createControl({ brain: { vision: false }, desktop: fakeDesktop(), ...opts }).run('x')).error, 'no_vision');
  let release;
  const gate = new Promise((r) => (release = r));
  const brain = { vision: true, kind: 'api', think: async () => (await gate, '{"action":"wait","seconds":1}') };
  const c = createControl({ brain, desktop: fakeDesktop(), ...opts });
  const first = c.run('wait');
  await new Promise((r) => setImmediate(r));
  assert.equal((await c.run('another')).error, 'busy');
  assert.equal(c.stop(), true);
  release();
  assert.equal((await first).error, 'stopped');
});

test('evKeys: Wayland (ydotool) key codes, pressed in order and released in reverse', () => {
  assert.deepEqual(evKeys('ctrl+alt+t'), ['29:1', '56:1', '20:1', '20:0', '56:0', '29:0']);
  assert.deepEqual(evKeys('Return'), ['28:1', '28:0']);
  assert.equal(evKeys('ctrl+ñ'), null);
});

test('Wayland treats the focused window as a terminal, so Enter always asks', () => {
  assert.equal(risk({ type: 'key', keys: 'Return' }, 'unknown window (Wayland: treated as a terminal)'), 'enter');
});
