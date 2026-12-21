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
async function makeBrowser(initial = {}, namespace = 'chrome', { pathname = '/home', hash = '', settings = {}, trusted = true } = {}) {
  if (trusted && hash.startsWith('#rr-')) hash += '&k=' + LINK_KEY;
  let now = base;
  const listeners = {};
  let store;
  let onChanged;
  let handlers;
  const timers = new Map();
  let timerId = 0;
  const writes = [];
  const flushed = [];
  const page = { followers: null };
  const catchupUi = { shown: 0, messages: [], finished: null, hidden: 0, scrolls: 0, stop: null, asked: null, replaced: null };
  const RealDate = Date;
  class FakeDate extends RealDate { static now() { return now; } }
  const c = vm.createContext({ console, Date: FakeDate, setInterval() {}, crypto: globalThis.crypto,
    setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout(id) { timers.delete(id); },
    location: { pathname, hash, search: '', replace(url) { catchupUi.replaced = url; } }, MutationObserver: class { observe() {} },
    history: { state: null, replaceState(_s, _t, url) { catchupUi.url = url; } },
    window: { scrollTo() { catchupUi.scrolls++; } },
    document: { body: {}, documentElement: { scrollHeight: 5000 }, hidden: false,
      addEventListener(n, fn) { listeners[n] = fn; }, dispatchEvent() {}, querySelectorAll() { return []; } },
    CustomEvent: class {}, [namespace]: { runtime: { id: 'test' }, storage: {
      local: {
        async get() { return { settings: { myHandle: 'DemoUser', ...settings }, linkKey: { k: LINK_KEY, at: base } }; },
        async set(obj) { writes.push(structuredClone(obj)); },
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
  c.Clout.store = { WRITER_KEY: '__rrWriter', createStore({ defaults }) {
    const data = {};
    store = { data, async load() { Object.assign(data, structuredClone({ ...defaults, ...initial })); },
      mutate(k, fn) { fn(data[k]); }, flush(keys = ['all']) { flushed.push(...keys); return Promise.resolve(); }, applyChanges() {} };
    return store;
  } };
  c.Clout.dom = { profileFollowers: () => page.followers, accountHandle: () => page.account || null };
  const noop = () => {};
  c.Clout.ui = { setHandlers(h) { handlers = h; }, installTooltipHandlers: noop, decorate: noop, removeAll: noop,
    installCopyHandlers: noop, addCopyButton: noop, removeCopyButtons: noop,
    panel: { mount: noop, apply: noop, update: noop },
    catchup: {
      show(onStop) { catchupUi.shown++; catchupUi.stop = onStop; },
      update(msg) { catchupUi.messages.push(msg); },
      finish(msg) { catchupUi.finished = msg; },
      ask(msg, buttons) { catchupUi.asked = { msg, buttons }; },
      hide() { catchupUi.hidden++; },
    } };
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/content/main.js'), 'utf8'), c);
  const settle = () => new Promise(setImmediate);
  await settle();
  return {
    data: store.data, writes, flushed, page, catchup: catchupUi, location: c.location, learn: c.Clout.learn,
    setNow(t) { now = t; },
    ingest(tweets, op = 'UserTweets') {
      listeners['clout:payload']({ detail: op + '\0' + JSON.stringify(F.timeline(tweets.map((t) => F.entry(t)))) });
    },
    // A storage.onChanged event, e.g. another tab's or the options page's write.
    changed(changes) { onChanged(structuredClone(changes), 'local'); },
    feedback(id, action) { handlers.onFeedback(id, action); },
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
        for (const fn of due) fn();
      }
    },
  };
}
const me = F.user({ id: '1', handle: 'DemoUser', followers: 800 });
const other = F.user({ id: '2', handle: 'writer', followers: 20000 });

for (const namespace of ['chrome', 'browser']) {
  const test = (name, fn) => nodeTest(`${namespace}: ${name}`, fn);
  const browser = (initial) => makeBrowser(initial, namespace);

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
    b.flushed.length = 0;
    b.ingest([parent, reply]); // a later sighting only refreshes metrics: the usual delayed write
    assert.deepEqual(b.flushed, []);
    b.feedback(parent.rest_id, 'down');
    assert.equal(b.data.relevance.fb[parent.rest_id].v, -1);
    assert.deepEqual(b.flushed, ['relevance']);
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
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup=30&after=8.8' });
    assert.equal(b.catchup.shown, 1);
    assert.equal(b.catchup.url, '/DemoUser');
    const day = 86400000;
    const posts = (daysAgo, n, seq) => Array.from({ length: n }, (_, i) =>
      F.tweet({ id: F.idAt(base - daysAgo * day - i * 3600000, seq + i), author: me, views: 300 + i }));
    b.ingest(posts(2, 3, 0), 'UserTweets');
    b.runOnce();
    b.ingest(posts(40, 3, 100), 'UserTweets');
    b.runOnce();
    assert.match(b.catchup.finished, /^Done: 8 replies and 6 posts, back to .*\. 8 reply scores rebuilt\. Reached 30 days back\.$/);
    assert.equal(Object.values(b.data.postLog).filter((e) => e.kind === 'post').length, 6);
    const saved = b.writes.find((w) => w.onboarding);
    assert.deepEqual([saved.onboarding.done, saved.onboarding.how], [true, 'imported']);
  });

  test('pressing Stop on the Replies tab ends the catch-up there', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser/with_replies', hash: '#rr-catchup=30' });
    b.catchup.stop();
    await new Promise((r) => setImmediate(r));
    assert.match(b.catchup.finished, /^Done: 0 replies\. Stopped\.$/);
    assert.equal(b.catchup.replaced, null);
  });

  test('a catch-up ends when X has nothing older, and only runs on your own profile', async () => {
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup' });
    for (let i = 0; i < 12 && !b.catchup.finished; i++) b.runOnce();
    assert.match(b.catchup.finished, /X has nothing older to show/);
    const other = await makeBrowser({}, namespace, { pathname: '/writer/with_replies', hash: '#rr-catchup=30' });
    assert.equal(other.catchup.shown, 0);
    const plain = await makeBrowser({}, namespace, { pathname: '/DemoUser/with_replies' });
    assert.equal(plain.catchup.shown, 0);
  });

  test('the first run asks to import before showing anything, and "Not now" remembers the answer', async () => {
    const b = await browser();
    assert.ok(b.catchup.asked, 'the welcome prompt shows');
    assert.equal(JSON.stringify(b.catchup.asked.buttons.map((x) => x.label)), '["Import","Not now"]');
    b.catchup.asked.buttons[1].onClick();
    const saved = b.writes.find((w) => w.onboarding);
    assert.deepEqual([saved.onboarding.done, saved.onboarding.how], [true, 'skipped']);
    // An install that already has data (updated from an older version) is never asked.
    const old = await browser({ replyLog: { 1: { id: '1', createdAt: base } } });
    assert.equal(old.catchup.asked, null);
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
    const b = await makeBrowser({}, namespace, { pathname: '/DemoUser', hash: '#rr-catchup=30' });
    for (let i = 0; i < 12 && !b.catchup.finished; i++) b.runOnce();
    const saved = b.writes.find((w) => w.onboarding);
    assert.deepEqual([saved.onboarding.done, saved.onboarding.how], [true, 'imported']);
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

  test('replacing the curve or thread datasets from the options page refits the models', async () => {
    const b = await browser();
    b.runTimers();
    let fits = 0;
    const fitAll = b.learn.fitAll;
    b.learn.fitAll = (...args) => { fits++; return fitAll(...args); };
    b.changed({ curveTracks: { newValue: {} }, threadObs: { newValue: {} } }); // "Reset models"
    b.runTimers();
    assert.equal(fits, 1);
    b.changed({ threadObs: { newValue: {} } }); // an import
    b.runTimers();
    assert.equal(fits, 2);
    // An X tab's routine flush of the same keys carries the writer key: no refit.
    b.changed({ __rrWriter: { newValue: { tab: 'other', seq: 1, keys: ['curveTracks'] } }, curveTracks: { newValue: {} } });
    b.runTimers();
    assert.equal(fits, 2);
  });

}
