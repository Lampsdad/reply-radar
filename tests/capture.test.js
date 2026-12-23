const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const F = require('./fixtures');
const base = Date.UTC(2026, 9, 24, 12);

// Exercise the real main.js bridge and parser. Replace only browser plumbing;
// expose captured storage rather than private implementation functions.
const LINK_KEY = 'a1b2c3d4e5f6a7b8c9d0e1f2';

// trusted: an import or catch-up link carries the one-time key the extension saved before opening it.
async function makeBrowser(initial = {}, namespace = 'chrome', { pathname = '/home', hash = '', settings = {}, trusted = true, account = null, viewer = null, step = 0 } = {}) {
  if (trusted && hash.startsWith('#rr-')) hash += '&k=' + LINK_KEY;
  let now = base;
  const clock = { t: 0, step, turns: 0 }; // performance.now(), which goes on by `step` each time it is read; timers run
  const listeners = {};
  let store;
  let onChanged;
  let handlers;
  let onNodes;
  const timers = new Map();
  let timerId = 0;
  const writes = [];
  const flushed = [];
  const aside = []; // edits recorded, by name
  const page = { followers: null, account, viewer, overlay: false, articles: [] };
  const panelUi = { applied: [], updates: [], unmounted: 0, relayouts: 0 };
  const badges = [];
  const catchupUi = { shown: 0, stoppedMoving: 0, messages: [], finished: null, hidden: 0, scrolls: 0, stop: null, asked: null, replaced: null };
  const { profile } = initial;
  // Setup is over unless a test is about it ({ onboarding: null } is a fresh install).
  const onboarding = 'onboarding' in initial ? initial.onboarding : { done: true, how: 'skipped', at: base - 864e5 };
  const db = { settings: { myHandle: 'DemoUser', ...settings }, linkKey: { k: LINK_KEY, at: base }, ...(profile && { profile }), ...(onboarding && { onboarding }) };
  const RealDate = Date;
  class FakeDate extends RealDate { static now() { return now; } }
  const c = vm.createContext({ console, performance: { now: () => (clock.t += clock.step) }, Date: FakeDate, setInterval() {}, clearInterval() {}, crypto: globalThis.crypto,
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
    location: { pathname, hash, search: '', replace(url) { catchupUi.replaced = url; }, reload() { catchupUi.reloaded = true; } }, MutationObserver: class { constructor(fn) { onNodes = fn; } observe() {} disconnect() {} },
    history: { state: null, replaceState(_s, _t, url) { catchupUi.url = url; } },
    window: { scrollTo() { catchupUi.scrolls++; }, stop() { catchupUi.stoppedMoving++; }, addEventListener(name, fn) { listeners[name] = fn; } },
    document: { body: {}, documentElement: { scrollHeight: 5000 }, hidden: false, getElementById: () => null,
      addEventListener(n, fn) { listeners[n] = fn; }, dispatchEvent() {},
      querySelectorAll(sel) { return sel.startsWith('article') ? page.articles : []; } },
    CustomEvent: class {}, [namespace]: { runtime: { id: 'test' }, storage: {
      local: {
        async get() { return structuredClone(db); },
        async set(obj) { Object.assign(db, structuredClone(obj)); writes.push(structuredClone(obj)); },
        async remove(key) { writes.push({ removed: key }); },
      },
      onChanged: { addListener(fn) { onChanged = fn; } },
    } },
  });
  if (namespace === 'browser') c.chrome = new Proxy({}, { get() { throw new Error('Must use Firefox promise API'); } });
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '../manifest.json')));
  for (const file of manifest.content_scripts[1].js.filter((s) => s.includes('/shared/'))) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), c);
  }
  // Like the real store, data is only filled in by load().
  const Data = c.Clout.data;
  const partsOf = (k, v) => (Data.isSplit(k) ? Data.texts(k, v).texts : {});
  c.Clout.store = { WRITER_KEY: '__rrWriter', createStore({ defaults }) {
    const data = {};
    store = { data, async load() { Object.assign(data, structuredClone({ ...defaults, ...initial })); },
      mutate(k, fn, ids) {
        const before = partsOf(k, data[k]);
        fn(data[k]);
        // The real store saves only the parts of the entries an edit names: one it changes unnamed would be lost.
        const named = ids && Data.isSplit(k) ? Data.partsFor(k, ids) : Object.keys(before);
        const after = partsOf(k, data[k]);
        for (const p of Object.keys(before)) if (before[p] !== after[p]) assert.ok(named.includes(p), `an edit of ${k} names what it changes`);
      },
      // Another tab may have to make it: all of it has to be in what is put aside.
      record(op, args, ids) {
        const { key, run } = c.Clout.edits.OPS[op];
        const copy = JSON.parse(JSON.stringify({ args, ids }));
        aside.push(op);
        this.mutate(key, (v) => run(v, copy.args), copy.ids);
      },
      flush(keys = ['all']) { flushed.push(...keys); return Promise.resolve(); },
      applyChanges(ch) {
        const changed = Object.keys(ch).filter((k) => k in defaults);
        for (const k of changed) data[k] = structuredClone(ch[k].newValue ?? defaults[k]);
        return new Set(changed);
      },
      forget() { Object.assign(data, structuredClone(defaults)); } };
    return store;
  } };
  // An "article" here is { id, handle, ad }: what the real dom.js would read off it.
  c.Clout.dom = { profileFollowers: () => page.followers, accountHandle: () => page.account, pageViewer: () => page.viewer,
    overlayOpen: () => page.overlay, drawerOpen: () => page.drawer, noPosts: (p) => p === '/i/grok', isPromoted: (a) => !!a.ad, tweetIdentity: (a) => (a.id ? { id: a.id, handle: a.handle } : null),
    readMetrics: () => ({}), fromArticle: () => null };
  const noop = () => {};
  c.Clout.ui = { setHandlers(h) { handlers = h; }, installTooltipHandlers: noop, watchTheme: noop, dropTheme: noop,
    decorate(article, rec, res) { badges.push({ id: rec.id, excluded: res.excluded, article }); }, undecorate: noop, removeAll: noop,
    installCopyHandlers: noop, addCopyButton: noop, removeCopyButtons: noop, say(msg) { page.said = msg; }, explainBadges() { page.explained = (page.explained || 0) + 1; },
    panel: {
      folded: false, isPlaced: (S) => !!S.panelPos,
      apply(S, { hidden = false } = {}) { this.folded = S.panelCollapsed; panelUi.applied.push({ show: S.showPanel, hidden }); },
      relayout() { panelUi.relayouts++; },
      update(items, meta) { panelUi.updates.push({ ids: items.map((x) => x.t.id), ...meta }); },
    },
    catchup: {
      el: null,
      show(onStop) { this.el = {}; catchupUi.shown++; catchupUi.stop = onStop; },
      update(msg) { catchupUi.messages.push(msg); },
      finish(msg) { catchupUi.finished = msg; },
      ask(msg, buttons, link) { this.el = {}; catchupUi.asked = { msg, buttons, link }; },
      hide() { this.el = null; catchupUi.hidden++; },
    } };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/content/main.js'), 'utf8'), c);
  const settle = () => new Promise(setImmediate);
  await settle();
  return {
    data: store.data, clock, db, writes, flushed, aside, page, panel: panelUi, badges, catchup: catchupUi, location: c.location, learn: c.Clout.learn,
    event(name, e) { return listeners[name](e); },
    // X added something to the page.
    nodesAdded() { onNodes([{ addedNodes: [{ nodeType: 1, classList: { contains: () => false }, closest: () => null }], removedNodes: [] }]); },
    settle,
    setNow(t) { now = t; },
    // Chrome: the extension was updated or reloaded, and this tab's copy of it is cut off.
    orphan() { delete c[namespace].runtime.id; },
    ingest(tweets, op = 'UserTweets') {
      listeners['clout:payload']({ detail: op + '\0' + JSON.stringify(F.timeline(tweets.map((t) => F.entry(t)))) });
    },
    // A storage.onChanged event, e.g. another tab's or the options page's write.
    changed(changes) { onChanged(structuredClone(changes), 'local'); },
    feedback(id, action) { handlers.onFeedback(id, action); },
    handlers: () => handlers,
    // One round of the timers that are due now (the catch-up schedules its next step each round).
    runOnce() {
      const due = [...timers.values()];
      timers.clear();
      for (const fn of due) fn();
    },
    runTimers() {
      for (let i = 0; i < 20 && timers.size; i++) {
        const due = [...timers.values()];
        timers.clear();
        for (const fn of due) { clock.turns++; fn(); }
      }
    },
  };
}
const me = F.user({ id: '1', handle: 'DemoUser', followers: 800 });
const other = F.user({ id: '2', handle: 'writer', followers: 20000 });

for (const namespace of ['chrome', 'browser']) {
  const test = (name, fn) => nodeTest(`${namespace}: ${name}`, fn);
  const browser = (initial, opts) => makeBrowser(initial, namespace, opts);

  test('bridge captures originals, quotes, self threads and replies without counting repost wrappers', async () => {
    const b = await browser();
    const root = F.tweet({ id: F.idAt(base), author: me, text: 'Original', views: 0 });
    const source = F.tweet({ id: F.idAt(base - 30 * 60000), author: other, views: 900 });
    const quote = F.tweet({ id: F.idAt(base, 1), author: me, text: 'My take', quoted: source, views: 0 });
    const thread = F.tweet({ id: F.idAt(base, 2), author: me, inReplyTo: { id: root.rest_id, userId: '1', handle: 'DemoUser' }, conversationId: root.rest_id });
    const reply = F.tweet({ id: F.idAt(base, 3), author: me, inReplyTo: { id: source.rest_id, userId: '2', handle: 'writer' }, conversationId: source.rest_id });
    const repost = F.tweet({ id: F.idAt(base, 4), author: me, retweetOf: source });
    b.ingest([root, quote, thread, reply, repost], 'CreateTweet');
    assert.equal(Object.keys(b.data.postLog).length, 2);
    assert.equal(Object.keys(b.data.replyLog).length, 1);
    assert.equal(b.data.postLog[root.rest_id].threadLen, 1);
    assert.equal(b.data.postLog[quote.rest_id].kind, 'quote');
    assert.equal(b.data.postLog[quote.rest_id].quoted.atQuote, true);
    assert.equal(b.data.postLog[quote.rest_id].followersAtPost, 800);
    b.ingest([root, quote, thread, reply]);
    assert.equal(b.data.postLog[root.rest_id].threadLen, 1);
  });

  test('later quote discovery cannot manufacture the source state at publication', async () => {
    const b = await browser();
    const source = F.tweet({ id: F.idAt(base - 40 * 3600e3), author: other, views: 100000 });
    const quote = F.tweet({ id: F.idAt(base - 30 * 3600e3), author: me, quoted: source, views: 500 });
    b.ingest([quote]);
    const q = b.data.postLog[quote.rest_id];
    assert.equal(q.quoted.atQuote, false);
    assert.equal(q.quoted.views, null);
    assert.equal(q.quoted.followers, null);
    assert.equal(q.followersAtPost, undefined);
  });

  test('revisits preserve the first mature reading, bound samples, and ignore missing view counts', async () => {
    const b = await browser();
    const t = F.tweet({ id: F.idAt(base), author: me, views: 0 });
    b.ingest([t]);
    for (let i = 1; i <= 96; i++) {
      b.setNow(base + i * 3600e3);
      t.views.count = String(i * 100);
      b.ingest([t]);
    }
    const e = b.data.postLog[t.rest_id];
    assert.ok(e.samples.length <= 12);
    assert.equal(e.samples.find((s) => s[0] >= 30 && s[0] <= 120)[1], 100);
    assert.equal(e.samples.find((s) => s[0] >= 1440)[1], 2400);
    assert.equal(e.metrics.views, 9600);
    const observedAt = e.metrics.observedAt;
    b.setNow(base + 100 * 3600e3);
    delete t.views;
    b.ingest([t]);
    assert.equal(b.data.postLog[t.rest_id].metrics.views, 9600);
    assert.equal(b.data.postLog[t.rest_id].metrics.observedAt, observedAt);
  });

  test('commenters and own conversation replies are deduplicated', async () => {
    const b = await browser();
    const root = F.tweet({ id: F.idAt(base), author: me, views: 5 });
    const comment = F.tweet({ id: F.idAt(base, 1), author: other, inReplyTo: { id: root.rest_id, userId: '1', handle: 'DemoUser' }, conversationId: root.rest_id });
    const reply = F.tweet({ id: F.idAt(base + 60000), author: me, inReplyTo: { id: comment.rest_id, userId: '2', handle: 'writer' }, conversationId: root.rest_id });
    b.setNow(base + 60000);
    b.ingest([root, comment, reply]);
    b.ingest([root, comment, reply]);
    const e = b.data.postLog[root.rest_id];
    assert.equal(e.repliers.length, 1);
    assert.equal(e.engagedIds.length, 1);
    assert.equal(e.firstEngageMin, 1);
  });

  test('your follower count is logged from the 2026 user schema', async () => {
    const b = await browser();
    assert.equal(me.legacy.followers_count, undefined);
    b.ingest([F.tweet({ id: F.idAt(base), author: me })]);
    assert.deepEqual(b.data.followerLog.map((p) => p[1]), [800]);
  });

  test('authors are profiled for the reply-target list without double counting posts', async () => {
    const b = await makeBrowser({}, namespace, { settings: { topicFocus: 'boost' } });
    const researcher = F.user({ id: '9', handle: 'Interp_Lab', name: 'Interp Lab', followers: 21000, bio: 'Research scientist @AnthropicAI' });
    const onTopic = F.tweet({ id: F.idAt(base - 60000), author: researcher, text: 'New paper on arXiv: sparse autoencoders in small transformers', views: 10 });
    const offTopic = F.tweet({ id: F.idAt(base - 30000), author: researcher, text: 'Lovely weather today', views: 10 });
    b.ingest([onTopic, offTopic], 'HomeTimeline');
    b.ingest([onTopic, offTopic], 'HomeTimeline');
    const a = b.data.authorStats.interp_lab;
    assert.equal(a.handle, 'Interp_Lab');
    assert.equal(a.followers, 21000);
    assert.equal(a.tier, 'lab');
    assert.equal(a.tierLabel, 'AnthropicAI');
    assert.equal(a.n, 2);
    assert.equal(a.nTopic, 1);
  });

  test('your niche keywords decide which posts count as on your topic', async () => {
    const b = await makeBrowser({}, namespace, { settings: { nicheKeywords: ['sourdough'] } });
    const baker = F.user({ id: '9', handle: 'baker', name: 'Baker', followers: 2100, bio: 'Bread nerd' });
    const bread = F.tweet({ id: F.idAt(base - 60000), author: baker, text: 'My sourdough starter finally doubled', views: 10 });
    const ai = F.tweet({ id: F.idAt(base - 30000), author: baker, text: 'New paper on arXiv: sparse autoencoders in small transformers', views: 10 });
    b.ingest([bread, ai], 'HomeTimeline');
    const a = b.data.authorStats.baker;
    assert.equal(a.n, 2);
    assert.equal(a.nTopic, 1); // the AI post only counts with the AI and research topic switched on
  });

  test('a page script forging a "__proto__" post id cannot pollute prototypes or storage', async () => {
    const b = await browser();
    const before = Object.getOwnPropertyNames(Object.prototype).sort();
    try {
      b.setNow(base + 3600e3);
      b.ingest([F.tweet({ id: '__proto__', author: other, views: 900 })], 'HomeTimeline');
      b.ingest([F.tweet({ id: '__proto__', author: me, views: 900 })]);
      b.ingest([F.tweet({ id: '__proto__', author: me, inReplyTo: { id: F.idAt(base), userId: '2', handle: 'writer' } })]);
      assert.deepEqual(Object.getOwnPropertyNames(Object.prototype).sort(), before);
      for (const k of ['postLog', 'replyLog', 'curveTracks', 'threadObs']) {
        assert.equal(Object.getPrototypeOf(b.data[k]), Object.prototype, k);
        assert.deepEqual(Object.keys(b.data[k]), [], k);
      }
      b.ingest([F.tweet({ id: F.idAt(base), author: me, views: 900 })]);
      assert.equal(Object.keys(b.data.postLog).length, 1);
    } finally {
      for (const k of Object.getOwnPropertyNames(Object.prototype)) if (!before.includes(k)) delete Object.prototype[k];
    }
  });

  test('a new reply and a feedback vote are saved right away, not on the delayed timer', async () => {
    const b = await browser();
    const parent = F.tweet({ id: F.idAt(base - 60000), author: other, text: 'New paper on sparse autoencoders', views: 900 });
    const reply = F.tweet({ id: F.idAt(base), author: me, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.ingest([parent], 'HomeTimeline');
    assert.deepEqual(b.flushed, []);
    b.ingest([parent, reply], 'CreateTweet');
    assert.ok(b.data.replyLog[reply.rest_id].snapshot);
    assert.deepEqual([...b.flushed].sort(), ['relevance', 'replyLog']);
    assert.deepEqual(b.aside, ['interest', 'reply'], 'and put aside, in case the page goes first');
    b.flushed.length = b.aside.length = 0;
    b.ingest([parent, reply]); // a later sighting only refreshes metrics: the usual delayed write
    assert.deepEqual([b.flushed, b.aside], [[], []]);
    b.feedback(parent.rest_id, 'down');
    assert.equal(b.data.relevance.fb[parent.rest_id].v, -1);
    assert.deepEqual([b.flushed, b.aside], [['relevance'], ['vote']]);
    b.feedback(parent.rest_id, 'clear');
    assert.deepEqual([{ ...b.data.relevance.fb }, b.data.relevance.nNeg], [{}, 0]);
  });

  test('a reply first seen in a thread refresh is scored from the parent as it was before you replied', async () => {
    const b = await browser();
    const text = 'New paper on sparse autoencoders';
    const parent = F.tweet({ id: F.idAt(base - 3600000), author: other, text, views: 900, replies: 4 });
    b.setNow(base - 5 * 60000);
    b.ingest([parent], 'HomeTimeline');
    // You reply at `base` (from the X app, say) and this tab sees it 2 minutes later, in a
    // thread whose copy of the parent already counts your reply and others.
    const later = F.tweet({ id: parent.rest_id, author: other, text, views: 5000, replies: 30 });
    const reply = F.tweet({ id: F.idAt(base), author: me, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.setNow(base + 2 * 60000);
    b.ingest([later, reply], 'TweetDetail');
    const snap = b.data.replyLog[reply.rest_id].snapshot;
    assert.ok(snap);
    assert.equal(snap.views, 900);
    assert.equal(snap.parentReplies, 4);
  });

  test('a reply first seen days later (made in the X app) gets a rebuilt, estimated snapshot', async () => {
    const b = await browser();
    const parent = F.tweet({ id: F.idAt(base - 3600000), author: other, views: 5000, replies: 30 });
    const reply = F.tweet({ id: F.idAt(base), author: me, views: 300, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.setNow(base + 2 * 86400000);
    b.ingest([parent, reply], 'UserTweetsAndReplies');
    const snap = b.data.replyLog[reply.rest_id].snapshot;
    assert.equal(snap.est, 'curve');
    assert.equal(snap.ageMin, 60);
    assert.ok(snap.views > 0 && snap.views < 5000, String(snap.views));
    assert.ok(snap.parentReplies < 30, String(snap.parentReplies));
    assert.ok(b.flushed.includes('replyLog'));
  });

  test('a reply logged earlier without a snapshot gets a rebuilt one when its post shows up', async () => {
    const parent = F.tweet({ id: F.idAt(base - 3600000), author: other, views: 5000, replies: 30 });
    const replyId = F.idAt(base);
    const b = await browser({ replyLog: { [replyId]: { id: replyId, parentId: parent.rest_id, parentHandle: 'writer', createdAt: base, metrics: { views: 300, observedAt: base + 86400000 } } } });
    const reply = F.tweet({ id: replyId, author: me, views: 320, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.setNow(base + 3 * 86400000);
    b.ingest([parent, reply], 'UserTweetsAndReplies');
    assert.equal(b.data.replyLog[replyId].snapshot.est, 'curve');
    assert.equal(b.data.replyLog[replyId].metrics.views, 320);
  });

  test('a reply to a post older than the age filter still gets a reply-time score', async () => {
    const b = await browser();
    const parent = F.tweet({ id: F.idAt(base - 30 * 3600000), author: other, text: 'Old thread worth answering', views: 50000, replies: 12 });
    b.setNow(base - 60000);
    b.ingest([parent], 'HomeTimeline');
    const reply = F.tweet({ id: F.idAt(base), author: me, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.setNow(base);
    b.ingest([reply], 'CreateTweet');
    const snap = b.data.replyLog[reply.rest_id].snapshot;
    assert.ok(snap && Number.isInteger(snap.score));
    assert.ok(snap.ageMin > 24 * 60);
  });

  test('import past replies scrolls your Replies tab until it reaches the requested age', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    assert.equal(b.catchup.shown, 1);
    assert.equal(b.catchup.url, '/DemoUser/with_replies'); // the fragment is dropped so a reload doesn't restart it
    const day = 86400000;
    const page = (daysAgo, n, seq) => {
      const out = [];
      for (let i = 0; i < n; i++) {
        const t = base - daysAgo * day - i * 3600000;
        const parent = F.tweet({ id: F.idAt(t - 3600000, seq + i), author: other, views: 4000, replies: 20 });
        out.push(parent, F.tweet({ id: F.idAt(t, seq + i), author: me, views: 200, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id }));
      }
      return out;
    };
    // The first page: a year-old pinned post above recent replies must not end it.
    const pinned = F.tweet({ id: F.idAt(base - 400 * day), author: me, views: 900 });
    b.ingest([pinned, ...page(1, 4, 0)], 'UserTweetsAndReplies');
    b.runOnce();
    assert.equal(b.catchup.scrolls, 1);
    assert.equal(b.catchup.finished, null);
    b.ingest(page(35, 4, 100), 'UserTweetsAndReplies');
    b.runOnce();
    assert.equal(Object.values(b.data.replyLog).filter((e) => e.snapshot && e.snapshot.est).length, 8);
    // X's Replies tab doesn't list standalone posts: once it is done, the Posts tab is next.
    assert.equal(b.catchup.finished, null);
    assert.match(b.catchup.messages.at(-1), /^Replies done: 8 replies, back to .*\. 8 reply scores rebuilt\. Opening your Posts tab…$/);
    await new Promise((r) => setImmediate(r)); // everything is saved before the tab changes
    assert.match(b.catchup.replaced, /^\/DemoUser#rr-catchup=30&after=8\.8&k=[0-9a-f]{24}$/);
    // The hop to the Posts tab carries a fresh one-time key, saved before the tab changes.
    assert.equal(b.catchup.replaced.split('&k=')[1], b.writes.findLast((w) => w.linkKey).linkKey.k);
    assert.ok(b.writes.some((w) => w.removed === 'linkKey'), 'the key that opened this tab is used up');
    assert.ok(b.flushed.includes('all'), 'every dataset is saved, not just the reply and post logs');
  });

  test('a backup of real captured data passes the import check unchanged', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    const parent = F.tweet({ id: F.idAt(base - 3600e3), author: other, text: 'New paper on sparse autoencoders', views: 4000, replies: 20 });
    const reply = F.tweet({ id: F.idAt(base), author: me, views: 200, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    const post = F.tweet({ id: F.idAt(base - 7200e3), author: me, views: 900 });
    b.ingest([parent, reply, post], 'UserTweetsAndReplies');
    b.ingest([parent], 'HomeTimeline');
    b.feedback(parent.rest_id, 'up');
    for (const key of ['replyLog', 'postLog', 'authorStats', 'curveTracks', 'threadObs', 'relevance', 'followerLog']) {
      const original = JSON.parse(JSON.stringify(b.data[key]));
      const cleaned = b.learn.cleanBackup(key, original);
      assert.ok(cleaned, key);
      assert.equal(cleaned.dropped, 0, key);
      assert.equal(JSON.stringify(cleaned.value), JSON.stringify(original), key);
    }
    assert.ok(Object.keys(b.data.replyLog).length && Object.keys(b.data.relevance.fb || {}).length);
  });

  test('the Posts tab pass reads your standalone posts and reports both passes', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser', hash: '#rr-catchup=30&after=8.8' });
    assert.equal(b.catchup.shown, 1);
    assert.equal(b.catchup.url, '/DemoUser');
    const day = 86400000;
    const posts = (daysAgo, n, seq) => Array.from({ length: n }, (_, i) =>
      F.tweet({ id: F.idAt(base - daysAgo * day - i * 3600000, seq + i), author: me, views: 300 + i }));
    b.ingest(posts(2, 3, 0), 'UserTweets');
    b.runOnce();
    b.ingest(posts(40, 3, 100), 'UserTweets');
    b.runOnce();
    assert.match(b.catchup.finished, /^Done: read 8 replies and 6 posts, back to about .*\. 8 reply scores rebuilt\. That covers the past 30 days\.$/);
    assert.equal(Object.values(b.data.postLog).filter((e) => e.kind === 'post').length, 6);
    const saved = b.writes.findLast((w) => w.onboarding);
    assert.deepEqual([saved.onboarding.done, saved.onboarding.how], [true, 'imported']);
  });

  test('pressing Stop on the Replies tab ends the catch-up there', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    b.catchup.stop();
    await new Promise((r) => setImmediate(r));
    assert.match(b.catchup.finished, /^Stopped\. Read 0 replies\.$/);
    assert.equal(b.catchup.replaced, null);
  });

  test('a catch-up ends when X has nothing older, and only runs on your own profile', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup' });
    for (let i = 0; i < 12 && !b.catchup.finished; i++) b.runOnce();
    assert.match(b.catchup.finished, /X showed no replies or posts of yours/);
    const some = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup' });
    some.ingest([F.tweet({ id: F.idAt(base - 3600e3), author: me, views: 10 })]);
    for (let i = 0; i < 12 && !some.catchup.finished; i++) some.runOnce();
    assert.match(some.catchup.finished, /^Done: read 1 post, back to about .*\. X has nothing older to show\.$/);
    const other = await makeBrowser({}, namespace, { pathname: '/writer/with_replies', hash: '#rr-catchup=30' });
    assert.equal(other.catchup.shown, 0);
    const plain = await makeBrowser({}, namespace, { pathname: '/DemoUser/with_replies' });
    assert.equal(plain.catchup.shown, 0);
  });

  test('the first run asks to import before showing anything, and "Start without importing" remembers the answer', async () => {
    const b = await browser({ onboarding: null });
    assert.ok(b.catchup.asked, 'the welcome prompt shows');
    assert.match(b.catchup.asked.msg, /reads the posts, profiles and notifications X shows you.*stays in this browser/);
    assert.equal(JSON.stringify(b.catchup.asked.buttons.map((x) => x.label)), '["Import","Start without importing"]');
    assert.match(b.catchup.asked.link.url, /PRIVACY\.md$/);
    b.catchup.asked.buttons[1].onClick();
    const saved = b.writes.find((w) => w.onboarding);
    assert.deepEqual([saved.onboarding.done, saved.onboarding.how], [true, 'skipped']);
    // An install that already has data (updated from an older version) is never asked.
    const old = await browser({ onboarding: null, replyLog: { 1: { id: '1', createdAt: base } } });
    assert.equal(old.catchup.asked, null);
  });

  test('nothing is read or kept until the welcome prompt is answered, then what is on screen counts', async () => {
    const viewer = { id: '1', handle: 'DemoUser', name: 'Demo', avatar: null, followers: 59, verified: true, hasVerification: true };
    for (const elsewhere of [false, true]) { // answered here, or on the insights page
      const b = await makeBrowser({ onboarding: null }, namespace, { viewer, settings: { myHandle: '' } });
      b.page.account = 'DemoUser';
      const theirs = F.tweet({ id: F.idAt(base - 3600e3), author: other, views: 900 });
      const mine = F.tweet({ id: F.idAt(base - 1800e3), author: me, views: 40, inReplyTo: { id: theirs.rest_id, userId: '2', handle: 'writer' }, conversationId: theirs.rest_id });
      b.ingest([theirs, mine], 'HomeTimeline');
      for (let i = 0; i < 40; i++) b.ingest([], 'PinnedTimelines'); // X asks for a lot more as it opens
      b.runTimers();
      await b.settle();
      assert.deepEqual(b.writes, []);
      for (const key of ['replyLog', 'postLog', 'authorStats', 'curveTracks', 'threadObs']) assert.equal(Object.keys(b.data[key]).length, 0, key);
      b.setNow(base + 26 * 3600e3); // answered the next day: the counts are still from now
      if (elsewhere) b.changed({ onboarding: { newValue: { done: true, how: 'skipped', at: base } } });
      else b.catchup.asked.buttons[1].onClick();
      b.runTimers();
      await b.settle();
      assert.equal(Object.keys(b.data.replyLog).join(), mine.rest_id);
      assert.equal(b.data.replyLog[mine.rest_id].metrics.observedAt, base);
      assert.equal(Object.keys(b.data.authorStats).join(), 'writer');
    }
  });

  test('a link from elsewhere cannot start anything before setup: the welcome prompt shows instead', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser', hash: '#rr-import=180', trusted: false });
    assert.equal(JSON.stringify(b.catchup.asked.buttons.map((x) => x.label)), '["Import","Start without importing"]');
    assert.equal(b.catchup.shown, 0);
  });

  test('import finds the account logged in, saves it as your handle and opens its Replies tab', async () => {
    const b = await makeBrowser({}, namespace, { hash: '#rr-import=180' });
    assert.equal(b.catchup.asked, null); // an import link skips the question
    b.page.account = 'buddy_1';
    await new Promise((r) => setImmediate(r));
    b.runOnce(); // the first look for X's side bar
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(b.writes.find((w) => w.settings).settings.myHandle, 'buddy_1');
    assert.match(b.catchup.replaced, /^\/buddy_1\/with_replies#rr-catchup=180&k=[0-9a-f]{24}$/);
  });

  test('an import or catch-up link Reply Radar did not open asks before doing anything', async () => {
    for (const hash of ['#rr-import=3650', '#rr-catchup=30', '#rr-import=180&k=ffffffffffffffffffffffff']) {
      const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash, trusted: false });
      b.page.account = 'someone_else';
      await new Promise((r) => setImmediate(r));
      b.runTimers();
      assert.ok(b.catchup.asked, hash);
      assert.equal(JSON.stringify(b.catchup.asked.buttons.map((x) => x.label)), '["Start","Not now"]', hash);
      assert.equal(b.catchup.shown, 0, hash); // nothing scrolls
      assert.equal(b.catchup.replaced, null, hash);
      assert.ok(!b.writes.some((w) => w.settings), hash); // the handle is not changed
    }
    // Pressing Start runs it.
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup=30', trusted: false });
    b.catchup.asked.buttons[0].onClick();
    assert.equal(b.catchup.shown, 1);
  });

  test('with no handle set, the account logged in becomes yours', async () => {
    const b = await makeBrowser({ replyLog: { 1: { id: '1', createdAt: base } } }, namespace, { settings: { myHandle: '' } });
    b.page.account = 'new_person';
    b.runTimers();
    await new Promise((r) => setImmediate(r));
    assert.equal(b.writes.find((w) => w.settings).settings.myHandle, 'new_person');
  });

  test('import says so when no one is logged in to X', async () => {
    const b = await makeBrowser({}, namespace, { hash: '#rr-import' });
    for (let i = 0; i < 50 && !b.catchup.finished; i++) {
      b.runOnce();
      await new Promise((r) => setImmediate(r));
    }
    assert.match(b.catchup.finished, /Log in to X/);
    assert.equal(b.catchup.replaced, null);
  });

  test('a finished catch-up completes the first-run import', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser', hash: '#rr-catchup=30' });
    for (let i = 0; i < 12 && !b.catchup.finished; i++) b.runOnce();
    const saved = b.writes.findLast((w) => w.onboarding);
    assert.deepEqual([saved.onboarding.done, saved.onboarding.how], [true, 'imported']);
  });

  test('a catch-up counts the page it opened with, and thread parts as neither replies nor posts', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup=30' });
    const root = F.tweet({ id: F.idAt(base - 3600e3), author: me, views: 10 });
    const part = F.tweet({ id: F.idAt(base - 3500e3), author: me, inReplyTo: { id: root.rest_id, userId: '1', handle: 'DemoUser' }, conversationId: root.rest_id });
    b.ingest([root, part, F.tweet({ id: F.idAt(base - 7200e3), author: me, views: 10 })]); // before the first step
    for (let i = 0; i < 12 && !b.catchup.finished; i++) b.runOnce();
    assert.match(b.catchup.finished, /^Done: read 2 posts, /);
  });

  test('Stop also works between the Replies tab and the Posts tab', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    for (let i = 0; i < 12 && !/^Replies done/.test(b.catchup.messages.at(-1)); i++) b.runOnce();
    assert.match(b.catchup.messages.at(-1), /^Replies done/);
    b.catchup.stop();
    await b.settle();
    assert.equal(b.catchup.replaced, null, 'the tab stays here');
    assert.equal(b.catchup.stoppedMoving, 1);
    assert.match(b.catchup.finished, /^Stopped\./);
    assert.equal(b.db.onboarding.done, true);
  });

  test('Stop during an import keeps it from opening your Replies tab', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { hash: '#rr-import=180' });
    await b.settle();
    b.catchup.stop();
    b.page.account = 'buddy_1';
    for (let i = 0; i < 3; i++) { b.runOnce(); await b.settle(); }
    assert.equal(b.catchup.replaced, null);
    assert.match(b.catchup.finished, /^Import stopped/);
    assert.deepEqual([b.db.onboarding.done, b.db.onboarding.how], [true, 'skipped']);
  });

  test('an import without anyone logged in says so, also to the welcome page', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { hash: '#rr-import=180' });
    await b.settle();
    for (let i = 0; i < 200 && !b.catchup.finished; i++) { b.runOnce(); await b.settle(); }
    assert.match(b.catchup.finished, /^Log in to X/);
    assert.deepEqual([b.db.onboarding.done, b.db.onboarding.how], [false, 'login']);
  });

  test('while another tab runs the first import, this one neither asks nor draws', async () => {
    const running = { done: false, how: 'importing', at: base - 60000 };
    const b = await browser({ onboarding: running, replyLog: { 1: { id: '1', createdAt: base } } });
    b.page.articles = [{ id: F.idAt(base - 60000), handle: 'writer' }];
    b.runTimers();
    assert.equal(b.catchup.asked, null);
    assert.deepEqual(b.badges, []);
    assert.equal(b.panel.applied.at(-1).hidden, true);
    // Its tab was closed: nothing renews the import, so this one starts drawing.
    b.setNow(base + 10 * 60000);
    b.changed({ profile: { newValue: { handleL: 'demouser' } } });
    b.runTimers();
    assert.equal(b.panel.applied.at(-1).hidden, false);
  });

  test('the welcome box makes way when another tab starts the import, and comes back if that is given up', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace);
    b.runTimers();
    assert.ok(b.catchup.asked);
    b.catchup.asked = null;
    const hidden = b.catchup.hidden;
    b.changed({ onboarding: { newValue: { done: false, how: 'importing', at: base } } });
    b.runTimers();
    assert.equal(b.catchup.hidden, hidden + 1);
    assert.equal(b.catchup.asked, null);
    b.changed({ onboarding: { newValue: { done: false, how: 'importing', at: 0 } } }); // its tab was closed before it read anything
    b.runTimers();
    b.nodesAdded();
    b.runTimers();
    assert.match(b.catchup.asked.msg, /^Welcome/);
  });

  test('closing the tab in the middle of the first import says so at once', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=180' });
    await b.settle();
    assert.deepEqual([b.db.onboarding.how, b.db.onboarding.at, b.db.onboarding.handle], ['importing', base, 'DemoUser']);
    b.event('pagehide');
    await b.settle();
    assert.deepEqual([b.db.onboarding.done, b.db.onboarding.how, b.db.onboarding.at], [false, 'importing', 0]);
  });

  test('a new install explains the numbers on the posts once', async () => {
    const at = F.idAt(base - 600e3);
    const b = await browser({ onboarding: { done: true, how: 'skipped', at: base - 1000 } });
    b.page.articles = [{ id: at, handle: 'writer' }];
    b.ingest([F.tweet({ id: at, author: F.user({ id: '2', handle: 'writer' }) })], 'HomeTimeline');
    b.runTimers();
    await b.settle();
    b.nodesAdded();
    b.runTimers();
    assert.equal(b.page.explained, 1);
    assert.equal(b.db.onboarding.explained, true);
    // Someone who set it up long ago knows them.
    const old = await browser({ onboarding: { done: true, how: 'imported', at: base - 30 * 864e5 } });
    old.page.articles = [{ id: at, handle: 'writer' }];
    old.ingest([F.tweet({ id: at, author: F.user({ id: '2', handle: 'writer' }) })], 'HomeTimeline');
    old.runTimers();
    assert.equal(old.page.explained, undefined);
  });

  test('skipping setup in the popup or on the insights page also finds your handle', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { settings: { myHandle: '' } });
    b.page.account = 'new_person';
    b.runTimers();
    await b.settle();
    assert.ok(!b.writes.some((w) => w.settings), 'not while the welcome prompt is open');
    b.changed({ onboarding: { newValue: { done: true, how: 'skipped', at: base } } });
    b.runTimers();
    await b.settle();
    assert.equal(b.db.settings.myHandle, 'new_person');
  });

  test('your follower count and Premium status come with the page, before X sends anything of yours', async () => {
    const viewer = { id: '1', handle: 'DemoUser', name: 'Demo', avatar: null, followers: 59, verified: true, hasVerification: true };
    const b = await browser({ replyLog: { 5: { id: '5', createdAt: base, parentId: '4' } }, followerLog: [[base - 864e5, 50]] }, { viewer });
    b.runTimers();
    await b.settle();
    assert.deepEqual([b.db.profile.followers, b.db.profile.premium, b.db.profile.id], [59, true, '1']);
    assert.equal(JSON.stringify(b.data.followerLog), JSON.stringify([[base - 864e5, 50, '1'], [base, 59, '1']]));
    assert.equal(b.data.replyLog[5].by, '1', 'entries from before accounts were told apart are this account\'s');
    // A newer count from X's own responses is not undone by the page's older one.
    b.ingest([F.tweet({ id: F.idAt(base), author: F.user({ id: '1', handle: 'DemoUser', followers: 61 }) })]);
    b.runTimers();
    await b.settle();
    assert.equal(b.db.profile.followers, 61);
  });

  test('logged in with another account, it asks which one to log and keeps their numbers apart', async () => {
    const mineOld = { 5: { id: '5', by: '1', createdAt: base - 864e5, parentId: '4', metrics: { views: 10, observedAt: base } } };
    const viewer = { id: '77', handle: 'Second_Acct', name: 'B', avatar: null, followers: 12, verified: false, hasVerification: true };
    const make = () => browser({ replyLog: structuredClone(mineOld), profile: { handleL: 'demouser', handle: 'DemoUser', id: '1', followers: 800 } },
      { account: 'Second_Acct', viewer });
    const b = await make();
    b.runTimers();
    assert.match(b.catchup.asked.msg, /logged in to X as @Second_Acct.*@DemoUser/);
    assert.deepEqual([...b.catchup.asked.buttons].map((x) => x.label), ['Switch to @Second_Acct', 'Keep @DemoUser']);
    b.catchup.asked.buttons[0].onClick();
    b.runTimers();
    await b.settle();
    assert.equal(b.db.settings.myHandle, 'Second_Acct');
    assert.deepEqual([b.db.profile.id, b.db.profile.followers], ['77', 12]);
    const theirs = F.user({ id: '77', handle: 'Second_Acct', followers: 12 });
    const parent = F.tweet({ id: F.idAt(base - 60000), author: other, views: 900 });
    const reply = F.tweet({ id: F.idAt(base), author: theirs, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.ingest([parent, reply], 'CreateTweet');
    assert.equal(b.data.replyLog[reply.rest_id].by, '77');
    assert.equal(b.data.replyLog[5].by, '1');
    assert.deepEqual(Object.keys(b.learn.forAccount(b.data, { id: '77', handleL: 'second_acct' }).replyLog), [reply.rest_id]);
    // Typed in Settings before X is open with it: the first account's number is remembered with its handle.
    assert.deepEqual({ ...b.db.profile.known }, { demouser: '1' });

    const keep = await make();
    keep.runTimers();
    keep.catchup.asked.buttons[1].onClick();
    await keep.settle();
    assert.match(keep.page.said, /keeps logging @DemoUser and won't ask about @Second_Acct again/);
    assert.deepEqual([keep.db.settings.myHandle, keep.db.settings.otherAccounts.join()], ['DemoUser', 'Second_Acct']);
    keep.catchup.asked = null;
    keep.runTimers();
    assert.equal(keep.catchup.asked, null, 'asked once');
    keep.page.articles = [{ id: F.idAt(base - 60000), handle: 'writer' }];
    keep.runTimers();
    assert.equal(keep.panel.updates.at(-1).note, 'logging @DemoUser only');

    // Answered in another tab: the question closes here too, and stays away.
    const tab = await make();
    tab.runTimers();
    const hides = tab.catchup.hidden;
    tab.changed({ settings: { newValue: { ...tab.db.settings, otherAccounts: ['Second_Acct'] } } });
    assert.equal(tab.catchup.hidden, hides + 1);
    tab.catchup.asked = null;
    tab.runTimers();
    assert.equal(tab.catchup.asked, null);
  });

  test('entries without an account stay with the one they were logged for, even if its number was never seen', async () => {
    const second = { id: '77', handle: 'Second_Acct', name: 'B', avatar: null, followers: 12, verified: false, hasVerification: true };
    const old = { handleL: 'demouser', handle: 'DemoUser', followers: 800, followersFrom: 'page' };
    const b = await browser({ replyLog: { 5: { id: '5', createdAt: base, parentId: '4' } }, postLog: { 6: { id: '6', createdAt: base } }, followerLog: [[base, 800]], profile: old },
      { account: 'Second_Acct', viewer: second });
    b.runTimers();
    b.catchup.asked.buttons[0].onClick();
    b.runTimers();
    await b.settle();
    assert.equal(b.db.profile.id, '77');
    assert.deepEqual([b.data.replyLog[5].by, b.data.postLog[6].by, b.data.followerLog[0][2]], ['@demouser', '@demouser', '@demouser']);
    assert.deepEqual(Object.keys(b.learn.forAccount(b.data, { id: '77', handleL: 'second_acct' }).replyLog), []);

    // Back with the first account, whose number X now gives: they are its own again.
    const first = { ...second, id: '1', handle: 'DemoUser', followers: 801 };
    const back = await browser({ replyLog: structuredClone(b.data.replyLog), postLog: structuredClone(b.data.postLog), profile: structuredClone(b.db.profile) },
      { account: 'DemoUser', viewer: first });
    back.runTimers();
    await back.settle();
    assert.deepEqual([back.db.profile.id, back.data.replyLog[5].by, back.data.postLog[6].by], ['1', '1', '1']);
    assert.deepEqual({ ...back.db.profile.known }, { second_acct: '77' });
  });

  test('deleting everything during an import stops it, saves nothing more and asks again', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    b.runOnce();
    const parent = F.tweet({ id: F.idAt(base - 60000), author: other, views: 900 });
    const reply = F.tweet({ id: F.idAt(base), author: me, inReplyTo: { id: parent.rest_id, userId: '2', handle: 'writer' }, conversationId: parent.rest_id });
    b.ingest([parent, reply]);
    assert.equal(Object.keys(b.data.replyLog).length, 1);
    assert.equal(b.db.onboarding.how, 'importing');
    delete b.db.onboarding;
    const { scrolls } = b.catchup;
    const writes = b.writes.length;
    const flushed = b.flushed.length;
    b.changed({ onboarding: { oldValue: {} }, __rrWriter: { oldValue: {} } }); // storage.local.clear()
    b.runTimers();
    await b.settle();
    assert.deepEqual([b.catchup.scrolls, b.writes.length, b.flushed.length, b.catchup.finished], [scrolls, writes, flushed, null]);
    assert.deepEqual(b.data.replyLog, {});
    assert.match(b.catchup.asked.msg, /^Welcome to Reply Radar/);
    // Importing again from this page loads it afresh: X won't send it the same posts twice.
    b.page.account = 'DemoUser';
    b.catchup.asked.buttons[0].onClick();
    await b.settle();
    assert.equal(b.catchup.reloaded, true);
    assert.match(b.catchup.url, /^\/DemoUser\/with_replies#rr-catchup=180&k=/);
  });

  test('an update during an import stops the reading and says so', async () => {
    const b = await makeBrowser({ onboarding: null }, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    b.runOnce();
    const { scrolls } = b.catchup;
    b.orphan();
    b.runTimers();
    await b.settle();
    assert.equal(b.catchup.scrolls, scrolls);
    assert.match(b.catchup.asked.msg, /updated, reloaded or removed, so it stopped reading your history/);
    assert.deepEqual([b.catchup.finished, b.catchup.replaced], [null, null]);
  });

  test('a new handle on the same account is followed without asking', async () => {
    const viewer = { id: '1', handle: 'DemoRenamed', name: 'Demo', avatar: null, followers: 801, verified: false, hasVerification: true };
    const b = await browser({ replyLog: { 5: { id: '5', by: '1', createdAt: base } }, profile: { handleL: 'demouser', handle: 'DemoUser', id: '1', followers: 800 } },
      { account: 'DemoRenamed', viewer });
    b.runTimers();
    await b.settle();
    assert.equal(b.catchup.asked, null);
    assert.deepEqual([b.db.settings.myHandle, b.db.profile.handleL, b.db.profile.id], ['DemoRenamed', 'demorenamed', '1']);
  });

  test('a page that still names the old handle does not change it back', async () => {
    const profile = { handleL: 'demouser', handle: 'DemoUser', id: '1', followers: 800 };
    const viewer = { id: '1', handle: 'DemoUser', name: 'Demo', avatar: null, followers: 800, verified: false, hasVerification: true };
    const b = await browser({ replyLog: { 5: { id: '5', by: '1', createdAt: base } }, profile }, { account: 'DemoUser', viewer });
    b.runTimers();
    await b.settle();
    const writes = b.writes.length;
    // A newer tab saw the new handle: first the setting arrives, then the profile.
    b.changed({ settings: { newValue: { ...b.db.settings, myHandle: 'DemoRenamed' } } });
    b.runOnce();
    b.changed({ profile: { newValue: { ...profile, handleL: 'demorenamed', handle: 'DemoRenamed' } } });
    for (let i = 0; i < 3; i++) { b.nodesAdded(); b.runTimers(); await b.settle(); }
    assert.ok(!b.writes.slice(writes).some((w) => w.settings));
    b.catchup.asked = null;
    b.runTimers();
    assert.equal(b.catchup.asked, null, 'and it is no other account to ask about');
  });

  test('a backup from before accounts were told apart belongs to the account restored with it', async () => {
    const viewer = { id: '77', handle: 'Second_Acct', name: 'B', avatar: null, followers: 12, verified: false, hasVerification: true };
    const b = await makeBrowser({ onboarding: null }, namespace, { account: 'Second_Acct', viewer, settings: { myHandle: '' } });
    const replyLog = { 5: { id: '5', createdAt: base - 864e5, parentId: '4' } };
    b.changed({ settings: { newValue: { myHandle: 'DemoUser' } }, profile: { newValue: { handleL: 'demouser', handle: 'DemoUser', id: '1' } },
      replyLog: { newValue: replyLog }, onboarding: { newValue: { done: true, how: 'restored', at: base } } });
    b.runTimers();
    await b.settle();
    assert.match(b.catchup.asked.msg, /logged in to X as @Second_Acct/);
    b.catchup.asked.buttons[0].onClick();
    b.runTimers();
    await b.settle();
    assert.equal(b.data.replyLog[5].by, '1');
  });

  test('Favorite and Ignore switch off again, and an author is on one list only', async () => {
    const b = await browser({ replyLog: { 1: { id: '1', createdAt: base } } });
    const t = F.tweet({ id: F.idAt(base - 60000), author: other, views: 900 });
    b.ingest([t], 'HomeTimeline');
    const lists = async (action) => {
      b.feedback(t.rest_id, action);
      for (let i = 0; i < 4; i++) await b.settle();
      return [b.db.settings.favoriteAuthors.join(), b.db.settings.ignoredAuthors.join()];
    };
    assert.deepEqual(await lists('favorite'), ['writer', '']);
    assert.deepEqual(await lists('ignore'), ['', 'writer']);
    assert.deepEqual(await lists('ignore'), ['', '']);
    assert.deepEqual(await lists('favorite'), ['writer', '']);
    assert.deepEqual(await lists('favorite'), ['', '']);
  });

  test('the panel ranks only posts that were on the page, and steps aside for X\'s photo viewer', async () => {
    const b = await browser({ replyLog: { 1: { id: '1', createdAt: base } } });
    const [shown, sent] = [1, 2].map((i) => F.tweet({ id: F.idAt(base - 60000, i), author: other, views: 900 }));
    b.ingest([shown, sent], 'TweetDetail');
    b.page.articles = [{ id: shown.rest_id, handle: 'writer' }];
    b.runTimers();
    assert.deepEqual([b.panel.updates.at(-1).ids.join(), b.panel.updates.at(-1).candidates, b.panel.updates.at(-1).tracked], [shown.rest_id, 1, 1]);
    b.page.articles.push({ id: sent.rest_id, handle: 'writer' }); // X draws a post after its data came
    b.nodesAdded();
    b.runTimers();
    assert.equal(b.panel.updates.at(-1).tracked, 2);
    b.page.overlay = true;
    b.ingest([shown], 'TweetDetail');
    b.runTimers();
    assert.equal(b.panel.applied.at(-1).hidden, true);
    b.page.overlay = false;
    b.event('visibilitychange');
    assert.equal(b.panel.applied.at(-1).hidden, false);
    // Grok or Chat open in the corner: only a panel that is still in that corner steps aside.
    b.page.drawer = true;
    b.nodesAdded();
    b.runTimers();
    assert.equal(b.panel.applied.at(-1).hidden, true);
    b.changed({ settings: { newValue: { ...b.db.settings, panelPos: { right: 900, bottom: 400 } } } });
    b.nodesAdded();
    b.runTimers();
    assert.equal(b.panel.applied.at(-1).hidden, false);
    // X's page for Grok or Chat fills the corner wherever the panel is.
    for (const [pathname, hidden] of [['/i/grok', true], ['/home', false]]) {
      b.location.pathname = pathname;
      b.nodesAdded();
      b.runTimers();
      assert.equal(b.panel.applied.at(-1).hidden, hidden);
    }
  });

  test('the panel is checked against the page when X changes it, and when it opens again', async () => {
    const b = await browser({ replyLog: { 1: { id: '1', createdAt: base } } });
    b.runTimers();
    const before = b.panel.relayouts;
    b.nodesAdded();
    b.runTimers();
    assert.equal(b.panel.relayouts, before + 1, 'once per render pass');
    // Folded, its list isn't kept up to date; opened, it is at once.
    const updates = b.panel.updates.length;
    b.handlers().onShow();
    assert.equal(b.panel.updates.length, updates + 1);
    b.changed({ settings: { newValue: { ...b.db.settings, panelCollapsed: true } } });
    b.runTimers();
    b.handlers().onShow();
    assert.equal(b.panel.updates.length, updates + 1);
  });

  test('the panel leaves out posts scored below the dimming threshold, and says so when none are left', async () => {
    for (const [dimThreshold, listed] of [[0, 1], [100, 0]]) {
      const b = await browser({ replyLog: { 1: { id: '1', createdAt: base } } }, { settings: { dimThreshold } });
      const t = F.tweet({ id: F.idAt(base - 5 * 3600e3), author: other, views: 900, replies: 40 });
      b.ingest([t], 'HomeTimeline');
      b.page.articles = [{ id: t.rest_id, handle: 'writer' }];
      b.runTimers();
      const { ids, candidates, tracked } = b.panel.updates.at(-1);
      assert.deepEqual([ids.length, candidates, tracked], [listed, listed, 1]);
    }
  });

  test('an ad without a link to its post is marked as an ad', async () => {
    const b = await browser({ replyLog: { 1: { id: '1', createdAt: base } } });
    b.page.articles = [{ ad: true }, {}];
    b.runTimers();
    assert.deepEqual([...new Set(b.badges.map((x) => x.excluded))], ['promoted']);
    assert.ok(b.badges.every((x) => x.article.ad));
  });

  test('logged text shows links as X does', async () => {
    const b = await browser();
    const t = F.tweet({ id: F.idAt(base), author: me, text: 'Read https://t.co/abc' });
    t.legacy.entities.urls = [{ url: 'https://t.co/abc', display_url: 'example.com/post', expanded_url: 'https://example.com/post' }];
    b.ingest([t]);
    assert.equal(b.data.postLog[t.rest_id].text, 'Read example.com/post');
    assert.equal(b.data.postLog[t.rest_id].urlCount, 1);
    assert.equal(b.data.postLog[t.rest_id].by, '1');
  });

  test('two tabs whose profile pages show different follower counts stop rewriting each other', async () => {
    const b = await browser();
    const profileWrites = () => b.writes.filter((w) => w.profile).map((w) => w.profile.followers);
    b.location.pathname = '/DemoUser';
    b.page.followers = 1001;
    b.runTimers();
    assert.deepEqual(profileWrites(), [1001]);
    // The other tab's page still says 1000; its write repaints this tab every time.
    const otherTab = { profile: { newValue: { handleL: 'demouser', handle: 'DemoUser', followers: 1000, followersFrom: 'page' } } };
    for (let i = 0; i < 5; i++) {
      b.changed(otherTab);
      b.runTimers();
    }
    assert.deepEqual(profileWrites(), [1001]);
    b.page.followers = 1002; // a fresh reading on this tab's page is still saved
    b.changed(otherTab);
    b.runTimers();
    assert.deepEqual(profileWrites(), [1001, 1002]);
  });

  test('a favorite is on its way to storage before the click is over, and nothing is read first', async () => {
    const b = await browser();
    b.ingest([F.tweet({ id: F.idAt(base - 6e4), author: other, views: 500 })], 'HomeTimeline');
    b.writes.length = 0;
    b.feedback(F.idAt(base - 6e4), 'favorite');
    assert.deepEqual(b.writes.map((w) => w.settings && w.settings.favoriteAuthors), [['writer']]);
    assert.equal(b.writes[0].settings.myHandle, 'DemoUser', 'with the other settings as they were');
  });

  test('a page back from the back/forward cache takes in the settings that were changed meanwhile', async () => {
    const b = await browser();
    b.db.settings = { ...b.db.settings, favoriteAuthors: ['someone'], showPanel: false };
    await b.event('pageshow', { persisted: false });
    assert.equal(b.panel.applied.at(-1).show, true);
    await b.event('pageshow', { persisted: true });
    b.runTimers();
    assert.equal(b.panel.applied.at(-1).show, false);
    b.writes.length = 0;
    b.handlers().onMove({ right: 5, bottom: 5 });
    assert.deepEqual(b.writes[0].settings.favoriteAuthors, ['someone']);
  });

  test('replacing the curve or thread datasets from the options page refits the models', async () => {
    const b = await browser();
    b.runTimers();
    let fits = 0;
    const fitSteps = b.learn.fitSteps;
    b.learn.fitSteps = (...args) => { fits++; return fitSteps(...args); };
    b.changed({ curveTracks: { newValue: {} }, threadObs: { newValue: {} } }); // "Reset models"
    b.runTimers();
    await b.settle();
    assert.equal(fits, 1);
    b.changed({ threadObs: { newValue: {} } }); // an import
    b.runTimers();
    await b.settle();
    assert.equal(fits, 2);
    // An X tab's routine flush of the same keys carries the writer key: no refit.
    b.changed({ __rrWriter: { newValue: { tab: 'other', seq: 1, keys: ['curveTracks'] } }, curveTracks: { newValue: {} } });
    b.runTimers();
    assert.equal(fits, 2);
  });

  test('opening X fits the models a little at a time too, and nothing is scored before they are there', async () => {
    const b = await browser({}, { step: 5 });
    b.ingest([F.tweet({ id: F.idAt(base - 6e4), author: other, text: 'hello there', views: 500 })], 'HomeTimeline');
    let turns = 0;
    while (!b.panel.applied.length && turns < 200) {
      turns++;
      b.runOnce();
      await b.settle();
    }
    assert.ok(turns > 3 && turns < 200, `ready after ${turns} turns`);
    assert.deepEqual(Object.keys(b.data.authorStats), ['writer'], 'what X sent meanwhile was kept');
  });

  test('fitting the models leaves the page its turn, and one asked for meanwhile comes after it', async () => {
    const b = await browser();
    b.runTimers();
    const { fitSteps } = b.learn;
    const reset = () => b.changed({ threadObs: { newValue: {} } });
    const inTurn = new Map(); // steps made in each turn of the page
    const log = [];
    b.learn.fitSteps = function* (...args) {
      const it = fitSteps(...args);
      log.push('start');
      for (let s = it.next(); ; s = it.next()) {
        inTurn.set(b.clock.turns, (inTurn.get(b.clock.turns) || 0) + 1);
        if (s.done) {
          assert.ok(s.value.curve && s.value.followers && s.value.fittedAt);
          log.push('done');
          return s.value;
        }
        if (inTurn.size === 3 && log.length === 1) { // while the first is under way
          reset();
          log.push('asked');
        }
        yield;
      }
    };
    b.clock.step = 5; // a few steps fill a slice
    reset();
    for (let i = 0; i < 3; i++) { // the second starts once the first has ended
      b.runTimers();
      await b.settle();
    }
    assert.deepEqual(log, ['start', 'asked', 'done', 'start', 'done']);
    assert.ok(inTurn.size > 6 && Math.max(...inTurn.values()) <= 3, `${[...inTurn.values()]} steps at once`);
  });

}
