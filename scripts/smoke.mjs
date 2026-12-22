// Fresh-install smoke test: what a brand-new user gets from the built Firefox ZIP.
//
// Starts headless Firefox on an empty profile whose browser languages are German and French, installs
// dist/reply-radar-firefox-<version>.zip over WebDriver BiDi, and checks that:
//   - installing opens the welcome page and saves the browser's languages (de, fr), and nothing else;
//   - the popup and every view of the insights page render with no data, without "undefined", "NaN"
//     or "[object Object]" in their text;
//   - "Start without importing" finishes setup;
//   - no page logs an error or a warning.
// It never visits X and needs no account.
//
// Needs Node 22+ (for its built-in WebSocket) and Firefox 140+. Build the ZIP first:
//   python3 scripts/package.py && node scripts/smoke.mjs
// Set FIREFOX to the browser's path if `firefox` isn't on PATH. Screenshots of each page go to
// dist/smoke/ when SMOKE_SHOTS=1.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const ZIP = path.join(ROOT, 'dist', `reply-radar-firefox-${manifest.version}.zip`);
const ADDON_ID = manifest.browser_specific_settings.gecko.id;
const UUID = '0e2e0e2e-1111-4222-8333-944455556666'; // pinned so the test knows the moz-extension:// address
const BASE = `moz-extension://${UUID}/`;
// Inside the home folder: a snap-packaged Firefox can't read profiles under /tmp.
const PROFILE = path.join(ROOT, 'dist', 'smoke-profile');
const SHOTS = path.join(ROOT, 'dist', 'smoke');
const PORT = 9300 + Math.floor(Math.random() * 600);
const BAD_TEXT = /\b(undefined|NaN|\[object Object\])\b/;
const PAGES = [
  ['popup', 'src/popup/popup.html'],
  ['replies', 'src/options/options.html#replies'],
  ['coaching', 'src/options/options.html#coaching'],
  ['posts', 'src/options/options.html#posts'],
  ['targets', 'src/options/options.html#targets'],
  ['learning', 'src/options/options.html#learning'],
  ['settings', 'src/options/options.html#settings'],
];

if (typeof WebSocket !== 'function') {
  console.error('The smoke test needs Node 22 or newer (for its built-in WebSocket).');
  process.exit(2);
}
if (!fs.existsSync(ZIP)) {
  console.error(`${path.relative(ROOT, ZIP)} is missing: run python3 scripts/package.py first.`);
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};

fs.rmSync(PROFILE, { recursive: true, force: true });
fs.mkdirSync(PROFILE, { recursive: true });
fs.writeFileSync(path.join(PROFILE, 'user.js'), [
  `user_pref("extensions.webextensions.uuids", ${JSON.stringify(JSON.stringify({ [ADDON_ID]: UUID }))});`,
  'user_pref("intl.accept_languages", "de-DE, fr");',
  'user_pref("browser.shell.checkDefaultBrowser", false);',
  '',
].join('\n'));
if (process.env.SMOKE_SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const firefox = spawn(process.env.FIREFOX || 'firefox',
  ['--headless', '--no-remote', '--profile', PROFILE, '--remote-debugging-port', String(PORT), 'about:blank'],
  { env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' }, stdio: 'ignore' });
let ws;

async function connect() {
  for (let i = 0; i < 120; i++) {
    try {
      const sock = new WebSocket(`ws://127.0.0.1:${PORT}/session`);
      await new Promise((res, rej) => { sock.onopen = res; sock.onerror = rej; });
      return sock;
    } catch (_) { await sleep(500); }
  }
  throw new Error('Firefox did not open its remote-debugging port');
}

async function main() {
  ws = await connect();
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      if (m.type === 'error') p.rej(new Error(`${m.error}: ${m.message}`)); else p.res(m.result);
    } else if (m.method === 'log.entryAdded') logs.push(m.params);
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const i = ++id;
    pending.set(i, { res, rej });
    ws.send(JSON.stringify({ id: i, method, params }));
  });

  await send('session.new', { capabilities: {} });
  await send('session.subscribe', { events: ['log.entryAdded'] });
  const installed = await send('webExtension.install', { extensionData: { type: 'archivePath', path: ZIP } });
  check('installs from the release ZIP', installed.extension === ADDON_ID, installed.extension);

  let tree;
  // Firefox holds back an extension's background script until its own start-up is over: seconds on a busy machine.
  for (let i = 0; i < 80; i++) {
    await sleep(500);
    tree = await send('browsingContext.getTree', {});
    if (tree.contexts.some((c) => c.url.startsWith(BASE) && c.url.endsWith('#welcome'))) break;
  }
  const welcome = tree.contexts.find((c) => c.url.startsWith(BASE));
  check('opens the welcome page on install', !!welcome, welcome?.url.slice(BASE.length));
  const ctx = (welcome || tree.contexts[0]).context;

  const run = async (expression) => {
    const r = await send('script.evaluate', { expression, target: { context: ctx }, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'script error');
    return r.result.value;
  };
  const storage = async () => JSON.parse(await run('browser.storage.local.get(null).then((o) => JSON.stringify(o))'));
  const go = async (url) => {
    await send('browsingContext.navigate', { context: ctx, url, wait: 'complete' });
    await sleep(1200); // the pages fill themselves in from storage after load
  };

  if (welcome) {
    await sleep(1000);
    const saved = await storage();
    const langs = saved.settings?.languages;
    check('saves the browser\'s languages', JSON.stringify(langs) === '["de","fr"]', JSON.stringify(langs));
    check('starts with no handle, keywords or data', Object.keys(saved).join() === 'settings' && Object.keys(saved.settings).join() === 'languages',
      Object.keys(saved).join(', '));
  }

  for (const [name, page] of PAGES) {
    await go(BASE + page);
    const text = String(await run('document.body.innerText'));
    const bad = text.split('\n').filter((line) => BAD_TEXT.test(line));
    check(`${name} renders with no data`, text.trim().length > 40 && bad.length === 0, bad.slice(0, 2).join(' | '));
    if (process.env.SMOKE_SHOTS) {
      const shot = await send('browsingContext.captureScreenshot', { context: ctx });
      fs.writeFileSync(path.join(SHOTS, `${name}.png`), Buffer.from(shot.data, 'base64'));
    }
  }

  await go(`${BASE}src/options/options.html#welcome`);
  const skipped = await run(`(async () => {
    const b = [...document.querySelectorAll('button')].find((e) => /start without importing/i.test(e.textContent));
    if (!b) return 'no Start without importing button';
    b.click();
    await new Promise((r) => setTimeout(r, 800));
    return JSON.stringify((await browser.storage.local.get('onboarding')).onboarding || null);
  })()`);
  check('"Start without importing" finishes setup', /"done":true/.test(skipped), skipped);

  const problems = logs.filter((l) => l.level === 'error' || l.level === 'warn');
  check('no errors or warnings logged', problems.length === 0, problems.slice(0, 3).map((l) => l.text).join(' | '));
  await send('session.end', {}).catch(() => {});
}

let failed = false;
try {
  await main();
} catch (e) {
  console.error('FAIL  smoke test stopped:', e.message);
  failed = true;
} finally {
  try { ws?.close(); } catch (_) { /* already closed */ }
  firefox.kill();
  await sleep(500);
  fs.rmSync(PROFILE, { recursive: true, force: true });
}
const failures = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failures} passed, ${failures} failed`);
process.exit(failed || failures ? 1 : 0);
