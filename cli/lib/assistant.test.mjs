/**
 * BUG-07 regression: reminders must fire onFire even when the Electron window
 * is hidden (backgroundThrottling: false) and the daemon is the only process
 * keeping the event loop alive.
 *
 * BUG-02 regression: help text in assistant.mjs and usage.ask in i18n.mjs must
 * NOT say "coming soon" / "muy pronto" / "em breve" for the screen feature —
 * the feature is live and users should be directed to Settings.
 *
 * BUG-13 regression: stop(then) in pet-server.mjs must ref its exit timer when
 * a restart callback is provided so the new daemon is always spawned; and
 * main.cjs must adopt a new daemon PID instead of quitting.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// ── BUG-07: Electron shell configuration ─────────────────────────────────────

test('BUG-07: main.cjs disables backgroundThrottling on the pet window', () => {
  const src = readFileSync(join(ROOT, 'cli/pet/electron/main.cjs'), 'utf8');
  // The pet window must NOT be throttled when hidden, so SSE reminder events are
  // processed immediately and TTS plays even if the user clicked "Hide".
  assert.ok(
    src.includes('backgroundThrottling: false'),
    'pet BrowserWindow must set backgroundThrottling: false',
  );
});

test('BUG-07: pet.html sends §7show to the shell when a reminder fires', () => {
  const src = readFileSync(join(ROOT, 'cli/pet/pet.html'), 'utf8');
  assert.ok(
    src.includes('m.reminder') && src.includes('§7show'),
    'pet.html must send §7show console message on reminder so the hidden window reappears',
  );
});

test('BUG-07: main.cjs handles §7show by calling show() on the hidden window', () => {
  const src = readFileSync(join(ROOT, 'cli/pet/electron/main.cjs'), 'utf8');
  // The source stores it as the §7 Unicode escape (§ = U+00A7, then '7').
  assert.ok(
    (src.includes("'§7show'") || src.includes("'\\u00a77show'")) && src.includes('show()'),
    'main.cjs must handle §7show and call show() to un-hide the window',
  );
});

// ── BUG-07: Assistant reminder-timer fires past-due reminders ─────────────────

test('BUG-07: past-due reminder fires onFire within one interval tick', async (t) => {
  // MockTimers replaces setInterval globally; clearInterval is not a separate mock API.
  t.mock.timers.enable({ apis: ['setInterval'] });

  // SEVENOTS_HOME must be set before paths.mjs is evaluated; since it was already
  // imported above, patch via a temp dir written to the real ~/.7ots path only if
  // needed — or write to a unique temp location and import assistant freshly.
  // Simplest: write the reminder to the real home dir with a unique id and clean up.
  const { HOME, ensureHome } = await import('./paths.mjs');
  ensureHome();
  const remFile = join(HOME, 'reminders.json');
  let original;
  try { original = readFileSync(remFile, 'utf8'); } catch { original = null; }

  const rem = { id: 'bug07-test', at: Date.now() - 500, text: 'check email', done: false };
  const existing = original ? JSON.parse(original) : [];
  writeFileSync(remFile, JSON.stringify([...existing, rem]));

  const { createAssistant } = await import('./assistant.mjs');

  let fired = null;
  const a = createAssistant({
    brain: { kind: 'mock', think: async () => '' },
    system: () => '',
    lang: 'en',
    name: 'TestPet',
    onFire: (r, line) => { if (r.id === 'bug07-test') fired = { r, line }; },
    access: () => ({ notify: false, open: false }), // skip OS notification in test
  });

  // The interval is 5 000 ms; tick past it once.
  t.mock.timers.tick(5001);
  a.stop();

  // Restore original reminders.json
  if (original === null) {
    try { rmSync(remFile); } catch {}
  } else {
    writeFileSync(remFile, original);
  }

  assert.ok(fired, 'onFire should have been called for the past-due reminder');
  assert.equal(fired.r.id, 'bug07-test', 'correct reminder was fired');
  assert.match(fired.line, /check email/i, 'fire line contains reminder text');
});

// ── BUG-02: no "coming soon" for screen feature ───────────────────────────────

test('BUG-02: assistant.mjs help text does not say "coming soon" for screen', () => {
  const src = readFileSync(join(ROOT, 'cli/lib/assistant.mjs'), 'utf8');
  // Extract all three help strings (EN / ES / PT) — they appear as `help: '...'` entries in the T object.
  const helpStrings = [...src.matchAll(/\bhelp:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(helpStrings.length >= 3, 'expected EN + ES + PT help strings in assistant.mjs');
  for (const s of helpStrings) {
    assert.ok(
      !/coming soon|muy pronto|em breve/i.test(s),
      `assistant.mjs help string says "coming soon": ${s.slice(0, 120)}`,
    );
  }
});

test('BUG-02: i18n.mjs usage.ask does not say "coming soon" for screen or processes', () => {
  const src = readFileSync(join(ROOT, 'cli/lib/i18n.mjs'), 'utf8');
  const usageAskStrings = [...src.matchAll(/'usage\.ask':\s*'([^']+(?:\\'[^']+)*)'/g)].map((m) =>
    m[1],
  );
  assert.ok(usageAskStrings.length >= 3, 'expected EN + ES + PT usage.ask strings in i18n.mjs');
  for (const s of usageAskStrings) {
    assert.ok(
      !/coming soon|muy pronto|em breve/i.test(s),
      `i18n.mjs usage.ask says "coming soon": ${s.slice(0, 120)}`,
    );
  }
});

// ── BUG-13: stop() refs timer on restart; shell adopts new PID ────────────────

test('BUG-13: pet-server.mjs stop() only unref()s timer when there is no callback', () => {
  const src = readFileSync(join(ROOT, 'cli/lib/pet-server.mjs'), 'utf8');
  // The fix: `const _t = setTimeout(...); if (!then) _t.unref();`
  // The broken form was: `setTimeout(...).unref()` unconditionally.
  assert.ok(
    src.includes('if (!then) _t.unref()'),
    "stop() must unref timer only when there is no callback (restart path keeps it ref'd)",
  );
  assert.ok(
    !src.match(/setTimeout\([^)]+\)\.unref\(\)/),
    'stop() must not unconditionally unref the exit timer',
  );
});

test('BUG-13: main.cjs adopts a new daemon PID instead of quitting', () => {
  const src = readFileSync(join(ROOT, 'cli/pet/electron/main.cjs'), 'utf8');
  // The fix: `if (h.pid !== pid) pid = h.pid;`  (always adopt)
  // The broken form was: `if (h.pid !== pid) process.env.SEVENOTS_PET_APP ? (pid = h.pid) : app.quit();`
  assert.ok(
    src.includes('if (h.pid !== pid) pid = h.pid'),
    'health check must adopt a new daemon PID in all modes, not quit',
  );
  assert.ok(
    !src.includes('app.quit()') || !src.match(/h\.pid !== pid[\s\S]{0,60}app\.quit\(\)/),
    'health check must not quit when daemon PID changes',
  );
});

