// View curves: how posts collect their lifetime views, learned from the posts
// you scroll past.
//
// Every sighting of a post logs (age, views). The share of a post's lifetime
// views it has by age t (minutes) is modelled as a Weibull CDF:
//
//   F(t) = 1 - exp(-(t / T)^k)
//
// T is the age by which ~63% of the views are in; k < 1 means a fast start and
// a long tail. Two sightings of the same post at ages a < b give
//
//   ln(views_b / views_a) = ln F(b) - ln F(a)
//
// which does not depend on how big the post is, so (T, k) are fitted to all such
// pairs (robust squared loss) by a grid search refined with a pattern search,
// globally and per follower bucket once a bucket has enough pairs. Reach
// (lifetime views per follower) comes from posts first seen young and read again
// later, as views / F(age): a per-bucket median of its log, shrunk toward the
// default curve while data is scarce and kept near it. A post that reaches your
// feed when it is hours old is mostly there because it did well, so those would
// teach that every small account goes viral.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const DAY_MS = 864e5;
  const DEFAULT_T = 240; // fallback time constant (minutes); the lifespanMin setting
  const F_MIN = 1e-6; // floor for F so callers can divide by it
  const PRIOR_MINUTES = 15; // post age at which observed velocity and the prior weigh equally

  // Sample log
  const MIN_AGE = 0.5; // younger sightings are mostly timestamp noise
  const RESAMPLE_MIN = 10; // aim for one sample per this many minutes; sightings in between refresh the newest
  const MAX_SAMPLES = 8;

  // Shape fit
  const PAIR_MIN_AGE = 2;
  const PAIR_MIN_GAP = 15;
  const PAIR_MIN_VIEWS = 20;
  const LOSS_CAP = 4; // a pair costs at most (2 nats)^2, so outliers can't drag the fit
  const T_MIN = 30;
  const T_MAX = 4320;
  const T_STEPS = 36; // log-spaced, ~15% apart
  const K_MIN = 0.5;
  const K_MAX = 1.5;
  const K_STEP = 0.1;
  const SEARCH_ITERS = 80; // pattern-search rounds per stage (8-9 loss evaluations each)
  const MIN_STEP = 1e-3; // ...stopping once the ln T and k steps are both below this
  const POLISH_STEP = 8e-3; // subsampled search stops here; the all-pairs polish starts at 2x
  const COARSE_PAIRS = 8000; // the grid pass and first search stage subsample bigger pair sets to ~this
  const TABLE_N = 128; // ln F is tabulated on a log-age grid and interpolated per pair
  const MIN_PAIRS = 30;
  const MIN_BUCKET_PAIRS = 150;

  // Reach fit
  const REACH_MIN_FOLLOWERS = 50;
  const REACH_FIRST_AGE = 30; // first seen at most this old, before it was clear how the post would do...
  const REACH_MIN_AGE = 60; // ...and read again at least this old
  const REACH_PRIOR_N = 30; // the default curve counts as this many posts
  // Seeing a post again still favours the ones that spread, so the learned rate stays between a
  // quarter and double the default.
  const REACH_LOWEST = Math.log(1 / 4);
  const REACH_HIGHEST = Math.log(2);
  const REACH_RATE_MIN = 0.003; // safety clamp on lifetime views per follower
  const REACH_RATE_MAX = 3;

  const BUCKETS = Object.freeze([
    [0, 1e3, 2.5, '< 1k'],
    [1e3, 1e4, 3.5, '1k–10k'],
    [1e4, 1e5, 4.5, '10k–100k'],
    [1e5, 1e6, 5.5, '100k–1M'],
    [1e6, Infinity, 6.5, '1M+'],
  ].map(([lo, hi, center, label]) => Object.freeze({ lo, hi, center, label })));

  /** Index into BUCKETS for a follower count, -1 if unknown. */
  function bucketIndex(f) {
    if (f == null || !Number.isFinite(+f)) return -1;
    for (let i = BUCKETS.length - 1; i > 0; i--) if (f >= BUCKETS[i].lo) return i;
    return 0;
  }

  /**
   * Typical lifetime views per follower; bigger accounts reach a smaller share.
   * 0.25 at 1k followers, scaling as followers^-0.2 (x0.63 per 10x followers);
   * counts under 100 are treated as 100. The 0.02..0.6 clamp is a safety net:
   * it only binds above ~300M followers.
   */
  function defaultReachRate(f) {
    return U.clamp(0.25 * Math.pow(Math.max(f, 100) / 1000, -0.2), 0.02, 0.6);
  }
  const lnDefault = (f) => Math.log(defaultReachRate(f));
  const LN_DEFAULT_AT = BUCKETS.map((b) => lnDefault(Math.pow(10, b.center)));

  function cdf(t, T, k) {
    if (!(t > 0)) return F_MIN;
    return U.clamp(1 - Math.exp(-Math.pow(t / T, k)), F_MIN, 1);
  }
  // 1 - F without the cancellation, so remaining views stay accurate for old posts.
  const survival = (t, T, k) => (t > 0 ? Math.exp(-Math.pow(t / T, k)) : 1);

  const validShape = (s) => !!s && s.T > 0 && s.k > 0;

  /** Smooth shapes across log-follower bucket centres; missing fits use the global curve. */
  function shapeFor(model, followers, fallbackT) {
    const g = model && model.shape;
    const fallback = g && g.method === 'fitted' && validShape(g)
      ? g : { T: fallbackT > 0 ? fallbackT : DEFAULT_T, k: 1 };
    if (followers == null || !Number.isFinite(+followers)) return fallback;
    const buckets = model && Array.isArray(model.buckets) ? model.buckets : [];
    const at = (i) => buckets[i] && validShape(buckets[i].shape) ? buckets[i].shape : fallback;
    const x = Math.log10(Math.max(+followers, 1));
    const last = BUCKETS.length - 1;
    if (x <= BUCKETS[0].center) return at(0);
    if (x >= BUCKETS[last].center) return at(last);
    let i = 0;
    while (x > BUCKETS[i + 1].center) i++;
    const u = (x - BUCKETS[i].center) / (BUCKETS[i + 1].center - BUCKETS[i].center);
    const a = at(i), b = at(i + 1);
    // T spans orders of magnitude, so blend it geometrically. Keeping k linear
    // preserves positive shapes and avoids score jumps at follower thresholds.
    return { T: Math.exp(Math.log(a.T) + u * Math.log(b.T / a.T)), k: a.k + u * (b.k - a.k) };
  }

  // --- Sample log ---------------------------------------------------------------

  // Drop the interior sample closest to its predecessor (never the first or last).
  function thin(s) {
    while (s.length > MAX_SAMPLES) {
      let at = 1;
      for (let i = 2; i < s.length - 1; i++) {
        if (s[i][0] - s[i - 1][0] < s[at][0] - s[at - 1][0]) at = i;
      }
      s.splice(at, 1);
    }
  }

  /**
   * Log one sighting of a post. rec = { id, createdAt, capturedAt?, views, followers }.
   * Returns true if `tracks` changed.
   */
  function addSample(tracks, rec, now = Date.now()) {
    if (!tracks || !rec || rec.id == null || !rec.createdAt || rec.views == null) return false;
    const views = +rec.views;
    if (!(views > 0) || !Number.isFinite(views)) return false;
    const age = Math.round(((rec.capturedAt || now) - rec.createdAt) / 6000) / 10; // minutes, 0.1 precision
    if (!(age >= MIN_AGE)) return false;

    let tr = tracks[rec.id];
    let changed = false;
    if (!tr) {
      tr = tracks[rec.id] = { f: rec.followers ?? null, c: rec.createdAt, s: [] };
      changed = true;
    } else if (rec.followers != null && tr.f !== rec.followers) {
      tr.f = rec.followers;
      changed = true;
    }
    const s = tr.s || (tr.s = []);
    const n = s.length;
    const last = s[n - 1];
    // The newest sample is provisional while it is within RESAMPLE_MIN of the one
    // before it: later sightings refresh it. The first sample is never replaced,
    // so the early part of the curve survives frequent sightings.
    const provisional = n >= 2 && last[0] < s[n - 2][0] + RESAMPLE_MIN;
    if (!last || (age >= last[0] + RESAMPLE_MIN && views >= last[1])) s.push([age, views]);
    else if (provisional && age >= last[0] && views > last[1]) s[n - 1] = [age, views]; // keep the freshest
    else if (!provisional && age > last[0] && views > last[1]) s.push([age, views]); // starts the next provisional sample
    else return changed; // older sighting, or views went down
    thin(s);
    return true;
  }

  /** The ids of tracks to drop: those older than maxAgeDays, then the oldest beyond `max`. */
  function excess(tracks, { max = 8000, maxAgeDays = 10, now = Date.now() } = {}) {
    const cutoff = now - maxAgeDays * DAY_MS;
    const out = [];
    const kept = [];
    for (const id of Object.keys(tracks || {})) (tracks[id] && tracks[id].c >= cutoff ? kept : out).push(id);
    if (kept.length > max) {
      kept.sort((a, b) => tracks[a].c - tracks[b].c);
      out.push(...kept.slice(0, kept.length - max));
    }
    return out;
  }

  /** Drop the tracks over the limits (excess). Mutates and returns `tracks`. */
  function prune(tracks, limits) {
    for (const id of excess(tracks, limits)) delete tracks[id];
    return tracks;
  }

  // --- Shape fit ------------------------------------------------------------------

  const LN_T_MIN = Math.log(T_MIN);
  const LN_T_MAX = Math.log(T_MAX);
  const D_LNT = (LN_T_MAX - LN_T_MIN) / (T_STEPS - 1);
  const K_N = Math.round((K_MAX - K_MIN) / K_STEP);

  /**
   * Consecutive sightings (a, b) usable for the shape fit, as typed arrays grouped
   * by follower bucket (unknown followers last): pairs off[i]..off[i+1] are bucket i.
   * Each endpoint is stored as a position on a log-age table of TABLE_N nodes
   * (index + fraction), so the loss interpolates ln F instead of computing it.
   */
  function* collectPairs(list) {
    const groups = Array.from({ length: BUCKETS.length + 1 }, () => []);
    let tLo = Infinity;
    let tHi = -Infinity;
    let seen = 0;
    for (const tr of list) {
      if (++seen % 500 === 0) yield;
      const s = tr && tr.s;
      if (!Array.isArray(s) || s.length < 2) continue;
      const bi = bucketIndex(tr.f);
      const g = groups[bi < 0 ? BUCKETS.length : bi];
      for (let j = 1; j < s.length; j++) {
        const a = s[j - 1];
        const b = s[j];
        if (!a || !b) continue;
        const ta = a[0], va = a[1], tb = b[0], vb = b[1];
        if (!(ta >= PAIR_MIN_AGE && tb - ta >= PAIR_MIN_GAP && va >= PAIR_MIN_VIEWS && vb >= va)) continue;
        g.push(ta, tb, Math.log(vb / va));
        if (ta < tLo) tLo = ta;
        if (tb > tHi) tHi = tb;
      }
    }
    const n = groups.reduce((sum, g) => sum + g.length / 3, 0);
    const u0 = n ? Math.log(tLo) : 0;
    const h = n ? (Math.log(tHi) - u0) / (TABLE_N - 1) : 1;
    const X = {
      n, u0, h, off: [0],
      ia: new Int32Array(n), fa: new Float64Array(n),
      ib: new Int32Array(n), fb: new Float64Array(n),
      obs: new Float64Array(n),
    };
    const locate = (t, idx, frac, p) => {
      const pos = (Math.log(t) - u0) / h;
      const i = U.clamp(Math.floor(pos), 0, TABLE_N - 2);
      idx[p] = i;
      frac[p] = pos - i;
    };
    let p = 0;
    for (const g of groups) {
      for (let q = 0; q < g.length; q += 3, p++) {
        if (p % 5000 === 4999) yield;
        locate(g[q], X.ia, X.fa, p);
        locate(g[q + 1], X.ib, X.fb, p);
        X.obs[p] = g[q + 2];
      }
      X.off.push(p);
    }
    return X;
  }

  // ln F on the table nodes: ln(1 - exp(-exp(k (u - ln T)))), via expm1 so tiny F keeps its precision.
  function fillTable(tab, X, lnT, k) {
    for (let i = 0; i < TABLE_N; i++) tab[i] = Math.log(-Math.expm1(-Math.exp(k * (X.u0 + i * X.h - lnT))));
    return tab;
  }

  // Truncated squared error of observed vs predicted log growth, ln F(b) - ln F(a),
  // over pairs from..to (every `stride`-th one).
  function pairLoss(tab, X, from, to, stride = 1) {
    const { ia, fa, ib, fb, obs } = X;
    const cap = LOSS_CAP; // a local: V8 keeps it in a register (Math.min is far slower here)
    let L = 0;
    for (let p = from; p < to; p += stride) {
      const i = ia[p];
      const j = ib[p];
      const lnFa = tab[i] + fa[p] * (tab[i + 1] - tab[i]);
      const lnFb = tab[j] + fb[p] * (tab[j + 1] - tab[j]);
      // Residual = observed - predicted log growth, obs - (ln F(b) - ln F(a));
      // positive when the post grew faster than the curve says.
      const d = obs[p] - lnFb + lnFa;
      const e = d * d;
      L += e < cap ? e : cap;
    }
    return L;
  }

  // Pattern search from a start point. Each round scores the 3x3 stencil (±sT in ln T,
  // ±sk in k) and also tries the Newton step of the quadratic through it, which
  // follows the long diagonal valley in which T and k trade off. It moves to the best
  // point while that lowers the loss, halves both steps only when nothing does, and
  // stops once both steps are below `minStep`.
  function* search(X, from, to, stride, start, sT, sk, minStep, tab) {
    const loss = (lnT, k) => pairLoss(fillTable(tab, X, lnT, k), X, from, to, stride);
    // v[(a + 1) * 3 + (b + 1)] = loss at (lnT + a*sT, k + b*sk), a = ln T offset, b = k offset:
    //   v[0] (-1,-1)  v[1] (-1, 0)  v[2] (-1,+1)
    //   v[3] ( 0,-1)  v[4] centre   v[5] ( 0,+1)
    //   v[6] (+1,-1)  v[7] (+1, 0)  v[8] (+1,+1)
    const v = new Float64Array(9);
    let best = { lnT: start.lnT, k: start.k, L: loss(start.lnT, start.k) };
    for (let it = 0; it < SEARCH_ITERS && (sT > minStep || sk > minStep); it++) {
      const c = best;
      v[4] = c.L;
      for (let a = -1; a <= 1; a++) {
        for (let b = -1; b <= 1; b++) {
          if (!a && !b) continue;
          const lnT = U.clamp(c.lnT + a * sT, LN_T_MIN, LN_T_MAX);
          const k = U.clamp(c.k + b * sk, K_MIN, K_MAX);
          const L = (v[(a + 1) * 3 + b + 1] = loss(lnT, k));
          if (L < best.L) best = { lnT, k, L };
        }
      }
      const inside = c.lnT - sT >= LN_T_MIN && c.lnT + sT <= LN_T_MAX && c.k - sk >= K_MIN && c.k + sk <= K_MAX;
      if (inside) {
        // central differences: gradient g and Hessian H; Newton step = -H^-1 g
        const gT = (v[7] - v[1]) / (2 * sT);
        const gk = (v[5] - v[3]) / (2 * sk);
        const hTT = (v[7] - 2 * v[4] + v[1]) / (sT * sT);
        const hkk = (v[5] - 2 * v[4] + v[3]) / (sk * sk);
        const hTk = (v[8] - v[6] - v[2] + v[0]) / (4 * sT * sk);
        const det = hTT * hkk - hTk * hTk;
        if (hTT > 0 && det > 0) {
          const lnT = U.clamp(c.lnT - (hkk * gT - hTk * gk) / det, LN_T_MIN, LN_T_MAX);
          const k = U.clamp(c.k - (hTT * gk - hTk * gT) / det, K_MIN, K_MAX);
          const L = loss(lnT, k);
          if (L < best.L) best = { lnT, k, L };
        }
      }
      if (best === c) {
        sT /= 2;
        sk /= 2;
      }
      yield;
    }
    return best;
  }

  // Refine a grid point on pairs from..to. Big sets are searched on an evenly spaced
  // subsample first, then polished on every pair starting from smaller steps.
  function* refine(X, from, to, start, tab) {
    const stride = Math.max(1, Math.ceil((to - from) / COARSE_PAIRS));
    let best = yield* search(X, from, to, stride, start, D_LNT, K_STEP, stride > 1 ? POLISH_STEP : MIN_STEP, tab);
    if (stride > 1) best = yield* search(X, from, to, 1, best, 2 * POLISH_STEP, 2 * POLISH_STEP, MIN_STEP, tab);
    return { T: Math.round(Math.exp(best.lnT) * 10) / 10, k: Math.round(best.k * 1000) / 1000, pairs: to - from };
  }

  /**
   * Best (T, k) for all pairs, and for each bucket with enough pairs. One pass over
   * the grid scores every bucket's segment (the global loss is their sum); on big
   * logs that pass uses an evenly spaced subsample of ~COARSE_PAIRS pairs. Each
   * target is then refined on all of its own pairs.
   */
  function* fitShapes(X) {
    const nSeg = X.off.length - 1;
    const stride = Math.max(1, Math.ceil(X.n / COARSE_PAIRS));
    const tab = new Float64Array(TABLE_N);
    const best = Array.from({ length: nSeg + 1 }, () => ({ lnT: 0, k: 1, L: Infinity })); // [nSeg] = global
    for (let i = 0; i < T_STEPS; i++) {
      for (let j = 0; j <= K_N; j++) {
        const lnT = LN_T_MIN + i * D_LNT;
        const k = K_MIN + j * K_STEP;
        fillTable(tab, X, lnT, k);
        let G = 0;
        for (let s = 0; s < nSeg; s++) {
          const L = pairLoss(tab, X, X.off[s], X.off[s + 1], stride);
          G += L;
          if (L < best[s].L) best[s] = { lnT, k, L };
        }
        if (G < best[nSeg].L) best[nSeg] = { lnT, k, L: G };
      }
      yield;
    }
    const global = yield* refine(X, 0, X.n, best[nSeg], tab);
    const buckets = [];
    for (let b = 0; b < BUCKETS.length; b++) {
      const from = X.off[b];
      const to = X.off[b + 1];
      buckets.push(to - from >= MIN_BUCKET_PAIRS ? yield* refine(X, from, to, best[b], tab) : null);
    }
    return { global, buckets };
  }

  /**
   * Learn the view curve and reach per follower bucket from the sample log.
   * fallbackT (the lifespanMin setting) is the time constant used while the shape
   * isn't fitted, the same one F() and project() fall back to.
   * A generator, for a page to do it a little at a time (U.finish).
   */
  function* fitSteps(tracks, { now, fallbackT } = {}) {
    const list = Object.values(tracks || {});
    const X = yield* collectPairs(list);
    yield;
    const fits = X.n >= MIN_PAIRS ? yield* fitShapes(X) : null;
    const shape = fits
      ? { method: 'fitted', ...fits.global }
      : { method: 'default', T: null, k: null, pairs: X.n };
    const shapes = fits ? fits.buckets : BUCKETS.map(() => null);

    // Reach: lifetime views of posts old enough to judge = views / F(age), on the learned curve only.
    const shapeModel = { shape, buckets: shapes.map((s) => ({ shape: s })) };
    const logReach = BUCKETS.map(() => []);
    let seen = 0;
    for (const tr of fits ? list : []) {
      if (++seen % 500 === 0) yield;
      const s = tr && tr.s;
      if (!(tr && tr.f >= REACH_MIN_FOLLOWERS) || !Array.isArray(s) || s.length < 2) continue;
      const first = s[0]; // never thinned out or replaced (addSample)
      const last = s[s.length - 1];
      if (!first || !(first[0] <= REACH_FIRST_AGE) || !last || !(last[0] >= REACH_MIN_AGE) || !(last[1] > 0)) continue;
      const i = bucketIndex(tr.f);
      const sh = shapeFor(shapeModel, tr.f, fallbackT);
      logReach[i].push(Math.log(last[1] / cdf(last[0], sh.T, sh.k) / tr.f));
    }

    return {
      version: 1,
      fittedAt: now != null ? now : Date.now(),
      shape,
      buckets: BUCKETS.map((b, i) => {
        const cnt = logReach[i].length;
        const def = LN_DEFAULT_AT[i];
        const learned = cnt ? (cnt * U.median(logReach[i]) + REACH_PRIOR_N * def) / (cnt + REACH_PRIOR_N) : null;
        return {
          lo: b.lo, hi: b.hi, center: b.center, label: b.label,
          shape: shapes[i],
          logReach: cnt ? U.clamp(learned, def + REACH_LOWEST, def + REACH_HIGHEST) : null,
          capped: cnt > 0 && learned > def + REACH_HIGHEST, // summary() says so
          n: cnt,
        };
      }),
    };
  }
  const fit = (tracks, opts) => U.finish(fitSteps(tracks, opts));

  // --- Using a model --------------------------------------------------------------

  /** Share of lifetime views a post has at ageMin, in [1e-6, 1]. `model` may be null. */
  function F(model, ageMin, followers, fallbackT = DEFAULT_T) {
    const s = shapeFor(model, followers, fallbackT);
    return cdf(ageMin, s.T, s.k);
  }

  /**
   * Lifetime views per follower. Its log is piecewise-linear in log10(followers)
   * through the bucket centres, following the default curve's slope beyond the end centres.
   */
  function reachRate(model, followers) {
    if (followers == null || !Number.isFinite(+followers)) return null;
    const f = Math.max(+followers, 1);
    const x = Math.log10(f);
    const mb = (model && Array.isArray(model.buckets) && model.buckets) || [];
    const y = (i) => (mb[i] && Number.isFinite(mb[i].logReach) ? mb[i].logReach : LN_DEFAULT_AT[i]);
    const last = BUCKETS.length - 1;
    let ln;
    if (x <= BUCKETS[0].center) ln = y(0) + lnDefault(f) - LN_DEFAULT_AT[0];
    else if (x >= BUCKETS[last].center) ln = y(last) + lnDefault(f) - LN_DEFAULT_AT[last];
    else {
      let i = 0;
      while (x > BUCKETS[i + 1].center) i++;
      const u = (x - BUCKETS[i].center) / (BUCKETS[i + 1].center - BUCKETS[i].center);
      ln = y(i) + u * (y(i + 1) - y(i));
    }
    return U.clamp(Math.exp(ln), REACH_RATE_MIN, REACH_RATE_MAX);
  }

  /**
   * Projected lifetime and remaining views for a post seen with `views` at snapAge,
   * now ageNow minutes old. Blends velocity (views / F) with the follower prior,
   * which dominates in the first minutes when velocity is noisy.
   */
  function project(model, { views, snapAge, ageNow, followers } = {}, fallbackT = DEFAULT_T) {
    const V = views > 0 ? views : 0;
    const t1 = Math.max(1, snapAge || 0);
    const tn = Math.max(ageNow || 0, t1);
    const s = shapeFor(model, followers, fallbackT);
    const F1 = cdf(t1, s.T, s.k);
    const Fn = cdf(tn, s.T, s.k);
    const velocityTotal = V / F1;
    const rate = followers != null ? reachRate(model, followers) : null;
    const prior = rate != null ? followers * rate : null;
    const w = t1 / (t1 + PRIOR_MINUTES);
    let total = prior != null ? w * velocityTotal + (1 - w) * prior : velocityTotal;
    total = Math.max(total, V);
    const remaining = total * survival(tn, s.T, s.k); // = total * (1 - Fn)
    return { total, remaining, prior, velocityTotal, F1, Fn };
  }

  /** What the settings page shows about the learned curves. Safe on a null model. */
  function summary(model) {
    const g = (model && model.shape) || {};
    const mb = (model && Array.isArray(model.buckets) && model.buckets) || [];
    return {
      method: g.method || 'default',
      T: g.T ?? null,
      k: g.k ?? null,
      pairs: g.pairs || 0,
      buckets: BUCKETS.map((b, i) => ({
        label: b.label,
        reachPerFollower: reachRate(model, Math.pow(10, b.center)),
        // What your feed suggests is above the ceiling, and reachPerFollower shows the ceiling.
        capped: !!(mb[i] && mb[i].capped),
        n: (mb[i] && mb[i].n) || 0,
        shapeT: mb[i] && validShape(mb[i].shape) ? mb[i].shape.T : null,
      })),
    };
  }

  NS.curves = { addSample, excess, prune, fit, fitSteps, F, reachRate, defaultReachRate, project, summary, BUCKETS };
  if (typeof module === 'object' && module.exports) module.exports = NS.curves;
})(typeof globalThis !== 'undefined' ? globalThis : this);
