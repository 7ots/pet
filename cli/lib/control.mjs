/**
 * Uses the computer for you (access.control, off by default): it looks at the screen, moves the mouse, clicks,
 * types and presses keys until the goal you gave it is done.
 *
 *   loop: screenshot (scaled to ≤1280 px) → the brain answers ONE JSON action → it runs → again
 *   actions: click · move · drag · type · key · scroll · open · wait · done · ask
 *
 * Backends: X11 → xdotool (+ ImageMagick `import` for the screenshot) · macOS → cliclick + screencapture/sips.
 * Wayland has no portable way to inject input or grab the screen without a portal prompt: it says so.
 *
 * Safety:
 *  · at most config.control.maxSteps steps (default 25) and one goal at a time; stop() (POST /control/stop,
 *    the tray, Esc on the pet) ends it at the next step;
 *  · you take over = it stops: if the mouse is not where it left it, it ends ("you moved the mouse");
 *  · Enter in a terminal, and text that looks destructive (sudo, rm -rf, mkfs, dd, curl | sh…), need your OK
 *    in its bubble (confirm); text that looks like a secret is never typed;
 *  · the screenshot lives only while the step runs (~/.7ots/screen/control.jpg, 0600 dir) and is then deleted.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { homeFile } from './paths.mjs';

const exec = (cmd, args, ms = 5000, env = undefined) =>
  new Promise((res) => execFile(cmd, args, { timeout: ms, windowsHide: true, env }, (e, out, err) => res({ ok: !e, out: String(out || '').trim(), err: String(err || e?.message || '').trim() })));

const TERM = /terminal|kitty|alacritty|konsole|tilix|wezterm|xterm|ghostty|warp|terminator|urxvt|st-256color|iterm/i;
const DANGER = /\b(sudo|su\s+-|rm\s+-[a-z]*[rf]|mkfs|dd\s+if=|shutdown|reboot|poweroff|chmod\s+-R|chown\s+-R|git\s+push\s+.*--force|drop\s+(table|database))\b|curl[^|\n]*\|\s*(ba|z)?sh|wget[^|\n]*\|\s*(ba|z)?sh|:\(\)\s*\{/i;
const SECRET = /\b(sk-[\w-]{16,}|sk_live_\w+|ghp_\w{20,}|gho_\w{20,}|xox[abp]-[\w-]+|AKIA[0-9A-Z]{16}|eyJ[\w-]{20,}\.[\w-]{20,}|-----BEGIN [A-Z ]*PRIVATE KEY)/;
const KEYS = /^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+){0,4}$/;
const ACTIONS = ['click', 'move', 'drag', 'type', 'key', 'scroll', 'open', 'wait', 'done', 'ask'];
export const CONTROL_MAX_STEPS = 60;

/** Width × height of a JPEG or PNG (no dependency). */
export function imageSize(buf) {
  if (buf.length >= 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  let i = 2;
  while (i + 9 < buf.length && buf[0] === 0xff && buf[1] === 0xd8) {
    if (buf[i] !== 0xff) return null;
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** The brain's answer → one checked action, or { error }. Coordinates stay in screenshot pixels here. */
export function parseControl(raw, { w = 1280, h = 800 } = {}) {
  let j;
  try {
    j = JSON.parse(String(raw).match(/\{[\s\S]*\}/)?.[0] || '');
  } catch {
    return { error: 'not JSON' };
  }
  const type = String(j.action || j.type || '').toLowerCase();
  if (!ACTIONS.includes(type)) return { error: `unknown action "${type}"` };
  const say = String(j.say || '').slice(0, 160);
  const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : NaN);
  const pt = (x, y) => {
    const p = { x: num(x), y: num(y) };
    return p.x >= 0 && p.y >= 0 && p.x <= w && p.y <= h ? p : null;
  };
  const a = { type, say };
  if (['click', 'move', 'drag', 'scroll'].includes(type)) {
    const p = pt(j.x, j.y);
    if (!p && type !== 'scroll') return { error: `${type} needs x,y inside the ${w}x${h} screenshot` };
    Object.assign(a, p || {});
  }
  if (type === 'click') {
    a.button = ['left', 'right', 'middle'].includes(j.button) ? j.button : 'left';
    a.double = j.double === true;
  }
  if (type === 'drag') {
    const to = pt(j.to_x ?? j.toX, j.to_y ?? j.toY);
    if (!to) return { error: 'drag needs to_x,to_y' };
    a.to = to;
  }
  if (type === 'type') {
    a.text = String(j.text ?? '').slice(0, 2000);
    if (!a.text) return { error: 'type needs text' };
  }
  if (type === 'key') {
    a.keys = String(j.keys || j.key || '').trim().replace(/\s*\+\s*/g, '+');
    if (!KEYS.test(a.keys)) return { error: `bad keys "${a.keys}" (e.g. "ctrl+alt+t", "Return")` };
  }
  if (type === 'scroll') {
    a.dir = ['up', 'down', 'left', 'right'].includes(j.dir || j.direction) ? j.dir || j.direction : 'down';
    a.amount = Math.max(1, Math.min(15, num(j.amount) || 3));
  }
  if (type === 'open') {
    a.url = String(j.url || '').trim();
    if (!/^https?:\/\/[^\s"'<>]{1,500}$/i.test(a.url)) return { error: 'open needs an http(s) url' };
  }
  if (type === 'wait') a.seconds = Math.max(0.2, Math.min(10, Number(j.seconds) || 1));
  if (type === 'done' || type === 'ask') a.say = String(j.say || j.question || j.text || '').slice(0, 300);
  return a;
}

/** Screenshot pixels → screen pixels. */
export const toScreen = (p, scale) => (p ? { x: Math.round(p.x / scale), y: Math.round(p.y / scale) } : null);

/** Why an action needs your OK first (or null). */
export function risk(a, app = '') {
  if (a.type === 'type' && DANGER.test(a.text)) return 'danger';
  if (a.type === 'type' && /\n/.test(a.text) && TERM.test(app)) return 'enter';
  if (a.type === 'key' && /^(Return|KP_Enter|enter)$/i.test(a.keys.split('+').pop()) && TERM.test(app)) return 'enter';
  return null;
}

// ── backends ──
function backend() {
  if (process.platform === 'darwin') return 'mac';
  if (process.platform === 'linux' && process.env.WAYLAND_DISPLAY && !process.env.DISPLAY) return 'wayland';
  if (process.platform === 'linux' && process.env.DISPLAY) return 'x11';
  return null;
}
const BTN = { left: '1', middle: '2', right: '3' };
// xdotool key names ← what models tend to write
const KEYNAME = { enter: 'Return', return: 'Return', esc: 'Escape', escape: 'Escape', tab: 'Tab', backspace: 'BackSpace', delete: 'Delete', del: 'Delete', space: 'space', up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End', pageup: 'Page_Up', pagedown: 'Page_Down', win: 'super', cmd: 'super', meta: 'super', control: 'ctrl' };
const xKeys = (k) => k.split('+').map((p) => KEYNAME[p.toLowerCase()] || p).join('+');
// Wayland: ydotool speaks Linux input event codes (/usr/include/linux/input-event-codes.h)
const EVCODE = { escape: 1, backspace: 14, tab: 15, return: 28, ctrl: 29, shift: 42, alt: 56, space: 57, home: 102, up: 103, page_up: 104, left: 105, right: 106, end: 107, down: 108, page_down: 109, insert: 110, delete: 111, super: 125, minus: 12, equal: 13, period: 52, comma: 51, slash: 53 };
[...'qwertyuiop'].forEach((c, i) => (EVCODE[c] = 16 + i));
[...'asdfghjkl'].forEach((c, i) => (EVCODE[c] = 30 + i));
[...'zxcvbnm'].forEach((c, i) => (EVCODE[c] = 44 + i));
[...'1234567890'].forEach((c, i) => (EVCODE[c] = 2 + i));
for (let i = 1; i <= 10; i++) EVCODE[`f${i}`] = 58 + i;
Object.assign(EVCODE, { f11: 87, f12: 88 });
/** "ctrl+alt+t" → ["29:1","56:1","20:1","20:0","56:0","29:0"], or null for an unknown key. */
export function evKeys(k) {
  const codes = xKeys(k).split('+').map((p) => EVCODE[p.toLowerCase()]);
  if (codes.some((c) => c == null)) return null;
  return [...codes.map((c) => `${c}:1`), ...codes.reverse().map((c) => `${c}:0`)];
}

/** display: an X display of its own (":99", the worker's Xvfb); the tools run there instead of on yours. */
export function createDesktop({ kind = backend(), display = null, dir = null, run = display ? (c, a, ms) => exec(c, a, ms, { ...process.env, DISPLAY: display }) : exec } = {}) {
  if (display) kind = 'x11';
  const shot = dir || homeFile('screen');
  const file = join(shot, 'control.jpg');
  const tools = { x11: ['xdotool', 'import'], mac: ['cliclick'], wayland: ['ydotool', 'convert'] }[kind] || [];
  // Wayland: grim on wlroots compositors, gnome-screenshot on GNOME; the full-size capture gives the screen size
  const raw = join(shot, 'control-raw.png');
  const grab = async () => {
    mkdirSync(shot, { recursive: true, mode: 0o700 });
    for (const [cmd, args] of [['grim', [raw]], ['gnome-screenshot', ['-f', raw]], ['spectacle', ['-b', '-n', '-f', '-o', raw]]]) if ((await run(cmd, args, 8000)).ok && existsSync(raw)) return raw;
    return null;
  };
  return {
    kind,
    /** null when it can work here, else what is missing. */
    async missing() {
      if (!kind) return 'no desktop here';
      if (kind === 'wayland' && !(await run('sh', ['-c', 'command -v grim || command -v gnome-screenshot || command -v spectacle'])).ok) return 'grim';
      for (const t of tools) if (!(await run(kind === 'mac' ? 'which' : 'sh', kind === 'mac' ? [t] : ['-c', `command -v ${t}`])).ok) return t;
      return null;
    },
    async size() {
      if (kind === 'x11') {
        const m = (await run('xdotool', ['getdisplaygeometry'])).out.match(/(\d+)\s+(\d+)/);
        return m ? { w: +m[1], h: +m[2] } : null;
      }
      if (kind === 'mac') {
        const m = (await run('osascript', ['-e', 'tell application "Finder" to get bounds of window of desktop'])).out.match(/(-?\d+),\s*(-?\d+),\s*(\d+),\s*(\d+)/);
        return m ? { w: +m[3], h: +m[4] } : null;
      }
      if (kind === 'wayland') {
        const f = await grab();
        const d = f && imageSize(readFileSync(f));
        try {
          unlinkSync(raw);
        } catch {}
        return d || null;
      }
      return null;
    },
    async screenshot() {
      mkdirSync(shot, { recursive: true, mode: 0o700 });
      try {
        unlinkSync(file);
      } catch {}
      if (kind === 'x11') await run('import', ['-silent', '-window', 'root', '-resize', '1280x1280>', '-quality', '70', file], 8000);
      else if (kind === 'mac') {
        await run('screencapture', ['-x', '-C', '-t', 'jpg', file], 8000);
        if (existsSync(file)) await run('sips', ['-Z', '1280', file], 8000);
      } else if (kind === 'wayland' && (await grab())) {
        await run('convert', [raw, '-resize', '1280x1280>', '-quality', '70', file], 8000);
        try {
          unlinkSync(raw);
        } catch {}
      }
      return existsSync(file) ? file : null;
    },
    drop() {
      try {
        unlinkSync(file);
      } catch {}
    },
    async mouse() {
      if (kind === 'x11') {
        const m = (await run('xdotool', ['getmouselocation'])).out.match(/x:(\d+)\s+y:(\d+)/);
        return m ? { x: +m[1], y: +m[2] } : null;
      }
      if (kind === 'mac') {
        const m = (await run('cliclick', ['p:.'])).out.match(/(\d+),(\d+)/);
        return m ? { x: +m[1], y: +m[2] } : null;
      }
      return null;
    },
    async activeApp() {
      if (kind === 'x11') {
        // no window manager (its own screen): the window under the mouse
        const id = (await run('xdotool', ['getactivewindow'])).out || (await run('xdotool', ['getmouselocation', '--shell'])).out.match(/WINDOW=(\d+)/)?.[1];
        if (!id) return '';
        const [t, c] = await Promise.all([run('xdotool', ['getwindowname', id]), run('xprop', ['-id', id, 'WM_CLASS'])]);
        return `${c.out.match(/"([^"]*)"\s*$/)?.[1] || ''} — ${t.out}`.slice(0, 200);
      }
      if (kind === 'mac') return (await run('osascript', ['-e', 'tell application "System Events" to get name of first process whose frontmost is true'])).out;
      // Wayland does not say which window has focus: assume a terminal, so Enter always asks first
      if (kind === 'wayland') return 'unknown window (Wayland: treated as a terminal)';
      return '';
    },
    /** Runs one action (screen pixels). → { ok, err } */
    async act(a) {
      if (kind === 'x11') {
        const xy = (p) => ['mousemove', String(p.x), String(p.y), 'sleep', '0.05'];
        if (a.type === 'move') return run('xdotool', xy(a));
        if (a.type === 'click') return run('xdotool', [...xy(a), 'click', ...(a.double ? ['--repeat', '2', '--delay', '80'] : []), BTN[a.button]]);
        if (a.type === 'drag') return run('xdotool', [...xy(a), 'mousedown', '1', 'sleep', '0.15', ...xy(a.to), 'sleep', '0.15', 'mouseup', '1']);
        if (a.type === 'scroll') {
          const b = { up: '4', down: '5', left: '6', right: '7' }[a.dir];
          return run('xdotool', [...(a.x != null ? xy(a) : []), 'click', '--repeat', String(a.amount), '--delay', '40', b]);
        }
        if (a.type === 'type') return run('xdotool', ['type', '--delay', '12', '--', a.text], 60000);
        if (a.type === 'key') return run('xdotool', ['key', '--clearmodifiers', '--', xKeys(a.keys)]);
      }
      if (kind === 'mac') {
        const xy = (p) => `${p.x},${p.y}`;
        if (a.type === 'move') return run('cliclick', [`m:${xy(a)}`]);
        if (a.type === 'click') return run('cliclick', [`${a.button === 'right' ? 'rc' : a.double ? 'dc' : 'c'}:${xy(a)}`]);
        if (a.type === 'drag') return run('cliclick', [`dd:${xy(a)}`, `du:${xy(a.to)}`]);
        if (a.type === 'type') return run('cliclick', [`t:${a.text}`], 60000);
        if (a.type === 'key') {
          const parts = a.keys.toLowerCase().split('+');
          const mods = parts.slice(0, -1).map((m) => ({ ctrl: 'ctrl', control: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', cmd: 'cmd', super: 'cmd', meta: 'cmd' })[m]).filter(Boolean);
          const k = parts.at(-1);
          const named = { enter: 'return', return: 'return', esc: 'esc', escape: 'esc', tab: 'tab', backspace: 'delete', delete: 'fwd-delete', space: 'space', up: 'arrow-up', down: 'arrow-down', left: 'arrow-left', right: 'arrow-right', home: 'home', end: 'end', pageup: 'page-up', pagedown: 'page-down' }[k];
          const press = named ? `kp:${named}` : `t:${k}`;
          return run('cliclick', mods.length ? [`kd:${mods.join(',')}`, press, `ku:${mods.join(',')}`] : [press]);
        }
        if (a.type === 'scroll') return { ok: false, err: 'scroll is not supported on macOS yet: use keys (Page_Down, space)' };
      }
      if (kind === 'wayland') {
        // ydotool ≥1.0 (ydotoold running, /dev/uinput): absolute moves, button codes 0xC0 = left down+up
        const xy = (p) => ['mousemove', '--absolute', '-x', String(p.x), '-y', String(p.y)];
        const BT = { left: 0, right: 1, middle: 2 };
        const yd = (args, ms) => run('ydotool', args, ms);
        if (a.type === 'move') return yd(xy(a));
        if (a.type === 'click') {
          await yd(xy(a));
          return yd(['click', ...(a.double ? ['-r', '2', '-D', '80'] : []), `0x${(0xc0 + BT[a.button]).toString(16)}`]);
        }
        if (a.type === 'drag') {
          await yd(xy(a));
          await yd(['click', '0x40']);
          await yd(xy(a.to));
          return yd(['click', '0x80']);
        }
        if (a.type === 'scroll') {
          if (a.x != null) await yd(xy(a));
          const n = a.amount * (a.dir === 'up' || a.dir === 'left' ? 1 : -1);
          return yd(['mousemove', '-w', ...(a.dir === 'left' || a.dir === 'right' ? ['-x', String(n), '-y', '0'] : ['-x', '0', '-y', String(n)])]);
        }
        if (a.type === 'type') return yd(['type', '-d', '12', '--', a.text], 60000);
        if (a.type === 'key') {
          const codes = evKeys(a.keys);
          return codes ? yd(['key', ...codes]) : { ok: false, err: `unknown key on Wayland: ${a.keys}` };
        }
      }
      return { ok: false, err: `${a.type}: not supported on ${kind}` };
    },
  };
}

const SYSTEM = (name, lang, hint = '') => `You are ${name}, a little desktop pet that is now using your human's computer for them, like a careful assistant with a mouse and keyboard.
Each turn you get a screenshot of the whole screen (its size is given) and what you did so far. Answer with ONE action as JSON, nothing else:
{"action":"click","x":0,"y":0,"button":"left|right|middle","double":false,"say":"…"}
{"action":"move","x":0,"y":0,"say":"…"}
{"action":"drag","x":0,"y":0,"to_x":0,"to_y":0,"say":"…"}
{"action":"type","text":"…","say":"…"}          (types into the focused field; "\\n" = Enter)
{"action":"key","keys":"ctrl+alt+t","say":"…"}  (xdotool names: Return, Escape, Tab, BackSpace, super, ctrl+l, alt+F4…)
{"action":"scroll","x":0,"y":0,"dir":"down|up","amount":3,"say":"…"}
{"action":"open","url":"https://…","say":"…"}   (opens it in the default browser)
{"action":"wait","seconds":1,"say":"…"}
{"action":"done","say":"what you did, for your human"}
{"action":"ask","say":"a question when you are stuck or need them (a login, a password, a choice)"}
Rules: x,y are pixels IN THE SCREENSHOT. Click the center of things. After a click or typing, check the next screenshot before going on.
The small cute creature on the screen is you: never click it. Never type passwords, keys or payment details, never buy or send money, never delete files or send messages on their behalf unless the goal says so exactly: "ask" instead.
Keep "say" to a few words in ${lang} (it shows in your bubble). Finish with "done" as soon as the goal is reached.${hint ? `\n${hint}` : ''}`;

/**
 * One goal at a time. brain: needs vision (createBrain → .vision). confirm(text) → Promise<boolean>.
 * enterFree() → true: Enter in a terminal doesn't ask (config.control.enterFree); destructive text still does.
 * onStep({ step, action, point, say }) is called before each action (point in screen pixels, to walk there;
 * null when it works somewhere else: its own screen, a browser tab).
 * run(goal, { desktop }) works on another desktop for that goal: one with start()/close() is opened and closed
 * around it, its hint goes to the brain and its openUrl() handles "open" (mpx.mjs, ownscreen.mjs, webdesk.mjs).
 */
export function createControl({ brain, desktop = createDesktop(), name = 'ot', lang = () => 'en', maxSteps = () => 25, enterFree = () => false, confirm = async () => false, onStep = () => {}, openUrl = null, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let job = null; // { goal, step, stop, history }

  async function run(goal, { desktop: d = desktop } = {}) {
    const desktop = d;
    goal = String(goal || '').trim().slice(0, 600);
    if (!goal) return { ok: false, error: 'goal' };
    if (job) return { ok: false, error: 'busy', goal: job.goal };
    if (!brain.vision) return { ok: false, error: 'no_vision' };
    const miss = await desktop.missing();
    if (miss) return { ok: false, error: miss === 'wayland' ? 'wayland' : 'missing', missing: miss };
    const me = (job = { goal, step: 0, stop: false, history: [] });
    const limit = Math.max(1, Math.min(CONTROL_MAX_STEPS, Number(maxSteps()) || 25));
    let left = null; // where it left the mouse: if it moved, you took over
    let result = { ok: false, error: 'steps', said: '' };
    let opened = false;
    try {
      if (desktop.start) {
        const s = await desktop.start();
        if (!s.ok) return (result = { ok: false, error: 'missing', missing: s.err || '?' });
        opened = true;
      }
      const screen = await desktop.size();
      if (!screen) return (result = { ok: false, error: 'screen' });
      for (; me.step < limit; me.step++) {
        if (me.stop) return (result = { ok: false, error: 'stopped' });
        if (left) {
          const m = await desktop.mouse();
          if (m && Math.hypot(m.x - left.x, m.y - left.y) > 40) return (result = { ok: false, error: 'taken' });
        }
        const f = await desktop.screenshot();
        if (!f) return (result = { ok: false, error: 'screenshot' });
        const img = imageSize(readFileSync(f)) || { w: screen.w, h: screen.h };
        const scale = img.w / screen.w;
        const app = await desktop.activeApp();
        const past = me.history.slice(-12).map((h, i) => `${i + 1}. ${h}`).join('\n');
        let raw = '';
        try {
          raw = await brain.think({
            purpose: 'control',
            system: SYSTEM(name, lang(), desktop.hint),
            messages: [{ role: 'user', content: `Goal: «${goal}»\nScreenshot: ${img.w}x${img.h} px (file ${f}). Focused window: ${app || '?'}\nStep ${me.step + 1} of ${limit}. Done so far:\n${past || '(nothing yet)'}\n\nYour next action (JSON):` }],
            files: [f],
            timeoutMs: 90000,
            raw: true,
          });
        } finally {
          desktop.drop();
        }
        if (me.stop) return (result = { ok: false, error: 'stopped' });
        const a = parseControl(raw, img);
        if (a.error) {
          me.history.push(`(invalid answer: ${a.error})`);
          log(`control: ${a.error}`);
          continue;
        }
        if (a.type === 'done') return (result = { ok: true, said: a.say });
        if (a.type === 'ask') return (result = { ok: false, error: 'ask', said: a.say });
        const real = { ...a, ...toScreen(a.x != null ? a : null, scale), ...(a.to ? { to: toScreen(a.to, scale) } : {}) };
        onStep({ step: me.step + 1, action: real, point: real.x != null && desktop.onScreen !== false ? { x: real.x, y: real.y } : null, say: a.say });
        if (a.type === 'type' && SECRET.test(a.text)) {
          me.history.push('type: refused (looks like a secret)');
          continue;
        }
        let why = risk(a, app);
        if (why === 'enter' && enterFree() === true) why = null; // the owner's setting; 'danger' always asks
        if (why && !(await confirm(why === 'danger' ? `${name} wants to type: ${a.text.slice(0, 200)}` : `${name} wants to press Enter in ${app.slice(0, 60)}${a.text ? `: ${a.text.slice(0, 160)}` : ''}`, why))) return (result = { ok: false, error: 'rejected' });
        if (me.stop) return (result = { ok: false, error: 'stopped' });
        let r;
        if (a.type === 'wait') (await sleep(a.seconds * 1000)), (r = { ok: true });
        else if (a.type === 'open') r = desktop.openUrl ? await desktop.openUrl(a.url) : openUrl ? (openUrl(a.url), { ok: true }) : await desktop.act(a);
        else r = await desktop.act(real);
        me.history.push(`${describe(a)}${r.ok ? '' : ` → failed: ${String(r.err).slice(0, 120)}`}`);
        if (['click', 'move', 'drag', 'scroll'].includes(a.type) && r.ok) left = (await desktop.mouse()) || (real.to ?? real);
        await sleep(a.type === 'open' ? 1800 : a.type === 'key' || a.type === 'click' ? 700 : 350); // let the screen catch up
      }
      return result;
    } catch (e) {
      log(`control: ${e.message}`);
      return (result = { ok: false, error: 'error', said: e.message });
    } finally {
      if (opened) await Promise.resolve(desktop.close?.()).catch(() => {});
      result.steps = me.step;
      result.log = me.history.slice(-30);
      if (job === me) job = null;
      log(`control: ${result.ok ? 'done' : result.error} after ${me.step} steps — ${goal.slice(0, 80)}`);
    }
  }

  return {
    run,
    /** Ends the goal running now at its next step. */
    stop() {
      if (!job) return false;
      job.stop = true;
      return true;
    },
    get status() {
      return job ? { goal: job.goal, step: job.step, last: job.history.at(-1) || '' } : null;
    },
  };
}

function describe(a) {
  if (a.type === 'click') return `${a.double ? 'double-' : ''}${a.button} click at ${a.x},${a.y}`;
  if (a.type === 'move') return `move to ${a.x},${a.y}`;
  if (a.type === 'drag') return `drag ${a.x},${a.y} → ${a.to.x},${a.to.y}`;
  if (a.type === 'type') return `type «${a.text.slice(0, 80)}»`;
  if (a.type === 'key') return `key ${a.keys}`;
  if (a.type === 'scroll') return `scroll ${a.dir} ×${a.amount}`;
  if (a.type === 'open') return `open ${a.url}`;
  return `wait ${a.seconds}s`;
}
