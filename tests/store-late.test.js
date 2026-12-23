// Edits you would miss (src/shared/edits.js), when the page goes away before it has saved them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { data: Data, edits: Edits, relevance: Relevance } = require('./load.js');
const { wait, makeWorld, openSplitTab, stored, plain, same, logReply, count } = require('./fake-browser.js');

const vote = (tab, id, v, tok = ['one', 'two'], h = 'writer') => {
  const at = Date.now();
  const entry = v ? { v, t: at, h, tok } : null;
  tab.record('vote', { id, v, at, entry }, { votes: [id], words: tok, handles: [h] });
  return tab.flush(['relevance']);
};
const late = (b) => Object.keys(b.db).filter(Edits.isLate);
const votes = (b) => Object.fromEntries(Object.entries((stored(b).relevance || {}).fb || {}).map(([id, e]) => [id, e.v]));

/**
 * A tab that can die: from then on nothing it asks of storage is answered or done, except what had already been sent. Once
 * that is there it lets go of the lock. Its messages go to a background that takes its time but always gets there.
 */
async function openMortalTab(b, { background = true, storage: own = true, slow = 5, ...opts } = {}) {
  let die;
  let dead = false;
  const sent = new Set();
  const gone = new Promise((_, reject) => {
    die = () => {
      dead = true;
      Promise.allSettled([...sent]).then(() => reject(new Error('page closed')));
    };
  });
  gone.catch(() => {});
  const mortal = (fn) => async (...args) => {
    if (dead) return gone;
    const answer = fn(...args);
    sent.add(answer);
    const got = await answer;
    sent.delete(answer);
    return dead ? gone : got;
  };
  const storage = Object.fromEntries(['get', 'set', 'remove'].map((k) => [k, mortal(b.storage[k])]));
  if (!own) storage.set = () => gone; // as in Firefox, where it goes with the page
  const tab = await openSplitTab({ ...b, storage: { ...b.storage, ...storage } }, opts);
  globalThis.chrome.runtime.sendMessage = ({ putAside }) => {
    if (!background) return Promise.reject(new Error('Could not establish connection'));
    if (dead) return gone;
    const copy = JSON.parse(JSON.stringify(putAside));
    return wait(b.random() * slow).then(() => b.storage.set(copy)).then(() => true);
  };
  return { ...tab, die };
}

test('a vote is saved, and nothing of what was put aside for it stays', async () => {
  const b = makeWorld(1);
  const tab = await openMortalTab(b);
  await vote(tab, '1', 1);
  await vote(tab, '1', -1);
  await b.quiet();
  assert.deepEqual(votes(b), { 1: -1 });
  assert.deepEqual([stored(b).relevance.nPos, stored(b).relevance.nNeg], [0, 2]);
  await wait(60);
  assert.deepEqual(late(b), []);
  same(b, tab);
});

test('it is put aside also when the background is asleep and never hears of it, or when only the background does it', async () => {
  for (const [background, storage] of [[false, true], [true, false]]) {
    const b = makeWorld(2);
    const tab = await openMortalTab(b, { background, storage });
    vote(tab, '1', 1);
    tab.die(); // the very next moment
    await wait(60);
    await b.quiet();
    assert.equal(late(b).length, 1);
    const next = await openMortalTab(b, { background });
    await next.flush();
    await b.quiet();
    await wait(60);
    assert.deepEqual([votes(b), late(b)], [{ 1: 1 }, []]);
  }
});

test('a vote made just before the tab closes is made by the next one that opens, once', async () => {
  for (let seed = 1; seed <= 12; seed++) {
    const b = makeWorld(seed);
    const tab = await openMortalTab(b);
    await vote(tab, '1', 1);
    vote(tab, '2', 1);
    vote(tab, '1', 0);
    logReply(tab, 'lost'); // one that wasn't worth putting aside
    await wait(b.random() * 12);
    tab.die();
    await wait(40);
    const next = await openMortalTab(b);
    await next.flush();
    await b.quiet();
    await wait(30);
    const { relevance } = stored(b);
    assert.deepEqual(votes(b), { 2: 1 }, `seed ${seed}`);
    assert.deepEqual([relevance.nPos, relevance.pos, relevance.authors], [2, { one: 2, two: 2 }, { writer: [2, 0] }], `seed ${seed}`);
    assert.deepEqual(late(b), [], `seed ${seed}`);
    same(b, next, `seed ${seed}`);
  }
});

test('the insights page counts it, before any X tab has made it', () => {
  const at = 5;
  const got = {
    ...Data.toStorage({ replyLog: { r1: { id: 'r1', text: 'a' } } }), settings: { a: 1 }, 'late:x:3': null, 'late:x:4': { op: 'gone', at },
    'late:x:2': { at: 2, op: 'vote', args: { id: '1', v: 0, at: 2, entry: null } },
    'late:x:1': { at: 1, op: 'vote', args: { id: '1', v: 1, at: 1, entry: { v: 1, t: 1, h: 'w', tok: ['one'] } } },
    'late:y:1': { at, op: 'reply', args: { id: 'r2', patch: { id: 'r2', text: 'b' } } },
  };
  const all = Data.wholeOf(got);
  assert.deepEqual(Object.keys(all).sort(), ['relevance', 'replyLog', 'settings']);
  assert.deepEqual([all.replyLog, all.relevance.fb], [{ r1: { id: 'r1', text: 'a' }, r2: { id: 'r2', text: 'b' } }, {}]);
  assert.deepEqual(Data.pick(got, ['settings']), { settings: { a: 1 } });
});

test('a dataset that is replaced takes what was put aside for it along, and only that', async () => {
  const b = makeWorld(3, { slow: 1 });
  Object.assign(b.db, {
    'late:x:1': { at: 1, op: 'vote', args: { id: '1', v: 1, at: 1, entry: { v: 1, t: 1, h: 'w', tok: ['one'] } }, ids: { votes: ['1'], words: ['one'], handles: ['w'] } },
    'late:x:2': { at: 2, op: 'reply', args: { id: 'r2', patch: { id: 'r2' } }, ids: ['r2'] },
  });
  globalThis.chrome = { runtime: { id: 'test' }, storage: { local: b.storage } };
  await Data.replace({ relevance: Relevance.empty(), settings: { a: 1 } });
  const tab = await openMortalTab(b);
  await tab.flush();
  await b.quiet();
  assert.deepEqual([votes(b), Object.keys(stored(b).replyLog), b.db.settings], [{}, ['r2'], { a: 1 }]);
  await wait(30);
  assert.deepEqual(late(b), []);
});

test('deleting everything takes unsaved votes with it, those still on their way to the background too', async () => {
  const b = makeWorld(4);
  const tab = await openMortalTab(b, { slow: 30 });
  await vote(tab, '1', 1);
  vote(tab, '2', 1);
  await b.storage.clear();
  await wait(80);
  await b.quiet();
  await b.storage.clear(); // as the insights page does, a moment later
  await b.quiet();
  assert.deepEqual(Object.keys(b.db), []);
  assert.deepEqual(tab.data.relevance, Relevance.empty());
});

test('tabs that die at random while everybody votes lose nothing', async () => {
  let cut = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const b = makeWorld(seed * 77);
    const want = {};
    let tabs = [await openMortalTab(b), await openMortalTab(b), await openMortalTab(b)];
    for (let i = 0; i < 40; i++) {
      const at = Math.floor(b.random() * tabs.length);
      const tab = tabs[at];
      const id = 'p' + Math.floor(b.random() * 1e6);
      count(tab, 'someone');
      vote(tab, id, b.random() < 0.5 ? 1 : -1, ['w' + (i % 7), 'w' + (i % 5)], 'h' + (i % 3));
      want[id] = tab.data.relevance.fb[id].v;
      if (b.random() < 0.3) {
        await wait(b.random() * 10);
        tab.die();
        cut++;
        tabs.splice(at, 1);
        tabs.push(await openMortalTab(b));
      }
    }
    await wait(60);
    for (const t of tabs) t.die();
    const last = await openMortalTab(b);
    await last.flush();
    await b.quiet();
    await wait(30);
    assert.deepEqual(votes(b), want, `seed ${seed}`);
    const { nPos, nNeg } = stored(b).relevance;
    assert.equal(nPos + nNeg, Object.keys(want).length * 2, `seed ${seed}: each counts once`);
    assert.deepEqual(late(b), [], `seed ${seed}`);
    same(b, last, `seed ${seed}`);
  }
  assert.ok(cut > 80, `${cut} tabs closed`);
});

test('a vote put aside while the data was still in the old format is made once that is converted', async () => {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = (f, ms, ...args) => real(f, ms >= 3000 && ms < 20000 ? ms / 150 : ms, ...args);
  try {
    const b = makeWorld(3);
    const relevance = Relevance.empty();
    Relevance.add(relevance, ['one'], 'pos', 'writer', 1);
    Object.assign(b.db, plain({ replyLog: { r1: { id: 'r1' } }, relevance }));
    const entry = { v: 1, t: 5, h: 'writer', tok: ['one'] };
    b.db['late:gone:1'] = { at: 5, op: 'vote', args: { id: '7', v: 1, at: 5, entry }, ids: { votes: ['7'], words: ['one'], handles: ['writer'] } };
    const tab = await openMortalTab(b);
    for (let i = 0; i < 200 && (b.db.relevance !== null || late(b).length); i++) await wait(20);
    await b.quiet();
    assert.equal(b.db.relevance, null);
    assert.deepEqual([votes(b), late(b)], [{ 7: 1 }, []]);
    assert.equal(stored(b).relevance.nPos, 3);
    same(b, tab);
  } finally { globalThis.setTimeout = real; }
});
