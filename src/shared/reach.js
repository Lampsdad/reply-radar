// Local analytics for your own posts and quotes. Public engagement counts are
// observations, not X ranking scores. Posts are compared on their first reading
// 24–72h after posting (observation), so every post is measured at a similar age.
// analyze and predict cover original posts and quotes; quoteModel and estimateQuote
// estimate a new quote's reach; withLegacy reads the older myPosts records.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;
  const DAY = 864e5;
  // Maturity window, in minutes of post age.
  const MIN_AGE = 24 * 60;
  const MAX_AGE = 72 * 60;
  const WINDOW = 90 * DAY;
  const valid = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  // Linear interpolation between neighbouring order statistics (R's type 7).
  const quantile = (xs, q) => {
    if (!xs.length) return null;
    const s = xs.slice().sort((a, b) => a - b);
    const h = (s.length - 1) * q;
    const i = Math.floor(h);
    return i + 1 < s.length ? s[i] + (h - i) * (s[i + 1] - s[i]) : s[i];
  };
  // Lower-case a label for mid-sentence use, but leave a leading acronym ("AI/academic") alone.
  const lowerFirst = (s) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

  // Legacy records contain only counts; their format and text are unknown.
  // Read through them until a real sighting enriches them. Never erase the
  // source key during migration (two independent storage writes aren't atomic).
  function withLegacy(data) {
    const log = { ...(data.postLog || {}) };
    for (const [id, p] of Object.entries(data.myPosts || {})) {
      if (!/^\d+$/.test(id) || !p || Object.prototype.hasOwnProperty.call(log, id)) continue;
      log[id] = { id, kind: 'unknown', createdAt: p.c, metrics: { views: p.v, observedAt: p.o }, samples: [] };
    }
    return log;
  }

  // First observed reading at 24–72 hours. An old post's early count does not
  // mature just because the clock advances. Lifetime counts are kept separately.
  // Samples are [ageMin, views, likes, replies, reposts, quotes, bookmarks]
  // (built in content/main.js).
  //
  // A post first read after 72 hours (an imported or rarely visited one) has no
  // such reading. With curveF(ageMin, followers), the share of lifetime views a
  // post has by that age (curves.F), one is estimated from its first later
  // reading, wound back to 48 hours: counts × F(48h) / F(read age). Estimates
  // carry est: true and readAge, the age of the reading they came from.
  const EST_AGE = 48 * 60;
  function observation(e, now = Date.now(), { curveF, followers = null } = {}) {
    if (!e || !valid(e.createdAt) || e.createdAt > now) return null;
    const candidates = [];
    for (const s of e.samples || []) {
      if (!Array.isArray(s) || !valid(s[0]) || !valid(s[1])) continue;
      candidates.push({ age: s[0], views: s[1], likes: s[2], replies: s[3], reposts: s[4], quotes: s[5], bookmarks: s[6] });
    }
    const m = e.metrics;
    if (m && valid(m.views) && valid(m.observedAt)) candidates.push({ ...m, age: (m.observedAt - e.createdAt) / 60000 });
    const past = candidates.filter((m) => e.createdAt + m.age * 60000 <= now + 1000).sort((a, b) => a.age - b.age);
    const inWindow = past.find((m) => m.age >= MIN_AGE && m.age <= MAX_AGE);
    if (inWindow || typeof curveF !== 'function') return inWindow || null;
    const later = past.find((m) => m.age > MAX_AGE);
    const frac = later ? curveF(EST_AGE, followers) / curveF(later.age, followers) : NaN;
    if (!(frac > 0) || !Number.isFinite(frac)) return null;
    const back = (v) => (valid(v) ? Math.round(v * Math.min(1, frac)) : v);
    return {
      ...later, age: EST_AGE, readAge: later.age, est: true, views: back(later.views),
      likes: back(later.likes), replies: back(later.replies), reposts: back(later.reposts), quotes: back(later.quotes), bookmarks: back(later.bookmarks),
    };
  }

  function followersAt(e, history) {
    if (valid(e.followersAtPost) && e.followersAtPost > 0) return e.followersAtPost;
    const p = history.filter((p) => Array.isArray(p) && valid(p[0]) && p[0] <= e.createdAt && e.createdAt - p[0] <= 7 * DAY && valid(p[1]) && p[1] > 0)
      .sort((a, b) => b[0] - a[0])[0];
    return p ? p[1] : null;
  }

  const FEATURES = [
    ['length', 'Text length'], ['photo', 'Photo'], ['video', 'Video / GIF'],
    ['link', 'External link'], ['question', 'Question'], ['emoji', 'Emoji'], ['niche', 'Niche match'],
  ].map(([name, label]) => ({ name, label, prior: 0 }));

  function features(e, keywords = []) {
    const media = e.mediaTypes || [];
    return {
      length: Math.min(3, (e.len || 0) / 280),
      photo: media.includes('photo') ? 1 : 0,
      video: media.some((m) => m === 'video' || m === 'animated_gif') ? 1 : 0,
      link: e.urlCount > 0 ? 1 : 0, question: e.question ? 1 : 0, emoji: e.emoji ? 1 : 0,
      niche: U.keywordMatcher(keywords)(e.text || '').length ? 1 : 0,
    };
  }

  function fit(rows, normalized, now, keywords, enabled) {
    const usable = rows.filter((r) => valid(r.e.len));
    if (!enabled || usable.length < 5) return { method: 'insufficient', n: usable.length, normalized };
    const model = NS.weights.fit(usable.map((r) => ({
      y: r.y, x: features(r.e, keywords), ageDays: (now - r.e.createdAt) / DAY,
    })), { features: FEATURES, minCalibrate: 5, minFit: 30, lambdaIntercept: 0, lambdaFeature: 4, now });
    return { ...model, normalized };
  }

  function predict(model, e, { followers = null, nicheKeywords = [] } = {}) {
    if (!model || model.method === 'insufficient' || model.n < 5 || (model.normalized && !(followers > 0))) return null;
    const x = features(e, nicheKeywords);
    let y = model.intercept;
    for (const f of FEATURES) y += (model.weights[f.name] || 0) * x[f.name];
    const scale = model.normalized ? followers : 1;
    const views = (z) => Math.max(0, Math.expm1(Math.min(25, z + Math.log(scale))));
    return { est: views(y), range: [views(y - model.sigma), views(y + model.sigma)], n: model.n, method: model.method };
  }

  // Association, within one format. Shrink small groups and require >=5 on
  // both sides. No independence or causal interpretation is implied.
  function compare(rows, label, get) {
    const a = rows.filter((r) => get(r.e) === true);
    const b = rows.filter((r) => get(r.e) === false);
    if (a.length < 5 || b.length < 5) return null;
    const delta = U.mean(a.map((r) => r.y)) - U.mean(b.map((r) => r.y));
    const shrink = Math.min(a.length, b.length) / (Math.min(a.length, b.length) + 5);
    return { label, n: a.length, otherN: b.length, ratio: Math.exp(delta * shrink) };
  }

  // `topic`: also compare posts the optional AI and research classifier matches (topicFocus on).
  // A generator, for a page to do it a little at a time (U.finish).
  function* analyzeSteps(log, { followerLog = [], nicheKeywords = [], now = Date.now(), useLearning = true, curveF, topic = false } = {}) {
    const all = Object.values(log || {}).filter((e) => e && valid(e.createdAt) && e.createdAt <= now);
    const recent = all.filter((e) => now - e.createdAt <= WINDOW);
    const rows = [];
    for (const [i, e] of recent.entries()) {
      if (i % 200 === 199) yield;
      if (e.kind !== 'post' && e.kind !== 'quote') continue;
      const f = followersAt(e, followerLog);
      const m = observation(e, now, { curveF, followers: f });
      if (m) rows.push({ e, m, f });
    }
    const normalized = rows.length > 0 && rows.every((r) => r.f > 0);
    rows.forEach((r) => { r.y = Math.log(r.m.views + 1) - (normalized ? Math.log(r.f) : 0); });
    yield;
    const kinds = {};
    const drivers = [];
    for (const kind of ['post', 'quote']) {
      const rs = rows.filter((r) => r.e.kind === kind);
      const styled = rs.filter((r) => valid(r.e.len));
      const dims = [
        ['Photos', (e) => (e.mediaTypes || []).includes('photo')],
        ['Video / GIF', (e) => (e.mediaTypes || []).some((m) => m === 'video' || m === 'animated_gif')],
        ['External links', (e) => e.urlCount > 0], ['Questions', (e) => !!e.question],
        ['Longer text (140+ characters)', (e) => e.len >= 140],
        ['Emoji', (e) => !!e.emoji], ['Hashtags', (e) => e.hashtagCount > 0],
      ];
      if (nicheKeywords.length) dims.push(['Niche keywords', (e) => features(e, nicheKeywords).niche === 1]);
      if (topic && NS.topic) dims.push(['AI/academic topic', (e) => NS.topic.classifyText(e.text || '').p >= 0.5]);
      const comparisons = [];
      for (const [label, get] of dims) {
        const c = compare(styled, label, get);
        if (c) comparisons.push(c);
        yield;
      }
      // Topic comparisons use captured tokens, never infer a topic from a URL.
      const counts = new Map();
      for (const r of styled) for (const t of new Set(r.e.topics || [])) counts.set(t, (counts.get(t) || 0) + 1);
      const tokens = [...counts].filter(([, n]) => n >= 5 && styled.length - n >= 5)
        .sort((a, b) => b[1] - a[1]).slice(0, 80).map(([t]) => t);
      const compared = [];
      for (const t of tokens) {
        compared.push(compare(styled, t, (e) => (e.topics || []).includes(t)));
        if (compared.length % 10 === 0) yield;
      }
      const topics = compared.filter(Boolean).sort((a, b) => b.ratio - a.ratio).slice(0, 8);
      const values = new Map(rs.map((r) => [r.e.id, r.y]));
      // The comparable reading, not the latest one, so groups show views at the same age.
      const timing = NS.coach.timingReport(rs.map((r) => ({ ...r.e, metrics: { ...r.e.metrics, views: r.m.views } })), (e) => values.get(e.id));
      // A ratio also needs 5 posts outside the group to compare with.
      for (const groups of [timing.byHour, timing.byDay]) for (const g of groups) if (rs.length - g.n < 5) g.ratio = null;
      const rates = ['likes', 'replies', 'reposts', 'quotes', 'bookmarks'].map((key) => {
        const obs = rs.filter((r) => r.m.views > 0 && valid(r.m[key]));
        return { key, n: obs.length, perK: U.median(obs.map((r) => 1000 * r.m[key] / r.m.views)) };
      });
      // Early engagement is measured before the outcome. Even here, topic and
      // audience mix are confounders; this is a pattern to test, not attribution.
      // Each post's early reading is its first sample with views at 30–120 minutes.
      const isEarly = (s) => Array.isArray(s) && s[0] >= 30 && s[0] <= 120 && valid(s[1]) && s[1] > 0;
      const firstEarly = (e) => (e.samples || []).filter(isEarly).sort((a, b) => a[0] - b[0])[0];
      const early = rs.map((r) => ({ ...r, early: firstEarly(r.e) })).filter((r) => r.early);
      const signals = [];
      // Sample tuple index of each count (see observation).
      for (const [index, label] of [[2, 'likes'], [3, 'replies'], [4, 'reposts']]) {
        const es = early.filter((r) => valid(r.early[index]));
        const cutoff = U.median(es.map((r) => r.early[index] * 1000 / r.early[1]));
        const ratesById = new Map(es.map((r) => [r.e.id, r.early[index] * 1000 / r.early[1]]));
        const c = compare(es, `Early ${label} above ${cutoff == null ? '–' : cutoff.toFixed(1)} per 1,000 views`, (e) => ratesById.get(e.id) > cutoff);
        if (c) signals.push(c);
      }
      yield;
      kinds[kind] = { n: rs.length, estimated: rs.filter((r) => r.m.est).length, medianViews: U.median(rs.map((r) => r.m.views)), comparisons, topics, timing, rates, signals,
        model: fit(rs, normalized, now, nicheKeywords, useLearning) };
      for (const c of comparisons) drivers.push({ ...c, kind });
      yield;
    }
    drivers.sort((a, b) => Math.abs(Math.log(b.ratio)) - Math.abs(Math.log(a.ratio)));
    const summary = {
      total: all.length, recent: recent.length, n: rows.length, normalized,
      estimated: rows.filter((r) => r.m.est).length,
      typicalReach: U.median(rows.map((r) => r.m.views)),
      pending: recent.filter((e) => now - e.createdAt < DAY).length,
      missing: recent.filter((e) => now - e.createdAt >= DAY && !rows.some((r) => r.e === e)).length,
      totalViews: all.reduce((s, e) => s + (valid(e.metrics && e.metrics.views) ? e.metrics.views : 0), 0),
    };
    const notes = [];
    if (!rows.length) notes.push('No post has a 24–72 hour reading yet. Use Import from X to bring in your past posts, or open your profile when new posts are a day or two old.');
    for (const kind of ['post', 'quote']) {
      const k = kinds[kind];
      if (k.n) notes.push(`${kind === 'quote' ? 'Quote posts' : 'Original posts'} have a median of ${U.fmtNum(k.medianViews)} views across ${k.n} comparable readings.`);
    }
    for (const d of drivers.slice(0, 3)) notes.push(`${d.kind === 'quote' ? 'Quote posts' : 'Original posts'} with ${lowerFirst(d.label)} show ${d.ratio.toFixed(2)}× the ${normalized ? 'follower-adjusted ' : ''}reach of those without (${d.n} vs. ${d.otherN} posts; small-sample estimate shrunk toward 1×).`);
    for (const kind of ['post', 'quote']) {
      const c = kinds[kind].signals.slice().sort((a, b) => Math.abs(Math.log(b.ratio)) - Math.abs(Math.log(a.ratio)))[0];
      if (c) notes.push(`For ${kind === 'quote' ? 'quotes' : 'originals'}, ${lowerFirst(c.label)} go with ${c.ratio.toFixed(2)}× later ${normalized ? 'follower-adjusted ' : ''}reach (${c.n} vs. ${c.otherN} posts, shrunk toward 1×). Early readings are taken at 30–120 minutes; this is not proof of an algorithmic boost.`);
    }
    if (rows.length && !drivers.length) notes.push('Style comparisons need at least 5 posts with a feature and 5 without, within the same format.');
    return { summary, kinds, drivers, notes, recent: all.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 50) };
  }
  const analyze = (log, opts) => U.finish(analyzeSteps(log, opts));

  // Quote history is a separate audience from replies. Parent views are never
  // multiplied into quote reach: quoting does not grant access to that audience.
  function quoteModel(log, { now = Date.now(), useLearning = true, curveF } = {}) {
    const rows = !useLearning ? [] : Object.values(log || {}).filter((e) => e && e.kind === 'quote' && now - e.createdAt <= WINDOW)
      .map((e) => ({ e, m: observation(e, now, { curveF }) })).filter((r) => r.m);
    return { n: rows.length, rows: rows.map((r) => ({ views: r.m.views, quoted: r.e.quoted || null })) };
  }

  function estimateQuote(model, source, now = Date.now()) {
    if (!model || model.n < 5) return null;
    const age = (now - source.createdAt) / 60000;
    const matched = model.rows.filter((r) => r.quoted && r.quoted.atQuote && source.followers > 0 && r.quoted.followers > 0 &&
      Math.abs(Math.log10(source.followers / r.quoted.followers)) <= 0.6 &&
      Math.abs(Math.log((age + 10) / (r.quoted.ageMin + 10))) <= Math.log(3));
    const rows = matched.length >= 5 ? matched : model.rows;
    const vs = rows.map((r) => r.views);
    return { n: rows.length, matched: matched.length >= 5, median: U.median(vs), range: [quantile(vs, 0.2), quantile(vs, 0.8)] };
  }

  NS.reach = { analyze, analyzeSteps, observation, withLegacy, predict, quoteModel, estimateQuote, MIN_AGE, MAX_AGE };
  if (typeof module === 'object' && module.exports) module.exports = NS.reach;
})(typeof globalThis !== 'undefined' ? globalThis : this);
