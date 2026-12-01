/**
 * control.target = "screen": the ot works on a screen of its own, a window on yours (Xephyr, a nested X server),
 * so your mouse, keyboard and windows are never touched. Same computer, same user, same files; an empty desktop
 * with a window manager (openbox/metacity if there is one), a terminal and, for the web, a browser with its own
 * profile in ~/.7ots/own-screen (not logged in to your accounts: for those, the web through your Chrome).
 *
 * It stays up between tasks (you can watch it and use it too) and closes with the pet; if you close its
 * window, the next task opens it again.
 */
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDesktop } from './control.mjs';
import { homeFile } from './paths.mjs';

const has = (t) => new Promise((r) => execFile('sh', ['-c', `command -v ${t}`], (e) => r(!e)));
const first = async (list) => {
  for (const t of list) if (await has(t)) return t;
  return null;
};
const W = 1280;
const H = 800;

export function createOwnScreen({ name = 'ot', log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let display = null;
  let procs = [];
  let browser = null;
  let desktop = null;
  const home = homeFile('own-screen');
  const up = () => display && procs[0] && procs[0].exitCode == null && !procs[0].killed;
  const launch = (cmd, args, env = {}) => {
    // a process group of its own: stop() takes the browser's and the terminal's helpers with it
    const e = { ...process.env, DISPLAY: display, ...env };
    for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
    const c = spawn(cmd, args, { stdio: 'ignore', detached: true, env: e });
    c.on('error', (e) => log(`own screen: ${cmd}: ${e.message}`));
    procs.push(c);
    return c;
  };

  async function start() {
    if (up()) return { ok: true };
    stop();
    if (!(await has('Xephyr'))) return { ok: false, err: 'Xephyr' };
    let n = 20;
    while (n < 200 && (existsSync(`/tmp/.X11-unix/X${n}`) || existsSync(`/tmp/.X${n}-lock`))) n++;
    display = `:${n}`;
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const x = spawn('Xephyr', [display, '-screen', `${W}x${H}`, '-title', `${name} · 7ots`, '-no-host-grab', '-nolisten', 'tcp'], { stdio: 'ignore', env: process.env });
    x.on('error', (e) => log(`own screen: Xephyr: ${e.message}`));
    procs = [x];
    for (let i = 0; i < 50 && !existsSync(`/tmp/.X11-unix/X${n}`); i++) await sleep(100);
    if (!existsSync(`/tmp/.X11-unix/X${n}`)) return stop(), { ok: false, err: 'Xephyr did not start' };
    const wm = await first(['openbox', 'metacity', 'xfwm4', 'fluxbox', 'icewm', 'twm']);
    if (wm) launch(wm, wm === 'metacity' ? ['--replace'] : []);
    // gnome-terminal is a D-Bus service: in a bus of its own it opens here, not on your screen
    const term = await first(['xterm', 'kitty', 'alacritty', 'xfce4-terminal', 'lxterminal', 'konsole', 'tilix', 'gnome-terminal']);
    if (term === 'gnome-terminal' && (await has('dbus-run-session'))) {
      // a bus that only knows gnome-terminal: on a full session bus its server waits ~25 s for the desktop portal and
      // the window never shows; and without GNOME_TERMINAL_* it won't try to reach the terminal you run 7ots from
      const svc = join(home, 'dbus');
      mkdirSync(svc, { recursive: true, mode: 0o700 });
      const unit = ['/usr/share/dbus-1/services/org.gnome.Terminal.service', '/usr/local/share/dbus-1/services/org.gnome.Terminal.service'].find(existsSync);
      if (unit) copyFileSync(unit, join(svc, 'org.gnome.Terminal.service'));
      const conf = join(home, 'bus.conf');
      const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      writeFileSync(conf, `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen><servicedir>${esc(svc)}</servicedir>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>\n`, { mode: 0o600 });
      launch('dbus-run-session', [...(unit ? [`--config-file=${conf}`] : []), '--', 'gnome-terminal', '--wait'], { GNOME_TERMINAL_SCREEN: undefined, GNOME_TERMINAL_SERVICE: undefined, NO_AT_BRIDGE: '1', GTK_USE_PORTAL: '0' });
    }
    else if (term) launch(term, []);
    desktop = createDesktop({ display, dir: join(home, 'shots') });
    log(`own screen: ${display}${wm ? ` + ${wm}` : ''}${term ? ` + ${term}` : ''}`);
    await sleep(1200);
    return { ok: true };
  }

  function stop() {
    for (const c of procs.reverse()) {
      try {
        if (c.pid && c.spawnargs[0] !== 'Xephyr') process.kill(-c.pid, 'SIGTERM');
        else c.kill();
      } catch {}
    }
    procs = [];
    browser = null;
  }

  /** The web on its screen: Chrome/Chromium (or Firefox) with a profile of its own, at the size of the screen. */
  async function openUrl(url) {
    if (!up()) return { ok: false, err: 'screen not open' };
    const b = browser || (browser = await first(['google-chrome', 'chromium', 'chromium-browser', 'brave-browser', 'firefox']));
    if (!b) return { ok: false, err: 'no browser installed' };
    if (b === 'firefox') launch(b, ['--no-remote', '--profile', join(home, 'firefox'), '--new-tab', url]);
    else launch(b, [`--user-data-dir=${join(home, b)}`, '--no-first-run', '--no-default-browser-check', '--window-position=0,0', `--window-size=${W},${H}`, url]);
    if (b === 'firefox') mkdirSync(join(home, 'firefox'), { recursive: true, mode: 0o700 });
    return { ok: true };
  }

  const need = () => desktop || createDesktop({ display: ':0' });
  return {
    get display() {
      return up() ? display : null;
    },
    /** A desktop for control.mjs (start() before using it). */
    desktop: {
      kind: 'screen',
      onScreen: false,
      hint: `This is YOUR OWN screen (${W}x${H}), a window on your human's computer: same files and user, but nobody else uses its mouse. A terminal is open on it; use "open" for web pages (a browser of yours, not logged in to their accounts).`,
      start,
      close: async () => {}, // stays open between tasks
      async missing() {
        if (process.platform !== 'linux') return 'Linux';
        if (!(await has('Xephyr'))) return 'Xephyr';
        for (const t of ['xdotool', 'import']) if (!(await has(t))) return t;
        return null;
      },
      size: () => need().size(),
      screenshot: () => need().screenshot(),
      drop: () => need().drop(),
      mouse: () => need().mouse(),
      activeApp: () => need().activeApp(),
      act: (a) => (a.type === 'open' ? openUrl(a.url) : need().act(a)),
      openUrl,
    },
    stop,
  };
}
