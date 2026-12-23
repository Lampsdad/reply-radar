// Persistence for the learning datasets (storage.local, unlimitedStorage). How they are laid out there: shared/data.js.
//
// Every change is a small function that edits a dataset in place. It runs on
// the in-memory copy right away, and again on a freshly read stored copy when
// saving. Replaying edits (rather than writing our whole copy) means several
// open X tabs merge their data instead of overwriting each other's.
//
// An edit says which entries it touches, so saving reads and writes only the parts of the dataset those are in, and
// a long list of edits goes in several small writes, for the page not to stall. An edit is always in one write whole.
//
// An edit you would miss (shared/edits.js) is also put aside at once, for another tab to make if this page goes away
// before it has saved it.
//
// Writes are serialised: one at a time per tab (pump) and one at a
// time across tabs (Web Lock; all x.com tabs share a lock manager), so no
// read-modify-write can interleave with another and drop its edits.
(function (root) {
  'use strict';
  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;
  const Data = NS.data;
  const Edits = NS.edits;

  const LOCK = 'reply-radar-store';
  const WRITER_KEY = '__rrWriter'; // stored with every write so a tab can tell its own writes apart
  const TAB_ID = Math.random().toString(36).slice(2);
  const clone = (v) => JSON.parse(JSON.stringify(v));

  // How long a write waits for another tab's lock before taking it. An X tab left open from
  // before the extension was reloaded can hold the lock for good.
  const LOCK_WAIT_MS = 20000;
  const STEAL_WAIT_MS = 2000; // and then for the stolen one, which is granted at once
  const NO_LOCK_MS = 60000; // if not even that was answered, writes don't ask for this long
  let unlockedUntil = 0;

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
   * - Without the Web Locks API, fn runs unlocked: only each tab by itself serialises its writes.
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
    if (cached || !locks || typeof locks.request !== 'function' || Date.now() < unlockedUntil) return fn();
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
        timer = setTimeout(() => {
          unlockedUntil = Date.now() + NO_LOCK_MS;
          start();
        }, STEAL_WAIT_MS);
      }, LOCK_WAIT_MS);
      ask({});
    });
  }

  // About how much text one write moves. It bounds how long a write can hold up a page, this one's or another tab's.
  const WRITE_CHARS = 250000;
  // The old format is converted once the page has opened, a dataset at a time: the browser moves each in one go.
  const CONVERT_AFTER_MS = 3000;
  const CONVERT_EVERY_MS = 2000;
  const ADOPT_AFTER_MS = 3000; // how long another tab's edit may lie aside before this one makes it

  /**
   * @param defaults  { [key]: initial value }. The order is the one they are saved in when several are due.
   * @param delays    { [key]: how long an edit may wait to be saved, ms } (big datasets are saved less often)
   */
  function createStore({ defaults, delays = {}, defaultDelay = 3000 }) {
    const order = Object.keys(defaults);
    const data = {};
    // Edits not yet being written: { n, fn, at: the parts it touches }, and of one that was put aside, late: the storage
    // key it is under, theirs: it is another tab's, so it counts only as long as it is there.
    const pending = {};
    const timers = {};
    const due = new Set(); // datasets to be saved now
    const old = new Set(); // datasets (also) stored the way versions up to 1.6.1 did, to be converted
    const sizes = new Map(); // length of each stored part
    const unseen = new Map(); // our own writes whose change event hasn't arrived, by seq
    const heard = {}; // change events per dataset
    const taken = new Set(); // edits put aside that are among ours, or were: by their storage key
    const settled = new Set(); // those of them that are saved or dropped
    const others = new Map(); // other tabs' edits put aside, by storage key: the timer after which we make them
    let early = []; // change events from before the data was loaded; null after that
    let write = null; // the write under way: { key, edits, parts, seq once handed to the browser, ... }
    let running = false;
    let waiting = []; // flush() callers
    let count = 0; // of edits
    let seq = 0;
    let visit = 0; // goes up when the page comes back from the back/forward cache

    const alive = () => {
      try { return !!(ext.runtime && ext.runtime.id); } catch (_) { return false; }
    };
    const own = (key) => Object.prototype.hasOwnProperty.call(defaults, key);
    const initial = (key) => clone(defaults[key]);
    for (const key of order) data[key] = initial(key); // until load()
    const measure = (got, names) => { for (const n of names) if (typeof got[n] === 'string') sizes.set(n, got[n].length); };

    async function load() {
      let got = {};
      if (alive()) {
        try {
          // In the old format a dataset is one big object, so those come one by one, for X to have its turn in between.
          for (const key of order) Object.assign(got, await ext.storage.local.get(key));
          const names = order.some((k) => Data.isSplit(k) && got[k] != null) && order.filter(Data.isSplit).flatMap(Data.partNames);
          Object.assign(got, await ext.storage.local.get(names || null));
        } catch (_) { /* extension reloaded */ }
      }
      for (const key of order) {
        data[key] = (await U.paced(Data.readSteps(got, key))) ?? initial(key);
        for (const e of pending[key] || []) e.fn(data[key]);
        if (Data.isSplit(key) && got[key] != null) convertSoon(key);
      }
      measure(got, Object.keys(got));
      const missed = early;
      early = null;
      if (!old.size) takeLate(got); // else once everything is converted (pump)
      for (const changes of missed) applyChanges(changes); // at worst already in what was read
      return data;
    }

    function convertSoon(key) {
      setTimeout(() => flush([key]), CONVERT_AFTER_MS + old.size * CONVERT_EVERY_MS);
      old.add(key);
    }

    /**
     * Edit a dataset: here at once, in storage a little later. `ids` are the entries `fn` touches (Data.partsFor);
     * without them everything is read and written, which takes long for a big dataset. An edit of many entries that
     * have nothing to do with each other is better made as many, so saving it can be spread out.
     */
    function mutate(key, fn, ids) {
      fn(data[key]);
      const at = !Data.isSplit(key) ? [key] : ids ? Data.partsFor(key, ids) : Data.partNames(key);
      (pending[key] = pending[key] || []).push({ n: ++count, fn, at });
      if (!timers[key] && !due.has(key)) timers[key] = setTimeout(() => flush([key]), delays[key] ?? defaultDelay);
    }

    /**
     * An edit you would miss, by its name in shared/edits.js. ids as for mutate. It is put aside at once; the caller
     * sees to the saving (flush).
     */
    function record(op, args, ids) {
      const { key, run } = Edits.OPS[op];
      mutate(key, (v) => run(v, args), ids);
      const e = pending[key][pending[key].length - 1];
      e.late = `${Edits.PREFIX}${TAB_ID}:${e.n}`;
      taken.add(e.late);
      putAside(e, { at: Date.now(), op, args, ids });
    }

    // Twice, since the page may be gone the next moment. Chrome still does what a page has asked of storage, but
    // background.js may be asleep there and never get the message. In Firefox it is storage that goes with the page.
    function putAside(e, edit) {
      if (!alive()) return;
      const aside = { [e.late]: edit };
      e.unsure = true;
      for (const put of [() => ext.storage.local.set(aside).then(() => true), () => ext.runtime.sendMessage({ putAside: aside })]) {
        try { put().then((done) => { if (done) e.unsure = false; }, () => {}); } catch (_) { /* extension reloaded */ }
      }
    }

    /** These are done with: whatever is still stored of them goes, now or when it gets there (heardOf). */
    function clearAside(names) {
      if (!names.length) return;
      for (const n of names) settled.add(n);
      if (alive()) Promise.resolve(ext.storage.local.remove(names)).catch(() => {}); // else the next page that opens does
    }

    /** Make edits that another tab put aside and can't make itself any more, as they come from Edits.lateIn. */
    function adoptLate(edits) {
      const keys = new Set();
      for (const [name, { op, args, ids }] of edits) {
        const { key, run } = Edits.OPS[op];
        if (taken.has(name) || !own(key)) continue;
        taken.add(name);
        mutate(key, (v) => run(v, args), ids);
        Object.assign(pending[key][pending[key].length - 1], { late: name, theirs: true });
        keys.add(key);
      }
      if (keys.size) flush([...keys]);
    }

    function takeLate(got) {
      clearAside(Object.keys(got).filter((n) => Edits.isLate(n) && !got[n]));
      adoptLate(Edits.lateIn(got));
    }
    async function lookForLate() {
      try { takeLate(await ext.storage.local.get(null)); } catch (_) { /* extension reloaded */ }
    }

    /** The storage of an edit put aside has changed. */
    function heardOf(name, edit) {
      clearTimeout(others.get(name));
      others.delete(name);
      if (!edit) return;
      if (settled.has(name)) clearAside([name]); // it got there after the save that has it in it
      else if (!taken.has(name)) {
        others.set(name, setTimeout(() => {
          others.delete(name);
          adoptLate(Edits.lateIn({ [name]: edit }));
        }, ADOPT_AFTER_MS));
      }
    }

    const waits = (key) => !!(pending[key] && pending[key].length) || old.has(key);

    /** Save these datasets now. Resolves once the edits made so far are stored (or dropped by a reset). */
    function flush(keys = order) {
      for (const key of keys) {
        clearTimeout(timers[key]);
        timers[key] = 0;
        if (waits(key)) due.add(key);
      }
      if (!running) {
        running = true;
        pump();
      }
      return new Promise((resolve) => {
        waiting.push({ keys, upTo: count, resolve });
        settle();
      });
    }

    function settle() {
      const unsaved = ({ keys, upTo }) => keys.some((key) =>
        [...(write && write.key === key ? write.edits : []), ...(pending[key] || [])].some((e) => e.n <= upTo));
      const done = waiting.filter((w) => !unsaved(w));
      if (!done.length) return;
      waiting = waiting.filter((w) => !done.includes(w));
      for (const w of done) w.resolve();
    }

    // One small write after another, the first due dataset in `order` first: a vote doesn't wait for the statistics.
    async function pump() {
      const since = visit;
      for (;;) {
        const key = order.find((k) => due.has(k));
        if (!key) break;
        write = take(key);
        if (write.edits.length || old.has(key)) {
          try {
            if (alive()) await save(write, () => since !== visit);
            if (since === visit) clearAside(write.edits.filter((e) => e.late).map((e) => e.late));
          } catch (err) {
            console.debug('[Reply Radar] could not save', err);
          }
          if (since !== visit) return; // comeBack() has taken it from here
        }
        if (old.delete(key) && !old.size) lookForLate();
        write = null;
        settle();
      }
      running = false;
    }

    // Edits for one write, as far as they fit. One that touches a part another edit is still waiting to change waits
    // too: edits of the same entry stay in order.
    function take(key) {
      const parts = new Set(old.has(key) ? Data.partNames(key) : []); // converting takes all of them
      const held = new Set();
      const edits = [];
      const later = [];
      let chars = 0;
      for (const e of pending[key] || []) {
        const more = e.at.filter((p) => !parts.has(p));
        const size = more.reduce((sum, p) => sum + (sizes.get(p) || 0), 0);
        if (e.at.some((p) => held.has(p)) || (size && edits.length && chars + size > WRITE_CHARS)) {
          later.push(e);
          for (const p of e.at) held.add(p);
          continue;
        }
        edits.push(e);
        chars += size;
        for (const p of more) parts.add(p);
      }
      pending[key] = later;
      if (!later.length) due.delete(key);
      return { key, edits, parts: [...parts] };
    }

    async function save(w, left) {
      const { key } = w;
      const split = Data.isSplit(key);
      const late = w.edits.filter((e) => e.late).map((e) => e.late);
      await lockedRun(async () => {
        for (;;) {
          const got = await ext.storage.local.get(split ? [key, ...w.parts, ...late] : [key, ...late]);
          if (left() || w.dropped) return;
          const all = split ? Data.partNames(key) : w.parts;
          const convert = split && got[key] != null;
          if (convert && w.parts.length < all.length) {
            w.parts = all;
            continue;
          }
          const v = Data.read(got, key) ?? initial(key);
          // Another tab's that is no longer there has been made by someone else.
          for (const e of w.edits) if (!e.theirs || got[e.late]) e.fn(v);
          const out = {};
          for (const n of late) if (got[n]) out[n] = null; // made by this very write, or not at all
          if (split) {
            const { texts, strays } = await U.paced(Data.textsSteps(key, v, w.parts));
            if (left() || w.dropped) return;
            if (strays.length) { // touched more than it said: start over with those parts too
              w.parts = [...w.parts, ...strays];
              continue;
            }
            for (const p of w.parts) if (texts[p] !== got[p]) out[p] = texts[p];
            measure(out, w.parts);
            w.converts = convert;
            if (convert) out[key] = null;
          } else {
            out[key] = v;
          }
          if (!Object.keys(out).length) return; // nothing changed after all
          w.seq = ++seq;
          out[WRITER_KEY] = { tab: TAB_ID, seq, keys: [key] };
          w.out = out;
          w.before = got;
          unseen.set(seq, w);
          await ext.storage.local.set(out);
          return;
        }
      });
    }

    // What a save was waiting for when the page was put in the back/forward cache may never arrive, and every later
    // save would wait behind it. So start afresh, with the edits it hadn't written. Nor is it sure that the page
    // heard of what other tabs saved meanwhile, so everything is read again, one dataset at a time.
    comeBack = async () => {
      visit++;
      if (write && !write.seq) pending[write.key] = [...write.edits, ...(pending[write.key] || [])];
      write = null;
      running = false;
      // Another tab may have made those put aside meanwhile.
      for (const e of Object.values(pending).flat()) if (e.late && !e.unsure) e.theirs = true;
      flush();
      if (early) return; // load() is on its way
      for (const key of order) await reread(key, Data.isSplit(key) ? Data.partNames(key) : [key]);
    };

    /**
     * Apply a storage.onChanged event: adopt the new stored values, then
     * replay our own edits that aren't in them yet. Our own write already
     * contains its edits; another tab's write doesn't.
     * A change without the writer key comes from the insights page: a reset, a restored
     * backup or "delete everything". It replaces the dataset, unsaved edits included, or
     * the data you just deleted would come back.
     * Returns the datasets that changed.
     */
    function applyChanges(changes) {
      const w = changes[WRITER_KEY] && changes[WRITER_KEY].newValue;
      const mine = w && w.tab === TAB_ID ? unseen.get(w.seq) : null;
      if (mine) {
        mine.heard = true; // from here on, what is stored has its edits in it
        for (const n of [...unseen.keys()]) if (n <= w.seq) unseen.delete(n);
      }
      const touched = new Map(); // dataset -> its storage keys in this event
      for (const name of Object.keys(changes)) {
        const key = Data.keyOf(name);
        if (own(key)) touched.set(key, [...(touched.get(key) || []), name]);
      }
      if (!early) for (const name of Object.keys(changes)) if (Edits.isLate(name)) heardOf(name, changes[name].newValue);
      if (early) {
        early.push(changes);
      } else if (mine && mine.undo) {
        restore(mine); // it landed on top of a reset that this tab heard of only after sending it
      } else {
        for (const [key, names] of touched) {
          heard[key] = (heard[key] || 0) + 1;
          // Nobody else has written to it since it was read, so all of it is here already.
          if (mine && mine.converts && heard[key] === 1) continue;
          const lost = w ? [] : drop(key, (n) => (changes[n] ? changes[n].newValue ?? null : undefined));
          adopt(key, names, Object.fromEntries(names.map((n) => [n, changes[n].newValue])));
          // Parts that a reset left as they were are not in its change event, but unsaved edits of them were dropped.
          const rest = new Set(lost.flatMap((e) => e.at).filter((p) => !names.includes(p)));
          if (rest.size) reread(key, [...rest]);
        }
        settle();
      }
      return new Set(touched.keys());
    }

    /** Take over stored values, by storage key, of one dataset. */
    function adopt(key, names, values) {
      const edits = [...(write && write.key === key && !write.heard ? write.edits : []), ...(pending[key] || [])];
      if (!Data.isSplit(key)) {
        data[key] = values[key] != null ? values[key] : initial(key);
        for (const e of edits) e.fn(data[key]);
        return;
      }
      measure(values, names);
      if (values[key] != null) { // written by a tab still running a version up to 1.6.1
        Data.absorb(key, data[key], values[key]);
        convertSoon(key);
      }
      const parts = names.filter((n) => n !== key);
      if (!parts.length) return;
      const at = new Set(parts);
      const fresh = Data.read({ ...values, [key]: null }, key) ?? initial(key);
      for (const e of edits) if (e.at.some((p) => at.has(p))) e.fn(fresh);
      Data.put(key, data[key], fresh, parts);
    }

    /**
     * Forget the unsaved edits of a dataset that was replaced, and returns them. now(name): what the storage key
     * holds after that, if the change event says so. A write of ours that is on its way may land on top of it. Then
     * its change event arrives after this one, and what it wrote is put back (restore).
     */
    function drop(key, now) {
      const lost = [...(pending[key] || [])];
      delete pending[key];
      if (write && write.key === key) {
        lost.push(...write.edits);
        write.edits = [];
        write.dropped = true;
      }
      clearAside(lost.filter((e) => e.late).map((e) => e.late));
      for (const w of unseen.values()) {
        if (w.key === key) w.undo = Object.fromEntries(w.parts.map((p) => [p, now(p) !== undefined ? now(p) : (w.undo || w.before)[p]]));
      }
      return lost;
    }

    /** Take over what is stored under these keys of a dataset now. */
    async function reread(key, parts) {
      if (!alive()) return;
      try {
        for (let i = 0; i < 5; i++) {
          const from = heard[key];
          const got = await ext.storage.local.get(parts);
          if (heard[key] !== from) continue; // may be older than what we have heard since
          adopt(key, parts, got);
          return;
        }
      } catch (_) { /* extension reloaded */ }
    }

    async function restore({ key, out, undo, wiped }) {
      try {
        await lockedRun(async () => {
          const now = await ext.storage.local.get(Object.keys(out));
          // Unless another tab has written it since. (Chrome returns objects with their keys sorted, so the writer is compared by field.)
          const ours = Object.keys(out).filter((n) => (n === WRITER_KEY ? now[n] && now[n].tab === TAB_ID && now[n].seq === out[n].seq
            : JSON.stringify(now[n]) === JSON.stringify(out[n])));
          if (wiped) {
            await ext.storage.local.remove(ours);
            return;
          }
          const back = { [WRITER_KEY]: { tab: TAB_ID, seq: ++seq, keys: [key] } };
          for (const n of ours) {
            if (n === WRITER_KEY || Edits.isLate(n) || (n === key && Data.isSplit(key))) continue;
            back[n] = undo[n] ?? (n === key ? initial(key) : '{}');
          }
          await ext.storage.local.set(back);
        });
      } catch (_) { /* extension reloaded */ }
    }

    /** Everything was deleted: drop unsaved edits too, also of datasets that had nothing stored yet (no change event names those). */
    function forget() {
      for (const key of order) {
        data[key] = initial(key);
        heard[key] = (heard[key] || 0) + 1;
        drop(key, () => null);
        old.delete(key);
      }
      for (const w of unseen.values()) w.wiped = true;
      for (const timer of others.values()) clearTimeout(timer);
      others.clear();
      sizes.clear();
      settle();
    }

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });

    return { data, load, mutate, record, flush, applyChanges, forget };
  }

  NS.store = { createStore, WRITER_KEY };
})(typeof globalThis !== 'undefined' ? globalThis : this);
