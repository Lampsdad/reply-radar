const nodeTest = require('node:test');
const assert = require('node:assert/strict');

// --- a fake browser: shared async chrome.storage with onChanged, Web Locks, document ---
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function makeBrowser(namespace) {
  const db = {};
  const listeners = [];
  const storage = {
    async get(keys) {
      await wait(5); // a slow read widens any race window
      const out = {};
      for (const k of [].concat(keys)) if (k in db) out[k] = JSON.parse(JSON.stringify(db[k]));
      return out;
    },
    async set(obj) {
      await wait(5);
      const changes = {};
      for (const [k, v] of Object.entries(obj)) {
        changes[k] = { newValue: JSON.parse(JSON.stringify(v)) };
        db[k] = JSON.parse(JSON.stringify(v));
      }
      setTimeout(() => listeners.forEach((fn) => fn(changes, 'local')));
    },
  };
  let lockChain = Promise.resolve();
  const locks = {
    request(name, options, fn) {
      if (options.steal) lockChain = Promise.resolve();
      const run = lockChain.then(() => fn());
      lockChain = run.catch(() => {});
      return run;
    },
  };
  return { db, storage, listeners, locks, namespace };
}

function loadStore(browser) {
  delete globalThis.browser;
  delete globalThis.chrome;
  globalThis[browser.namespace] = {
    runtime: { id: 'test' },
    storage: { local: browser.storage, onChanged: { addListener: (fn) => browser.listeners.push(fn) } },
  };
  if (browser.namespace === 'browser') globalThis.chrome = new Proxy({}, { get() { throw new Error('Must use Firefox promise API'); } });
  Object.defineProperty(globalThis, 'navigator', { value: { locks: browser.locks }, configurable: true });
  globalThis.document = { addEventListener() {}, visibilityState: 'visible' };
  const page = {};
  globalThis.addEventListener = (name, fn) => { page[name] = fn; };
  browser.page = page; // the last loaded tab's
  delete require.cache[require.resolve('../src/content/store.js')];
  require('../src/content/store.js');
  return globalThis.Clout.store;
}

/** A "tab": its own store instance wired to the shared storage's onChanged. */
function openTab(browser) {
  const { createStore } = loadStore(browser);
  const store = createStore({ defaults: { counts: { n: 0, ids: [] } }, defaultDelay: 1 });
  browser.listeners.push((changes) => store.applyChanges(changes));
  return store;
}

const inc = (id) => (v) => { v.n += 1; v.ids.push(id); };

for (const namespace of ['chrome', 'browser']) {
  const test = (name, fn) => nodeTest(`${namespace}: ${name}`, fn);

  test('deleting everything drops unsaved edits, also of a dataset that had nothing stored', async () => {
    const b = makeBrowser(namespace);
    const tab = openTab(b);
    await tab.load();
    tab.mutate('counts', inc('a1'));
    tab.forget(); // no change event names 'counts': it wasn't stored yet
    assert.deepEqual(tab.data.counts, { n: 0, ids: [] });
    await tab.flush();
    await wait(20);
    assert.equal(b.db.counts, undefined);
  });

  test('one tab: overlapping flushes keep every edit', async () => {
    const b = makeBrowser(namespace);
    const tab = openTab(b);
    await tab.load();
    tab.mutate('counts', inc('a1'));
    const first = tab.flush(['counts']);
    tab.mutate('counts', inc('a2'));
    const second = tab.flush(['counts']); // e.g. the tab got hidden mid-flush
    await Promise.all([first, second]);
    await wait(30);
    assert.deepEqual(b.db.counts, { n: 2, ids: ['a1', 'a2'] });
    assert.deepEqual(tab.data.counts, { n: 2, ids: ['a1', 'a2'] });
  });

  test("a lock manager that can't read the flush's promise (Firefox Xray) still saves every edit", async () => {
    const b = makeBrowser(namespace);
    // Firefox: the page's lock manager calls back, then rejects reading .then on our promise.
    b.locks.request = (name, options, fn) => {
      fn();
      return Promise.reject(new Error('Permission denied to access property "then"'));
    };
    const tab = openTab(b);
    await tab.load();
    tab.mutate('counts', inc('a1'));
    await tab.flush(['counts']);
    tab.mutate('counts', inc('a2'));
    await tab.flush(['counts']);
    await wait(30);
    assert.deepEqual(b.db.counts, { n: 2, ids: ['a1', 'a2'] });
  });

  test("Firefox: the page's lock manager gets a function and a promise it may use, and the lock is held", async () => {
    const b = makeBrowser(namespace);
    const pages = new WeakSet(); // what belongs to the page
    class PagePromise extends Promise {}
    const { request } = b.locks;
    let refused = 0;
    let holding = 0;
    let most = 0;
    b.locks.request = (name, options, fn) => request(name, options, async () => {
      const kept = pages.has(fn) && fn();
      if (!(kept instanceof PagePromise)) {
        refused++;
        throw new Error('Permission denied to access property "then"');
      }
      most = Math.max(most, ++holding);
      await kept;
      holding--;
    });
    globalThis.window = { wrappedJSObject: { Promise: PagePromise } };
    globalThis.exportFunction = (fn) => {
      const own = (...args) => fn(...args);
      pages.add(own);
      return own;
    };
    try {
      const A = openTab(b);
      const B = openTab(b);
      await Promise.all([A.load(), B.load()]);
      for (let i = 0; i < 5; i++) {
        A.mutate('counts', inc('A' + i));
        B.mutate('counts', inc('B' + i));
        await Promise.all([A.flush(), B.flush()]);
      }
      await wait(30);
      assert.deepEqual([b.db.counts.n, refused, holding, most], [10, 0, 0, 1]);
    } finally {
      delete globalThis.window;
      delete globalThis.exportFunction;
    }
  });

  test('a lock that is never let go is taken over', async () => {
    const b = makeBrowser(namespace);
    const real = globalThis.setTimeout;
    globalThis.setTimeout = (fn, ms, ...args) => real(fn, ms >= 2000 ? ms / 1000 : ms, ...args); // the long waits, shortened
    try {
      b.locks.request('reply-radar-store', {}, () => new Promise(() => {})); // a tab left from before an update
      const tab = openTab(b);
      await tab.load();
      tab.mutate('counts', inc('a1'));
      await tab.flush();
      assert.deepEqual(b.db.counts, { n: 1, ids: ['a1'] });
      // Not even stealing answers: saved without the lock.
      b.locks.request = () => new Promise(() => {});
      tab.mutate('counts', inc('a2'));
      await tab.flush();
      assert.deepEqual(b.db.counts.ids, ['a1', 'a2']);
    } finally {
      globalThis.setTimeout = real;
    }
  });

  test('a dataset that takes long to save is saved less often', async () => {
    const b = makeBrowser(namespace);
    const tab = openTab(b);
    await tab.load();
    const real = globalThis.setTimeout;
    const delays = [];
    tab.mutate('counts', inc('a1'));
    b.storage.set = async (obj) => { await wait(100); Object.assign(b.db, obj); };
    await tab.flush();
    globalThis.setTimeout = (fn, ms) => { delays.push(ms); return 0; };
    try { tab.mutate('counts', inc('a2')); } finally { globalThis.setTimeout = real; }
    assert.ok(delays[0] >= 6000 && delays[0] <= 120000, `next save in ${delays[0]} ms`);
    await tab.flush(); // at once all the same when asked, or when the tab is hidden
    assert.deepEqual(b.db.counts.ids, ['a1', 'a2']);
  });

  test('a lock request that throws runs the flush unlocked', async () => {
    const b = makeBrowser(namespace);
    b.locks.request = () => { throw new TypeError('no locks here'); };
    const tab = openTab(b);
    await tab.load();
    tab.mutate('counts', inc('a1'));
    await tab.flush(['counts']);
    assert.deepEqual(b.db.counts, { n: 1, ids: ['a1'] });
  });

  test('two tabs flushing at once both land, and both tabs converge', async () => {
    const b = makeBrowser(namespace);
    const A = openTab(b);
    const B = openTab(b);
    await Promise.all([A.load(), B.load()]);
    A.mutate('counts', inc('A'));
    B.mutate('counts', inc('B'));
    await Promise.all([A.flush(['counts']), B.flush(['counts'])]);
    await wait(40);
    assert.equal(b.db.counts.n, 2);
    assert.deepEqual([...b.db.counts.ids].sort(), ['A', 'B']);
    assert.equal(A.data.counts.n, 2);
    assert.equal(B.data.counts.n, 2);
  });

  test("another tab's write during our flush doesn't hide our in-flight edit", async () => {
    const b = makeBrowser(namespace);
    const A = openTab(b);
    const B = openTab(b);
    await Promise.all([A.load(), B.load()]);
    B.mutate('counts', inc('B'));
    const bFlush = B.flush(['counts']);
    A.mutate('counts', inc('A'));
    const aFlush = A.flush(['counts']); // waits for B's lock; B's onChanged arrives meanwhile
    await wait(12);
    assert.ok(A.data.counts.ids.includes('A'), 'local copy kept the in-flight edit');
    await Promise.all([aFlush, bFlush]);
    await wait(40);
    assert.equal(b.db.counts.n, 2);
    assert.equal(A.data.counts.n, 2, 'own write is not replayed twice');
  });

  test('many edits across tabs are never lost or doubled', async () => {
    const b = makeBrowser(namespace);
    const tabs = [openTab(b), openTab(b), openTab(b)];
    await Promise.all(tabs.map((t) => t.load()));
    const flushes = [];
    for (let i = 0; i < 30; i++) {
      const t = tabs[i % 3];
      t.mutate('counts', inc('e' + i));
      if (i % 4 === 0) flushes.push(t.flush(['counts']));
    }
    flushes.push(...tabs.map((t) => t.flush()));
    await Promise.all(flushes);
    await wait(60);
    assert.equal(b.db.counts.n, 30);
    assert.equal(new Set(b.db.counts.ids).size, 30);
    for (const t of tabs) assert.equal(t.data.counts.n, 30);
  });

  test('a page put in the back/forward cache does not keep other tabs from saving', async () => {
    const b = makeBrowser(namespace);
    const left = openTab(b);
    const leftPage = b.page;
    const next = openTab(b);
    await Promise.all([left.load(), next.load()]);
    const get = b.storage.get;
    b.storage.get = () => new Promise(() => {}); // frozen in the middle of saving
    left.mutate('counts', inc('left'));
    left.flush();
    await wait(5);
    leftPage.pagehide({ persisted: true });
    b.storage.get = get;
    next.mutate('counts', inc('next'));
    await Promise.race([next.flush(), wait(300)]);
    assert.deepEqual(b.db.counts.ids, ['next']);
    leftPage.pageshow({ persisted: false });
  });

  test('a page back from the back/forward cache saves again, with what it had not written', async () => {
    const b = makeBrowser(namespace);
    const tab = openTab(b);
    await tab.load();
    tab.mutate('counts', inc('before'));
    await tab.flush();
    const { get, set } = b.storage;
    // Frozen while reading: the answer never comes, or comes late.
    for (const late of [false, true]) {
      let answer = () => {};
      b.storage.get = async (keys) => { const got = await get(keys); await new Promise((r) => { answer = r; }); return got; };
      tab.mutate('counts', inc('cut off ' + late));
      tab.flush();
      await wait(15);
      b.page.pagehide({ persisted: true });
      b.storage.get = get;
      b.page.pageshow({ persisted: true });
      tab.mutate('counts', inc('after ' + late));
      await Promise.race([tab.flush(), wait(300)]);
      if (late) answer();
      await wait(30);
    }
    assert.deepEqual(b.db.counts.ids, ['before', 'cut off false', 'after false', 'cut off true', 'after true']);
    // Frozen once the write was on its way: it isn't made twice.
    b.storage.set = async (obj) => { await set(obj); await new Promise(() => {}); };
    tab.mutate('counts', inc('sent'));
    tab.flush();
    await wait(30);
    b.page.pagehide({ persisted: true });
    b.storage.set = set;
    b.page.pageshow({ persisted: true });
    tab.mutate('counts', inc('last'));
    await Promise.race([tab.flush(), wait(300)]);
    assert.deepEqual(b.db.counts.ids.slice(-2), ['sent', 'last']);
    assert.equal(b.db.counts.n, 7);
  });

  test('flush(keys) saves a key with a long delay right away, and only once', async () => {
    const b = makeBrowser(namespace);
    const { createStore } = loadStore(b);
    const tab = createStore({ defaults: { counts: { n: 0, ids: [] } }, delays: { counts: 60000 } });
    await tab.load();
    tab.mutate('counts', inc('vote'));
    await tab.flush(['counts']);
    assert.deepEqual(b.db.counts, { n: 1, ids: ['vote'] });
    assert.equal(b.db.__rrWriter.keys[0], 'counts');
    await tab.flush(); // the delayed timer was cleared; nothing is pending
    assert.equal(b.db.__rrWriter.seq, 1);
  });

  test('a reset or restored backup drops edits that were not saved yet', async () => {
    const b = makeBrowser(namespace);
    const { createStore } = loadStore(b);
    const tab = createStore({ defaults: { counts: { n: 0, ids: [] } }, delays: { counts: 60000 } });
    b.listeners.push((changes) => tab.applyChanges(changes));
    await tab.load();
    tab.mutate('counts', inc('old'));
    await b.storage.set({ counts: { n: 0, ids: [] } }); // the insights page: no writer key
    await wait(10);
    assert.deepEqual(tab.data.counts, { n: 0, ids: [] });
    tab.mutate('counts', inc('new'));
    await tab.flush();
    assert.deepEqual(b.db.counts, { n: 1, ids: ['new'] });
  });
}
