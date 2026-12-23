// The datasets that are kept in many parts (src/shared/data.js), saved by one or several tabs.
const test = require('node:test');
const assert = require('node:assert/strict');
const { data: Data, relevance: Relevance } = require('./load.js');
const { wait, makeBrowser, makeWorld, openSplitTab, stored, plain, holds, same, logReply, count, interest } = require('./fake-browser.js');

test('a save reads and writes only the parts its edits touch', async () => {
  const b = makeWorld(1, { slow: 1 });
  Object.assign(b.db, Data.toStorage({ replyLog: Object.fromEntries(Array.from({ length: 500 }, (_, i) => ['r' + i, { id: 'r' + i }])) }));
  const tab = await openSplitTab(b);
  b.log.length = 0;
  logReply(tab, 'r1', { text: 'new' });
  interest(tab, ['one', 'two'], 'writer', 'r1');
  await tab.flush();
  await b.quiet();
  assert.deepEqual(b.log.filter((x) => x.set).map((x) => x.set), [
    [...Data.partsFor('replyLog', ['r1']), '__rrWriter'],
    [...Data.partsFor('relevance', { words: ['one', 'two'], handles: ['writer'], lists: ['posIds'] }), '__rrWriter'],
  ]);
  assert.ok(b.log.every((x) => (x.get || x.set).length < 10));
  same(b, tab);
  assert.equal(Object.keys(stored(b).replyLog).length, 500);
  // An edit that changes nothing after all isn't written.
  b.log.length = 0;
  tab.mutate('replyLog', () => {}, ['r1']);
  await tab.flush();
  assert.deepEqual(b.log.filter((x) => x.set), []);
});

test('many edits are saved in several small writes, in order, what you would miss first', async () => {
  const b = makeWorld(2, { slow: 1 });
  const text = 'x'.repeat(2000);
  const replyLog = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => ['r' + i, { id: 'r' + i, text }])); // 2 MB
  Object.assign(b.db, Data.toStorage({ replyLog }));
  const tab = await openSplitTab(b, { defaultDelay: 60000 });
  b.log.length = 0;
  for (let i = 0; i < 1000; i++) logReply(tab, 'r' + i, { a: i });
  for (let i = 0; i < 1000; i++) logReply(tab, 'r' + i, { a: tab.data.replyLog['r' + i].a + 1 });
  count(tab, 'writer');
  tab.mutate('followerLog', (log) => { log.push([1, 2]); });
  const all = tab.flush();
  interest(tab, ['one'], 'writer', 'r1'); // a vote while that is being saved
  await tab.flush(['relevance']);
  const at = b.log.findIndex((x) => x.set && x.set.some((k) => k.startsWith('relevance')));
  await all;
  await b.quiet();
  const sets = b.log.filter((x) => x.set);
  assert.ok(sets.length > 6, `${sets.length} writes`);
  assert.ok(Math.max(...sets.map((x) => x.chars)) < 330000, `${Math.max(...sets.map((x) => x.chars))} characters at most`);
  assert.ok(at < b.log.findIndex((x) => x.set && x.set.some((k) => k.startsWith('authorStats'))), 'the vote is saved before the statistics');
  same(b, tab);
  for (let i = 0; i < 1000; i++) assert.equal(tab.data.replyLog['r' + i].a, i + 1);
});

test('an edit waits for an earlier one it overlaps with, even if it would still fit in this write', async () => {
  const b = makeWorld(4, { slow: 1 });
  const words = Array.from({ length: 200 }, (_, i) => 'word' + i);
  const byPart = new Map(words.map((w) => [Data.partsFor('relevance', { words: [w] })[1], w]));
  const [w1, w2] = [...byPart.values()];
  const relevance = { ...Relevance.empty(), bg: Object.fromEntries([w1, w2].flatMap((w) => Array.from({ length: 1 }, () => [w, 'x'.repeat(200000)]))) };
  Object.assign(b.db, Data.toStorage({ relevance }));
  const tab = await openSplitTab(b, { defaultDelay: 60000 });
  const vote = (v, more) => tab.mutate('relevance', (m) => { m.fb = { ...m.fb, id1: { v, was: m.fb && m.fb.id1 ? m.fb.id1.v : 0 } }; }, { votes: ['id1'], words: more });
  tab.mutate('relevance', (m) => { m.nBg = 1; }, { words: [w1] }); // fills the first write
  vote(1, [w2]);
  vote(-1, []);
  await tab.flush();
  await b.quiet();
  assert.deepEqual(stored(b).relevance.fb, { id1: { v: -1, was: 1 } });
  same(b, tab);
});

test('a reset drops unsaved edits also where it changes nothing stored', async () => {
  const b = makeWorld(5, { slow: 1 });
  let other = 1;
  const part = (id) => Data.partsFor('replyLog', [id])[0];
  while (part('r' + other) === part('r0')) other++;
  Object.assign(b.db, Data.toStorage({ replyLog: { r0: { id: 'r0' } } }));
  const tab = await openSplitTab(b, { defaultDelay: 60000 });
  logReply(tab, 'r' + other);
  await b.storage.set(Data.toStorage({ replyLog: {} })); // its event names the part of r0 only
  await b.quiet();
  assert.deepEqual(tab.data.replyLog, {});
  await tab.flush();
  await b.quiet();
  assert.deepEqual(stored(b).replyLog, {});
});

test('an edit that touches more than it named is still saved whole', async () => {
  const b = makeWorld(3, { slow: 1 });
  const tab = await openSplitTab(b);
  tab.mutate('replyLog', (log) => { for (let i = 0; i < 50; i++) log['r' + i] = { id: 'r' + i }; }, ['r1']);
  await tab.flush();
  await b.quiet();
  assert.equal(Object.keys(stored(b).replyLog).length, 50);
  same(b, tab);
});

// What versions up to 1.6.1 stored: one key per dataset.
function oldData() {
  const relevance = Relevance.empty();
  for (let i = 0; i < 40; i++) Relevance.add(relevance, ['word' + (i % 13)], i % 2 ? 'pos' : 'bg', i % 2 ? 'h' + i : null, 1);
  return plain({
    replyLog: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['r' + i, { id: 'r' + i, n: i }])),
    authorStats: Object.fromEntries(Array.from({ length: 200 }, (_, i) => ['h' + i, { n: i }])),
    relevance, followerLog: [[1, 2]],
  });
}
/** The timers, with what the store waits after opening made short. */
async function hurried(fn) {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...args) => real(f, ms >= 3000 && ms < 20000 ? ms / 150 : ms, ...args);
  try { await fn(); } finally { globalThis.setTimeout = real; }
}
const inParts = (b) => ['replyLog', 'authorStats', 'relevance'].every((k) => b.db[k] === null && Data.partNames(k).every((n) => typeof b.db[n] === 'string'));
/** Until everything is converted; how long that takes depends on how busy the machine is. */
const converted = async (b) => { for (let i = 0; i < 200 && !inParts(b); i++) await wait(20); await b.quiet(); };

test('data of older versions is converted once, whichever tab does it, with what is saved meanwhile', () => hurried(async () => {
  const b = makeWorld(11);
  Object.assign(b.db, oldData());
  const tabs = [await openSplitTab(b), await openSplitTab(b), await openSplitTab(b)];
  for (const t of tabs) assert.deepEqual(holds(t), oldData());
  tabs.forEach((t, i) => { count(t, 'h5'); logReply(t, 'new' + i); });
  await converted(b);
  await Promise.all(tabs.map((t) => t.flush()));
  await b.quiet();
  assert.ok(inParts(b));
  const expected = oldData();
  expected.authorStats.h5.n += 3;
  for (let i = 0; i < 3; i++) expected.replyLog['new' + i] = { id: 'new' + i };
  assert.deepEqual(stored(b), expected);
  tabs.forEach((t, i) => same(b, t, 'tab ' + i));
}));

test('a conversion that is cut off leaves every dataset whole, and goes on the next time', () => hurried(async () => {
  for (let cut = 0; cut <= 3; cut++) {
    const b = makeWorld(20 + cut, { slow: 1 });
    Object.assign(b.db, oldData());
    const { set } = b.storage;
    let sets = 0;
    b.storage.set = (obj) => (sets++ < cut ? set(obj) : new Promise(() => {})); // the browser is gone before this one
    await openSplitTab(b);
    await wait(150);
    assert.deepEqual(stored(b), oldData(), `after ${cut} writes`);
    b.storage.set = set;
    b.listeners.length = 0;
    const next = await openSplitTab({ ...b, locks: makeBrowser('chrome').locks });
    assert.deepEqual(holds(next), oldData());
    await converted(b);
    assert.ok(inParts(b));
    assert.deepEqual(stored(b), oldData());
  }
}));

test('what a tab still running an older version saves is taken in', () => hurried(async () => {
  const b = makeWorld(31, { slow: 2 });
  Object.assign(b.db, oldData());
  const tab = await openSplitTab(b);
  await converted(b);
  assert.ok(inParts(b));
  // It reads the null as an empty dataset, adds its edits and writes that back.
  await b.storage.set({ replyLog: { late: { id: 'late' }, r3: { id: 'r3', n: 3, replyBack: true } }, __rrWriter: { tab: 'old', seq: 9, keys: ['replyLog'] } });
  await b.quiet();
  assert.equal(tab.data.replyLog.late.id, 'late');
  await converted(b);
  assert.ok(inParts(b));
  const expected = oldData();
  expected.replyLog.late = { id: 'late' };
  expected.replyLog.r3.replyBack = true;
  assert.deepEqual(stored(b).replyLog, plain({ ...expected.replyLog, r3: { ...expected.replyLog.r3, snapshot: null, parent: null } }));
  same(b, tab);
}));

test('a page back from the back/forward cache takes in what it did not hear of', async () => {
  const b = makeWorld(6, { slow: 1 });
  Object.assign(b.db, Data.toStorage({ replyLog: { r0: { id: 'r0' }, r1: { id: 'r1' } } }));
  const tab = await openSplitTab(b, { defaultDelay: 60000 });
  logReply(tab, 'mine');
  b.page.pagehide({ persisted: true });
  b.db[Data.partsFor('replyLog', ['r0'])[0]] = '{}'; // deleted on the insights page
  Object.assign(b.db, { followerLog: [[1, 2]] }, Data.texts('authorStats', { writer: { n: 5 } }, Data.partsFor('authorStats', ['writer'])).texts);
  b.page.pageshow({ persisted: true });
  await b.quiet();
  assert.deepEqual(Object.keys(tab.data.replyLog).sort(), ['mine', 'r1']);
  assert.deepEqual([tab.data.authorStats, tab.data.followerLog], [{ writer: { n: 5 } }, [[1, 2]]]);
  same(b, tab);
});

test('without the extension (updated or removed) nothing is written and nothing fails', async () => {
  const b = makeWorld(41, { slow: 1 });
  const tab = await openSplitTab(b);
  delete globalThis.chrome.runtime.id;
  logReply(tab, 'r1');
  await tab.flush();
  await wait(20);
  assert.deepEqual(Object.keys(b.db), []);
});
