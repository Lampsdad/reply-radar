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

test('an update marks a first import that was running as cut off, and leaves finished setups alone', async () => {
  const run = async (reason, onboarding) => {
    const db = { onboarding };
    let installed;
    const opened = [];
    const c = vm.createContext({ navigator: { languages: ['de-DE', 'en'] }, chrome: {
      storage: { local: { async get() { return structuredClone(db); }, async set(v) { Object.assign(db, structuredClone(v)); } } },
      runtime: { getURL: (f) => f, onInstalled: { addListener(fn) { installed = fn; } } },
      tabs: { create({ url }) { opened.push(url); } },
    } });
    vm.runInContext(read('src/background.js'), c);
    await installed({ reason });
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
