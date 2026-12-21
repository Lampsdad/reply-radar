const test = require('node:test');
const assert = require('node:assert/strict');
const { reach, learn, settings } = require('./load');
const NOW = Date.UTC(2026, 9, 24, 12);
const H = 3600e3;
function post(i, extra = {}) {
  const c = NOW - (100 + i) * H;
  return { id: String(i), createdAt: c, kind: 'post', text: 'software', len: 100,
    mediaTypes: [], urlCount: 0, metrics: { views: 100, observedAt: c + 25 * H }, ...extra };
}
const logOf = (posts) => Object.fromEntries(posts.map((e) => [e.id, e]));

test('comparison depends on observation age, not current post age', () => {
  const e = post(1);
  e.metrics.observedAt = e.createdAt + H;
  assert.equal(reach.observation(e, NOW), null);
  e.metrics.observedAt = e.createdAt + 80 * H;
  assert.equal(reach.observation(e, NOW), null);
  e.samples = [[1500, 75, 2, 1, 0, 0, 0], [1600, 90]];
  assert.equal(reach.observation(e, NOW).views, 75);
  e.samples = [[1500, null]];
  assert.equal(reach.observation(e, NOW), null);
});

test('a post first read after 72 hours gets an estimated 48h reading along the view curve', () => {
  const curveF = (age) => 1 - Math.exp(-age / 1440);
  const c = NOW - 10 * 24 * H; // posted 10 days ago, first read at 7 days old
  const e = post(1, { createdAt: c, metrics: { views: 1000, likes: 40, observedAt: c + 7 * 24 * H } });
  assert.equal(reach.observation(e, NOW), null); // without a curve: no reading, as before
  const est = reach.observation(e, NOW, { curveF });
  const frac = curveF(48 * 60) / curveF(7 * 24 * 60);
  assert.equal(est.est, true);
  assert.equal(est.age, 48 * 60);
  assert.equal(est.readAge, 7 * 24 * 60);
  assert.equal(est.views, Math.round(1000 * frac));
  assert.equal(est.likes, Math.round(40 * frac));
  // A real reading in the window always wins, and an early one never stands in.
  e.samples = [[1500, 75]];
  assert.deepEqual([reach.observation(e, NOW, { curveF }).views, reach.observation(e, NOW, { curveF }).est], [75, undefined]);
  e.samples = [];
  e.metrics.observedAt = e.createdAt + 2 * H;
  assert.equal(reach.observation(e, NOW, { curveF }), null);
});

test('zero views count, missing/negative/future views do not', () => {
  const e = post(1);
  e.metrics.views = 0;
  assert.equal(reach.observation(e, NOW).views, 0);
  for (const v of [null, undefined, NaN, -1]) {
    e.metrics.views = v;
    assert.equal(reach.observation(e, NOW), null);
  }
  assert.equal(reach.observation(post(1, { createdAt: NOW + H }), NOW), null);
});

test('legacy counts are retained without guessing original vs quote', () => {
  const data = { myPosts: { '12345': { c: NOW - 25 * H, v: 300, o: NOW } } };
  const migrated = reach.withLegacy(data);
  assert.equal(migrated['12345'].kind, 'unknown');
  assert.equal(reach.analyze(migrated, { now: NOW }).summary.n, 0);
  assert.equal(reach.analyze(migrated, { now: NOW }).summary.totalViews, 300);
  data.postLog = { '12345': post(12345, { kind: 'quote' }) };
  assert.equal(reach.withLegacy(data)['12345'].kind, 'quote');
});

test('style comparisons stay within format and require both groups', () => {
  const rows = Array.from({ length: 10 }, (_, i) => post(i, {
    kind: i < 5 ? 'post' : 'quote', mediaTypes: i < 5 ? ['photo'] : [],
  }));
  const a = reach.analyze(logOf(rows), { now: NOW });
  assert.equal(a.kinds.post.n, 5);
  assert.equal(a.kinds.quote.n, 5);
  assert.equal(a.drivers.length, 0, 'format differences must not become photo effects');
});

test('historical followers remove audience-size differences without using later counts', () => {
  const rows = Array.from({ length: 20 }, (_, i) => {
    const f = i < 10 ? 1000 : 100;
    return post(i, { followersAtPost: f, mediaTypes: i < 10 ? ['photo'] : [],
      metrics: { views: f - 1, observedAt: NOW - 74 * H } });
  });
  const a = reach.analyze(logOf(rows), { now: NOW });
  assert.equal(a.summary.normalized, true);
  assert.ok(Math.abs(a.drivers[0].ratio - 1) < 1e-10);
  delete rows[0].followersAtPost;
  const b = reach.analyze(logOf(rows), { now: NOW, followerLog: [[NOW, 9000]], myFollowers: 9000 });
  assert.equal(b.summary.normalized, false, 'current audience must not be projected backward');
});

test('post learner recovers a repeatable style effect and excludes engagement outcomes', () => {
  const rows = Array.from({ length: 100 }, (_, i) => {
    const e = post(i, { mediaTypes: i % 2 ? ['photo'] : [], likes: i * 1000 });
    e.metrics.views = i % 2 ? 1000 : 100;
    return e;
  });
  const a = reach.analyze(logOf(rows), { now: NOW });
  const model = a.kinds.post.model;
  assert.equal(model.method, 'fitted');
  const without = reach.predict(model, { len: 100, mediaTypes: [] });
  const withPhoto = reach.predict(model, { len: 100, mediaTypes: ['photo'] });
  assert.ok(withPhoto.est / without.est > 5);
  assert.ok(model.cv.fitted < model.cv.calibrated);
  assert.ok(withPhoto.range[0] < withPhoto.est && withPhoto.range[1] > withPhoto.est);
  assert.equal(reach.predict(model, { len: 100, mediaTypes: ['photo'], likes: 1e9, replies: 1e9 }).est, withPhoto.est);
});

test('sparse data and disabled learning never produce a draft estimate', () => {
  const rows = logOf(Array.from({ length: 4 }, (_, i) => post(i)));
  assert.equal(reach.predict(reach.analyze(rows, { now: NOW }).kinds.post.model, {}), null);
  const data = { postLog: logOf(Array.from({ length: 20 }, (_, i) => post(i, { kind: 'quote' }))) };
  const off = learn.fitAll(data, settings.normalize({ useLearning: false }), NOW);
  assert.equal(off.posts.summary.n, 20);
  assert.equal(reach.predict(off.posts.kinds.quote.model, {}), null);
  assert.equal(reach.estimateQuote(off.quote, {}, NOW), null);
});

test('quote comparison needs 5 quotes and only matches genuine at-quote snapshots', () => {
  const rows = Array.from({ length: 10 }, (_, i) => post(i, { kind: 'quote',
    quoted: { atQuote: i < 5, ageMin: 30, followers: 20000 } }));
  const model = reach.quoteModel(logOf(rows), { now: NOW });
  const q = reach.estimateQuote(model, { createdAt: NOW - 30 * 60000, followers: 20000 }, NOW);
  assert.equal(q.n, 5);
  assert.equal(q.matched, true);
  const fallback = reach.estimateQuote(model, { createdAt: NOW - 30 * 60000, followers: 1e8 }, NOW);
  assert.equal(fallback.n, 10);
  assert.equal(fallback.matched, false);
  assert.equal(reach.estimateQuote(reach.quoteModel(logOf(rows.slice(0, 4)), { now: NOW }), {}, NOW), null);
});

test('analysis limits comparisons to 90 days but retains old latest counts', () => {
  const e = post(1, { createdAt: NOW - 120 * 24 * H, samples: [[1500, 100]] });
  const a = reach.analyze({ one: e }, { now: NOW });
  assert.equal(a.summary.n, 0);
  assert.equal(a.summary.totalViews, 100);
});

test('early engagement comparisons need early measurements, not later counters', () => {
  const rows = Array.from({ length: 20 }, (_, i) => {
    const high = i % 2 === 0;
    const e = post(i, { samples: [[60, 100, 5, high ? 4 : 1, 0, 0, 0]] });
    e.metrics.views = high ? 1000 : 100;
    return e;
  });
  const p = reach.analyze(logOf(rows), { now: NOW });
  assert.equal(p.kinds.post.signals.length, 1);
  assert.ok(p.kinds.post.signals[0].ratio > 2);
  rows.forEach((e) => { e.samples[0][0] = 200; });
  assert.equal(reach.analyze(logOf(rows), { now: NOW }).kinds.post.signals.length, 0);
});

test('quote history middle 60% interpolates between neighbouring readings', () => {
  const model = { n: 5, rows: [5, 1, 4, 2, 3].map((views) => ({ views, quoted: null })) };
  const q = reach.estimateQuote(model, { createdAt: NOW, followers: 0 }, NOW);
  assert.equal(q.median, 3);
  // 20th/80th percentiles of 1..5 (linear interpolation): 1.8 and 4.2, symmetric around the median.
  assert.ok(Math.abs(q.range[0] - 1.8) < 1e-9 && Math.abs(q.range[1] - 4.2) < 1e-9, q.range.join(','));
  const same = reach.estimateQuote({ n: 5, rows: Array.from({ length: 5 }, () => ({ views: 7, quoted: null })) }, { createdAt: NOW }, NOW);
  assert.deepEqual(same.range, [7, 7]);
});

test('summary notes keep acronyms in comparison labels', () => {
  const rows = Array.from({ length: 20 }, (_, i) => post(i, i < 10
    ? { mediaTypes: ['video'], text: 'New paper on arXiv about transformers', metrics: { views: 1000, observedAt: NOW - 74 * H } }
    : { metrics: { views: 100, observedAt: NOW - 74 * H } }));
  const notes = reach.analyze(logOf(rows), { now: NOW, topic: true }).notes.join('\n');
  assert.match(notes, /Original posts with video \/ GIF show/);
  assert.match(notes, /Original posts with AI\/academic topic show/);
  // The AI and research comparison only appears with that optional topic switched on.
  assert.doesNotMatch(reach.analyze(logOf(rows), { now: NOW }).notes.join('\n'), /AI\/academic/);
  const photos = Array.from({ length: 20 }, (_, i) => post(i, { mediaTypes: i < 10 ? ['photo'] : [],
    metrics: { views: i < 10 ? 1000 : 100, observedAt: NOW - 74 * H } }));
  assert.match(reach.analyze(logOf(photos), { now: NOW }).notes.join('\n'), /Original posts with photos show/);
});
