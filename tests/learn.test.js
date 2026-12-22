const test = require('node:test');
const assert = require('node:assert/strict');
const { learn, settings, scoring, weights, curves } = require('./load');
const F = require('./fixtures');

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);
const H = 3600e3;
const S = settings.normalize({});
const ME = settings.effectiveMe(S, { handleL: 'demouser', followers: 800 });

function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/** Score a synthetic parent post at reply time and return its snapshot. */
function snapshotFor(rand, replyAt, models = null) {
  const ageMin = 2 + rand() * 300;
  const createdAt = replyAt - ageMin * 60000;
  const followers = Math.round(10 ** (2.5 + rand() * 4));
  const parent = {
    id: F.idAt(createdAt, Math.floor(rand() * 1000)), source: 'gql', authorId: '1', handle: 'a' + Math.floor(rand() * 9),
    followers, createdAt, capturedAt: replyAt, text: rand() < 0.4 ? 'What do you think?' : 'A statement',
    lang: 'en', likes: Math.round(rand() * 500), retweets: 3, replies: Math.floor(10 ** (rand() * 2.7)), quotes: 0,
    views: Math.round(followers * (0.02 + rand() * 0.3)), followsYou: rand() < 0.3, hasMedia: rand() < 0.3,
  };
  const r = scoring.scoreTweet(parent, { settings: S, me: ME, now: replyAt, models });
  return { parent, snapshot: r.snapshot, est: r.est };
}

function makeLog(n, { calibration = 1, followsYouMult = 1.3, noise = 0.3, ageH = 30, seed = 1 } = {}) {
  const rand = rng(seed);
  const log = {};
  for (let i = 0; i < n; i++) {
    const created = NOW - ageH * H - i * 60000;
    const { parent, snapshot, est } = snapshotFor(rand, created);
    // Outcome: what the model predicted, re-scaled by the "true" world.
    const truth = est * calibration * (snapshot.x.followsYou ? followsYouMult / 1.3 : 1);
    const views = Math.round(truth * Math.exp((rand() - 0.5) * 2 * noise));
    const id = F.idAt(created, i);
    log[id] = {
      id, parentId: parent.id, parentHandle: parent.handle, createdAt: created,
      snapshot, metrics: { views, likes: 0, replies: 0, retweets: 0, observedAt: NOW },
      style: { len: 40 + (i % 5) * 50, question: i % 2, link: 0, emoji: 0, media: i % 3 === 0 ? 1 : 0, lines: 1, hashtags: 0 },
    };
  }
  return log;
}

test('a stored snapshot reproduces the live prediction exactly', () => {
  const rand = rng(7);
  const models = {
    curve: null,
    field: { method: 'fitted', share: 0.04, exponent: 1.1, premiumFactor: 0.4 },
    weights: { ...weights.defaultModel(), method: 'fitted', intercept: 0.3, weights: { ...weights.defaultModel().weights, invites: 0.5 } },
  };
  for (let i = 0; i < 20; i++) {
    const { snapshot, est } = snapshotFor(rand, NOW, models);
    const rebuilt = learn.baseLog(snapshot, models, S) + weights.predict(models.weights, snapshot.x);
    assert.ok(Math.abs(rebuilt - Math.log(est)) < 1e-9, `${rebuilt} vs ${Math.log(est)}`);
  }
});

test('v1.0 snapshots still feed the learner', () => {
  const s = { R: 50000, share: 0.05, viewMult: 1.3, nEff: 20, K: 10, a: 1.4, predicted: 100, score: 50 };
  const b = learn.baseLog(s, {}, S);
  assert.ok(Number.isFinite(b));
  assert.ok(Math.abs(b - Math.log(50000 * S.replyShare * (1 + 2) ** -S.competitionExp * 1.3)) < 1e-9);
});

test('fitAll calibrates to your replies and learns a modifier', () => {
  const log = makeLog(300, { calibration: 2.5, followsYouMult: 3 });
  const models = learn.fitAll({ replyLog: log }, S, NOW);
  assert.equal(models.weights.method, 'fitted');
  assert.ok(Math.abs(models.weights.intercept - Math.log(2.5)) < 0.25, `intercept ${models.weights.intercept}`);
  assert.ok(Math.abs(Math.exp(models.weights.weights.followsYou) - 3) < 0.8, `followsYou ×${Math.exp(models.weights.weights.followsYou)}`);
  assert.ok(models.weights.sigma < 0.6);
});

test('fitAll uses defaults without data and when learning is off', () => {
  const empty = learn.fitAll({}, S, NOW);
  assert.equal(empty.weights.method, 'default');
  assert.equal(empty.curve.shape.method, 'default');
  assert.equal(empty.field.method, 'default');
  const off = learn.fitAll({ replyLog: makeLog(100, { calibration: 3 }) }, settings.normalize({ useLearning: false }), NOW);
  assert.equal(off.weights.method, 'default');
  assert.equal(off.curve, null);
});

test('ignores replies younger than 12h', () => {
  const models = learn.fitAll({ replyLog: makeLog(50, { calibration: 3, ageH: 2 }) }, S, NOW);
  assert.equal(models.weights.n, 0);
});

test('residuals switch from raw to model-based with enough predictions', () => {
  assert.equal(learn.residuals(makeLog(5), learn.emptyModels(), S).kind, 'raw');
  const res = learn.residuals(makeLog(30), learn.emptyModels(), S);
  assert.equal(res.kind, 'model');
  assert.equal(res.map.size, 30);
});

test('coaching reports style and timing groups', () => {
  const log = makeLog(40);
  const c = learn.coaching(log, learn.emptyModels(), S);
  assert.equal(c.n, 40);
  const media = c.style.find((d) => d.key === 'media');
  assert.ok(media && media.groups.length === 2);
  assert.ok(c.timing.byHour.length > 0);
});

test('exploration cells bucket author size and competition', () => {
  assert.equal(learn.cellOf(500, 0), '0|0');
  assert.equal(learn.cellOf(50000, 30), '2|2');
  assert.equal(learn.cellOf(5e6, 5000), '4|4');
  assert.equal(learn.cellOf(null, 3), null);
  const models = learn.fitAll({ replyLog: makeLog(10) }, S, NOW);
  assert.equal(Object.values(models.explore).reduce((a, b) => a + b, 0), 10);
});

test('merging keeps the snapshot and the newest metrics; pruning is in place', () => {
  const a = { id: '1', snapshot: { score: 70 }, metrics: { views: 10, observedAt: 1 } };
  const b = { id: '1', metrics: { views: 500, observedAt: 2 }, replyBack: true };
  const merged = learn.mergeReply(a, b);
  assert.equal(merged.snapshot.score, 70);
  assert.equal(merged.metrics.views, 500);
  assert.equal(merged.replyBack, true);
  assert.equal(learn.mergeReply(b, a).metrics.views, 500);

  const log = {};
  for (let i = 0; i < 3010; i++) log['r' + i] = { id: 'r' + i, createdAt: i };
  const same = learn.pruneLog(log);
  assert.equal(same, log);
  assert.equal(Object.keys(log).length, 3000);
  assert.ok(!('r0' in log) && 'r3009' in log);

  // Each account has its own limit: a new one doesn't push out what the first one logged.
  const two = {};
  for (let i = 0; i < 8; i++) two['a' + i] = { id: 'a' + i, by: '1', createdAt: i };
  for (let i = 0; i < 12; i++) two['b' + i] = { id: 'b' + i, by: '2', createdAt: 100 + i };
  learn.pruneLog(two, 10);
  assert.deepEqual([Object.keys(two).filter((k) => k[0] === 'a').length, Object.keys(two).filter((k) => k[0] === 'b').length], [8, 10]);
  assert.ok(!('b0' in two) && 'b11' in two);
});

// Regression: a later sighting with the view count hidden used to win on
// observedAt, wiping the views so the reply dropped out of learning.
test('merging keeps stored views and fields when a later sighting lacks them', () => {
  const created = NOW - 30 * H;
  const a = {
    id: '1', parentId: 'p1', parentHandle: 'alice', createdAt: created, text: 'first', snapshot: { score: 70 },
    parent: { handle: 'alice', followers: 900 },
    metrics: { views: 750, likes: 3, replies: 1, retweets: 0, observedAt: created + 20 * H },
  };
  // The shape content/main.js recordMyReply passes when X hides the view count.
  const b = {
    id: '1', parentId: 'p1', parentHandle: null, createdAt: created, text: 'edited', style: { len: 6 },
    metrics: { views: null, likes: 5, replies: 2, retweets: 0, observedAt: created + 25 * H },
  };
  for (const m of [learn.mergeReply(a, b), learn.mergeReply(b, a)]) {
    assert.deepEqual(m.metrics, a.metrics, 'metrics with views win over newer view-less ones');
    assert.ok(learn.isSettled(m));
  }
  const m = learn.mergeReply(a, b);
  assert.equal(m.parentHandle, 'alice', 'null in the patch does not erase the stored handle');
  assert.equal(m.text, 'edited', 'non-null fields still update');
  assert.deepEqual(m.style, { len: 6 });
  assert.equal(m.snapshot.score, 70);
  assert.equal(m.parent.followers, 900);
  assert.equal(learn.mergeReply({ id: '1', parentHandle: null }, { id: '1', parentHandle: 'bob' }).parentHandle, 'bob');
  assert.equal(learn.insights({ 1: m }, S).settled, 1);
  assert.equal(learn.coaching({ 1: m }, learn.emptyModels(), S).n, 1);
  // A newer reading with views still replaces the stored one.
  const c = { id: '1', metrics: { views: 900, likes: 6, observedAt: created + 26 * H } };
  assert.equal(learn.mergeReply(m, c).metrics.views, 900);
  assert.equal(learn.mergeReply(c, m).metrics.views, 900);
  // Neither has views: the newer reading wins, as before.
  const n1 = { id: '1', metrics: { likes: 1, observedAt: 1 } };
  const n2 = { id: '1', metrics: { views: null, likes: 2, observedAt: 2 } };
  assert.equal(learn.mergeReply(n1, n2).metrics.likes, 2);
  assert.equal(learn.mergeReply(n2, n1).metrics.likes, 2);
  assert.equal(learn.mergeReply({ id: '1' }, n1).metrics.likes, 1);
});

test('competition buckets are labelled with the replies they hold', () => {
  const log = {};
  [0, 5, 6, 25, 26, 100, 101, 500, 501, 5000].forEach((replies, i) => {
    log['c' + i] = {
      id: 'c' + i, createdAt: NOW - 30 * H, snapshot: { parentReplies: replies },
      metrics: { views: 100, observedAt: NOW },
    };
  });
  const comp = learn.insights(log, S).byCompetition;
  assert.deepEqual(comp.map((b) => [b.label, b.n]), [['0–5', 2], ['6–25', 2], ['26–100', 2], ['101–500', 2], ['501+', 2]]);
});

// Reach is only as good as the curve it is read off, so it waits for a fitted one. Then the prior
// (reach) and the velocity projection must agree about a post that follows the curve exactly.
test('reach is learned on the same fitted curve that scoring projects with', () => {
  const f = Math.round(Math.pow(10, 4.5)); // a bucket centre, so reachRate is that bucket's value
  const onCurve = (age) => Math.round(f * 0.2 * (1 - Math.exp(-age / 300)));
  const curveTracks = {};
  const seenTwice = (n) => {
    for (let i = 0; i < n; i++) {
      const [first, again] = [5 + (i * 7) % 26, 60 + (i * 37) % 900];
      curveTracks['t' + i] = { f, c: NOW - 20 * H, s: [[first, onCurve(first)], [again, onCurve(again)]] };
    }
    return learn.fitAll({ curveTracks }, S, NOW).curve;
  };
  const few = seenTwice(20);
  assert.equal(few.shape.method, 'default');
  assert.ok(few.buckets.every((b) => b.logReach == null), 'no reach without a fitted curve');
  const fitted = seenTwice(3000);
  assert.equal(fitted.shape.method, 'fitted');
  const p = curves.project(fitted, { views: onCurve(30), snapAge: 30, ageNow: 30, followers: f }, S.lifespanMin);
  assert.ok(Math.abs(Math.log(p.prior / p.velocityTotal)) < 0.1, `prior ${p.prior} vs velocity ${p.velocityTotal}`);
});

test('residuals treat a prediction near zero like one view, not like nothing', () => {
  // A reply to a dead post: predicted 0.01 views, got 20.
  const log = makeLog(40);
  const e = Object.values(log)[0];
  e.metrics.views = 20;
  e.snapshot = { ...e.snapshot, R: 0.01 };
  const models = learn.fitAll({ replyLog: log }, S, NOW);
  const r = learn.residuals(log, models, S).map.get(e.id);
  assert.ok(r < Math.log(25), `×${Math.exp(r)}`);
});

test('forAccount leaves out what another of your accounts wrote', () => {
  const data = {
    replyLog: { 1: { id: '1', by: '7' }, 2: { id: '2', by: '8' }, 3: { id: '3' } },
    postLog: { 4: { id: '4', by: '8' } },
    myPosts: { 4: { v: 1 }, 6: { v: 2 } },
    authorStats: { someone: {}, writer: { n: 4, replyBacks: ['1', '2', '99'] } },
  };
  const me = { id: '7', handleL: 'demouser' };
  const mine = learn.forAccount(data, me);
  assert.deepEqual(Object.keys(mine.replyLog), ['1', '3'], 'entries that name no account stay');
  assert.deepEqual(Object.keys(mine.postLog), []);
  assert.deepEqual(Object.keys(mine.myPosts), ['6']);
  assert.deepEqual(mine.authorStats, { someone: {}, writer: { n: 4, replyBacks: ['1', '99'] } }, 'answers to your other account do not count');
  assert.deepEqual(data.authorStats.writer.replyBacks, ['1', '2', '99'], 'the stored data is untouched');
  assert.equal(learn.forAccount(data, { id: null, handleL: 'demouser' }).replyLog, data.replyLog, "your id isn't known yet: everything");
  assert.equal(learn.forAccount({ replyLog: { 3: { id: '3' } } }, me).postLog, undefined);
  // A handle X was never opened with, typed in Settings: nothing is its own yet, so nothing is shown or cleared as such.
  const typed = { id: null, handleL: 'newcomer', other: true };
  const none = learn.forAccount({ ...data, followerLog: [[1, 5, '7'], [2, 6]] }, typed);
  assert.deepEqual([none.replyLog, none.postLog, none.myPosts, none.followerLog], [{}, {}, {}, []]);
  assert.deepEqual(learn.ofOthers(data.replyLog, typed), data.replyLog);
  // One used before: its own entries, and those without an account are the other one's.
  assert.deepEqual(Object.keys(learn.forAccount(data, { id: '8', handleL: 'second', other: true }).replyLog), ['2']);
  // Marked with the handle, from before the id was known.
  assert.deepEqual(Object.keys(learn.forAccount({ replyLog: { 1: { by: '@demouser' }, 2: { by: '@second' } } }, me).replyLog), ['1']);
  // What "Clear replies" leaves: the others' entries.
  const log = { 1: { by: '7' }, 2: { by: '8' }, 3: {} };
  assert.deepEqual(Object.keys(learn.ofOthers(log, me)), ['2']);
  assert.deepEqual([learn.ofOthers(log, { id: null, handleL: '' }), learn.ofOthers(undefined, me)], [{}, {}]);
});

test('coaching says how many predictions were made after the fact', () => {
  const log = makeLog(40);
  Object.values(log).slice(0, 15).forEach((e) => { e.snapshot = { ...e.snapshot, est: 'curve' }; });
  const models = learn.fitAll({ replyLog: log }, S, NOW);
  const c = learn.coaching(log, models, S);
  assert.deepEqual([c.basis, c.n, c.rebuilt], ['model', 40, 15]);
});

test('total views count every reply, settled or not', () => {
  const log = makeLog(10);
  const fresh = { ...Object.values(log)[0], id: '999', createdAt: Date.now() - 5 * 60000, metrics: { views: 1000, observedAt: Date.now() } };
  const before = learn.insights(log, S).totalViews;
  assert.equal(learn.insights({ ...log, 999: fresh }, S).totalViews, before + 1000);
});

test('insights group settled replies and measure whether the score works', () => {
  const log = makeLog(40, { noise: 0.05 });
  const ins = learn.insights(log, S);
  assert.equal(ins.total, 40);
  assert.equal(ins.settled, 40);
  assert.ok(ins.correlation > 0.8, `correlation ${ins.correlation}`);
  assert.equal(ins.bySize.reduce((s, b) => s + b.n, 0), 40);
  assert.ok(ins.within2x > 0.9);
});

test('insights count the settled replies that carry a reply-time score', () => {
  const log = makeLog(10);
  for (const e of Object.values(log).slice(0, 4)) delete e.snapshot; // read later, e.g. from your Replies tab
  const ins = learn.insights(log, S);
  assert.equal(ins.settled, 10);
  assert.equal(ins.scored, 6);
  assert.equal(learn.insights(makeLog(40), S).scored, 40);
});

test('score accuracy uses live scores once there are 5, rebuilt ones until then', () => {
  const log = makeLog(20, { noise: 0.05 });
  const entries = Object.values(log);
  for (const e of entries) e.snapshot = { ...e.snapshot, est: 'curve' };
  let ins = learn.insights(log, S);
  assert.deepEqual([ins.scored, ins.live, ins.rebuilt, ins.accuracyRebuilt], [20, 0, 20, true]);
  assert.ok(ins.correlation > 0.8);
  // Five live scores, unrelated to views: they take over and say so.
  entries.slice(0, 5).forEach((e, i) => { e.snapshot = { ...e.snapshot, est: undefined, score: [90, 10, 50, 30, 70][i] }; });
  ins = learn.insights(log, S);
  assert.deepEqual([ins.live, ins.rebuilt, ins.accuracyRebuilt], [5, 15, false]);
  assert.ok(Math.abs(ins.correlation) < 0.95);
  assert.equal(ins.byScore.reduce((s, b) => s + b.n, 0), 20); // every score still buckets
});

test('spearman handles ties', () => {
  assert.equal(learn.spearman([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(learn.spearman([1, 1, 1], [1, 2, 3]), null);
});

// Observations from a population where competition matters much less than the
// default. Own replies may or may not follow that population's behaviour.
function weakCompetitionField() {
  const obs = {};
  const fraction = (age) => 1 - Math.exp(-age / S.lifespanMin);
  for (let i = 0; i < 1000; i++) {
    const d = 20, ra = 600, rv = 1e6, rr = 10 ** ((i % 100) / 25);
    const ratio = fraction(d) / fraction(ra);
    const v = rv * (1 - ratio) * S.replyShare * (1 + rr * ratio / S.competitionK) ** -0.4 - 1;
    obs['other' + i] = { d, ra, rv, rr, v, p: 0, rf: null };
  }
  return obs;
}

test('field learning stays conservative with sparse or single-thread evidence', () => {
  const threadObs = weakCompetitionField();
  const sparse = learn.fitAll({ threadObs, replyLog: makeLog(10) }, S, NOW);
  assert.equal(sparse.field.method, 'default');
  assert.equal(sparse.field.cv.n, 10);
  assert.equal(sparse.field.cv.fitted, null);
  const log = makeLog(100);
  Object.values(log).forEach((e) => { e.parentId = 'one-thread'; });
  const repeated = learn.fitAll({ threadObs, replyLog: log }, S, NOW);
  assert.equal(repeated.field.method, 'default');
  assert.equal(repeated.field.cv.groups, 1);
});

test('field validation rejects population parameters that hurt own held-out replies', () => {
  const models = learn.fitAll({ threadObs: weakCompetitionField(), replyLog: makeLog(150, { noise: 0.05 }) }, S, NOW);
  assert.equal(models.field.method, 'default');
  assert.ok(models.field.cv.default < models.field.cv.fitted);
  assert.equal(models.field.exponent, S.competitionExp);
});

test('field validation accepts population parameters that improve own held-out replies', () => {
  const { field } = require('./load');
  const threadObs = weakCompetitionField();
  const candidate = field.fit(threadObs, (age) => curves.F(null, age, null, S.lifespanMin), S);
  assert.equal(candidate.method, 'fitted');
  const log = makeLog(150, { noise: 0 });
  for (const e of Object.values(log)) {
    const predicted = Math.exp(learn.baseLog(e.snapshot, { field: candidate }, S) + weights.predict(null, e.snapshot.x));
    e.metrics.views = Math.max(0, predicted - 1);
  }
  const models = learn.fitAll({ threadObs, replyLog: log }, S, NOW);
  assert.equal(models.field.method, 'fitted');
  assert.ok(models.field.cv.fitted < models.field.cv.default * 0.95);
  // Input insertion order cannot change fold assignment or selection.
  const reversed = Object.fromEntries(Object.entries(log).reverse());
  assert.deepEqual(learn.fitAll({ threadObs, replyLog: reversed }, S, NOW).field.cv, models.field.cv);
});

test('own reply outcomes cannot enter the population field fit', () => {
  const threadObs = weakCompetitionField();
  const replyLog = Object.fromEntries(Object.keys(threadObs).map((id) => [id, { id }]));
  const models = learn.fitAll({ threadObs, replyLog }, S, NOW);
  assert.equal(models.field.method, 'default');
  assert.equal(models.field.n, 0);
});

// Regression: a backup only had to be the right top-level type, so one bad entry
// (a numeric handle, a null reply, a string count) broke the popup and insights page.
test('a damaged backup is cleaned entry by entry before it is stored', () => {
  const reply = { id: '5', createdAt: NOW - 20 * H, parentHandle: 'writer', text: 'hi', metrics: { views: 10, observedAt: NOW } };
  const c = learn.cleanBackup('replyLog', {
    5: reply,
    6: { ...reply, id: '6', parentHandle: 5, snapshot: { score: '<a href=//evil>x</a>' } },
    7: null,
    8: { ...reply, createdAt: 'yesterday' },
    __proto__x: reply,
  });
  assert.deepEqual(Object.keys(c.value).sort(), ['5', '6']);
  assert.equal(c.dropped, 3);
  assert.equal(c.value[6].parentHandle, undefined);
  assert.equal(c.value[6].snapshot, undefined);
  const ins = learn.insights(c.value, S); // no longer throws
  assert.equal(ins.total, 2);

  const rel = learn.cleanBackup('relevance', {
    nPos: '20', pos: { ai: '3', ml: 2 }, authors: { a: [1, 1], b: 'x' }, bgIds: ['1', 2],
    fb: { 123: { v: 1, t: NOW, h: 'writer', tok: ['ml'] }, 124: { v: 'up' }, nope: { v: -1, t: NOW, tok: [] } },
  }).value;
  assert.equal(rel.nPos, 0);
  assert.deepEqual(Object.keys(rel.fb), ['123']); // votes survive a backup round trip
  assert.deepEqual(rel.bgIds, ['1']);
  assert.deepEqual({ ...rel.pos }, { ml: 2 });
  assert.deepEqual(Object.keys(rel.authors), ['a']);

  assert.deepEqual(learn.cleanBackup('followerLog', [[NOW, 5], ['x', 1], null]).value, [[NOW, 5]]);
  assert.equal(learn.cleanBackup('followerLog', {}), null);
  assert.deepEqual(learn.cleanBackup('profile', { id: '1', known: { a: '2', b: 3 } }).value, { id: '1', known: { a: '2' } });
  assert.deepEqual(learn.cleanBackup('profile', { id: '1', known: 'abc' }).value, { id: '1' });
  assert.equal(learn.cleanBackup('replyLog', []), null);
  assert.equal(learn.cleanBackup('settings', { myHandle: 'ok_name', dimThreshold: 'x' }).value.dimThreshold, 25);
  assert.equal(learn.cleanBackup('authorStats', { bob: { handle: {}, n: 3 } }).value.bob.handle, undefined);
});

test('a dataset none of whose entries can be read is refused, not stored as nothing', () => {
  assert.equal(learn.cleanBackup('replyLog', { x: 1, y: null }), null);
  assert.equal(learn.cleanBackup('followerLog', [['x', 1]]), null);
  assert.equal(learn.cleanBackup('relevance', { pos: { ai: 'three' } }), null);
  assert.deepEqual(learn.cleanBackup('replyLog', {}), { value: {}, kept: 0, dropped: 0 }, 'an empty dataset is fine');
  // Words that are also names on every object are ordinary words.
  const c = learn.cleanBackup('relevance', { pos: { constructor: 2 }, authors: { constructor: [1, 1] } });
  assert.deepEqual([c.kept, c.value.pos.constructor, c.value.authors.constructor], [2, 2, [1, 1]]);
});
