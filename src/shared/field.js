// Field model: learns how visible a reply is from OTHER people's replies.
//
// Opening a post makes X return many of its replies, each with a view count
// and a creation time. Every one is a small natural experiment: it was posted
// d minutes after the root, with ~nAhead replies already in front of it, and
// from then on the root gained `after` more views. If a reply collects a share
// of those later views, shrunk by the competition ahead of it,
//
//   v + 1 ≈ after * share * (1 + nEff / K) ^ -a,   nEff = nAhead * (Premium ? p : 1)
//
// then taking logs gives a straight line that least squares can fit:
//
//   y = ln(v + 1) - ln(after) = c - a * x,   x = ln(1 + nEff / K),   share = e^c
//
// `after` and `nAhead` come from the root's view curve F (cumulative fraction
// of lifetime views by a given age): with rv views at capture age ra, the root
// had rv * F(d) / F(ra) of them when the reply landed and gained
// rv * (1 - F(d) / F(ra)) afterwards. Replies are assumed to arrive in step
// with views, so nAhead = rr * F(d) / F(ra). The Premium factor p sits inside
// the log, so it is found by grid search: fit the line for each candidate p
// and keep the one with the smallest squared error.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const MINUTE_MS = 60000;
  const SETTLE_MIN = 30; // a reply needs this long on the post before its views say much
  const MIN_AFTER = 50; // root views gained after the reply; fewer and v is mostly noise
  const MAX_RATIO = 0.999; // keeps `after` > 0 when the reply came late in the root's life
  const MIN_ROWS = 200; // fewer usable rows and fit() keeps the defaults
  const MAX_ROWS = 20000; // stored observations; past this merge() drops the oldest captures
  const MIN_VAR_X = 0.3; // need replies with varied competition to see the slope
  const PRIOR_ROWS = 300; // shrinkage: fitted values get weight n / (n + 300)
  const P_GRID = []; // Premium factor candidates 0.10, 0.15, ..., 1.00
  for (let i = 2; i <= 20; i++) P_GRID.push(i / 20);

  const finite = (x) => typeof x === 'number' && Number.isFinite(x);

  /**
   * Turn freshly parsed posts into observations, one per direct reply to a
   * conversation root whose root we have also seen.
   * @param batch   Map<id, record> from one API response (parser.js records)
   * @param lookup  (id) => record|undefined, cache of posts seen earlier
   */
  function collect(batch, lookup) {
    const rows = [];
    if (!batch) return rows;
    for (const [key, r] of batch) {
      // Only replies to the root: nested replies are ranked inside their parent.
      if (!r || !r.inReplyToId || r.inReplyToId !== r.conversationId) continue;
      const root = batch.get(r.inReplyToId) || (lookup ? lookup(r.inReplyToId) : undefined);
      if (!root || !(root.views > 0) || !root.createdAt || !root.capturedAt) continue;
      if (!finite(r.views) || !r.createdAt || !r.capturedAt) continue;
      if (root.authorId === r.authorId) continue; // X pins the author's own replies
      const d = (r.createdAt - root.createdAt) / MINUTE_MS;
      const ra = (root.capturedAt - root.createdAt) / MINUTE_MS;
      if (!(d > 0) || !(ra >= d + SETTLE_MIN)) continue;
      if (!((r.capturedAt - r.createdAt) / MINUTE_MS >= SETTLE_MIN)) continue;
      rows.push({
        id: r.id || key,
        rf: finite(root.followers) ? root.followers : null,
        rv: root.views,
        ra,
        rr: finite(root.replies) ? root.replies : 0,
        d,
        v: r.views,
        p: r.verified ? 1 : 0,
        t: r.capturedAt,
      });
    }
    return rows;
  }

  /** Upsert rows into the stored observations (mutates `store`), then cap its size. */
  function merge(store, rows, { max = MAX_ROWS } = {}) {
    for (const row of rows || []) {
      if (!row || row.id == null) continue;
      const old = store[row.id];
      if (old && !((row.t || 0) >= (old.t || 0))) continue; // keep the fresher capture
      store[row.id] = { rf: row.rf, rv: row.rv, ra: row.ra, rr: row.rr, d: row.d, v: row.v, p: row.p, t: row.t };
    }
    for (const id of excess(store, { max })) delete store[id];
    return store;
  }

  /** The ids of the oldest captures beyond `max`; none until there are `slack` of them, since finding them means sorting all. */
  function excess(store, { max = MAX_ROWS, slack = 0 } = {}) {
    const ids = Object.keys(store);
    if (ids.length <= max + slack) return [];
    return ids.map((id) => [store[id].t || 0, id]).sort((x, y) => x[0] - y[0]).slice(0, ids.length - max).map((x) => x[1]);
  }

  /**
   * Fit share, competition exponent and Premium factor to the stored rows.
   * @param F  (ageMin, followers) => cumulative fraction of lifetime views, (0, 1]
   * @param S  settings: { replyShare, competitionExp, premiumCompetitionFactor, competitionK }
   * @param without  a Set of ids to leave out
   * A generator, for a page to do it a little at a time (U.finish).
   */
  function* fitSteps(store, F, S, without = new Set()) {
    const K = S.competitionK;
    const s0 = S.replyShare;
    const a0 = S.competitionExp;
    const p0 = S.premiumCompetitionFactor;
    const fallback = (n) => ({ method: 'default', share: s0, exponent: a0, premiumFactor: p0, K, n, rmse: null });

    const ids = Object.keys(store || {});
    const ys = new Float64Array(ids.length);
    const ns = new Float64Array(ids.length);
    const ps = new Uint8Array(ids.length);
    let n = 0;
    let nPrem = 0; // Premium rows with someone ahead: the only ones that say anything about p
    let seen = 0;
    for (const id of ids) {
      if (++seen % 500 === 0) yield;
      const r = without.has(id) ? null : store[id];
      if (!r || !(r.rv > 0) || !(r.ra > 0) || !(r.d >= 0) || !finite(r.v) || r.v < 0) continue;
      const fa = F(r.ra, r.rf);
      if (!(fa > 0)) continue;
      const ratio = Math.min(Math.max(F(r.d, r.rf) / fa, 0), MAX_RATIO);
      if (!finite(ratio)) continue;
      const after = r.rv * (1 - ratio);
      if (!(after >= MIN_AFTER)) continue;
      ys[n] = Math.log(r.v + 1) - Math.log(after);
      ns[n] = (r.rr > 0 ? r.rr : 0) * ratio;
      ps[n] = r.p ? 1 : 0;
      if (ps[n] && ns[n] > 0) nPrem++;
      n++;
    }
    if (n < MIN_ROWS) return fallback(n);

    let my = 0;
    for (let i = 0; i < n; i++) my += ys[i];
    my /= n;
    let vy = 0;
    for (let i = 0; i < n; i++) vy += (ys[i] - my) ** 2;
    vy /= n;

    // Ordinary least squares of y on x for one Premium factor.
    const xs = new Float64Array(n);
    const ols = (pf) => {
      let mx = 0;
      for (let i = 0; i < n; i++) {
        const x = Math.log1p((ns[i] * (ps[i] ? pf : 1)) / K);
        xs[i] = x;
        mx += x;
      }
      mx /= n;
      let vx = 0;
      let cxy = 0;
      for (let i = 0; i < n; i++) {
        const dx = xs[i] - mx;
        vx += dx * dx;
        cxy += dx * (ys[i] - my);
      }
      vx /= n;
      cxy /= n;
      const slope = vx > 0 ? cxy / vx : 0;
      return { p: pf, mx, vx, slope, sse: Math.max(0, n * (vy - slope * cxy)) };
    };

    let best = null;
    for (const pf of P_GRID) {
      const g = ols(pf);
      if (!best || g.sse < best.sse) best = g;
      yield;
    }
    if (best.vx < MIN_VAR_X) return fallback(n);

    // y = c - a*x: slope = -a. a is held to a plausible 0.3..3 (3 is also the
    // competitionExp setting's max), so replies ahead always cost some visibility.
    // If a is clamped, take the intercept that is least-squares for the clamped
    // slope (the line through the means).
    const a = U.clamp(-best.slope, 0.3, 3);
    const c = my + a * best.mx;
    // Shrink toward the defaults while data is scarce. p is only informed by
    // Premium rows, so its weight counts those alone (0 of them -> p0).
    const w = n / (n + PRIOR_ROWS);
    const wp = nPrem / (nPrem + PRIOR_ROWS);
    const lnShare = Math.log(s0) + (c - Math.log(s0)) * w;
    return {
      method: 'fitted',
      share: U.clamp(Math.exp(lnShare), 0.0005, 1), // 0.05% to 100% of the root's later views
      exponent: a0 + (a - a0) * w,
      premiumFactor: p0 + (best.p - p0) * wp,
      K,
      n,
      rmse: Math.sqrt(best.sse / n),
    };
  }
  const fit = (...args) => U.finish(fitSteps(...args));

  /** Compact view of a fit result for storage/display; safe on null. */
  function summary(model) {
    const m = model || {};
    return {
      method: m.method || 'default',
      share: finite(m.share) ? m.share : null,
      exponent: finite(m.exponent) ? m.exponent : null,
      premiumFactor: finite(m.premiumFactor) ? m.premiumFactor : null,
      n: m.n || 0,
    };
  }

  NS.field = { collect, merge, excess, fit, fitSteps, summary };
  if (typeof module === 'object' && module.exports) module.exports = NS.field;
})(typeof globalThis !== 'undefined' ? globalThis : this);
