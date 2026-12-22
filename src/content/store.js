// Persistence for the learning datasets (storage.local, unlimitedStorage).
//
// Every change is a small function that edits a dataset in place. It runs on
// the in-memory copy right away, and again on a freshly read stored copy when
// flushing. Replaying edits (rather than writing our whole copy) means several
// open X tabs merge their data instead of overwriting each other's.
//
// Flushes are serialised: one at a time per tab (promise chain) and one at a
// time across tabs (Web Lock; all x.com tabs share a lock manager), so no
// read-modify-write can interleave with another and drop its edits.
(function (root) {
  'use strict';
  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const NS = (root.Clout = root.Clout || {});

  const LOCK = 'reply-radar-store';
  const WRITER_KEY = '__rrWriter'; // stored with every flush so a tab can tell its own writes apart
  const TAB_ID = Math.random().toString(36).slice(2);
  const clone = (v) => JSON.parse(JSON.stringify(v));

  // How long a flush waits for another tab's lock before taking it. An X tab left open from
  // before the extension was reloaded can hold the lock for good.
  const LOCK_WAIT_MS = 20000;
  const STEAL_WAIT_MS = 2000; // and then for the stolen one, which is granted at once

  // Saving reads and writes a whole dataset, which with years of data takes long enough to be felt on the page. So
  // a slow one is saved less often: after a save that took 1 s, the next waits a minute, and never over two.
  const REST = 60;
  const MAX_REST_MS = 120000;

  // A page kept in the back/forward cache is frozen: a lock it holds or is waiting for would block every other
  // tab until LOCK_WAIT_MS runs out. So it lets go when it is put there, and asks for none until it is back.
  let cached = false;
  let letGo = () => {};
  let comeBack = () => {}; // the store's part in it
  if (typeof addEventListener === 'function') {
    addEventListener('pagehide', (e) => {
      if (!e.persisted) return;
      cached = true;
      letGo();
    });
    addEventListener('pageshow', (e) => {
      cached = false;
      if (e.persisted) comeBack();
    });
  }

  /**
   * Run fn (async) holding the cross-tab lock, settling with its result.
   * - Without the Web Locks API, fn runs unlocked: only the per-tab chain serialises flushes.
   * - In Firefox, the lock manager is the page's and may not touch what is made here ("Permission denied to
   *   access property 'then'"): the request then fails at once and the lock is not held. So it gets a callback
   *   and a promise of the page's own. If the request fails anyway, fn runs unlocked rather than the write
   *   being lost.
   * - If the lock isn't granted within LOCK_WAIT_MS, the lock is stolen from its holder (most likely a
   *   tab orphaned by an extension reload, which never lets go); if that fails too, fn runs unlocked.
   *   A late grant of the first request is released at once.
   */
  function lockedRun(fn) {
    const locks = globalThis.navigator && globalThis.navigator.locks;
    if (cached || !locks || typeof locks.request !== 'function') return fn();
    const page = typeof exportFunction === 'function' && typeof window !== 'undefined' && window.wrappedJSObject;
    // eslint-disable-next-line no-undef
    const theirs = (f) => (page ? exportFunction(f, page) : f);
    return new Promise((resolve, reject) => {
      let started = false;
      let timer = 0;
      const start = () => {
        if (started) return null;
        started = true;
        clearTimeout(timer);
        const done = Promise.resolve().then(fn);
        done.then(resolve, reject);
        return done;
      };
      const held = () => {
        const done = Promise.race([start() || Promise.resolve(), new Promise((r) => { letGo = r; })]);
        if (!page) return done;
        return new page.Promise(theirs((settle) => { done.then(() => settle(), () => settle()); }));
      };
      const ask = (options) => {
        try {
          locks.request(LOCK, options, theirs(held)).then(null, () => start());
        } catch (_) {
          start();
        }
      };
      timer = setTimeout(() => {
        ask({ steal: true });
        timer = setTimeout(start, STEAL_WAIT_MS);
      }, LOCK_WAIT_MS);
      ask({});
    });
  }

  /**
   * @param defaults  { [key]: initial value }
   * @param delays    { [key]: flush delay in ms } (big datasets flush less often)
   */
  function createStore({ defaults, delays = {}, defaultDelay = 3000 }) {
    const data = {};
    const pending = {}; // edits not yet being written
    const inflight = {}; // edits being written right now
    const timers = {};
    const rest = {}; // how long to leave a dataset alone after its last save, ms
    let chain = Promise.resolve();
    let seq = 0;
    let visit = 0; // goes up when the page comes back from the back/forward cache
    let sent = false; // the write under way has been handed to the browser

    const alive = () => {
      try { return !!(ext.runtime && ext.runtime.id); } catch (_) { return false; }
    };
    const withLock = (fn) => lockedRun(fn);

    async function load() {
      const keys = Object.keys(defaults);
      let got = {};
      if (alive()) {
        try { got = await ext.storage.local.get(keys); } catch (_) { /* extension reloaded */ }
      }
      for (const k of keys) data[k] = got[k] != null ? got[k] : clone(defaults[k]);
      return data;
    }

    function mutate(key, fn) {
      fn(data[key]);
      (pending[key] = pending[key] || []).push(fn);
      if (!timers[key]) timers[key] = setTimeout(() => flush([key]), Math.max(delays[key] ?? defaultDelay, rest[key] || 0));
    }

    function flush(keys = Object.keys(pending)) {
      chain = chain.then(() => write(keys)).catch((err) => console.debug('[Reply Radar] could not save', err));
      return chain;
    }

    async function write(keys) {
      const todo = [];
      for (const k of keys) {
        clearTimeout(timers[k]);
        timers[k] = 0;
        if (pending[k] && pending[k].length) {
          inflight[k] = pending[k];
          todo.push(k);
        }
        delete pending[k];
      }
      if (!todo.length) return;
      const since = visit;
      sent = false;
      if (!alive()) {
        for (const k of todo) delete inflight[k];
        return;
      }
      try {
        await withLock(async () => {
          const from = Date.now();
          const stored = await ext.storage.local.get(todo);
          if (since !== visit) return; // old by now, and comeBack() has taken it over
          const out = { [WRITER_KEY]: { tab: TAB_ID, seq: ++seq, keys: todo } };
          for (const k of todo) {
            const v = stored[k] != null ? stored[k] : clone(defaults[k]);
            for (const fn of inflight[k]) fn(v);
            out[k] = v;
          }
          sent = true;
          await ext.storage.local.set(out);
          for (const k of todo) rest[k] = Math.min(MAX_REST_MS, ((Date.now() - from) / todo.length) * REST);
        });
      } finally {
        if (since === visit) for (const k of todo) delete inflight[k];
      }
    }

    // What a save was waiting for when the page was put in the back/forward cache may never arrive, and every later
    // save would wait behind it. So start afresh, with the edits it hadn't written.
    comeBack = () => {
      visit++;
      for (const k of Object.keys(inflight)) {
        if (!sent) pending[k] = [...inflight[k], ...(pending[k] || [])];
        delete inflight[k];
      }
      chain = Promise.resolve();
      if (Object.keys(pending).length) flush();
    };

    /**
     * Apply a storage.onChanged event: adopt the new stored values, then
     * replay our own edits that aren't in them yet. Our own write already
     * contains its in-flight edits; another tab's write doesn't.
     * A change without the writer key comes from the insights page: a reset, a restored
     * backup or "delete everything". It replaces the dataset, unsaved edits included, or
     * the data you just deleted would come back.
     */
    function applyChanges(changes) {
      const w = changes[WRITER_KEY] && changes[WRITER_KEY].newValue;
      const own = !!(w && w.tab === TAB_ID);
      for (const key of Object.keys(changes)) {
        if (!Object.prototype.hasOwnProperty.call(defaults, key)) continue;
        const value = changes[key].newValue;
        data[key] = value != null ? value : clone(defaults[key]);
        if (!w) {
          delete pending[key];
          if (inflight[key]) inflight[key] = [];
          continue;
        }
        if (!own) for (const fn of inflight[key] || []) fn(data[key]);
        for (const fn of pending[key] || []) fn(data[key]);
      }
    }

    /** Everything was deleted: drop unsaved edits too, also of datasets that had nothing stored yet (no change event names those). */
    function forget() {
      for (const key of Object.keys(defaults)) {
        data[key] = clone(defaults[key]);
        delete pending[key];
        if (inflight[key]) inflight[key] = [];
      }
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });

    return { data, load, mutate, flush, applyChanges, forget };
  }

  NS.store = { createStore, WRITER_KEY };
})(typeof globalThis !== 'undefined' ? globalThis : this);
