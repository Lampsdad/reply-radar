// How the datasets are laid out in the extension's storage (storage.local).
//
// The browser copies a whole value whenever it is read or written, and hands every open X tab the old and the new
// one of each change. With a year of data and one key per dataset, each save froze the page for half a second. So
// the big datasets are spread over many keys, "replyLog:0" to "replyLog:63". Which one an entry is in follows from
// its id, so every tab and page finds it without an index, and a save reads and writes only the parts it changes.
// A part is JSON text, which browsers copy several times faster than the same data as an object.
//
// Up to version 1.6.1 each dataset was one key ("replyLog") holding an object. That is still read, and the first
// write to the dataset (content/store.js) converts it: all its parts and a null in the old key in one storage.set,
// which happens completely or not at all. A dataset left in the old key later on (by a tab still running the old
// version) is merged into the parts the same way.
//
// Everything outside this file and store.js, backups included, sees whole datasets: { replyLog: { id: entry } }.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;
  const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

  // Parts per dataset. Changing a number needs a conversion: an entry would be looked for in the wrong part.
  const COUNTS = { replyLog: 64, postLog: 64, authorStats: 256, curveTracks: 256, threadObs: 256 };
  // The interest model (relevance.js) is several tables. Its words, authors and votes are spread like the above;
  // the two id lists are a part each, and so is everything else in it (the totals).
  const TABLES = { pos: 'w', neg: 'w', bg: 'w', authors: 'a', fb: 'f' };
  const LISTS = { bgIds: 'relevance:bg', posIds: 'relevance:pos' };
  const TOTALS = 'relevance:n';
  const TABLE_COUNTS = { w: 128, a: 32, f: 32 };

  const range = (prefix, n) => Array.from({ length: n }, (_, i) => prefix + i);
  const NAMES = {}; // group -> its parts' storage keys; a group is a dataset, or a letter of TABLES
  for (const [key, n] of Object.entries(COUNTS)) NAMES[key] = range(`${key}:`, n);
  for (const [g, n] of Object.entries(TABLE_COUNTS)) NAMES[g] = range(`relevance:${g}`, n);
  const ALL = { relevance: [TOTALS, ...Object.values(LISTS), ...NAMES.w, ...NAMES.a, ...NAMES.f] };
  for (const key of Object.keys(COUNTS)) ALL[key] = NAMES[key];

  /** The storage key an id is in. A plain string hash (FNV-1a, bits mixed at the end). */
  function partOf(group, id) {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
    const names = NAMES[group];
    return names[((h ^ (h >>> 13)) >>> 0) % names.length];
  }

  const isSplit = (key) => own(ALL, key);
  /** All storage keys of a dataset's parts. */
  const partNames = (key) => ALL[key];
  /** The dataset a storage key belongs to; the key itself for everything stored under its own name. */
  function keyOf(name) {
    const i = name.indexOf(':');
    return i > 0 && isSplit(name.slice(0, i)) ? name.slice(0, i) : name;
  }

  /**
   * The parts an edit touches. ids: the entries' ids, or for the interest model
   * { words, handles, votes, lists: ['bgIds' | 'posIds'] } (its totals are always included).
   */
  function partsFor(key, ids) {
    if (key !== 'relevance') return [...new Set(ids.map((id) => partOf(key, String(id))))];
    const out = new Set([TOTALS]);
    for (const [group, list] of [['w', ids.words], ['a', ids.handles], ['f', ids.votes]]) {
      for (const id of list || []) if (id != null) out.add(partOf(group, String(id)));
    }
    for (const l of ids.lists || []) out.add(LISTS[l]);
    return [...out];
  }

  // Each part holds what a whole dataset would with only its own entries in it: { id: entry }, or for the interest
  // model { pos: { word: n }, ... }. So joining parts is merging them, one level deeper for that model's tables.
  function fill(to, from) {
    for (const id of Object.keys(from)) if (id !== '__proto__') to[id] = from[id];
  }
  function parse(text) {
    try {
      const v = JSON.parse(text);
      return isObj(v) ? v : {};
    } catch (_) {
      return {};
    }
  }
  // A generator, for a page to do it a little at a time (U.paced).
  function* joinSteps(key, texts) {
    const out = key === 'relevance' ? { pos: {}, neg: {}, bg: {}, authors: {} } : {};
    for (const text of texts) {
      yield;
      const part = parse(text);
      if (key !== 'relevance') fill(out, part);
      else for (const k of Object.keys(part)) {
        if (own(TABLES, k)) fill(out[k] || (out[k] = {}), part[k]);
        else if (k !== '__proto__') out[k] = part[k];
      }
    }
    return out;
  }
  const join = (key, texts) => U.finish(joinSteps(key, texts));

  /**
   * The parts called `names` of a dataset, as text: { [storage key]: text }. `strays` are the parts that entries in
   * `value` belong to but that aren't in `names`. A generator like joinSteps.
   */
  function* textsSteps(key, value, names = ALL[key]) {
    const parts = new Map(names.map((n) => [n, {}]));
    const strays = new Set();
    let placed = 0;
    function* place(group, table, from) {
      for (const id of Object.keys(from)) {
        if (++placed % 500 === 0) yield;
        const name = partOf(group, id);
        const part = parts.get(name);
        if (!part) strays.add(name);
        else (table ? part[table] || (part[table] = {}) : part)[id] = from[id];
      }
    }
    if (key !== 'relevance') yield* place(key, null, value);
    else for (const [k, v] of Object.entries(value)) {
      if (own(TABLES, k)) { if (isObj(v)) yield* place(TABLES[k], k, v); }
      else if (own(LISTS, k)) {
        if (parts.has(LISTS[k])) parts.get(LISTS[k])[k] = v;
        else if (v) strays.add(LISTS[k]);
      } else if (parts.has(TOTALS)) parts.get(TOTALS)[k] = v;
    }
    const out = {};
    for (const [name, part] of parts) {
      out[name] = JSON.stringify(part);
      yield;
    }
    return { texts: out, strays: [...strays] };
  }
  const texts = (...args) => U.finish(textsSteps(...args));

  /** Replace the entries of the parts called `names` in a whole dataset by those in `fresh`. Mutates `whole`. */
  function put(key, whole, fresh, names) {
    const at = new Set(names);
    const swap = (group, to, from) => {
      for (const id of Object.keys(to)) if (!own(from, id) && at.has(partOf(group, id))) delete to[id];
      for (const id of Object.keys(from)) if (at.has(partOf(group, id))) to[id] = from[id];
    };
    if (key !== 'relevance') return swap(key, whole, fresh);
    for (const [k, group] of Object.entries(TABLES)) {
      if (!names.some((n) => n.startsWith(`relevance:${group}`)) || !(whole[k] || fresh[k])) continue;
      swap(group, whole[k] || (whole[k] = {}), fresh[k] || {});
      if (!fresh[k] && !Object.keys(whole[k]).length) delete whole[k];
    }
    for (const [k, name] of Object.entries(LISTS)) {
      if (!at.has(name)) continue;
      if (fresh[k]) whole[k] = fresh[k];
      else delete whole[k];
    }
    if (at.has(TOTALS)) for (const k of Object.keys(fresh)) if (!own(TABLES, k) && !own(LISTS, k)) whole[k] = fresh[k];
    return undefined;
  }

  // ------------------------------------------------------ the old format --
  // An entry both in the parts and in the old key: `a` from the parts, `b` from the old key. The old key may hold
  // the whole dataset as it was, or only what an old tab added after the conversion, so nothing of either is dropped.

  const union = (a, b, max) => [...new Set([...(a || []), ...(b || [])])].slice(-max);
  const filled = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
  const seenAt = (e) => (e.metrics && e.metrics.observedAt) || 0;

  function mergePost(a, b) {
    const out = seenAt(b) > seenAt(a) ? { ...a, ...filled(b) } : { ...b, ...filled(a) };
    for (const k of ['threadIds', 'engagedIds', 'repliers']) if (a[k] || b[k]) out[k] = union(a[k], b[k], 100);
    if (out.threadIds) out.threadLen = out.threadIds.length;
    if (a.firstEngageMin != null && b.firstEngageMin != null) out.firstEngageMin = Math.min(a.firstEngageMin, b.firstEngageMin);
    if (a.quoted && a.quoted.atQuote) out.quoted = a.quoted;
    if (a.samples || b.samples) {
      const byAge = new Map([...(b.samples || []), ...(a.samples || [])].map((s) => [s[0], s]));
      out.samples = [...byAge.values()].sort((x, y) => x[0] - y[0]);
    }
    return out;
  }
  function mergeAuthor(a, b) {
    const out = (b.updatedAt || 0) > (a.updatedAt || 0) ? { ...a, ...filled(b) } : { ...b, ...filled(a) };
    const more = (b.n || 0) > (a.n || 0) ? b : a;
    for (const k of ['n', 'nTopic', 'hours']) if (more[k] != null) out[k] = more[k];
    for (const [k, max] of [['recent', 30], ['convos', 5], ['replyBacks', 10]]) if (a[k] || b[k]) out[k] = union(a[k], b[k], max);
    return out;
  }
  const MERGE = {
    replyLog: (a, b) => NS.learn.mergeReply(a, b),
    postLog: mergePost,
    authorStats: mergeAuthor,
    curveTracks: (a, b) => ((b.s || []).length > (a.s || []).length ? b : a),
    threadObs: (a, b) => ((b.t || 0) > (a.t || 0) ? b : a),
  };

  function mergeInterests(now, old) {
    // As many posts counted as here, in each class: the whole model. Otherwise only what came after the conversion.
    const totals = { pos: 'nPos', neg: 'nNeg', bg: 'nBg' };
    const whole = Object.values(totals).every((n) => (old[n] || 0) >= (now[n] || 0));
    for (const [k, n] of Object.entries(totals)) {
      if (whole) now[k] = old[k] || {};
      else for (const [w, c] of Object.entries(old[k] || {})) now[k][w] = (own(now[k], w) ? now[k][w] : 0) + c;
      now[n] = (whole ? 0 : now[n] || 0) + (old[n] || 0);
    }
    for (const [h, a] of Object.entries(old.authors || {})) {
      if (h === '__proto__' || !Array.isArray(a)) continue;
      const b = !whole && own(now.authors, h) ? now.authors[h] : [0, 0];
      now.authors[h] = [a[0] + b[0], a[1] + b[1]];
    }
    for (const [id, vote] of Object.entries(old.fb || {})) {
      now.fb = now.fb || {};
      if (!isObj(vote)) continue;
      if (!own(now.fb, id) || (vote.t || 0) > (now.fb[id].t || 0)) now.fb[id] = vote;
    }
    for (const l of Object.keys(LISTS)) if (old[l]) now[l] = union(now[l], old[l], Infinity);
    return now;
  }

  /** Merge a dataset from the old key into one from the parts. Mutates and returns `now`. */
  function absorb(key, now, old) {
    if (key === 'relevance') return mergeInterests(now, old);
    for (const id of Object.keys(old)) {
      if (id === '__proto__' || !isObj(old[id])) continue;
      now[id] = isObj(now[id]) && own(now, id) ? MERGE[key](now[id], old[id]) : old[id];
    }
    return now;
  }

  // ---------------------------------------------------- reading and writing --

  /** One dataset out of what storage.get returned, or undefined if nothing of it is stored there. */
  function* readSteps(got, key) {
    if (!isSplit(key)) return got[key] ?? undefined;
    const found = ALL[key].filter((n) => typeof got[n] === 'string').map((n) => got[n]);
    const now = found.length ? yield* joinSteps(key, found) : undefined;
    if (!isObj(got[key])) return now;
    return now ? absorb(key, now, got[key]) : got[key];
  }
  const read = (got, key) => U.finish(readSteps(got, key));

  /**
   * What is stored under these names, whole datasets included. Like storage.get, without the ones that aren't there.
   * (With few names, edits put aside are not in it yet: see pick.)
   */
  async function get(keys) {
    // Resolved on use: test harnesses can install their API shim after this module.
    const ext = globalThis.browser ?? globalThis.chrome;
    const names = keys.flatMap((k) => (isSplit(k) ? [k, ...ALL[k]] : [k]));
    // Firefox looks up names one by one, so for the big datasets it is faster to ask for everything.
    return pick(await ext.storage.local.get(names.length > 200 ? null : names), keys);
  }
  function pick(got, keys) {
    const out = {};
    for (const k of keys) {
      const v = read(got, k);
      if (v !== undefined) out[k] = v;
    }
    // An edit that a closed X tab couldn't save (edits.js) counts, though the next one that opens is yet to make it.
    for (const [, { op, args }] of NS.edits.lateIn(got)) {
      const { key, run } = NS.edits.OPS[op];
      if (keys.includes(key)) run(out[key] || (out[key] = join(key, [])), args);
    }
    return out;
  }

  /** Everything stored, for a backup: whole datasets, and whatever else is there under its own name. */
  const wholeOf = (got) => pick(got, [...new Set([...Object.keys(got).filter((n) => !NS.edits.isLate(n)).map(keyOf), ...NS.edits.lateIn(got).map(([, e]) => NS.edits.OPS[e.op].key)])]);

  /** What to give storage.set to replace whole datasets: every part, so nothing of what was there before stays. */
  function toStorage(values) {
    const out = {};
    for (const [key, v] of Object.entries(values)) {
      if (isSplit(key)) Object.assign(out, { [key]: null }, texts(key, v).texts);
      else out[key] = v;
    }
    return out;
  }

  /** Store these in place of what is there. Edits put aside for those datasets go with what they were for. */
  async function replace(values) {
    const ext = globalThis.browser ?? globalThis.chrome;
    const late = NS.edits.lateIn(await ext.storage.local.get(null)).filter(([, e]) => own(values, NS.edits.OPS[e.op].key));
    await ext.storage.local.set({ ...toStorage(values), ...Object.fromEntries(late.map(([name]) => [name, null])) });
  }

  NS.data = { isSplit, partNames, partsFor, keyOf, join, texts, textsSteps, put, absorb, read, readSteps, get, pick, wholeOf, toStorage, replace };
  if (typeof module === 'object' && module.exports) module.exports = NS.data;
})(typeof globalThis !== 'undefined' ? globalThis : this);
