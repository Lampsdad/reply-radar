const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const W = require('../src/shared/weights.js');

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);
const L = Math.log;
const PRIOR = Object.fromEntries(W.FEATURES.map((f) => [f.name, f.prior]));
const near = (actual, expected, tol, what) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} not within ${tol} of ${expected}`);

// Deterministic pseudo-random numbers.
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/**
 * Synthetic replies. Each feature is on with probability p; the residual target is
 *   y = intercept + Σ (planted weight, or the prior if not planted) + noise.
 */
function synth(n, { intercept = 0, weights = {}, noise = 0.4, p = 0.3, seed = 1, age = () => 0, skip = [] } = {}) {
  const rand = rng(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
  const rows = [];
  for (let i = 0; i < n; i++) {
    const x = {};
    let y = intercept;
    for (const f of W.FEATURES) {
      if (skip.includes(f.name) || rand() >= p) continue;
      x[f.name] = 1;
      y += f.name in weights ? weights[f.name] : f.prior;
    }
    rows.push({ y: y + noise * gauss(), x, ageDays: age(i, rand) });
  }
  return rows;
}

const mae = (model, rows) => rows.reduce((s, r) => s + Math.abs(r.y - W.predict(model, r.x)), 0) / rows.length;

test('exports the reach features in order with log-multiplier priors', () => {
  assert.deepEqual(W.FEATURES.map((f) => f.name), [
    'followsYou', 'authorEngages', 'replyBack', 'invites', 'isReply',
    'selfThread', 'restricted', 'hasMedia', 'isQuote', 'verifiedAuthor',
  ]);
  near(Math.exp(PRIOR.followsYou), 1.3, 1e-12, 'followsYou');
  near(Math.exp(PRIOR.invites), 1.15, 1e-12, 'invites');
  near(Math.exp(PRIOR.isReply), 0.5, 1e-12, 'isReply');
  near(Math.exp(PRIOR.selfThread), 0.85, 1e-12, 'selfThread');
  near(Math.exp(PRIOR.restricted), 0.3, 1e-12, 'restricted');
  assert.equal(PRIOR.hasMedia, 0);
  assert.equal(W.FEATURES.find((f) => f.name === 'selfThread').label, "Part of the author's own thread");
});

test('defaultModel is the hand-set priors with no calibration', () => {
  assert.deepEqual(W.defaultModel(), {
    method: 'default', n: 0, intercept: 0, weights: PRIOR, sigma: 1,
    cv: { default: null, calibrated: null, fitted: null }, fittedAt: null,
  });
  // Each call returns a fresh object.
  W.defaultModel().weights.followsYou = 99;
  assert.equal(W.defaultModel().weights.followsYou, PRIOR.followsYou);
});

test('linear solver handles known 3×3 systems, needs pivoting, and detects singularity', () => {
  //  2x +  y -  z =   8
  // -3x -  y + 2z = -11
  // -2x +  y + 2z =  -3   -> (2, 3, -1)
  const A = [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]];
  const b = [8, -11, -3];
  const x = W.solve(A, b);
  [2, 3, -1].forEach((v, i) => near(x[i], v, 1e-12, `x${i}`));
  assert.deepEqual(A, [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], 'input not modified');
  assert.deepEqual(b, [8, -11, -3]);

  // Zero in the top-left corner: only works with row swaps.
  const y = W.solve([[0, 1, 1], [1, 0, 1], [1, 1, 0]], [5, 4, 3]);
  [1, 2, 3].forEach((v, i) => near(y[i], v, 1e-12, `y${i}`));

  assert.equal(W.solve([[1, 2, 3], [2, 4, 6], [1, 0, 1]], [1, 2, 3]), null);
});

test('with fewer than 3 replies the defaults are kept', () => {
  const m = W.fit(synth(2, { intercept: L(5) }), { now: NOW });
  assert.equal(m.method, 'default');
  assert.equal(m.n, 2);
  assert.equal(m.intercept, 0);
  assert.deepEqual(m.weights, PRIOR);
  assert.equal(m.sigma, 1);
  assert.deepEqual(m.cv, { default: null, calibrated: null, fitted: null });
  assert.equal(m.fittedAt, NOW);
  assert.ok(Math.abs(W.fit([]).fittedAt - Date.now()) < 5000);
  assert.equal(W.fit(null).method, 'default');
});

test('a handful of replies only calibrates, shrunk toward the default', () => {
  const planted = L(4);
  const m = W.fit(synth(8, { intercept: planted, noise: 0.2, seed: 3 }), { now: NOW });
  assert.equal(m.method, 'calibrated');
  assert.equal(m.n, 8);
  // Σw / (Σw + λc) = 8 / 10 of the way there.
  assert.ok(m.intercept > 0.6 * planted && m.intercept < planted, `intercept ${m.intercept}`);
  assert.deepEqual(m.weights, PRIOR);
  assert.ok(m.cv.calibrated < m.cv.default);
  assert.equal(m.cv.fitted, null, 'too few rows to try the full fit');
});

test('recovers a planted intercept and reach weights from 400 replies', () => {
  const planted = { followsYou: L(2), isReply: L(0.3), hasMedia: L(1.5) };
  const rows = synth(400, {
    intercept: L(1.8), weights: planted, noise: 0.4, seed: 7,
    age: (i, rand) => rand() * 90, skip: ['restricted'],
  });
  const m = W.fit(rows, { now: NOW });
  assert.equal(m.method, 'fitted');
  assert.equal(m.n, 400);
  near(m.intercept, L(1.8), 0.15, 'intercept');
  near(m.weights.followsYou, planted.followsYou, 0.2, 'followsYou');
  near(m.weights.isReply, planted.isReply, 0.2, 'isReply');
  near(m.weights.hasMedia, planted.hasMedia, 0.2, 'hasMedia');
  // Planted weights moved well away from the priors...
  assert.ok(m.weights.followsYou - PRIOR.followsYou > 0.25);
  assert.ok(PRIOR.isReply - m.weights.isReply > 0.25);
  // ...while features whose priors were right stay close to them.
  for (const name of ['authorEngages', 'replyBack', 'invites', 'selfThread', 'isQuote', 'verifiedAuthor']) {
    near(m.weights[name], PRIOR[name], 0.15, name);
  }
  // A feature that never appears stays exactly at its prior.
  assert.equal(m.weights.restricted, PRIOR.restricted);
  near(m.sigma, 0.4, 0.06, 'sigma');
  assert.ok(m.cv.fitted < 0.98 * m.cv.calibrated && m.cv.calibrated < m.cv.default);
});

test('pure noise around the default prediction does not move the model', () => {
  // The priors are exactly right; the residual target is just noise.
  const m = W.fit(synth(60, { noise: 0.5, seed: 1 }), { now: NOW });
  assert.ok(m.method === 'default' || (m.method === 'calibrated' && Math.abs(m.intercept) < 0.15), m.method);
  assert.deepEqual(m.weights, PRIOR);

  // Across many datasets, learning on noise is rare and, when it happens, the
  // damage on fresh data is small.
  const fresh = synth(5000, { noise: 0.5, seed: 999 });
  const baseErr = mae(W.defaultModel(), fresh);
  let learned = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const fit = W.fit(synth(60, { noise: 0.5, seed }), { now: NOW });
    if (fit.method === 'default') continue;
    learned++;
    if (fit.method === 'calibrated') assert.ok(Math.abs(fit.intercept) < 0.25, `seed ${seed}: intercept ${fit.intercept}`);
    const ratio = mae(fit, fresh) / baseErr;
    assert.ok(ratio < 1.1, `seed ${seed}: ${fit.method} is ${ratio}x the default's error`);
  }
  assert.ok(learned <= 10, `learned from noise in ${learned}/40 datasets`);
});

test('older replies count less', () => {
  // Constant residual 1, no features. Fresh: c = 8 / (8 + 2). Two half-lives
  // old: each row weighs 0.25, so c = 2 / (2 + 2).
  const rows = (ageDays) => Array.from({ length: 8 }, () => ({ y: 1, x: {}, ageDays }));
  const fresh = W.fit(rows(0), { now: NOW });
  const old = W.fit(rows(120), { now: NOW });
  assert.equal(fresh.method, 'calibrated');
  assert.equal(old.method, 'calibrated');
  near(fresh.intercept, 0.8, 1e-12, 'fresh');
  near(old.intercept, 0.5, 1e-12, 'old');

  // Recent replies (intercept ln 3) mixed with year-old ones (ln 0.5).
  const rand = rng(11);
  const mixed = Array.from({ length: 60 }, (_, i) => {
    const isOld = i % 3 === 2;
    return {
      y: (isOld ? L(0.5) : L(3)) + 0.2 * (rand() - 0.5),
      x: {},
      ageDays: isOld ? 365 + rand() * 365 : rand() * 14,
    };
  });
  const recency = W.fit(mixed, { now: NOW });
  const pooled = W.fit(mixed, { now: NOW, halfLifeDays: Infinity });
  assert.equal(recency.method, 'calibrated');
  near(recency.intercept, L(3), 0.15, 'recency-weighted intercept');
  assert.ok(pooled.intercept < recency.intercept - 0.3, `pooled ${pooled.intercept}`);

  // Same in the full fit: followsYou used to hurt (×0.7) but now helps (×2).
  // (CV error is unweighted, so stale rows still get a say in model selection;
  // here they are a minority, as they would be in a real reply log.)
  const recent = synth(300, { weights: { followsYou: L(2) }, seed: 21, age: (i, r) => r() * 30 });
  const stale = synth(60, { weights: { followsYou: L(0.7) }, seed: 22, age: (i, r) => 400 + r() * 300 });
  const both = recent.flatMap((r, i) => (i % 5 === 4 ? [r, stale[(i - 4) / 5]] : [r]));
  const m = W.fit(both, { now: NOW });
  const m0 = W.fit(both, { now: NOW, halfLifeDays: Infinity });
  assert.equal(m.method, 'fitted');
  near(m.weights.followsYou, L(2), 0.2, 'followsYou');
  assert.ok(m0.weights.followsYou < m.weights.followsYou - 0.1, `pooled followsYou ${m0.weights.followsYou}`);
});

test('missing feature keys mean 0; unknown keys and invalid rows are ignored', () => {
  const rows = synth(30, { intercept: 0.5, seed: 5 });
  const noisy = rows.map((r) => ({ ...r, x: { ...r.x, bogus: 1, alsoBogus: 7 } }));
  noisy.push({ y: NaN, x: { followsYou: 1 }, ageDays: 0 }, { x: {} }, null);
  const a = W.fit(rows, { now: NOW });
  const b = W.fit(noisy, { now: NOW });
  assert.deepEqual(b, a);
  assert.equal(b.n, 30);
  assert.ok(!('bogus' in b.weights));
});

test('sigma is the RMS out-of-fold residual, shrunk toward 1', () => {
  // y alternates ±0.5; every training split is balanced, so the calibrated
  // intercept is 0, it can't beat the default, and every residual is ±0.5.
  const rows = Array.from({ length: 10 }, (_, i) => ({ y: i % 2 ? -0.5 : 0.5, x: {}, ageDays: 0 }));
  const m = W.fit(rows, { now: NOW });
  assert.equal(m.method, 'default');
  near(m.cv.default, 0.5, 1e-12, 'cv default');
  near(m.cv.calibrated, 0.5, 1e-12, 'cv calibrated');
  near(m.sigma, Math.sqrt((10 * 0.25 + 5) / 15), 1e-12, 'sigma');

  // Clamped to [0.3, 2.5].
  const huge = Array.from({ length: 50 }, (_, i) => ({ y: i % 2 ? -20 : 20, x: {}, ageDays: 0 }));
  assert.equal(W.fit(huge, { now: NOW }).sigma, 2.5);
  const exact = Array.from({ length: 500 }, () => ({ y: 0, x: { followsYou: 1 }, ageDays: 0 }))
    .map((r) => ({ ...r, y: PRIOR.followsYou }));
  assert.equal(W.fit(exact, { now: NOW }).sigma, 0.3);
});

test('predict and contributions without a model use the priors', () => {
  assert.equal(W.predict(null, {}), 0);
  assert.equal(W.predict(null, null), 0);
  assert.deepEqual(W.contributions(null, {}), []);

  const x = { isReply: 1, followsYou: true, hasMedia: 0, bogus: 1 };
  near(W.predict(null, x), L(1.3 * 0.5), 1e-12, 'predict');
  const c = W.contributions(null, x);
  assert.deepEqual(c.map((e) => e.name), ['followsYou', 'isReply'], 'FEATURES order, x = 0 skipped');
  assert.equal(c[0].label, 'Follows you');
  near(c[0].mult, 1.3, 1e-12, 'followsYou mult');
  near(c[1].value, L(0.5), 1e-12, 'isReply value');
  assert.ok(c.every((e) => e.learned === false));

  // Fractional feature values scale the log weight.
  near(W.predict(null, { authorEngages: 0.5 }), 0.5 * L(1.3), 1e-12, 'fractional');
  // A stored model missing a feature falls back to that feature's prior.
  const old = W.defaultModel();
  delete old.weights.verifiedAuthor;
  old.weights.followsYou = 1;
  assert.equal(W.predict(old, { verifiedAuthor: 1, followsYou: 1 }), 1);
});

test('predict and contributions with a fitted model', () => {
  const m = W.fit(synth(400, {
    intercept: L(1.8), weights: { followsYou: L(2), hasMedia: L(1.5) }, seed: 7, skip: ['restricted'],
  }), { now: NOW });
  assert.equal(m.method, 'fitted');

  const x = { followsYou: 1, hasMedia: 1, restricted: 1, isQuote: 0 };
  const c = W.contributions(m, x);
  assert.deepEqual(c.map((e) => e.name), ['followsYou', 'restricted', 'hasMedia']);
  near(W.predict(m, x), m.intercept + c.reduce((s, e) => s + e.value, 0), 1e-12, 'predict = intercept + Σ contributions');
  const by = Object.fromEntries(c.map((e) => [e.name, e]));
  assert.equal(by.followsYou.learned, true);
  assert.equal(by.hasMedia.learned, true);
  near(by.followsYou.mult, Math.exp(m.weights.followsYou), 1e-12, 'mult');
  // Never seen in the data, so still the prior and not marked as learned.
  assert.equal(by.restricted.learned, false);
  assert.equal(by.restricted.value, PRIOR.restricted);

  // A calibrated model never marks weights as learned.
  const cal = W.fit(synth(8, { intercept: 1, seed: 3 }), { now: NOW });
  assert.equal(cal.method, 'calibrated');
  assert.ok(W.contributions(cal, x).every((e) => e.learned === false));
  near(W.predict(cal, {}), cal.intercept, 1e-12, 'intercept only');
});
