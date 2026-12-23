// A browser for the store's tests: storage with change events, Web Locks and a document, shared by several "tabs".
const assert = require('node:assert/strict');
const { data: Data, relevance: Relevance } = require('./load.js');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function makeBrowser(namespace) {
  const db = {};
  const listeners = [];
  const storage = {
    async get(keys) {
      await wait(5); // a slow read widens any race window
      const out = {};
      for (const k of keys === null ? Object.keys(db) : [].concat(keys)) if (k in db) out[k] = JSON.parse(JSON.stringify(db[k]));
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

// ---------------------------------------------- datasets kept in many parts --

/**
 * Storage shared by several tabs in which everything takes a random while, as it does between processes: requests
 * are carried out in the order they arrive, and each tab hears of the changes in order, but late.
 */
function makeWorld(seed, { slow = 5 } = {}) {
  let r = seed;
  const random = () => { r = (Math.imul(r, 1103515245) + 12345) & 0x7fffffff; return (r >>> 8) / (0x7fffffff >>> 8); };
  const later = () => wait(random() * slow);
  const b = makeBrowser('chrome');
  const { db } = b;
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const tell = (changes) => {
    if (Object.keys(changes).length) for (const l of b.listeners) l.push(copy2(changes));
  };
  const copy2 = (changes) => Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined).map(([n, v]) => [n, copy(v)]))]));
  b.log = [];
  Object.assign(b.storage, {
    async get(keys) {
      await later();
      const out = {};
      for (const k of keys === null ? Object.keys(db) : [].concat(keys)) if (k in db) out[k] = copy(db[k]);
      b.log.push({ get: keys });
      await later();
      return out;
    },
    async set(obj) {
      const values = copy(obj);
      await later();
      const changes = {};
      for (const [k, v] of Object.entries(values)) {
        if (JSON.stringify(db[k]) !== JSON.stringify(v)) changes[k] = { oldValue: db[k], newValue: v };
        db[k] = v;
      }
      b.log.push({ set: Object.keys(values), chars: JSON.stringify(values).length });
      tell(changes);
      await later();
    },
    async remove(keys) {
      await later();
      const changes = {};
      for (const k of [].concat(keys)) if (k in db) { changes[k] = { oldValue: db[k] }; delete db[k]; }
      tell(changes);
      await later();
    },
    clear() { return b.storage.remove(Object.keys(db)); },
  });
  /** A tab hears of the changes through a queue of its own. */
  b.listen = (store) => {
    const queue = [];
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      while (queue.length) {
        await later();
        const changes = queue.shift();
        store.applyChanges(changes);
        if (['__rrWriter'].some((k) => changes[k] && changes[k].newValue == null)) store.forget(); // as main.js does
      }
      busy = false;
    };
    b.listeners.push({ push(changes) { queue.push(changes); run(); }, idle: () => !busy && !queue.length });
  };
  b.quiet = async () => { for (let i = 0; i < 4; i++) { await wait(slow * 4); while (!b.listeners.every((l) => l.idle())) await wait(slow); } };
  b.random = random;
  return b;
}

const SPLIT = { replyLog: {}, relevance: Relevance.empty(), authorStats: {}, followerLog: [] };
async function openSplitTab(b, opts = {}) {
  const own = { ...b, listeners: [] };
  const { createStore } = loadStore(own);
  b.page = own.page; // the last opened tab's
  const store = createStore({ defaults: SPLIT, defaultDelay: 5, ...opts });
  b.listen(store);
  await store.load();
  return store;
}
const stored = (b) => Data.pick(JSON.parse(JSON.stringify(b.db)), Object.keys(SPLIT));
const plain = (v) => JSON.parse(JSON.stringify(v));
/** What a tab holds, without what is only there as an empty default. */
const holds = (store) => plain(store.data);
const same = (b, store, note) => assert.deepEqual(holds(store), { ...plain(SPLIT), ...stored(b) }, note);

const logReply = (store, id, more = {}) => store.mutate('replyLog', (log) => { log[id] = { id, ...log[id], ...more }; }, [id]);
const count = (store, h) => store.mutate('authorStats', (s) => { s[h] = s[h] || { n: 0 }; s[h].n++; }, [h]);
const interest = (store, words, handle, id) => store.mutate('relevance', (m) => {
  m.posIds = [...(m.posIds || []), id];
  Relevance.add(m, words, 'pos', handle, 1);
}, { words, handles: [handle], lists: ['posIds'] });

module.exports = { wait, makeBrowser, loadStore, openTab, makeWorld, openSplitTab, SPLIT, stored, plain, holds, same, logReply, count, interest };
