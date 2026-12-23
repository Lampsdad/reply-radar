// Learned reach modifiers.
//
// scoring.js multiplies its view estimate by hand-set "reach modifiers" (the
// author follows you ×1.3, the post is itself a reply ×0.5, ...). This module
// learns those multipliers, plus an overall calibration, from your own replies.
//
// Everything is in natural-log space. For each settled reply the caller gives
//
//   y = ln(actualViews + 1) - ln(base prediction, before modifiers)
//
// and the post's features x_j in [0, 1]. The model is linear in logs:
//
//   y ≈ c + Σ_j β_j x_j          (feature j multiplies views by e^β_j)
//
// Three candidates of increasing flexibility compete:
//   default     c = 0, β = hand-set priors
//   calibrated  β = priors, c learned (shrunk toward 0)
//   fitted      c and β learned by ridge regression that pulls β toward the priors
//
// Rows are recency weighted (half-life 60 days) so the model follows changes in
// your account and in X's ranking. k-fold cross-validation picks the candidate,
// and each step up in complexity has to beat the current choice's out-of-sample
// error by a margin (MIN_GAIN: 2% for calibrated, 5% for fitted), so learning
// can't make predictions worse than the defaults. The spread of the out-of-fold
// residuals gives sigma, the typical log error of a prediction, used to show
// ranges like "~1.2k (400–3.5k)".
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const feature = (name, label, mult) => Object.freeze({ name, label, prior: Math.log(mult) });
  const FEATURES = Object.freeze([
    feature('followsYou', 'Follows you', 1.3),
    feature('authorEngages', 'Replies to repliers', 1.3),
    feature('replyBack', 'Has engaged with your replies before', 1.3),
    feature('invites', 'Invites responses', 1.15),
    feature('isReply', 'Is itself a reply', 0.5),
    feature('selfThread', "Part of the author's own thread", 0.85),
    feature('restricted', 'Replies limited to some accounts', 0.3),
    feature('hasMedia', 'Has an image or video', 1),
    feature('isQuote', 'Is a quote post', 1),
    feature('verifiedAuthor', 'Author has a blue check', 1),
  ]);
  const BY_NAME = Object.fromEntries(FEATURES.map((f) => [f.name, f]));

  const METHODS = ['default', 'calibrated', 'fitted']; // simplest first
  // A more complex model must beat the current choice's CV error by this much.
  // Fitting all modifiers needs a bigger margin: with small samples it
  // occasionally wins CV by luck and then predicts slightly worse.
  const MIN_GAIN = { calibrated: 0.02, fitted: 0.05 };
  const SIGMA_PRIOR_N = 5; // sigma is shrunk toward 1 as if from 5 extra replies with log error 1

  // Feature values: numbers as given, true -> 1, anything else (missing, NaN) -> 0.
  const num = (v) => (v === true ? 1 : typeof v === 'number' && Number.isFinite(v) ? v : 0);

  function defaultModel(features = FEATURES) {
    const weights = {};
    for (const f of features) weights[f.name] = f.prior;
    return {
      method: 'default', n: 0, intercept: 0, weights, sigma: 1.0,
      cv: { default: null, calibrated: null, fitted: null }, fittedAt: null,
    };
  }

  /**
   * Solve A·x = b by Gaussian elimination with partial pivoting.
   * A is an array of rows; neither argument is modified. Returns null if A is
   * (numerically) singular.
   */
  function solve(A, b) {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]); // augmented matrix [A | b]
    let scale = 0;
    for (const row of A) for (const v of row) scale = Math.max(scale, Math.abs(v));
    const tol = (scale || 1) * 1e-12;
    for (let k = 0; k < n; k++) {
      // Pivot on the largest remaining entry in column k to limit rounding error.
      let p = k;
      for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[p][k])) p = i;
      if (!(Math.abs(M[p][k]) > tol)) return null;
      [M[k], M[p]] = [M[p], M[k]];
      for (let i = k + 1; i < n; i++) {
        const f = M[i][k] / M[k][k];
        if (f) for (let j = k; j <= n; j++) M[i][j] -= f * M[k][j];
      }
    }
    // Back-substitute through the upper-triangular system.
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = M[i][n];
      for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
      x[i] = s / M[i][i];
    }
    return x;
  }

  // Valid rows as { y, x: [values in feature order], w: recency weight, base: x·prior }.
  function prepare(rows, features, halfLifeDays) {
    const data = [];
    for (const r of rows || []) {
      if (!r || !Number.isFinite(r.y)) continue;
      const x = features.map((f) => num(r.x && r.x[f.name]));
      const age = Number.isFinite(r.ageDays) ? Math.max(0, r.ageDays) : 0;
      // w = 0.5^(age / halfLife): a reply one half-life old counts half as much.
      const w = halfLifeDays > 0 ? Math.pow(0.5, age / halfLifeDays) : 1;
      let base = 0;
      for (let j = 0; j < x.length; j++) base += x[j] * features[j].prior;
      data.push({ y: r.y, x, w, base });
    }
    return data;
  }

  // A candidate's parameters are { c, d }: intercept and per-feature offsets
  // from the priors (d = null means all offsets are 0).
  const predictRow = (m, row) => {
    let s = m.c + row.base;
    if (m.d) for (let j = 0; j < row.x.length; j++) s += m.d[j] * row.x[j];
    return s;
  };

  // Ridge on the intercept alone: minimise Σ w_i (y_i - x_i·prior - c)² + λc·c²,
  // giving c = Σ w_i (y_i - x_i·prior) / (Σ w_i + λc).
  function calibrate(data, lambdaIntercept) {
    let sw = 0;
    let sr = 0;
    for (const row of data) {
      sw += row.w;
      sr += row.w * (row.y - row.base);
    }
    const den = sw + lambdaIntercept;
    return { c: den > 0 ? sr / den : 0, d: null };
  }

  // Weighted ridge regression with prior means. Writing β_j = prior_j + d_j and
  // r_i = y_i - x_i·prior, minimise
  //   Σ w_i (r_i - c - Σ_j d_j x_ij)² + λc·c² + λf·Σ_j d_j²
  // Setting the gradient to zero gives the (p+1)×(p+1) normal equations
  //   (Zᵀ W Z + Λ) θ = Zᵀ W r,   z_i = [1, x_i],  θ = [c, d],  Λ = diag(λc, λf, …, λf).
  // A feature that never appears has an all-zero column, so its equation is
  // λf·d_j = 0 and it stays exactly at its prior.
  function ridge(data, p, lambdaIntercept, lambdaFeature) {
    const q = p + 1;
    const A = Array.from({ length: q }, () => new Array(q).fill(0));
    const b = new Array(q).fill(0);
    const z = new Array(q);
    z[0] = 1;
    for (const row of data) {
      for (let j = 0; j < p; j++) z[j + 1] = row.x[j];
      const r = row.y - row.base;
      for (let i = 0; i < q; i++) {
        if (!z[i]) continue;
        const wz = row.w * z[i];
        b[i] += wz * r;
        for (let j = i; j < q; j++) A[i][j] += wz * z[j]; // upper triangle
      }
    }
    for (let i = 0; i < q; i++) {
      for (let j = 0; j < i; j++) A[i][j] = A[j][i]; // mirror: ZᵀWZ is symmetric
      A[i][i] += i ? lambdaFeature : lambdaIntercept;
    }
    const t = solve(A, b);
    // Only singular when the penalties are 0 and the data can't pin a weight down.
    return t ? { c: t[0], d: t.slice(1) } : calibrate(data, lambdaIntercept);
  }

  function weightedMeanAbs(res, data) {
    let sw = 0;
    let s = 0;
    for (let i = 0; i < res.length; i++) {
      sw += data[i].w;
      s += data[i].w * Math.abs(res[i]);
    }
    return sw > 0 ? s / sw : U.mean(res.map(Math.abs));
  }

  // Out-of-fold residuals: row i is held out in fold i % k and predicted by a
  // candidate trained on the other folds.
  function* crossValidate(train, data, k) {
    const res = new Array(data.length);
    for (let f = 0; f < k; f++) {
      const m = train(data.filter((_, i) => i % k !== f));
      for (let i = f; i < data.length; i += k) res[i] = data[i].y - predictRow(m, data[i]);
      yield;
    }
    return res;
  }

  /**
   * Learn intercept + feature weights from your replies.
   * @param rows  Array<{ y, x: { [featureName]: value }, ageDays }>
   * @returns     model, same shape as defaultModel()
   * A generator, for a page to do it a little at a time (U.finish).
   */
  function* fitSteps(rows, opts = {}) {
    // lambda*: ridge penalties pulling c toward 0 and β toward the priors, comparable
    // to that many full-weight replies. min*: replies needed to calibrate / fit all β.
    const {
      features = FEATURES, halfLifeDays = 60, lambdaIntercept = 2, lambdaFeature = 8,
      minCalibrate = 3, minFit = 15, folds = 5, now,
    } = opts || {};
    const data = prepare(rows, features, halfLifeDays);
    const n = data.length;
    const model = defaultModel(features);
    model.n = n;
    model.fittedAt = now ?? Date.now();
    if (n < minCalibrate) return model;

    const trainers = {
      default: () => ({ c: 0, d: null }),
      calibrated: (tr) => calibrate(tr, lambdaIntercept),
      fitted: (tr) => ridge(tr, features.length, lambdaIntercept, lambdaFeature),
    };
    const k = U.clamp(Math.floor(folds) || 5, 2, n);
    const resid = {};
    for (const name of METHODS) {
      if (name === 'fitted' && n < minFit) continue;
      resid[name] = yield* crossValidate(trainers[name], data, k);
      // Recency-weighted mean |residual|, matching the fit's objective so selection
      // follows recent behaviour when your account's performance drifts.
      model.cv[name] = weightedMeanAbs(resid[name], data);
    }

    // Step up in complexity only when it cuts the CV error by a clear margin.
    let method = 'default';
    for (const name of METHODS.slice(1)) {
      if (model.cv[name] != null && model.cv[name] < model.cv[method] * (1 - MIN_GAIN[name])) method = name;
    }
    const m = trainers[method](data); // refit the winner on all rows
    model.method = method;
    model.intercept = m.c;
    if (m.d) features.forEach((f, j) => { model.weights[f.name] = f.prior + m.d[j]; });

    // sigma: RMS out-of-fold log error, shrunk toward 1 while data is scarce:
    // sqrt((n·s² + 5·1²) / (n + 5)). Ranges are est ×/÷ e^sigma, so the 0.3..2.5
    // clamp keeps them between ×/÷ 1.35 and ×/÷ 12.
    const s2 = U.mean(resid[method].map((r) => r * r));
    model.sigma = U.clamp(Math.sqrt((n * s2 + SIGMA_PRIOR_N) / (n + SIGMA_PRIOR_N)), 0.3, 2.5);
    return model;
  }
  const fit = (rows, opts) => U.finish(fitSteps(rows, opts));

  // Features to evaluate: FEATURES, plus any custom ones a model was fitted
  // with (opts.features). A FEATURES weight missing from the model (e.g. a
  // model stored before the feature existed) falls back to its prior.
  function featureList(m) {
    const extra = Object.keys(m.weights || {})
      .filter((name) => !BY_NAME[name])
      .map((name) => ({ name, label: name, prior: 0 }));
    return extra.length ? FEATURES.concat(extra) : FEATURES;
  }

  function weightOf(m, f) {
    const w = m.weights && m.weights[f.name];
    return Number.isFinite(w) ? w : f.prior;
  }

  /** Log multiplier for a post: intercept + Σ w_j x_j. */
  function predict(model, x) {
    const m = model || defaultModel();
    let s = Number.isFinite(m.intercept) ? m.intercept : 0;
    for (const f of featureList(m)) s += weightOf(m, f) * num(x && x[f.name]);
    return s;
  }

  /** Per-feature breakdown of predict() for the features present on a post. */
  function contributions(model, x) {
    const m = model || defaultModel();
    const out = [];
    for (const f of featureList(m)) {
      const v = num(x && x[f.name]);
      if (!v) continue;
      const w = weightOf(m, f);
      const value = w * v;
      out.push({
        name: f.name, label: f.label, value, mult: Math.exp(value),
        learned: m.method === 'fitted' && Math.abs(w - f.prior) > 1e-9,
      });
    }
    return out;
  }

  NS.weights = { FEATURES, defaultModel, fit, fitSteps, predict, contributions, solve };
  if (typeof module === 'object' && module.exports) module.exports = NS.weights;
})(typeof globalThis !== 'undefined' ? globalThis : this);
