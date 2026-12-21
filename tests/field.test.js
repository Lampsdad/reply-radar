const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const Fd = require('../src/shared/field.js');

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);
const MIN = 60000;
const S = { replyShare: 0.05, competitionExp: 1.4, premiumCompetitionFactor: 0.5, competitionK: 10 };
const F240 = (t) => 1 - Math.exp(-t / 240);

// Deterministic pseudo-random numbers.
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

// Store rows generated from the model itself:
//   ln(v + 1) = ln(after * share) - a * ln(1 + nAhead * (prem ? p : 1) / K) + N(0, sigma)
function synth(count, { share = 0.03, a = 1.2, p = 0.4, K = 10, sigma = 0.6, premRate = 0.35, maxReplies = 3.3, seed = 7 } = {}) {
  const rand = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const store = {};
  let i = 0;
  while (i < count) {
    const total = 10 ** (5 + rand() * 2.5); // root's lifetime views
    const d = 1 + rand() * 360; // reply delay
    const ra = d + 30 + rand() * 1440; // root age at capture
    const rr = maxReplies ? Math.floor(10 ** (rand() * maxReplies)) : 0; // root replies at capture
    const prem = rand() < premRate ? 1 : 0;
    const eps = sigma * gauss();
    const ratio = Math.min(F240(d) / F240(ra), 0.999);
    const rv = total * F240(ra);
    const after = rv * (1 - ratio);
    const x = Math.log(1 + (rr * ratio * (prem ? p : 1)) / K);
    const expected = after * share * Math.exp(-a * x);
    if (after < 50 || expected < 20) continue; // every row usable and v + 1 > 0
    store['s' + i] = { rf: 10000, rv, ra, rr, d, v: expected * Math.exp(eps) - 1, p: prem, t: NOW + i };
    i++;
  }
  return store;
}

// --- fit ---------------------------------------------------------------------

test('fit recovers share, exponent and Premium factor from synthetic replies', () => {
  for (const seed of [7, 42, 1234]) {
    const m = Fd.fit(synth(6000, { seed }), F240, S);
    assert.equal(m.method, 'fitted');
    assert.equal(m.n, 6000);
    assert.equal(m.K, 10);
    assert.ok(Math.abs(Math.log(m.share / 0.03)) < 0.1, `seed ${seed}: share ${m.share}`);
    assert.ok(Math.abs(m.exponent - 1.2) < 0.06, `seed ${seed}: exponent ${m.exponent}`);
    assert.ok(Math.abs(m.premiumFactor - 0.4) < 0.05, `seed ${seed}: premiumFactor ${m.premiumFactor}`);
    assert.ok(Math.abs(m.rmse - 0.6) < 0.05, `seed ${seed}: rmse ${m.rmse}`);
  }
});

test('fit recovers parameters on the other side of the defaults', () => {
  const m = Fd.fit(synth(8000, { share: 0.12, a: 0.7, p: 0.85, sigma: 0.9, seed: 99 }), F240, S);
  assert.equal(m.method, 'fitted');
  assert.ok(Math.abs(Math.log(m.share / 0.12)) < 0.12, `share ${m.share}`);
  assert.ok(Math.abs(m.exponent - 0.7) < 0.08, `exponent ${m.exponent}`);
  assert.ok(Math.abs(m.premiumFactor - 0.85) < 0.1, `premiumFactor ${m.premiumFactor}`);
});

test('fit shrinks toward the defaults with little data', () => {
  const store = synth(220, { share: 0.2, a: 0.8, p: 1, sigma: 0 });
  const m = Fd.fit(store, F240, S);
  assert.equal(m.method, 'fitted');
  const w = 220 / (220 + 300);
  const prem = Object.values(store).filter((r) => r.p && r.rr > 0).length;
  const wp = prem / (prem + 300);
  assert.ok(Math.abs(m.exponent - (1.4 + (0.8 - 1.4) * w)) < 1e-6, `exponent ${m.exponent}`);
  assert.ok(Math.abs(Math.log(m.share) - (Math.log(0.05) + (Math.log(0.2) - Math.log(0.05)) * w)) < 1e-6, `share ${m.share}`);
  assert.ok(Math.abs(m.premiumFactor - (0.5 + (1 - 0.5) * wp)) < 1e-9, `premiumFactor ${m.premiumFactor}`);
  assert.ok(m.rmse < 1e-6);
});

test('fit keeps the default Premium factor when no Premium replies were seen', () => {
  const m = Fd.fit(synth(3000, { premRate: 0 }), F240, S);
  assert.equal(m.method, 'fitted');
  assert.equal(m.premiumFactor, S.premiumCompetitionFactor);
  assert.ok(Math.abs(m.exponent - 1.2) < 0.08, `exponent ${m.exponent}`);
});

test('fit falls back to the defaults with too few rows', () => {
  const m = Fd.fit(synth(150), F240, S);
  assert.deepEqual(m, { method: 'default', share: 0.05, exponent: 1.4, premiumFactor: 0.5, K: 10, n: 150, rmse: null });
  assert.equal(Fd.fit(null, F240, S).n, 0);
  assert.equal(Fd.fit({}, F240, S).method, 'default');
});

test('fit falls back when competition barely varies', () => {
  // No replies ahead of anyone: x is always 0, so the slope is unidentifiable.
  const m = Fd.fit(synth(500, { maxReplies: 0 }), F240, S);
  assert.equal(m.method, 'default');
  assert.equal(m.n, 500);
  assert.equal(m.exponent, 1.4);
});

test('fit skips rows whose root gained fewer than 50 views afterwards', () => {
  const store = synth(300);
  for (let i = 0; i < 150; i++) store['tiny' + i] = { rf: 100, rv: 40, ra: 600, rr: 3, d: 5, v: 2, p: 0, t: NOW };
  store.broken = { rf: null, rv: 1000, ra: 600, rr: 3, d: 5, v: null, p: 0, t: NOW };
  const m = Fd.fit(store, F240, S);
  assert.equal(m.n, 300);
});

test('fit runs fast on 20k rows', (t) => {
  const store = Fd.merge({}, Object.entries(synth(20000)).map(([id, r]) => ({ id, ...r })));
  const t0 = performance.now();
  const m = Fd.fit(store, F240, S);
  const ms = performance.now() - t0;
  t.diagnostic(`fit on ${m.n} rows: ${ms.toFixed(1)} ms`);
  assert.equal(m.method, 'fitted');
  assert.equal(m.n, 20000);
  assert.ok(ms < 1000, `took ${ms} ms`);
});

// --- collect -----------------------------------------------------------------

test('collect keeps only valid direct replies to a known root', () => {
  const T0 = NOW - 6 * 60 * MIN;
  const cap = T0 + 300 * MIN;
  const reply = (o) => ({
    authorId: 'u-' + o.id, capturedAt: cap, views: 100, replies: 0, followers: 500,
    verified: false, inReplyToId: 'R', conversationId: 'R', ...o,
  });
  const recs = [
    { id: 'R', authorId: 'A', createdAt: T0, capturedAt: cap, views: 50000, replies: 40, followers: 12000, verified: false, inReplyToId: null, conversationId: 'R' },
    reply({ id: 'ok1', createdAt: T0 + 10 * MIN, views: 900, verified: true }),
    reply({ id: 'ok2', createdAt: T0 + 120 * MIN, views: 35 }),
    reply({ id: 'zero', createdAt: T0 + 200 * MIN, views: 0 }),
    reply({ id: 'self', authorId: 'A', createdAt: T0 + 15 * MIN }),
    reply({ id: 'nested', inReplyToId: 'ok1', createdAt: T0 + 30 * MIN }),
    reply({ id: 'mismatch', conversationId: 'Z', createdAt: T0 + 30 * MIN }),
    reply({ id: 'young', createdAt: T0 + 280 * MIN }), // root captured only 20 min after it
    reply({ id: 'stale', createdAt: T0 + 130 * MIN, capturedAt: T0 + 150 * MIN }), // reply itself 20 min old
    reply({ id: 'noViews', createdAt: T0 + 40 * MIN, views: null }),
    reply({ id: 'before', createdAt: T0 - 5 * MIN }),
    reply({ id: 'orphan', inReplyToId: 'Q', conversationId: 'Q', createdAt: T0 + 40 * MIN }),
    reply({ id: 'viaCache', inReplyToId: 'L', conversationId: 'L', createdAt: T0 - 590 * MIN }),
    reply({ id: 'deadRoot', inReplyToId: 'V0', conversationId: 'V0', createdAt: T0 + 40 * MIN }),
  ];
  const batch = new Map(recs.map((r) => [r.id, r]));
  const cache = {
    L: { id: 'L', authorId: 'B', createdAt: T0 - 600 * MIN, capturedAt: T0 - 60 * MIN, views: 2000, replies: 7, followers: null },
    V0: { id: 'V0', authorId: 'C', createdAt: T0, capturedAt: cap, views: 0, replies: 3, followers: 10 },
  };
  const rows = Fd.collect(batch, (id) => cache[id]);
  const rootRow = { rf: 12000, rv: 50000, ra: 300, rr: 40, t: cap };
  assert.deepEqual(rows.sort((x, y) => x.id.localeCompare(y.id)), [
    { id: 'ok1', ...rootRow, d: 10, v: 900, p: 1 },
    { id: 'ok2', ...rootRow, d: 120, v: 35, p: 0 },
    { id: 'viaCache', rf: null, rv: 2000, ra: 540, rr: 7, d: 10, v: 100, p: 0, t: cap },
    { id: 'zero', ...rootRow, d: 200, v: 0, p: 0 },
  ]);
  // Without a cache the reply whose root is elsewhere drops out.
  assert.deepEqual(Fd.collect(batch).map((r) => r.id).sort(), ['ok1', 'ok2', 'zero']);
  assert.deepEqual(Fd.collect(null), []);
});

// --- merge -------------------------------------------------------------------

test('merge upserts by newer capture time and returns the same store', () => {
  const row = (id, t, v) => ({ id, rf: 1000, rv: 5000, ra: 120, rr: 4, d: 10, v, p: 0, t });
  const store = {};
  assert.equal(Fd.merge(store, [row('a', 10, 1), row('b', 20, 2)]), store);
  assert.deepEqual(store.a, { rf: 1000, rv: 5000, ra: 120, rr: 4, d: 10, v: 1, p: 0, t: 10 });
  Fd.merge(store, [row('a', 5, 99)]); // older capture: ignored
  assert.equal(store.a.v, 1);
  Fd.merge(store, [row('a', 10, 3)]); // same time: replaced
  assert.equal(store.a.v, 3);
  Fd.merge(store, [row('a', 30, 7), row('c', 1, 8)]);
  assert.deepEqual(Object.keys(store).sort(), ['a', 'b', 'c']);
  assert.equal(store.a.v, 7);
  assert.equal(store.a.t, 30);
  assert.deepEqual(JSON.parse(JSON.stringify(store)), store);
});

test('merge prunes the oldest rows beyond max', () => {
  const store = {};
  const rows = [5, 1, 4, 2, 3].map((t) => ({ id: 'r' + t, rf: null, rv: 100, ra: 60, rr: 0, d: 1, v: 1, p: 0, t }));
  Fd.merge(store, rows, { max: 3 });
  assert.deepEqual(Object.keys(store).sort(), ['r3', 'r4', 'r5']);
  Fd.merge(store, [{ id: 'r9', rf: null, rv: 100, ra: 60, rr: 0, d: 1, v: 1, p: 0, t: 9 }], { max: 3 });
  assert.deepEqual(Object.keys(store).sort(), ['r4', 'r5', 'r9']);
});

// --- summary -----------------------------------------------------------------

test('summary picks the display fields and is safe on null', () => {
  const m = Fd.fit(synth(1000), F240, S);
  assert.deepEqual(Fd.summary(m), { method: 'fitted', share: m.share, exponent: m.exponent, premiumFactor: m.premiumFactor, n: 1000 });
  assert.deepEqual(Fd.summary(null), { method: 'default', share: null, exponent: null, premiumFactor: null, n: 0 });
});
