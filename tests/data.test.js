const test = require('node:test');
const assert = require('node:assert/strict');
const { data: Data, relevance: Relevance } = require('./load.js');

const T = 1.75e12;
const clone = (v) => JSON.parse(JSON.stringify(v));
const FLAT = ['replyLog', 'postLog', 'authorStats', 'curveTracks', 'threadObs'];
const id = (i) => String(1900000000000000000n + BigInt(i) * 7919000000n);

/** Some of every dataset, as the page holds them. */
function sample(n = 300) {
  const d = { replyLog: {}, postLog: {}, authorStats: {}, curveTracks: {}, threadObs: {}, relevance: Relevance.empty(),
    followerLog: [[T, 100, '9'], [T + 1e7, 104, '9']], myPosts: { 1: { createdAt: T, views: 5 } } };
  for (let i = 0; i < n; i++) {
    d.replyLog[id(i)] = { id: id(i), createdAt: T + i, text: `Reply “${i}” 🙂\n`, metrics: { views: i, observedAt: T + i } };
    d.postLog[id(i)] = { id: id(i), createdAt: T + i, kind: 'post', samples: [[1, i]], repliers: ['fan_' + i] };
    d.authorStats['author_' + i] = { handle: 'Author_' + i, n: i, recent: [id(i)], hours: { 3: 1 }, updatedAt: T + i };
    d.curveTracks[id(i)] = { f: i, c: T + i, s: [[1, 2], [30, 9]] };
    d.threadObs[id(i)] = { rf: 1, rv: 100, ra: 60, rr: 3, d: 5, v: 9, p: 1, t: T + i };
    Relevance.add(d.relevance, ['word' + (i % 90), 'constructor', 'toString'], i % 3 ? 'bg' : 'pos', i % 3 ? null : 'author_' + i, 1);
  }
  d.relevance.bgIds = [id(1), id(2)];
  d.relevance.posIds = [id(3)];
  d.relevance.fb = { [id(4)]: { v: 1, h: 'author_4', tok: ['word1'], t: T } };
  return d;
}

test('every dataset comes back from its parts as it was', () => {
  const d = clone(sample());
  const stored = clone(Data.toStorage(d));
  assert.deepEqual(Data.pick(stored, Object.keys(d)), d);
  assert.deepEqual(Data.wholeOf({ ...stored, settings: { a: 1 }, __rrWriter: { tab: 'x' } }), { ...d, settings: { a: 1 }, __rrWriter: { tab: 'x' } });
  // Also through a file, which must look as it did when each dataset was one key.
  assert.deepEqual(Object.keys(Data.wholeOf(stored)).sort(), Object.keys(d).sort());
  for (const key of [...FLAT, 'relevance']) {
    assert.equal(stored[key], null);
    for (const name of Data.partNames(key)) assert.equal(Data.keyOf(name), key);
    // Empty ones too.
    const empty = key === 'relevance' ? clone(Relevance.empty()) : {};
    assert.deepEqual(Data.read(Data.toStorage({ [key]: empty }), key), empty);
    assert.equal(Data.read({ [key]: null }, key), undefined);
    assert.equal(Data.read({}, key), undefined);
  }
});

test('names that are not datasets keep their own key', () => {
  for (const k of ['settings', 'profile', 'followerLog', 'myPosts', '__rrWriter', 'a:b', ':']) assert.equal(Data.keyOf(k), k);
});

test('where an entry is kept never changes', () => {
  // Another part than before would hide everything stored until now.
  assert.deepEqual([
    ...Data.partsFor('replyLog', ['1900000000000000001']), ...Data.partsFor('postLog', ['1900000000000000001']),
    ...Data.partsFor('authorStats', ['demouser']), ...Data.partsFor('curveTracks', ['1900000000000000001']), ...Data.partsFor('threadObs', ['x']),
    ...Data.partsFor('relevance', { words: ['learning', '日本'], handles: ['demouser'], votes: ['1900000000000000001'], lists: ['bgIds', 'posIds'] }),
  ], ['replyLog:14', 'postLog:14', 'authorStats:238', 'curveTracks:78', 'threadObs:19', 'relevance:n', 'relevance:w102', 'relevance:w104', 'relevance:a14', 'relevance:f14', 'relevance:bg', 'relevance:pos']);
  assert.deepEqual([...FLAT, 'relevance'].map((k) => Data.partNames(k).length), [64, 64, 256, 256, 256, 195]);
});

test('entries spread evenly over the parts', () => {
  for (const key of FLAT) {
    const names = Data.partNames(key);
    const n = names.length * 40;
    const counts = new Map();
    for (let i = 0; i < n; i++) {
      const [p] = Data.partsFor(key, [key === 'authorStats' ? 'user' + i : id(i)]);
      counts.set(p, (counts.get(p) || 0) + 1);
    }
    assert.equal(counts.size, names.length);
    assert.ok(Math.max(...counts.values()) < 90, `${key}: at most ${Math.max(...counts.values())} of 40 on average`);
  }
});

test('an entry outside the parts being written is pointed out', () => {
  const [here] = Data.partsFor('replyLog', [id(0)]);
  let other = 1;
  while (Data.partsFor('replyLog', [id(other)])[0] === here) other++;
  const { texts, strays } = Data.texts('replyLog', { [id(0)]: { id: 'a' }, [id(other)]: { id: 'b' } }, [here]);
  assert.deepEqual(Object.keys(texts), [here]);
  assert.deepEqual(strays, Data.partsFor('replyLog', [id(other)]));
});

test('parts of a dataset are replaced without touching the others', () => {
  const d = sample(50);
  const now = clone(d.replyLog);
  const [part] = Data.partsFor('replyLog', [id(7)]);
  Data.put('replyLog', d.replyLog, { [id(7)]: { id: 'new' } }, [part]);
  for (const k of Object.keys(now)) {
    const same = Data.partsFor('replyLog', [k])[0] !== part;
    assert.deepEqual(d.replyLog[k], same ? now[k] : k === id(7) ? { id: 'new' } : undefined);
  }
});

test('a damaged part is left out, the rest is read', () => {
  const stored = Data.toStorage({ replyLog: sample(200).replyLog });
  const [part] = Data.partsFor('replyLog', [id(7)]);
  stored[part] = '{"cut off';
  const got = Data.read(stored, 'replyLog');
  assert.equal(got[id(7)], undefined);
  assert.equal(Object.keys(got).length, Object.keys(sample(200).replyLog).filter((k) => Data.partsFor('replyLog', [k])[0] !== part).length);
});

test('a handle or word that is also a property of objects is kept', () => {
  const stored = clone(Data.toStorage({ authorStats: { constructor: { n: 1 }, tostring: { n: 2 } } }));
  assert.deepEqual(Data.read(stored, 'authorStats'), { constructor: { n: 1 }, tostring: { n: 2 } });
});

// ------------------------------------------------------ up to version 1.6.1 --

test('a dataset in the old key is read as it is, and merged into the parts when both are there', () => {
  const d = clone(sample(40));
  assert.deepEqual(Data.pick(clone(d), Object.keys(d)), d);
  // An old tab that saved after the conversion finds a null there and starts an empty dataset.
  const stored = Data.toStorage(d);
  stored.replyLog = { 5: { id: '5', createdAt: T }, [id(1)]: { id: id(1), createdAt: T + 1, metrics: { views: 999, observedAt: T + 9e6 } } };
  stored.authorStats = { author_3: { n: 1, recent: ['r'], updatedAt: T + 9e6, name: 'Three' }, new_one: { n: 1 } };
  stored.postLog = { [id(2)]: { id: id(2), createdAt: T + 2, kind: 'post', repliers: ['late'], samples: [[60, 80]] } };
  stored.curveTracks = { [id(3)]: { c: T, s: [[1, 1]] }, 6: { c: T, s: [[1, 1]] } };
  stored.threadObs = { [id(3)]: { t: T + 9e6 }, [id(4)]: { t: 1 } };
  const m = Data.pick(stored, FLAT);
  assert.equal(Object.keys(m.replyLog).length, 41);
  assert.deepEqual([m.replyLog[id(1)].metrics.views, m.replyLog[id(1)].text], [999, d.replyLog[id(1)].text]);
  assert.deepEqual(m.authorStats.author_3, { ...d.authorStats.author_3, name: 'Three', updatedAt: T + 9e6, n: 3, recent: [id(3), 'r'] });
  assert.equal(Object.keys(m.authorStats).length, 41);
  assert.deepEqual([m.postLog[id(2)].repliers, m.postLog[id(2)].samples], [['fan_2', 'late'], [[1, 2], [60, 80]]]);
  assert.deepEqual([m.curveTracks[id(3)].s.length, m.curveTracks[6].s.length], [2, 1]);
  assert.deepEqual([m.threadObs[id(3)].t, m.threadObs[id(4)].t], [T + 9e6, T + 4]);
});

test('interests from an old tab: only what came after is added, the whole model is not counted twice', () => {
  const { relevance } = clone(sample(60));
  const stored = Data.toStorage({ relevance });
  const later = clone(Relevance.empty());
  Relevance.add(later, ['word1', 'fresh'], 'bg');
  later.bgIds = [id(77)];
  later.fb = { [id(8)]: { v: -1, h: 'x', tok: [], t: T } };
  const added = Data.read({ ...stored, relevance: later }, 'relevance');
  assert.equal(added.nBg, relevance.nBg + 1);
  assert.equal(added.bg.word1, (relevance.bg.word1 || 0) + 1);
  assert.equal(added.bg.fresh, 1);
  assert.deepEqual(added.pos, relevance.pos);
  assert.deepEqual(added.bgIds, [id(1), id(2), id(77)]);
  assert.deepEqual(Object.keys(added.fb).sort(), [id(4), id(8)].sort());
  // An old tab from before the conversion writes its whole copy, one more post in it.
  const whole = clone(relevance);
  Relevance.add(whole, ['word1'], 'bg');
  const same = Data.read({ ...stored, relevance: whole }, 'relevance');
  assert.deepEqual([same.nBg, same.nPos, same.bg, same.pos, same.authors], [whole.nBg, whole.nPos, whole.bg, whole.pos, whole.authors]);
});
