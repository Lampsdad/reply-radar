const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const manifest = require('../manifest.json');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

for (const namespace of ['chrome', 'browser']) {
  test(`${namespace}: settings persist and popup renders`, async () => {
    const db = { settings: { myHandle: 'portable', nicheKeywords: ['research'] }, replyLog: {}, onboarding: { done: true } };
    const calls = [];
    const api = {
      storage: { local: {
        async get() { return structuredClone(db); },
        async set(values) { Object.assign(db, structuredClone(values)); },
      } },
      runtime: {
        openOptionsPage() { calls.push('options'); },
        getURL(file) { return `moz-extension://test/${file}`; },
      },
      tabs: {
        create(options) { calls.push(options.url); },
      },
    };
    const elements = new Map();
    const element = (selector) => {
      if (!elements.has(selector)) elements.set(selector, {
        innerHTML: '', listeners: {}, dataset: {},
        querySelectorAll() { return []; },
        addEventListener(event, listener) { this.listeners[event] = listener; },
      });
      return elements.get(selector);
    };
    const context = vm.createContext({
      console,
      document: { querySelector: element, querySelectorAll() { return []; }, addEventListener() {} },
    });
    // Firefox exposes both namespaces. Accidentally using chrome must fail,
    // rather than pass because our mock returns promises from both APIs.
    if (namespace === 'browser') context.chrome = new Proxy({}, {
      get() { throw new Error('Must use Firefox promise API'); },
    });
    vm.runInContext('window = globalThis', context);
    for (const file of manifest.content_scripts[1].js.filter((file) => file.includes('/shared/'))) {
      vm.runInContext(read(file), context);
    }
    // Install the API only now, after the shared modules have loaded (as the popup and
    // options harnesses do), so this also checks that settings resolves it on use.
    context[namespace] = api;
    const settings = context.Clout.settings;
    assert.equal((await settings.load()).myHandle, 'portable');
    await settings.save({ dimThreshold: 40 });
    assert.equal(db.settings.dimThreshold, 40);
    assert.equal(db.settings.myHandle, 'portable');
    assert.deepEqual(Array.from(db.settings.nicheKeywords), ['research']);

    await vm.runInContext(read('src/popup/popup.js'), context);
    assert.match(element('#who').innerHTML, /@portable/);
    assert.match(element('#who').innerHTML, /followers/);
    element('#open-options').listeners.click();
    element('#open-targets').listeners.click({ preventDefault() {} });
    assert.deepEqual(calls, ['options', 'moz-extension://test/src/options/options.html#targets']);
  });

  test(`${namespace}: on a first run the popup shows only the import prompt`, async () => {
    const db = { settings: { myHandle: 'portable' }, replyLog: {} };
    const api = {
      storage: { local: { async get() { return structuredClone(db); }, async set(values) { Object.assign(db, structuredClone(values)); } } },
      runtime: { openOptionsPage() {}, getURL: (f) => f },
      tabs: { create() {} },
    };
    const el = () => ({ innerHTML: '', hidden: false, listeners: {}, dataset: {}, querySelectorAll() { return []; },
      addEventListener(event, listener) { this.listeners[event] = listener; } });
    const elements = new Map();
    const sections = [el(), el(), el()];
    let welcome = null;
    const context = vm.createContext({
      console,
      document: {
        querySelector(sel) {
          if (sel === 'header') return { after(node) { welcome = node; } };
          if (sel === '#welcome-skip' && welcome) return welcome.skip;
          if (!elements.has(sel)) elements.set(sel, el());
          return elements.get(sel);
        },
        querySelectorAll(sel) { return sel === 'body > section, body > footer' ? sections : []; },
        createElement() { const node = el(); node.skip = el(); return node; },
        addEventListener() {},
      },
      location: { reload() {} },
    });
    if (namespace === 'browser') context.chrome = new Proxy({}, { get() { throw new Error('Must use Firefox promise API'); } });
    vm.runInContext('window = globalThis', context);
    for (const file of manifest.content_scripts[1].js.filter((file) => file.includes('/shared/'))) vm.runInContext(read(file), context);
    context[namespace] = api;
    await vm.runInContext(read('src/popup/popup.js'), context);
    assert.ok(sections.every((s) => s.hidden), 'everything else waits');
    assert.equal(elements.get('#who').innerHTML, '@portable', 'no placeholder follower count before setup');
    assert.match(welcome.innerHTML, /Import from X/);
    assert.match(welcome.innerHTML, /href="https:\/\/x\.com\/home#rr-import=180"/);
    await welcome.skip.listeners.click();
    assert.deepEqual([db.onboarding.done, db.onboarding.how], [true, 'skipped']);
  });
}

/** background.js as the browser runs it: Firefox loads its scripts by the manifest, Chrome only this one. */
function background(namespace, db, { opened = [], sets = [], fail = false } = {}) {
  const on = {};
  const listen = (name) => ({ addListener(fn) { on[name] = fn; } });
  const c = vm.createContext({ navigator: { languages: ['de-DE', 'en'] }, setTimeout, [namespace]: {
    storage: { local: {
      async get() { return structuredClone(db); },
      async set(v) { if (fail) throw new Error('disk full'); sets.push(v); Object.assign(db, structuredClone(v)); },
    } },
    runtime: { getURL: (f) => f, onInstalled: listen('installed'), onMessage: listen('message') },
    tabs: { create({ url }) { opened.push(url); } },
  } });
  const scripts = manifest.background.scripts.slice(0, -1);
  if (namespace === 'chrome') c.importScripts = (...files) => { for (const f of files) vm.runInContext(read('src/' + f), c); };
  else for (const f of scripts) vm.runInContext(read(f), c);
  vm.runInContext(read('src/background.js'), c);
  const send = (message) => new Promise((resolve) => { if (on.message(message, {}, resolve) !== true) resolve('not for us'); });
  return { installed: (reason) => on.installed({ reason }), send };
}

test('an update marks a first import that was running as cut off, and leaves finished setups alone', async () => {
  const run = async (reason, onboarding) => {
    const db = { onboarding };
    const opened = [];
    await background('chrome', db, { opened }).installed(reason);
    return { db, opened };
  };
  const cut = await run('update', { done: false, how: 'importing', at: 5 });
  assert.deepEqual(cut.db.onboarding, { done: false, how: 'importing', at: 0 });
  assert.deepEqual(cut.opened, []);
  const done = { done: true, how: 'imported', at: 5 };
  assert.deepEqual((await run('update', done)).db, { onboarding: done });
  const fresh = await run('install');
  assert.deepEqual([fresh.db.settings, fresh.opened.length], [{ languages: ['de', 'en'] }, 1]);
});

for (const namespace of ['chrome', 'browser']) {
  test(`${namespace}: the background stores what an X page asks it to, and says when it couldn't`, async () => {
    const db = { settings: { myHandle: 'portable', dimThreshold: 30 } };
    const sets = [];
    const bg = background(namespace, db, { sets });
    assert.equal(await bg.send({ putAside: { 'late:a:1': { op: 'vote' } } }), true);
    assert.deepEqual(db['late:a:1'], { op: 'vote' });
    // Two patches at the same time, as from two tabs.
    assert.deepEqual(await Promise.all([bg.send({ saveSettings: { dimThreshold: 40 } }), bg.send({ saveSettings: { favoriteAuthors: ['someone'] } })]), [true, true]);
    assert.deepEqual([db.settings.myHandle, db.settings.dimThreshold, [...db.settings.favoriteAuthors]], ['portable', 40, ['someone']]);
    // Two favorites that were waiting for the background to start: the first alone is never stored, the page shows both already.
    sets.length = 0;
    await Promise.all([bg.send({ saveSettings: { favoriteAuthors: ['a'] } }), bg.send({ saveSettings: { favoriteAuthors: ['a', 'b'] } })]);
    assert.deepEqual(sets.map((v) => [...v.settings.favoriteAuthors]), [['a', 'b']]);
    await bg.send({ saveSettings: { favoriteAuthors: [] } });
    assert.equal(db.settings.favoriteAuthors.length, 0);
    for (const other of [null, {}, { toString: 1 }, { somethingElse: 1 }]) assert.equal(await bg.send(other), 'not for us');
    assert.equal(await background(namespace, {}, { fail: true }).send({ putAside: { 'late:a:1': {} } }), false);
  });
}
