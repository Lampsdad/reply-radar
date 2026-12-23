// Learning orchestration: fits every learned model from the stored datasets
// and prepares the numbers the dashboard shows.
//
//   curves.js    how posts gain views over time      ← posts you scroll past
//   field.js     how visible a reply is              ← other people's replies
//   weights.js   reach modifiers + calibration       ← your own replies (12h+ old)
//   relevance.js what you like to reply to           ← your replies, 👍/👎, background posts
//   coach.js     style/timing/followers analysis     ← your replies + follower history
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const SETTLE_MS = 12 * 3600 * 1000;
  const MAX_LOG = 3000;
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // 12h is three times the default 4h view-curve time constant, so by then a
  // reply has most of the views it will get.
  const isSettled = (e) =>
    !!(e && e.metrics && Number.isFinite(e.metrics.views) && e.createdAt &&
      e.metrics.observedAt - e.createdAt >= SETTLE_MS);

  function emptyModels() {
    return {
      curve: null, field: null, weights: NS.weights.defaultModel(), explore: {},
      followers: null, posts: null, quote: null, fittedAt: null,
    };
  }

  /** ln of the base prediction (before reach weights and calibration) for a logged reply. */
  function baseLog(s, models, S) {
    const fp = NS.scoring.fieldParams(models.field, S);
    if (s.v === 2) {
      const proj = NS.curves.project(models.curve, { views: s.views, snapAge: s.snapAge, ageNow: s.ageMin, followers: s.followers }, S.lifespanMin);
      const { visibility } = NS.scoring.visibility(s.replies || 0, s.premium, fp, S.competitionK);
      const b = proj.remaining * fp.share * visibility;
      return b > 0 ? Math.log(b) : null;
    }
    // Snapshots without v: 2 store the remaining views (R), the effective replies
    // ahead (nEff) and one combined reach multiplier (viewMult).
    if (!(s.R > 0)) return null;
    const vis = Math.pow(1 + (s.nEff || 0) / S.competitionK, -fp.exponent);
    return Math.log(s.R * fp.share * vis * (s.viewMult || 1));
  }

  const featuresOf = (s) => (s.v === 2 && s.x) || {};

  // How far a reply did above or below a prediction given as its ln. Both sides get the same +1, so a
  // prediction near zero (a reply to a day-old post) doesn't turn 20 views into "a thousand times better".
  const lift = (views, lnPredicted) => Math.log1p(views) - Math.log1p(Math.exp(lnPredicted));

  /**
   * Whether an entry was made by another account of yours than the one in use (me: Settings.effectiveMe).
   * by: the entry's account, an id or "@handle". While neither tells (one account whose id X hasn't given yet),
   * everything counts as yours.
   */
  const isOthers = (by, me) => (by ? by !== `@${me.handleL}` && (me.id ? by !== me.id : me.other) : me.other);
  /** The entries of a reply or post log that other accounts of yours made. */
  const ofOthers = (log, me) => Object.fromEntries(Object.entries(log || {}).filter(([, e]) => e && isOthers(e.by, me)));

  /**
   * The stored data with only the replies, posts and follower readings of the account in use (me): what another
   * of your accounts made is left out, and so are the answers authors gave to it.
   */
  function forAccount(data, me) {
    const others = (e) => !!e && isOthers(e.by, me);
    const without = (obj, drop) => (Object.entries(obj || {}).some(drop) ? Object.fromEntries(Object.entries(obj).filter((x) => !drop(x))) : obj);
    const mine = (log) => without(log, ([, e]) => others(e));
    const { replyLog = {}, postLog = {}, followerLog, authorStats, myPosts } = data;
    const out = { ...data, replyLog: mine(data.replyLog), postLog: mine(data.postLog) };
    if (Array.isArray(followerLog)) out.followerLog = followerLog.filter((p) => !p || !isOthers(p[2], me));
    if (myPosts) out.myPosts = without(myPosts, ([post]) => (hasOwn(postLog, post) ? others(postLog[post]) : me.other));
    if (authorStats && out.replyLog !== data.replyLog) {
      const theirs = (reply) => hasOwn(replyLog, reply) && others(replyLog[reply]);
      out.authorStats = { ...authorStats };
      for (const [handle, a] of Object.entries(authorStats)) {
        if (a && Array.isArray(a.replyBacks) && a.replyBacks.some(theirs)) out.authorStats[handle] = { ...a, replyBacks: a.replyBacks.filter((r) => !theirs(r)) };
      }
    }
    return out;
  }

  function* weightRows(log, models, S, now) {
    const rows = [];
    let seen = 0;
    for (const e of Object.values(log || {})) {
      if (++seen % 100 === 0) yield;
      if (!e || !e.snapshot || !isSettled(e)) continue;
      const b = baseLog(e.snapshot, models, S);
      if (b == null || !Number.isFinite(b)) continue;
      rows.push({ y: lift(e.metrics.views, b), x: featuresOf(e.snapshot), ageDays: (now - e.createdAt) / 864e5 });
    }
    return rows;
  }

  // Other people's reply rankings need not transfer to this account. Compare
  // both field candidates with separately fitted reach weights in held-out
  // parent-thread folds. The weight learner's own CV sees training rows only.
  function* selectField(log, curve, candidate, S, now) {
    if (candidate.method !== 'fitted') return candidate;
    const fallback = { ...candidate, method: 'default', share: S.replyShare,
      exponent: S.competitionExp, premiumFactor: S.premiumCompetitionFactor, rmse: null };
    const entries = Object.values(log || {}).filter((e) => e && isSettled(e) &&
      e.snapshot && e.snapshot.v === 2 && e.metrics.views >= 0)
      .sort((a, b) => a.createdAt - b.createdAt || String(a.id).localeCompare(String(b.id)));
    const fields = [fallback, candidate];
    const rows = [[], []];
    const groups = new Map();
    const folds = [];
    yield;
    for (const [i, e] of entries.entries()) {
      if (i % 50 === 49) yield;
      const bases = fields.map((field) => baseLog(e.snapshot, { curve, field }, S));
      if (bases.some((b) => b == null || !Number.isFinite(b))) continue;
      const key = e.parentId || e.id;
      if (!groups.has(key)) groups.set(key, groups.size % 5);
      folds.push(groups.get(key));
      bases.forEach((b, j) => rows[j].push({ y: lift(e.metrics.views, b),
        x: featuresOf(e.snapshot), ageDays: Math.max(0, (now - e.createdAt) / 864e5) }));
    }
    // Stored diagnostics: usable replies/parents and recency-weighted mean
    // absolute log errors; null errors mean insufficient validation evidence.
    const cv = { n: rows[0].length, groups: groups.size, default: null, fitted: null };
    // A handful of replies, or many replies to the same parent, cannot establish
    // that three extra field parameters generalise to new opportunities.
    if (cv.n < 20 || groups.size < 5) return { ...fallback, cv };
    for (let j = 0; j < fields.length; j++) {
      let error = 0;
      let mass = 0;
      for (let fold = 0; fold < 5; fold++) {
        const training = rows[j].filter((_, i) => folds[i] !== fold);
        const model = yield* NS.weights.fitSteps(training, { now });
        rows[j].forEach((row, i) => {
          if (folds[i] !== fold) return;
          const w = Math.pow(0.5, row.ageDays / 60);
          error += w * Math.abs(row.y - NS.weights.predict(model, row.x));
          mass += w;
        });
      }
      cv[j ? 'fitted' : 'default'] = mass > 0 ? error / mass : null;
    }
    const wins = cv.fitted != null && cv.default != null && cv.fitted < cv.default * 0.95;
    return { ...(wins ? candidate : fallback), cv };
  }

  // Exploration cells: author size bucket × competition bucket. A key is
  // "size|comp", indexes 0–4 into BUCKETS.size and BUCKETS.competition below.
  const COMP_EDGES = [6, 26, 101, 501];
  function cellOf(followers, replies) {
    if (followers == null || replies == null) return null;
    const size = Math.min(4, Math.max(0, Math.floor(Math.log10(Math.max(followers, 1))) - 2));
    const comp = COMP_EDGES.findIndex((e) => replies < e);
    return `${size}|${comp < 0 ? COMP_EDGES.length : comp}`;
  }

  function exploreCells(log) {
    const cells = {};
    for (const e of Object.values(log || {})) {
      if (!e || !e.snapshot) continue;
      const key = cellOf(e.snapshot.authorFollowers, e.snapshot.parentReplies);
      if (key) cells[key] = (cells[key] || 0) + 1;
    }
    return cells;
  }

  function* followerModel(data, now) {
    const replies = Object.values(data.replyLog || {})
      .filter((e) => e && e.createdAt && e.metrics)
      .map((e) => ({
        c: e.createdAt, v: e.metrics.views || 0, o: e.metrics.observedAt,
        niche: e.snapshot && e.snapshot.niche != null ? e.snapshot.niche : null,
      }));
    yield;
    const ownPosts = Object.values(NS.reach.withLegacy(data))
      .filter((p) => p && p.createdAt && p.metrics)
      .map((p) => ({ c: p.createdAt, v: p.metrics.views || 0, o: p.metrics.observedAt }));
    return yield* NS.coach.followerSteps({ followerLog: data.followerLog || [], replies, ownPosts, now });
  }

  /**
   * Fit everything. `data` holds the stored datasets (see content/main.js); they may change between the steps.
   * A generator, for a page to do it a little at a time (U.finish).
   */
  function* fitSteps(data, S, now = Date.now()) {
    const models = emptyModels();
    if (S.useLearning) {
      models.curve = yield* NS.curves.fitSteps(data.curveTracks || {}, { now, fallbackT: S.lifespanMin });
      yield;
      // Exclude our own reply outcomes from the independently learned field;
      // otherwise they could leak into its held-out evaluation below.
      const ownIds = new Set(Object.keys(data.replyLog || {}));
      for (const e of Object.values(data.replyLog || {})) if (e && e.id) ownIds.add(String(e.id));
      yield;
      const field = yield* NS.field.fitSteps(data.threadObs, (age, f) => NS.curves.F(models.curve, age, f, S.lifespanMin), S, ownIds);
      models.field = yield* selectField(data.replyLog, models.curve, field, S, now);
      yield;
      models.weights = yield* NS.weights.fitSteps(yield* weightRows(data.replyLog, models, S, now), { now });
      yield;
    }
    // Posts first read after 72h get a 24–72h reading estimated along the view curve (reach.observation).
    const curveF = (age, followers) => NS.curves.F(models.curve, age, followers, S.lifespanMin);
    const postOpts = { followerLog: data.followerLog || [], nicheKeywords: S.nicheKeywords, now, useLearning: S.useLearning, curveF, topic: S.topicFocus !== 'off' };
    const postLog = NS.reach.withLegacy(data);
    models.posts = yield* NS.reach.analyzeSteps(postLog, postOpts);
    yield;
    models.quote = NS.reach.quoteModel(postLog, postOpts);
    models.explore = exploreCells(data.replyLog);
    yield;
    models.followers = yield* followerModel(data, now);
    models.fittedAt = now;
    return models;
  }
  const fitAll = (data, S, now) => U.finish(fitSteps(data, S, now));

  /**
   * How much better or worse than expected each settled reply did (ln actual/expected).
   * Uses the full model when enough replies carry a prediction; otherwise compares
   * each reply with your typical reply.
   */
  function residuals(log, models, S) {
    const settled = Object.values(log || {}).filter(isSettled);
    const W = models.weights || NS.weights.defaultModel();
    const map = new Map();
    for (const e of settled) {
      if (!e.snapshot) continue;
      const b = baseLog(e.snapshot, models, S);
      if (b == null) continue;
      map.set(e.id, lift(e.metrics.views, b + NS.weights.predict(W, featuresOf(e.snapshot))));
    }
    if (map.size >= 10) return { kind: 'model', map };
    const med = U.median(settled.map((e) => Math.log(e.metrics.views + 1)));
    return { kind: 'raw', map: new Map(settled.map((e) => [e.id, Math.log(e.metrics.views + 1) - med])) };
  }

  /** Reply-style and timing coaching. */
  function coaching(log, models, S) {
    const res = residuals(log, models, S);
    const residual = (e) => (res.map.has(e.id) ? res.map.get(e.id) : null);
    const entries = Object.values(log || {})
      .filter((e) => isSettled(e) && e.style)
      .map((e) => ({ ...e, parentAgeMin: parentAgeMin(e) }));
    const used = entries.filter((e) => residual(e) != null);
    return {
      basis: res.kind,
      n: used.length,
      // Predictions made after the fact (replies Reply Radar didn't see you post) partly know the outcome.
      rebuilt: res.kind === 'model' ? used.filter((e) => e.snapshot && e.snapshot.est).length : 0,
      style: NS.coach.styleReport(entries, residual),
      timing: NS.coach.timingReport(entries, residual),
    };
  }

  // The newest reading that has a view count; a later sighting where X hid the
  // count must not erase a reply's views. Such a reading is dropped whole (its
  // likes too), so views and observedAt always come from the same sighting:
  // isSettled() ages the views by observedAt.
  function newestMetrics(am, bm) {
    if (!am) return bm;
    if (!bm) return am;
    const av = Number.isFinite(am.views);
    const bv = Number.isFinite(bm.views);
    if (av !== bv) return av ? am : bm;
    return bm.observedAt >= am.observedAt ? bm : am;
  }

  function mergeReply(a, b) {
    if (!a) return b;
    if (!b) return a;
    const out = { ...a };
    // b's fields win, except a missing value (null/undefined) over a stored one.
    for (const [k, v] of Object.entries(b)) if (v != null || a[k] == null) out[k] = v;
    out.snapshot = a.snapshot || b.snapshot || null;
    out.parent = a.parent || b.parent || null;
    out.metrics = newestMetrics(a.metrics, b.metrics);
    return out;
  }

  /** The ids beyond the newest `max` of each account, so logging one never pushes out another's. */
  function excess(log, max = MAX_LOG) {
    const all = Object.keys(log);
    if (all.length <= max) return [];
    const accounts = new Map();
    for (const id of all) {
      const by = (log[id] && log[id].by) || '';
      if (!accounts.has(by)) accounts.set(by, []);
      accounts.get(by).push(id);
    }
    const at = (id) => (log[id] && log[id].createdAt) || 0;
    return [...accounts.values()].flatMap((ids) => (ids.length > max ? ids.sort((x, y) => at(y) - at(x)).slice(max) : []));
  }

  /** Drop what is beyond that limit. Mutates and returns `log`. */
  function pruneLog(log, max) {
    for (const id of excess(log, max)) delete log[id];
    return log;
  }

  function parentAgeMin(e) {
    const p = U.snowflakeTime(e.parentId);
    return p && e.createdAt ? Math.max(0, (e.createdAt - p) / 60000) : null;
  }

  function ranks(values) {
    const idx = values.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]);
    const out = new Array(values.length);
    for (let i = 0; i < idx.length;) {
      let j = i;
      while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
      for (let k = i; k <= j; k++) out[idx[k][1]] = (i + j) / 2;
      i = j + 1;
    }
    return out;
  }

  function spearman(xs, ys) {
    const rx = ranks(xs);
    const ry = ranks(ys);
    const mx = U.mean(rx);
    const my = U.mean(ry);
    let num = 0;
    let dx = 0;
    let dy = 0;
    for (let i = 0; i < rx.length; i++) {
      num += (rx[i] - mx) * (ry[i] - my);
      dx += (rx[i] - mx) ** 2;
      dy += (ry[i] - my) ** 2;
    }
    return dx && dy ? num / Math.sqrt(dx * dy) : null;
  }

  const BUCKETS = {
    age: [['< 15 min', 0, 15], ['15–60 min', 15, 60], ['1–3 h', 60, 180], ['3–12 h', 180, 720], ['12 h+', 720, Infinity]],
    size: [['< 1k', 0, 1e3], ['1k–10k', 1e3, 1e4], ['10k–100k', 1e4, 1e5], ['100k–1M', 1e5, 1e6], ['1M+', 1e6, Infinity]],
    competition: [['0–5', 0, 6], ['6–25', 6, 26], ['26–100', 26, 101], ['101–500', 101, 501], ['501+', 501, Infinity]],
    score: [['0–24', 0, 25], ['25–44', 25, 45], ['45–69', 45, 70], ['70–100', 70, 101]],
  };

  /** Aggregate stats for the dashboard. */
  function insights(log, S) {
    const meL = (S.myHandle || '').toLowerCase();
    // Replies to your own posts are left out; with no handle set there are none to leave out.
    const all = Object.values(log || {}).filter((e) => e && e.id && !(meL && String(e.parentHandle || '').toLowerCase() === meL));
    const settled = all.filter(isSettled);
    const views = settled.map((e) => e.metrics.views);

    const groupBy = (keyFn, defs) => defs.map(([label, lo, hi]) => {
      const vs = [];
      for (const e of settled) {
        const k = keyFn(e);
        if (k != null && k >= lo && k < hi) vs.push(e.metrics.views);
      }
      return { label, n: vs.length, median: U.median(vs) };
    });

    const byAuthor = new Map();
    for (const e of settled) {
      if (!e.parentHandle || typeof e.parentHandle !== 'string') continue;
      const key = e.parentHandle.toLowerCase();
      const a = byAuthor.get(key) || { handle: e.parentHandle, views: [], followers: null, replyBacks: 0 };
      a.views.push(e.metrics.views);
      a.followers = (e.parent && e.parent.followers) ?? (e.snapshot && e.snapshot.authorFollowers) ?? a.followers;
      if (e.replyBack || e.authorLiked) a.replyBacks++;
      byAuthor.set(key, a);
    }
    const topAuthors = [...byAuthor.values()]
      .filter((a) => a.views.length >= 2)
      .map((a) => ({ handle: a.handle, n: a.views.length, median: U.median(a.views), followers: a.followers, replyBacks: a.replyBacks }))
      .sort((x, y) => y.median - x.median)
      .slice(0, 10);

    const withPred = settled.filter((e) => e.snapshot && Number.isFinite(e.snapshot.score));
    // Whether the score works is judged on live scores when there are enough. Rebuilt
    // scores (replies seen later, e.g. from the X app) partly know how the post turned
    // out, so they flatter it; they stand in only until 5 live ones exist.
    const live = withPred.filter((e) => !e.snapshot.est);
    const judged = live.length >= 5 ? live : withPred;
    const correlation = judged.length >= 5
      ? spearman(judged.map((e) => e.snapshot.score), judged.map((e) => e.metrics.views))
      : null;
    const ratios = judged
      .filter((e) => e.snapshot.predicted > 0)
      .map((e) => (e.metrics.views + 1) / (e.snapshot.predicted + 1));
    const within2x = ratios.length >= 5 ? ratios.filter((x) => x >= 0.5 && x <= 2).length / ratios.length : null;

    return {
      total: all.length,
      settled: settled.length,
      // Settled replies with a score for the moment you replied: live ones (seen as you
      // posted them) and rebuilt ones (seen later); the score and prediction views need these.
      scored: withPred.length,
      live: live.length,
      rebuilt: withPred.length - live.length,
      accuracyRebuilt: judged !== live && (correlation != null || within2x != null),
      mostlyRebuilt: withPred.length > 0 && judged !== live, // the score bands rest on rebuilt scores too
      pending: all.length - settled.length,
      replyBacks: all.filter((e) => e.replyBack || e.authorLiked).length,
      medianViews: U.median(views),
      totalViews: all.reduce((s, e) => s + (e.metrics && Number.isFinite(e.metrics.views) ? e.metrics.views : 0), 0),
      byAge: groupBy(parentAgeMin, BUCKETS.age),
      bySize: groupBy((e) => (e.snapshot && e.snapshot.authorFollowers) ?? (e.parent && e.parent.followers) ?? null, BUCKETS.size),
      byCompetition: groupBy((e) => (e.snapshot ? e.snapshot.parentReplies : null), BUCKETS.competition),
      byScore: groupBy((e) => (e.snapshot ? e.snapshot.score : null), BUCKETS.score),
      topAuthors,
      correlation,
      within2x,
      recent: [...all].sort((x, y) => (y.createdAt || 0) - (x.createdAt || 0)).slice(0, 30),
    };
  }

  // ------------------------------------------------------------ backups --
  // A backup file comes from outside: each dataset is checked entry by entry before it is stored,
  // so a damaged or hand-edited file can't break the pages that read it. A field of the wrong type
  // is dropped (the entry keeps the rest); an entry that isn't an object, or has no usable id or
  // time, is dropped whole. Returns { value, kept, dropped }, or null when the dataset is unusable:
  // the wrong type, or entries of which not one could be read (it must not replace good data with nothing).

  const isObj = U.isPlainObject;
  const finite = (v) => typeof v === 'number' && Number.isFinite(v);
  const ID_RE = /^\d{1,25}$/;
  const SAFE_KEY = (k) => k !== '__proto__'; // the one name that isn't an ordinary key when assigned

  /** Drop the listed fields whose value is present but not of the wanted kind. */
  function keepTyped(o, spec) {
    for (const [kind, fields] of Object.entries(spec)) {
      const ok = { string: (v) => typeof v === 'string', number: finite, object: isObj, array: Array.isArray, boolean: (v) => typeof v === 'boolean' }[kind];
      for (const f of fields) if (o[f] != null && !ok(o[f])) delete o[f];
    }
    return o;
  }
  const numbersOnly = (o) => isObj(o) && Object.values(o).every((v) => v == null || finite(v));

  const ENTRY = {
    replyLog(e, k) {
      if (!ID_RE.test(k) || !finite(e.createdAt)) return null;
      const out = keepTyped({ ...e, id: k }, {
        string: ['parentHandle', 'parentId', 'text', 'by'], object: ['metrics', 'snapshot', 'parent', 'style'], boolean: [],
      });
      if (out.metrics && !numbersOnly(out.metrics)) delete out.metrics;
      if (out.snapshot && ['score', 'predicted', 'views', 'R', 'nEff', 'viewMult'].some((f) => out.snapshot[f] != null && !finite(out.snapshot[f]))) delete out.snapshot;
      if (out.parent) keepTyped(out.parent, { string: ['handle'], number: ['followers'] });
      return out;
    },
    postLog(e, k) {
      if (!ID_RE.test(k) || !finite(e.createdAt)) return null;
      const out = keepTyped({ ...e, id: k }, { string: ['text', 'kind', 'by'], array: ['mediaTypes', 'topics', 'samples', 'repliers', 'engagedIds'], object: ['metrics', 'quoted'] });
      if (out.metrics && !numbersOnly(out.metrics)) delete out.metrics;
      if (out.topics) out.topics = out.topics.filter((t) => typeof t === 'string');
      if (out.mediaTypes) out.mediaTypes = out.mediaTypes.filter((t) => typeof t === 'string');
      return out;
    },
    authorStats(a) {
      return keepTyped({ ...a }, {
        string: ['handle', 'name', 'tier', 'tierLabel'], number: ['followers', 'n', 'nTopic', 'updatedAt'],
        array: ['convos', 'replyBacks', 'recent'], object: ['hours'],
      });
    },
    curveTracks: (t) => (t.s == null || Array.isArray(t.s) ? t : null),
    threadObs: (t) => t,
    myPosts: (p) => p,
  };

  const result = (value, kept, dropped) => (dropped && !kept ? null : { value, kept, dropped });

  function cleanBackup(key, value) {
    if (key === 'followerLog') {
      if (!Array.isArray(value)) return null;
      const out = value.filter((p) => Array.isArray(p) && finite(p[0]) && finite(p[1]));
      return result(out, out.length, value.length - out.length);
    }
    if (!isObj(value)) return null;
    if (key === 'settings') return { value: NS.settings ? NS.settings.normalize(value) : value, kept: 1, dropped: 0 };
    if (key === 'profile') {
      const out = keepTyped({ ...value }, { string: ['handleL', 'handle', 'id', 'name', 'avatar', 'followersFrom'], number: ['followers', 'updatedAt'], object: ['known'], boolean: ['premium'] });
      if (out.known) out.known = Object.fromEntries(Object.entries(out.known).filter(([, id]) => typeof id === 'string'));
      return { value: out, kept: 1, dropped: 0 };
    }
    if (key === 'relevance') {
      const m = NS.relevance ? NS.relevance.empty() : {};
      let kept = 0;
      let dropped = 0;
      for (const cls of ['pos', 'neg', 'bg']) {
        for (const [t, n] of Object.entries(isObj(value[cls]) ? value[cls] : {})) {
          if (SAFE_KEY(t) && finite(n) && n >= 0) { m[cls][t] = n; kept++; }
          else dropped++;
        }
      }
      for (const [h, a] of Object.entries(isObj(value.authors) ? value.authors : {})) {
        if (SAFE_KEY(h) && Array.isArray(a) && a.length === 2 && a.every((n) => finite(n) && n >= 0)) { m.authors[h] = a; kept++; }
        else dropped++;
      }
      for (const n of ['nPos', 'nNeg', 'nBg']) m[n] = finite(value[n]) && value[n] >= 0 ? value[n] : 0;
      for (const ids of ['bgIds', 'posIds']) if (Array.isArray(value[ids])) m[ids] = value[ids].filter((id) => typeof id === 'string');
      // More like this / Not for me votes: { [post id]: { v: ±1, t, h, tok } }.
      if (isObj(value.fb)) {
        m.fb = {};
        for (const [id, f] of Object.entries(value.fb)) {
          if (ID_RE.test(id) && isObj(f) && (f.v === 1 || f.v === -1) && finite(f.t) && Array.isArray(f.tok)) {
            m.fb[id] = { v: f.v, t: f.t, h: typeof f.h === 'string' ? f.h : null, tok: f.tok.filter((t) => typeof t === 'string') };
            kept++;
          } else dropped++;
        }
      }
      return result(m, kept, dropped);
    }
    const clean = ENTRY[key];
    if (!clean) return null;
    const out = {};
    let dropped = 0;
    for (const [k, v] of Object.entries(value)) {
      const c = SAFE_KEY(k) && isObj(v) ? clean(v, k) : null;
      if (c) out[k] = c;
      else dropped++;
    }
    return result(out, Object.keys(out).length, dropped);
  }

  NS.learn = {
    fitAll, fitSteps, emptyModels, baseLog, residuals, coaching, cellOf, forAccount, ofOthers,
    mergeReply, excess, pruneLog, insights, isSettled, spearman, cleanBackup,
  };
  if (typeof module === 'object' && module.exports) module.exports = NS.learn;
})(typeof globalThis !== 'undefined' ? globalThis : this);
