const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const C = require('../src/shared/curves.js');

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);
const MIN = 60000;
const DAY = 864e5;

// Deterministic PRNG (mulberry32) with a standard-normal helper.
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.normal = () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
  return next;
}

const weibull = (t, T, k) => 1 - Math.exp(-Math.pow(t / T, k));
const close = (a, b, rel, msg) => assert.ok(Math.abs(a - b) <= rel * Math.abs(b), `${msg}: ${a} vs ${b}`);

/**
 * Simulate scrolling past posts. counts[i] posts in follower bucket i; each has
 * lifetime views = followers * reach[i] * lognormal(0.5), collects them on a
 * Weibull(shapes[i]) curve and is sighted up to 8 times at irregular ages with
 * multiplicative count noise. Everything goes through addSample.
 */
function simulate({ seed = 1, counts, shapes, reach, noise = 0.05 }) {
  const r = rng(seed);
  const tracks = {};
  let id = 0;
  C.BUCKETS.forEach((b, bi) => {
    const lo = Math.log10(Math.max(b.lo, 100));
    const hi = Math.log10(Math.min(b.hi, 1e7));
    const { T, k } = shapes[bi];
    for (let p = 0; p < counts[bi]; p++) {
      const pid = 'p' + ++id;
      const f = Math.round(Math.pow(10, lo + (hi - lo) * r()));
      const life = f * reach[bi] * Math.exp(0.5 * r.normal());
      const createdAt = NOW - 3 * DAY;
      let age = 2 + 118 * r() * r(); // first sighting between 2 min and 2 h, mostly early
      for (let j = 0; j < 8 && age < 5000; j++) {
        age = Math.round(age * 10) / 10;
        const views = Math.round(life * weibull(age, T, k) * Math.exp(noise * r.normal()));
        C.addSample(tracks, { id: pid, createdAt, capturedAt: createdAt + age * MIN, views, followers: f }, NOW);
        age += 15 + 240 * r();
      }
    }
  });
  return tracks;
}

const PLANTED_REACH = [0.5, 0.2, 0.08, 0.04, 0.015];
const SAME_SHAPE = C.BUCKETS.map(() => ({ T: 180, k: 0.8 }));
let mainFit = null;
function main() {
  if (!mainFit) {
    const tracks = simulate({ seed: 7, counts: [1200, 1200, 1200, 1200, 1200], shapes: SAME_SHAPE, reach: PLANTED_REACH });
    mainFit = { tracks, model: C.fit(tracks, { now: NOW }) };
  }
  return mainFit;
}

// scoring.js before curves.js: exponential decay with lifespan T plus the follower prior.
function oldProjection({ views, snapAge, ageNow, followers }, T) {
  const reach = (f) => Math.min(0.6, Math.max(0.02, 0.25 * Math.pow(Math.max(f, 100) / 1000, -0.2)));
  snapAge = Math.max(1, snapAge);
  const tNow = Math.max(snapAge, ageNow);
  const velocityTotal = views / (1 - Math.exp(-snapAge / T));
  let prior = null;
  let total = velocityTotal;
  if (followers != null) {
    prior = followers * reach(followers);
    const w = snapAge / (snapAge + 15);
    total = w * velocityTotal + (1 - w) * prior;
  }
  total = Math.max(total, views);
  return { total, prior, velocityTotal, remaining: total * Math.exp(-tNow / T) };
}

// --- addSample -----------------------------------------------------------------

const rec = (ageMin, views, over = {}) => ({
  id: 'a', createdAt: NOW - 600 * MIN, capturedAt: NOW - 600 * MIN + ageMin * MIN, views, followers: 5000, ...over,
});

test('addSample ignores unusable sightings', () => {
  const tracks = {};
  assert.equal(C.addSample(tracks, rec(30, null), NOW), false);
  assert.equal(C.addSample(tracks, rec(30, 0), NOW), false);
  assert.equal(C.addSample(tracks, rec(30, -5), NOW), false);
  assert.equal(C.addSample(tracks, rec(30, 100, { createdAt: null }), NOW), false);
  assert.equal(C.addSample(tracks, rec(0.4, 100), NOW), false); // too young
  assert.deepEqual(tracks, {});
});

test('addSample creates a track, rounds age to 0.1 min and falls back to now', () => {
  const tracks = {};
  assert.equal(C.addSample(tracks, { id: 'x', createdAt: NOW - 12.36 * MIN, views: 40, followers: null }, NOW), true);
  assert.deepEqual(tracks.x, { f: null, c: NOW - 12.36 * MIN, s: [[12.4, 40]] });
  // followers learned later; a later null does not erase it
  assert.equal(C.addSample(tracks, { id: 'x', createdAt: NOW - 12.36 * MIN, capturedAt: NOW, views: 40, followers: 900 }, NOW), true);
  assert.equal(tracks.x.f, 900);
  assert.equal(C.addSample(tracks, { id: 'x', createdAt: NOW - 12.36 * MIN, capturedAt: NOW, views: 40, followers: null }, NOW), false);
  assert.equal(tracks.x.f, 900);
});

test('addSample spacing: append after 10 min, refresh a provisional newest sample, ignore regressions', () => {
  const tracks = {};
  C.addSample(tracks, rec(5, 100), NOW);
  assert.equal(C.addSample(tracks, rec(15, 300), NOW), true); // exactly +10: append
  assert.deepEqual(tracks.a.s, [[5, 100], [15, 300]]);
  assert.equal(C.addSample(tracks, rec(24.9, 350), NOW), true); // 15 is 10 min past 5, so it stays: append
  assert.deepEqual(tracks.a.s, [[5, 100], [15, 300], [24.9, 350]]);
  assert.equal(C.addSample(tracks, rec(26, 350), NOW), false); // same views within 10 min
  assert.equal(C.addSample(tracks, rec(30, 340), NOW), false); // views went down
  assert.equal(C.addSample(tracks, rec(90, 340), NOW), false); // views down even 1h later
  assert.equal(C.addSample(tracks, rec(20, 500), NOW), false); // older than the last sample
  assert.equal(C.addSample(tracks, rec(24.9, 360), NOW), true); // 24.9 is within 10 min of 15: refresh it
  assert.deepEqual(tracks.a.s, [[5, 100], [15, 300], [24.9, 360]]);
  assert.equal(C.addSample(tracks, rec(40, 360), NOW), true); // +15 min, flat views: append
  assert.deepEqual(tracks.a.s, [[5, 100], [15, 300], [24.9, 360], [40, 360]]);
});

// Regression: each sighting within 10 min of the last sample replaced it, so a
// post seen every 6 min from minute 3 to 45 kept only [[45, 1800]].
test('addSample keeps the first sighting and ~one sample per 10 min when sighted often', () => {
  const tracks = {};
  for (let age = 3; age <= 45; age += 6) C.addSample(tracks, rec(age, age * 40), NOW);
  assert.deepEqual(tracks.a.s, [[3, 120], [15, 600], [27, 1080], [39, 1560], [45, 1800]]);
  assert.equal(C.addSample(tracks, rec(46, 1840), NOW), true); // 45 is only 6 past 39: refreshed
  assert.deepEqual(tracks.a.s.slice(-2), [[39, 1560], [46, 1840]]);

  // A sighting right after the first one never replaces it.
  const two = {};
  C.addSample(two, rec(3, 100), NOW);
  assert.equal(C.addSample(two, rec(4, 150), NOW), true);
  assert.equal(C.addSample(two, rec(8, 200), NOW), true);
  assert.deepEqual(two.a.s, [[3, 100], [8, 200]]);

  // A long run: the cap holds, the first sighting survives, the newest is the latest.
  const long = {};
  for (let age = 3; age <= 600; age += 6) C.addSample(long, rec(age, age * 40), NOW);
  const s = long.a.s;
  assert.equal(s.length, 8);
  assert.deepEqual(s[0], [3, 120]);
  assert.deepEqual(s[7], [597, 23880]);
  for (let i = 1; i < 7; i++) assert.ok(s[i][0] - s[i - 1][0] >= 10, `gap before ${s[i][0]}`);
});

test('addSample keeps at most 8 samples, dropping the most crowded interior one', () => {
  const tracks = {};
  const ages = [1, 20, 31, 60, 75, 100, 112, 140, 200];
  ages.forEach((a, i) => C.addSample(tracks, rec(a, 100 + i * 50), NOW));
  // gaps to predecessor: 20:19 31:11 60:29 75:15 100:25 112:12 140:28 -> drop 31
  assert.deepEqual(tracks.a.s.map((s) => s[0]), [1, 20, 60, 75, 100, 112, 140, 200]);
  C.addSample(tracks, rec(210, 1000), NOW); // the new last sample has the smallest gap but is kept
  assert.deepEqual(tracks.a.s.map((s) => s[0]), [1, 20, 60, 75, 100, 140, 200, 210]);
  assert.deepEqual(tracks.a.s[0], [1, 100]);
  assert.deepEqual(tracks.a.s[7], [210, 1000]);
});

// --- prune -----------------------------------------------------------------------

test('prune drops tracks by age, then the oldest beyond max, in place', () => {
  const tracks = {};
  for (let i = 0; i < 20; i++) tracks['t' + i] = { f: 100, c: NOW - i * DAY, s: [[1, 10]] };
  tracks.bad = { f: 1, s: [] }; // no creation time
  const out = C.prune(tracks, { now: NOW });
  assert.equal(out, tracks);
  assert.deepEqual(Object.keys(tracks).sort(), Array.from({ length: 11 }, (_, i) => 't' + i).sort()); // 0..10 days
  C.prune(tracks, { now: NOW, max: 4 });
  assert.deepEqual(Object.keys(tracks).sort(), ['t0', 't1', 't2', 't3']);
  C.prune(tracks, { now: NOW, maxAgeDays: 1.5 });
  assert.deepEqual(Object.keys(tracks).sort(), ['t0', 't1']);
});

// --- null model parity with the old scoring.js -------------------------------------

test('F, reachRate and project with no model reproduce the old formulas', () => {
  for (const T of [240, 90, 720]) {
    for (const t of [0.5, 1, 7, 60, 240, 1440, 10000]) {
      close(C.F(null, t, 5000, T), 1 - Math.exp(-t / T), 1e-12, `F(${t}, T=${T})`);
    }
  }
  assert.equal(C.F(null, 0), 1e-6);
  assert.equal(C.F(undefined, 1e9), 1);
  assert.equal(C.reachRate(null, null), null);
  const empty = C.fit({}, { now: NOW });
  for (const f of [0, 1, 50, 100, 316, 999, 1000, 3000, 31623, 2e5, 3e6, 1e8, 1e9]) {
    const old = Math.min(0.6, Math.max(0.02, 0.25 * Math.pow(Math.max(f, 100) / 1000, -0.2)));
    close(C.defaultReachRate(f), old, 1e-12, `defaultReachRate(${f})`);
    close(C.reachRate(null, f), old, 1e-12, `reachRate(null, ${f})`);
    close(C.reachRate(empty, f), old, 1e-12, `reachRate(empty, ${f})`);
  }
  let n = 0;
  for (const T of [240, 90, 720]) {
    for (const views of [0, 5, 800, 1e5, 3e7]) {
      for (const snapAge of [0.2, 1, 7, 45, 300, 2000]) {
        for (const later of [0, 10, 600]) {
          for (const followers of [null, 0, 50, 300, 4000, 5e4, 2e6, 5e8]) {
            const q = { views, snapAge, ageNow: snapAge + later, followers };
            const a = C.project(null, q, T);
            const b = oldProjection(q, T);
            for (const key of ['total', 'velocityTotal', 'remaining']) close(a[key], b[key], 1e-12, `${key} ${JSON.stringify(q)} T=${T}`);
            if (b.prior == null) assert.equal(a.prior, null);
            else close(a.prior, b.prior, 1e-12, `prior ${JSON.stringify(q)}`);
            assert.ok(Math.abs(a.remaining - a.total * (1 - a.Fn)) <= 1e-12 * a.total + 1e-300, 'remaining = total * (1 - Fn)');
            n++;
          }
        }
      }
    }
  }
  assert.equal(n, 2160);
});

// --- fit ---------------------------------------------------------------------------

test('fit with too few pairs falls back to the default shape', () => {
  const tracks = {};
  for (let i = 0; i < 10; i++) {
    const r = (age, views) => ({ id: 'q' + i, createdAt: NOW - DAY, capturedAt: NOW - DAY + age * MIN, views, followers: 3e4 });
    C.addSample(tracks, r(10, 100), NOW);
    C.addSample(tracks, r(80, 400), NOW);
    C.addSample(tracks, r(200, 500 + i), NOW);
  }
  const model = C.fit(tracks, { now: NOW });
  assert.equal(model.version, 1);
  assert.equal(model.fittedAt, NOW);
  assert.deepEqual(model.shape, { method: 'default', T: null, k: null, pairs: 20 });
  assert.ok(model.buckets.every((b) => b.shape === null));
  close(C.F(model, 100, 3e4, 300), 1 - Math.exp(-100 / 300), 1e-12, 'F falls back to fallbackT');
  // Reach waits for the curve: with too few pairs every bucket keeps the default rate.
  assert.ok(model.buckets.every((x) => x.n === 0 && x.logReach === null && x.capped === false));
  close(C.reachRate(model, 3e4), C.defaultReachRate(3e4), 0.05, 'default reach');
  assert.deepEqual(C.fit(null, { now: NOW }).shape, { method: 'default', T: null, k: null, pairs: 0 });
  assert.deepEqual(C.fit(tracks, { now: NOW, fallbackT: 600 }).buckets, model.buckets);
});

// 40 posts seen at 10 min and again later: enough pairs to learn the curve (T = 240, k = 1).
function pairedTracks(followers, lifetime) {
  const tracks = {};
  for (let i = 0; i < 40; i++) {
    const late = 90 + i * 8;
    tracks['y' + i] = { f: followers, c: NOW, s: [10, late].map((a) => [a, Math.round(lifetime * weibull(a, 240, 1))]) };
  }
  return tracks;
}

test('reach is learned from posts first seen young, not from ones that surfaced later', () => {
  const tracks = pairedTracks(3000, 3000 * 0.25);
  const model = C.fit(tracks, { now: NOW });
  assert.equal(model.shape.method, 'fitted');
  assert.equal(model.buckets[1].n, 40);
  close(Math.exp(model.buckets[1].logReach), 0.227, 0.05, '40 posts at 0.25 shrunk toward the default 0.2');

  // Small accounts whose posts reach the feed hours old are there because they went viral.
  // Neither one sighting nor two of them may teach that small accounts always do.
  for (let i = 0; i < 300; i++) {
    tracks['v' + i] = { f: 400, c: NOW, s: i % 2 ? [[400, 60000]] : [[200, 40000], [400, 60000]] };
  }
  const viral = C.fit(tracks, { now: NOW });
  assert.equal(viral.buckets[0].n, 0);
  assert.equal(viral.buckets[0].logReach, null);
});

test('learned reach stays between a quarter and double the default, and says when it is held', () => {
  const at = (lifetime) => C.fit(pairedTracks(3162, lifetime), { now: NOW });
  const def = C.defaultReachRate(Math.pow(10, 3.5));
  const high = at(3162 * 40);
  close(Math.exp(high.buckets[1].logReach), 2 * def, 1e-9, 'ceiling');
  assert.deepEqual(C.summary(high).buckets.map((b) => b.capped), [false, true, false, false, false]);
  const low = at(3162 * 0.001 * 20);
  assert.ok(Math.exp(low.buckets[1].logReach) >= def / 4 - 1e-12);
  assert.ok(C.summary(low).buckets.every((b) => !b.capped));
});

test('fit recovers a planted Weibull shape and per-bucket reach', (t) => {
  const { tracks, model } = main();
  const s = model.shape;
  t.diagnostic(`planted T=180 k=0.8; fitted T=${s.T} k=${s.k} from ${s.pairs} pairs`);
  assert.equal(s.method, 'fitted');
  assert.ok(s.pairs > 20000, `pairs ${s.pairs}`);
  close(s.T, 180, 0.1, 'global T within 10%');
  assert.ok(Math.abs(s.k - 0.8) <= 0.06, `global k within 0.06: ${s.k}`);
  model.buckets.forEach((b, i) => {
    t.diagnostic(`${b.label}: T=${b.shape && b.shape.T} k=${b.shape && b.shape.k} pairs=${b.shape && b.shape.pairs}, ` +
      `reach=${Math.exp(b.logReach).toFixed(4)} (planted ${PLANTED_REACH[i]}, n=${b.n})`);
    assert.ok(b.shape, `bucket ${b.label} has a shape`);
    close(b.shape.T, 180, 0.25, `${b.label} T within 25%`);
    assert.ok(Math.abs(b.shape.k - 0.8) <= 0.15, `${b.label} k within 0.15: ${b.shape.k}`);
    assert.ok(b.n > 500, `${b.label} reach n=${b.n}`); // of 1200, those first seen within 30 min
    assert.ok(Math.abs(b.logReach - Math.log(PLANTED_REACH[i])) <= 0.15, `${b.label} reach within ~15%`);
    // reachRate at a bucket centre is that bucket's learned reach
    close(C.reachRate(model, Math.pow(10, b.center)), Math.exp(b.logReach), 1e-9, 'reachRate at centre');
  });
  assert.equal(Object.keys(tracks).length, 6000);
});

// Regression: noise-free data whose optimum lies along the long diagonal (ln T, k)
// valley, several grid steps from the best grid point (used to stop at T=272, k=0.81).
test('fit follows the T/k valley to the exact optimum on noise-free data', (t) => {
  const lcg = (seed) => {
    let s = seed >>> 0;
    return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  };
  for (const [T, k] of [[200, 0.85], [600, 1.2]]) {
    const r = lcg(3);
    const tracks = {};
    for (let i = 0; i < 400; i++) {
      const f = Math.round(Math.pow(10, 2.5 + r() * 4));
      const total = f * 5 * Math.exp(r() - 0.5);
      const a1 = 5 + r() * 60;
      const a2 = a1 + 30 + r() * 300;
      tracks['t' + i] = { f, c: NOW, s: [a1, a2].map((a) => [a, Math.round(total * weibull(a, T, k))]) };
    }
    const s = C.fit(tracks, { now: NOW }).shape;
    t.diagnostic(`planted T=${T} k=${k}; fitted T=${s.T} k=${s.k} from ${s.pairs} pairs`);
    assert.equal(s.method, 'fitted');
    close(s.T, T, 0.05, `T for (${T}, ${k})`);
    assert.ok(Math.abs(s.k - k) <= 0.03, `k for (${T}, ${k}): ${s.k}`);
  }
});

test('per-bucket shapes are learned and used by F', (t) => {
  const shapes = [{ T: 180, k: 0.8 }, { T: 90, k: 0.7 }, { T: 180, k: 0.8 }, { T: 900, k: 1.2 }, { T: 180, k: 0.8 }];
  const tracks = simulate({ seed: 3, counts: [0, 400, 20, 400, 0], shapes, reach: PLANTED_REACH });
  const model = C.fit(tracks, { now: NOW });
  const [b1, b3] = [model.buckets[1].shape, model.buckets[3].shape];
  t.diagnostic(`1k–10k: T=${b1.T} k=${b1.k} (90, 0.7); 100k–1M: T=${b3.T} k=${b3.k} (900, 1.2); global T=${model.shape.T} k=${model.shape.k}`);
  close(b1.T, 90, 0.15, '1k–10k T');
  assert.ok(Math.abs(b1.k - 0.7) <= 0.1, `1k–10k k ${b1.k}`);
  close(b3.T, 900, 0.15, '100k–1M T');
  assert.ok(Math.abs(b3.k - 1.2) <= 0.1, `100k–1M k ${b3.k}`);
  assert.equal(model.buckets[0].shape, null);
  assert.equal(model.buckets[2].shape, null); // too few pairs
  close(C.F(model, 120, Math.pow(10, 3.5)), weibull(120, b1.T, b1.k), 1e-12, 'F uses the 1k–10k shape');
  close(C.F(model, 120, Math.pow(10, 5.5)), weibull(120, b3.T, b3.k), 1e-12, 'F uses the 100k–1M shape');
  close(C.F(model, 120, Math.pow(10, 4.5)), weibull(120, model.shape.T, model.shape.k), 1e-12, 'F falls back to the global shape');
  close(C.F(model, 120, null), weibull(120, model.shape.T, model.shape.k), 1e-12, 'unknown followers use the global shape');
});

test('model survives a JSON round trip (chrome.storage)', () => {
  const { model } = main();
  const back = JSON.parse(JSON.stringify(model));
  assert.equal(back.buckets[4].hi, null); // Infinity does not survive JSON; lookups use BUCKETS
  for (const f of [null, 200, 5e3, 5e4, 5e5, 5e6]) {
    assert.equal(C.F(back, 77, f), C.F(model, 77, f));
    assert.equal(C.reachRate(back, f), C.reachRate(model, f));
    assert.deepEqual(C.project(back, { views: 900, snapAge: 30, ageNow: 45, followers: f }), C.project(model, { views: 900, snapAge: 30, ageNow: 45, followers: f }));
  }
});

// --- reachRate / project / summary -----------------------------------------------------

test('reachRate interpolates between bucket centres and extrapolates with the default slope', () => {
  const ln = Math.log;
  const model = { buckets: [ln(0.4), ln(0.1), null, ln(0.05), ln(0.02)].map((logReach) => ({ logReach })) };
  close(C.reachRate(model, Math.pow(10, 3.5)), 0.1, 1e-12, 'at a centre');
  close(C.reachRate(model, Math.pow(10, 3)), Math.exp((ln(0.4) + ln(0.1)) / 2), 1e-12, 'midway between centres');
  const lnDef = (f) => ln(C.defaultReachRate(f));
  close(C.reachRate(model, Math.pow(10, 4.5)), C.defaultReachRate(Math.pow(10, 4.5)), 1e-12, 'null bucket uses the default');
  close(C.reachRate(model, Math.pow(10, 5)), Math.exp((lnDef(Math.pow(10, 4.5)) + ln(0.05)) / 2), 1e-12, 'next to a null bucket');
  close(C.reachRate(model, 1e8), Math.exp(ln(0.02) + lnDef(1e8) - lnDef(Math.pow(10, 6.5))), 1e-12, 'above the last centre');
  close(C.reachRate(model, 150), Math.exp(ln(0.4) + lnDef(150) - lnDef(Math.pow(10, 2.5))), 1e-12, 'below the first centre');
  const wild = { buckets: [10, 10, 10, -20, -20].map((logReach) => ({ logReach })) };
  assert.equal(C.reachRate(wild, 300), 3);
  assert.equal(C.reachRate(wild, 1e7), 0.003);
});

test('project: older posts have less left, and projections stay sane', () => {
  const models = [null, main().model];
  for (const model of models) {
    for (const followers of [null, 800, 2e4, 1e6]) {
      // the same post, later: remaining only goes down
      let prev = Infinity;
      for (const ageNow of [5, 15, 60, 180, 600, 1440, 4000]) {
        const p = C.project(model, { views: 2000, snapAge: 5, ageNow, followers });
        assert.ok(p.remaining < prev, `remaining falls with age (${ageNow})`);
        assert.ok(p.total >= 2000 && p.Fn >= p.F1);
        prev = p.remaining;
      }
      // the same views seen on an older post: less left to come
      prev = Infinity;
      for (const age of [2, 10, 30, 120, 480, 1440]) {
        const p = C.project(model, { views: 2000, snapAge: age, ageNow: age, followers });
        assert.ok(p.remaining < prev, `older post has less remaining (${age})`);
        prev = p.remaining;
      }
    }
  }
  const p = C.project(null, { views: 100, snapAge: 0, ageNow: 0, followers: null });
  assert.equal(p.F1, 1 - Math.exp(-1 / 240)); // snapAge floored at 1 minute
  assert.equal(p.prior, null);
});

test('summary is safe on a null model and reflects a fitted one', () => {
  const empty = C.summary(null);
  assert.deepEqual({ ...empty, buckets: undefined }, { method: 'default', T: null, k: null, pairs: 0, buckets: undefined });
  assert.deepEqual(empty.buckets.map((b) => b.label), ['< 1k', '1k–10k', '10k–100k', '100k–1M', '1M+']);
  empty.buckets.forEach((b, i) => {
    close(b.reachPerFollower, C.defaultReachRate(Math.pow(10, C.BUCKETS[i].center)), 1e-12, b.label);
    assert.equal(b.n, 0);
    assert.equal(b.shapeT, null);
  });
  const { model } = main();
  const s = C.summary(model);
  assert.equal(s.method, 'fitted');
  assert.equal(s.T, model.shape.T);
  assert.equal(s.k, model.shape.k);
  assert.equal(s.pairs, model.shape.pairs);
  s.buckets.forEach((b, i) => {
    assert.equal(b.n, model.buckets[i].n);
    assert.equal(b.shapeT, model.buckets[i].shape.T);
    close(b.reachPerFollower, Math.exp(model.buckets[i].logReach), 1e-9, b.label);
  });
});

test('fit is fast on a full 8000-post log', (t) => {
  const counts = [1600, 1600, 1600, 1600, 1600];
  const tracks = simulate({ seed: 11, counts, shapes: SAME_SHAPE, reach: PLANTED_REACH });
  assert.equal(Object.keys(tracks).length, 8000);
  const t0 = process.hrtime.bigint();
  const model = C.fit(tracks, { now: NOW });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  t.diagnostic(`fit: 8000 tracks, ${model.shape.pairs} pairs in ${ms.toFixed(1)} ms`);
  assert.equal(model.shape.method, 'fitted');
  // Usually well under 200 ms; the bound leaves room for parallel test files and slow CI runners
  // while still catching an accidental quadratic fit.
  assert.ok(ms < 1000, `fit took ${ms.toFixed(1)} ms`);
});

// A one-follower change used to select a completely different fitted curve.
test('shape interpolation keeps projections continuous at every follower boundary', () => {
  const model = {
    shape: { method: 'fitted', T: 240, k: 1 },
    buckets: [30, 4320, 60, 2000, 100].map((T, i) => ({ shape: { T, k: i % 2 ? 0.5 : 1.5 } })),
  };
  for (const boundary of [1e3, 1e4, 1e5, 1e6]) {
    for (const age of [5, 60, 240]) {
      const before = C.project(model, { views: 1000, snapAge: age, ageNow: age, followers: boundary - 1 });
      const after = C.project(model, { views: 1000, snapAge: age, ageNow: age, followers: boundary });
      close(before.remaining, after.remaining, 0.01, `remaining at ${boundary}, age ${age}`);
      close(before.F1, after.F1, 0.01, `view fraction at ${boundary}, age ${age}`);
    }
  }
  close(C.F(model, 120, 1000), weibull(120, Math.sqrt(30 * 4320), 1), 1e-12, 'midpoint shape');
  // Sparse buckets smoothly meet the fallback, including models from storage.
  model.buckets[1].shape = null;
  close(C.F(model, 120, 1000), weibull(120, Math.sqrt(30 * 240), 1.25), 1e-12, 'missing neighbour');
  close(C.F(model, 120, null), weibull(120, 240, 1), 1e-12, 'unknown followers');
  close(C.F(model, 120, 0), weibull(120, 30, 1.5), 1e-12, 'below first centre');
  close(C.F(model, 120, 1e9), weibull(120, 100, 1.5), 1e-12, 'above last centre');
});
