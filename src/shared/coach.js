// Reply coach: what about *how* and *when* you reply moves your numbers, when
// the authors you follow post, and which views actually turn into followers.
//
// Style and timing reports work on residuals supplied by the caller,
// r = ln(actual views / predicted views), one per settled reply. Residuals
// remove the effect of which posts you picked (big accounts, early timing ...),
// so what is left is about the reply itself. For a group of n replies:
//
//   ratio = exp((mean r in group − mean r overall) · n / (n + SHRINK_N))
//
// 1.4 means replies in that group did 40% better than your typical reply. Views
// are heavy-tailed, so one reply counts as at most CLIP above or below the
// typical one, and small groups are pulled toward ×1.
//
// How fast you replied is the exception: the prediction already contains the
// post's age, so its residual would show the model's error, not the effect of
// being early. That report compares median views instead.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const MIN_GROUP = 5; // replies a group needs before it gets a ratio
  const SHRINK_N = 5; // a group of this size keeps half of its measured effect
  const CLIP = 2; // in ln: ×7.4
  const MIN = 60000;
  const HOUR = 60 * MIN;
  const DAY = 24 * HOUR;

  const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/giu;
  const LEADING_MENTIONS_RE = /^\s*(?:@[\p{L}\p{N}_]+[\s,]*)+/u;
  // A # at the start or after a character that isn't a letter, digit, _, & or /
  // (so "a#b", "&#39;" and URL fragments don't count), with at least one letter
  // in the tag ("#1" isn't a hashtag).
  const HASHTAG_RE = /(?:^|[^\p{L}\p{N}_&/])#[\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*/gu;
  const EMOJI_RE = /\p{Extended_Pictographic}/u;

  // x as a finite number (numeric strings count), else null.
  const num = (x) => (x != null && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);
  const mod = (a, n) => ((a % n) + n) % n;

  /** Style features of one reply's text. */
  function styleOf(text, { hasMedia = false, urlCount = 0 } = {}) {
    const s = String(text == null ? '' : text).replace(LEADING_MENTIONS_RE, '');
    const urls = s.match(URL_RE) || [];
    const body = s.replace(URL_RE, '').replace(/[ \t]{2,}/g, ' ').trim();
    return {
      len: [...body].length, // code points, so an emoji counts once
      question: /[?？]/.test(body) ? 1 : 0,
      link: urls.length > 0 || Number(urlCount) > 0 ? 1 : 0,
      emoji: EMOJI_RE.test(body) ? 1 : 0,
      media: hasMedia ? 1 : 0,
      lines: body ? body.split(/\r?\n/).filter((l) => l.trim()).length : 0, // non-blank lines
      hashtags: (body.match(HASHTAG_RE) || []).length,
    };
  }

  const viewsOf = (e) => (e.metrics && Number.isFinite(e.metrics.views) ? e.metrics.views : null);

  // Residual of every usable entry, computed once and kept within CLIP of the typical one.
  function withResiduals(entries, residual) {
    const out = [];
    for (const e of entries || []) {
      if (!e) continue;
      const r = typeof residual === 'function' ? residual(e) : null;
      if (r != null && Number.isFinite(r)) out.push({ e, r });
    }
    const mid = U.median(out.map((p) => p.r));
    for (const p of out) p.r = U.clamp(p.r, mid - CLIP, mid + CLIP);
    return out;
  }

  const shrunk = (diff, n) => Math.exp(diff * n / (n + SHRINK_N));

  /** One group's row. pts: its { e, r }; m: the mean residual of all replies. */
  function group(label, pts, m) {
    const n = pts.length;
    return {
      label, n, medianViews: U.median(pts.map((p) => viewsOf(p.e))),
      ratio: n >= MIN_GROUP ? shrunk(U.mean(pts.map((p) => p.r)) - m, n) : null,
    };
  }

  /** The same row from views alone: the group's median against the median of all replies. */
  function rawGroup(label, pts, typical) {
    const g = group(label, pts, 0);
    const known = g.n >= MIN_GROUP && g.medianViews != null;
    return { ...g, ratio: known ? shrunk(Math.log1p(g.medianViews) - Math.log1p(typical), g.n) : null };
  }

  const flag = (k) => (e) => {
    const v = e.style ? e.style[k] : null;
    return v == null ? null : v ? 1 : 0;
  };

  // Minutes between the parent post and the reply; falls back to the parent's snowflake ID.
  function replySpeed(e) {
    const a = num(e.parentAgeMin);
    if (a != null) return a;
    const p = U.snowflakeTime(e.parentId);
    return p && e.createdAt ? Math.max(0, (e.createdAt - p) / MIN) : null;
  }

  const YES_NO = [['Yes', 1, 2], ['No', 0, 1]];
  const DIMS = [
    { key: 'length', label: 'Reply length', get: (e) => (e.style ? num(e.style.len) : null),
      groups: [['< 60 chars', 0, 60], ['60–140', 60, 140], ['140–220', 140, 220], ['220+', 220, Infinity]] },
    { key: 'question', label: 'Asks a question', get: flag('question'), groups: YES_NO },
    { key: 'media', label: 'Image or video', get: flag('media'), groups: YES_NO },
    { key: 'link', label: 'Contains a link', get: flag('link'), groups: YES_NO },
    { key: 'emoji', label: 'Uses emoji', get: flag('emoji'), groups: YES_NO },
    { key: 'speed', label: 'How fast you replied', get: replySpeed, raw: true,
      groups: [['< 10 min', 0, 10], ['10–30 min', 10, 30], ['30–120 min', 30, 120], ['2 h+', 120, Infinity]] },
  ];

  /** How reply style relates to over/under-performance. */
  function styleReport(entries, residual) {
    const pts = withResiduals(entries, residual);
    const m = U.mean(pts.map((p) => p.r));
    const typical = U.median(pts.map((p) => viewsOf(p.e)));
    return DIMS.map((d) => {
      const buckets = d.groups.map(() => []);
      for (const p of pts) {
        const x = d.get(p.e);
        if (x == null) continue;
        const i = d.groups.findIndex(([, lo, hi]) => x >= lo && x < hi);
        if (i >= 0) buckets[i].push(p);
      }
      const groups = [];
      d.groups.forEach(([label], i) => {
        if (buckets[i].length) groups.push(d.raw ? rawGroup(label, buckets[i], typical) : group(label, buckets[i], m));
      });
      return { key: d.key, label: d.label, raw: !!d.raw, groups };
    });
  }

  // 12-hour clock labels for a window of hours: '12–3am', '9am–12pm', '11pm–2am'.
  function windowLabel(start, len = 3) {
    const h12 = (h) => {
      h = mod(h, 24);
      return { n: h % 12 === 0 ? 12 : h % 12, ap: h < 12 ? 'am' : 'pm' };
    };
    const a = h12(start);
    const b = h12(start + len);
    return a.ap === b.ap ? `${a.n}–${b.n}${b.ap}` : `${a.n}${a.ap}–${b.n}${b.ap}`;
  }

  const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const HOUR_LABELS = [0, 3, 6, 9, 12, 15, 18, 21].map((h) => windowLabel(h, 3));

  // Local wall-clock parts. tzOffsetMin follows Date#getTimezoneOffset (UTC − local);
  // when omitted, each timestamp uses the browser's own offset (DST-aware).
  function localParts(t, tzOffsetMin) {
    const off = Number.isFinite(tzOffsetMin) ? tzOffsetMin : new Date(t).getTimezoneOffset();
    const d = new Date(t - off * MIN);
    return { hour: d.getUTCHours(), day: (d.getUTCDay() + 6) % 7 }; // Monday = 0
  }

  /** Over/under-performance by local time of day (3-hour windows) and weekday. */
  function timingReport(entries, residual, tzOffsetMin) {
    const pts = withResiduals(entries, residual).filter((p) => Number.isFinite(p.e.createdAt));
    const m = U.mean(pts.map((p) => p.r));
    const hours = HOUR_LABELS.map(() => []);
    const days = DAY_LABELS.map(() => []);
    for (const p of pts) {
      const { hour, day } = localParts(p.e.createdAt, tzOffsetMin);
      hours[Math.floor(hour / 3)].push(p);
      days[day].push(p);
    }
    // Fixed-length arrays (n = 0, ratio = null for empty slots) so charts keep their axes.
    return {
      byHour: HOUR_LABELS.map((label, i) => group(label, hours[i], m)),
      byDay: DAY_LABELS.map((label, i) => group(label, days[i], m)),
    };
  }

  /**
   * An author's posting schedule in your local time. hours: { utcHour: count }.
   * Half-hour time zones split each UTC hour's count across two local hours.
   */
  function authorSchedule(hours, tzOffsetMin) {
    const off = Number.isFinite(tzOffsetMin) ? tzOffsetMin : new Date().getTimezoneOffset();
    const shift = -off / 60; // local = UTC + shift hours
    const whole = Math.floor(shift);
    const frac = shift - whole;
    const histogram = new Array(24).fill(0);
    let n = 0;
    for (const [k, v] of Object.entries(hours || {})) {
      const h = Number(k);
      const c = Number(v);
      if (!Number.isInteger(h) || h < 0 || h > 23 || !(c > 0)) continue;
      n += c;
      const lh = mod(h + whole, 24);
      histogram[lh] += c * (1 - frac);
      if (frac) histogram[(lh + 1) % 24] += c * frac;
    }
    let peak = null;
    let peakStart = null;
    if (n >= 5) {
      // Best 3-hour window, wrapping past midnight.
      let best = -1;
      for (let s = 0; s < 24; s++) {
        const sum = histogram[s] + histogram[(s + 1) % 24] + histogram[(s + 2) % 24];
        if (sum > best + 1e-9) {
          best = sum;
          peakStart = s;
        }
      }
      peak = windowLabel(peakStart, 3);
    }
    return { n, peak, peakStart, histogram };
  }

  // ---------------------------------------------------------------------------
  // Follower attribution.
  //
  // Between two follower observations (t1, t2) the gain is modelled as
  //
  //   gain ≈ b_niche·X_niche + b_off·X_off + b_unk·X_unk + b_own·X_own + b_day·Δt_days
  //
  // where X_col is the number of views that posts in that column collected
  // inside the interval. Views accrue as G(age) = 1 − exp(−age / 6 h), so a
  // post with eventual views V contributes V·(G(t2 − c) − G(t1 − c)). The
  // caller passes the views seen so far, so V = v / G(observedAt − c)
  // (observedAt = p.o or `now`; ≈ v for posts older than a day).
  // The view rates are constrained >= 0 (views don't cost followers) and fitted
  // by non-negative least squares. The baseline can take either sign (organic
  // unfollows are net churn): it enters as two columns, +Δt and −Δt, and
  // b_day = b_pos − b_neg.

  const TAU = 360 * MIN;
  const G = (age) => (age <= 0 ? 0 : 1 - Math.exp(-age / TAU));
  const WINDOW = 5 * DAY; // after 5 days G is within ~2e-9 of 1: older posts add nothing
  const MIN_SEEN = 0.05; // cap the extrapolation of very young posts at 20×

  // Solve the k×k system A x = b (Gaussian elimination, partial pivoting).
  function solve(A, b) {
    const k = b.length;
    const M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < k; c++) {
      let p = c;
      for (let r = c + 1; r < k; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      const d = M[c][c];
      if (Math.abs(d) < 1e-300) continue;
      for (let r = 0; r < k; r++) {
        if (r === c) continue;
        const f = M[r][c] / d;
        if (f) for (let j = c; j <= k; j++) M[r][j] -= f * M[c][j];
      }
    }
    return M.map((row, i) => (Math.abs(row[i]) < 1e-300 ? 0 : row[k] / row[i]));
  }

  // Lawson–Hanson active-set NNLS on the normal equations: min ||Xb − y||², b >= 0,
  // given AtA = XᵀX and Aty = Xᵀy.
  function lawsonHanson(AtA, Aty) {
    const k = Aty.length;
    let x = new Array(k).fill(0);
    const P = new Array(k).fill(false);
    const scale = Math.max(1e-300, ...Aty.map(Math.abs), ...AtA.map((r, i) => Math.abs(r[i])));
    const tol = 1e-10 * scale;
    const grad = () => Aty.map((v, i) => v - AtA[i].reduce((s, a, j) => s + a * x[j], 0));
    // Variables that failed to enter (numerically degenerate); cleared after any progress.
    const blocked = new Array(k).fill(false);
    let w = grad();
    for (let outer = 0; outer < 4 * k + 10; outer++) {
      // Enter the variable whose gradient most wants to increase.
      let t = -1;
      let best = tol;
      for (let j = 0; j < k; j++) if (!P[j] && !blocked[j] && w[j] > best) { best = w[j]; t = j; }
      if (t < 0) break;
      P[t] = true;
      for (let inner = 0; inner < 4 * k + 10; inner++) {
        const idx = [];
        for (let j = 0; j < k; j++) if (P[j]) idx.push(j);
        // Unconstrained least squares on the passive set (tiny ridge for collinear columns).
        const sub = solve(idx.map((i) => idx.map((j) => AtA[i][j] + (i === j ? 1e-12 * scale : 0))), idx.map((i) => Aty[i]));
        const s = new Array(k).fill(0);
        idx.forEach((j, q) => { s[j] = sub[q]; });
        if (idx.every((j) => s[j] > 0)) { x = s; break; }
        // Otherwise step from x toward s until the first passive variable hits zero.
        let alpha = 1;
        for (const j of idx) {
          if (s[j] > 0) continue;
          const den = x[j] - s[j];
          alpha = Math.min(alpha, den > 0 ? x[j] / den : 0);
        }
        for (let j = 0; j < k; j++) x[j] += alpha * (s[j] - x[j]);
        for (const j of idx) if (x[j] <= tol) { P[j] = false; x[j] = 0; }
      }
      if (P[t]) blocked.fill(false);
      else blocked[t] = true;
      w = grad();
    }
    return x.map((v) => (v > 0 ? v : 0));
  }

  /** Non-negative least squares: argmin ||X b − y||² s.t. b >= 0. X is rows × cols. */
  function nnls(X, y) {
    const k = X.length ? X[0].length : 0;
    // Scale columns to unit norm so views (thousands) and days (~1) are comparable.
    const norm = new Array(k).fill(0);
    for (const row of X) for (let j = 0; j < k; j++) norm[j] += row[j] * row[j];
    const act = [];
    for (let j = 0; j < k; j++) if (norm[j] > 0) { norm[j] = Math.sqrt(norm[j]); act.push(j); }
    const out = new Array(k).fill(0);
    if (!act.length) return out;
    const AtA = act.map(() => act.map(() => 0));
    const Aty = act.map(() => 0);
    X.forEach((row, r) => {
      act.forEach((i, a) => {
        const xi = row[i] / norm[i];
        Aty[a] += xi * y[r];
        for (let b = 0; b < act.length; b++) AtA[a][b] += xi * (row[act[b]] / norm[act[b]]);
      });
    });
    const z = lawsonHanson(AtA, Aty);
    act.forEach((j, a) => { out[j] = z[a] / norm[j]; });
    return out;
  }

  // Follower gains between sorted, de-duplicated [t, followers] observations,
  // thinned so consecutive points are >= 1 h apart; pairs more than 7 days apart are skipped, and so
  // are pairs read from two of your accounts (the optional third value is the account's X user id).
  function followerIntervals(followerLog) {
    const byT = new Map();
    for (const p of followerLog || []) {
      if (!Array.isArray(p)) continue;
      const t = num(p[0]);
      const f = num(p[1]);
      if (t != null && f != null) byT.set(t, [t, f, p[2] || null]);
    }
    const pts = [...byT.values()].sort((a, b) => a[0] - b[0]);
    const out = [];
    let a = pts[0];
    for (let i = 1; i < pts.length; i++) {
      const b = pts[i];
      const dt = b[0] - a[0];
      const switched = a[2] && b[2] && a[2] !== b[2];
      if (dt < HOUR && !switched) continue; // too close: wait for a later observation
      if (dt <= 7 * DAY && !switched) out.push({ t1: a[0], t2: b[0], gain: b[1] - a[1] });
      a = b;
    }
    return out;
  }

  function prepPosts(list, now, colOf) {
    const out = [];
    for (const p of list || []) {
      if (!p) continue;
      const c = num(p.c);
      const v = num(p.v);
      if (c == null || !(v > 0)) continue;
      const o = num(p.o);
      const seenAt = o != null ? Math.min(o, now) : now;
      if (!(seenAt > c)) continue;
      const col = colOf(p);
      if (col < 0) continue;
      out.push({ c, V: v / Math.max(MIN_SEEN, G(seenAt - c)), col });
    }
    return out.sort((a, b) => a.c - b.c);
  }

  // Views each column collected inside each interval.
  function* exposureRows(posts, intervals, nCols) {
    const rows = intervals.map(() => new Array(nCols).fill(0));
    let lo = 0;
    for (const [k, { t1, t2 }] of intervals.entries()) {
      if (k % 50 === 49) yield;
      while (lo < posts.length && posts[lo].c <= t1 - WINDOW) lo++;
      for (let i = lo; i < posts.length && posts[i].c < t2; i++) {
        const p = posts[i];
        rows[k][p.col] += p.V * (G(t2 - p.c) - G(t1 - p.c));
      }
    }
    return rows;
  }

  /**
   * Which views turn into followers: followers per 1000 views by post type, plus baseline growth.
   * A generator, for a page to do it a little at a time (U.finish).
   */
  function* followerSteps({ followerLog, replies, ownPosts, now = Date.now() } = {}) {
    const intervals = followerIntervals(followerLog);
    const nicheCol = (p) => (p.niche === 1 || p.niche === true ? 0 : p.niche === 0 || p.niche === false ? 1 : 2);
    // Columns: 0 niche replies, 1 off-niche replies, 2 unknown-niche replies, 3 own posts.
    const prepared = prepPosts(replies, now, nicheCol);
    yield;
    const posts = [...prepared, ...prepPosts(ownPosts, now, () => 3)].sort((a, b) => a.c - b.c);
    yield;
    const rows = yield* exposureRows(posts, intervals, 4);
    const y = intervals.map((iv) => iv.gain);
    const days = intervals.map((iv) => (iv.t2 - iv.t1) / DAY);

    const colTotal = (j) => rows.reduce((s, r) => s + r[j], 0);
    const exp = [0, 1, 2, 3].map(colTotal);
    const replyViews = exp[0] + exp[1] + exp[2];
    const gainedTotal = y.reduce((s, g) => s + g, 0);
    const result = {
      method: 'insufficient',
      intervals: intervals.length,
      replyViews: Math.round(replyViews),
      gainedTotal,
      perK: null,
      perKNiche: null,
      perKOff: null,
      ownPerK: null,
      baselinePerDay: null,
      suggestedNicheBoost: null,
    };
    // The split fit has 5 coefficients: wait for comfortably more intervals than
    // that, and enough reply views for the rates to mean anything.
    if (intervals.length < 8 || replyViews < 2000) return result;

    yield;
    // Split fit: niche / off / unknown replies, own posts, baseline per day (±).
    const b = nnls(rows.map((r, i) => [r[0], r[1], r[2], r[3], days[i], -days[i]]), y);
    yield;
    // Pooled fit: all replies in one column, for the overall rate.
    const bp = nnls(rows.map((r, i) => [r[0] + r[1] + r[2], r[3], days[i], -days[i]]), y);
    // A rate per 1000 views is only reported with at least 1000 such views behind it.
    const perK = (coef, exposure) => (exposure >= 1000 ? coef * 1000 : null);

    result.method = 'fitted';
    result.perK = perK(bp[0], replyViews);
    result.perKNiche = perK(b[0], exp[0]);
    result.perKOff = perK(b[1], exp[1]);
    result.ownPerK = perK(b[3], exp[3]);
    result.baselinePerDay = b[4] - b[5];
    // Never below ×1 (a boost, not a penalty); capped at ×4 because the ratio of
    // two noisy rates can be extreme.
    result.suggestedNicheBoost = result.perKNiche > 0 && result.perKOff > 0
      ? U.clamp(result.perKNiche / result.perKOff, 1, 4)
      : null;
    return result;
  }
  const followerAttribution = (opts) => U.finish(followerSteps(opts));

  // ------------------------------------------------------- reply targets --

  const TIER_POINTS = { lab: 3, research: 2.5, ai: 1.2 };
  const HANDLE_RE = /^[A-Za-z0-9_]{1,15}$/;

  /** 1 when an author's audience suits you; less when replies there go unseen (too big) or nobody's there (too small). */
  function sizeFit(followers, myFollowers) {
    if (!(followers > 0)) return 0.5; // unknown size: neutral
    // Full fit from 30× to 3000× your followers (at least 1k–100k). Outside that,
    // lose 0.5 per decade below (floor 0.2) or 0.35 per decade above (floor 0.3).
    const lo = Math.max(1000, 30 * (myFollowers || 0));
    const hi = Math.max(100000, 3000 * (myFollowers || 0));
    if (followers < lo) return Math.max(0.2, 1 - 0.5 * Math.log10(lo / followers));
    if (followers > hi) return Math.max(0.3, 1 - 0.35 * Math.log10(followers / hi));
    return 1;
  }

  // Hand-picked weights. Most points: tier up to 3 (AI and research topic only), topic share up to 2,
  // conversations 1.5, reply-backs 3, audience size 1.5, favorite 3.
  // `a` may be {} (a favorite never seen): every term then takes its "nothing known" value.
  function targetScore(a, favorite, myFollowers, useTiers = true) {
    // Smoothed so one lucky post doesn't make a topical author.
    const topicShare = ((a.nTopic || 0) + 0.5) / ((a.n || 0) + 1);
    return (useTiers ? TIER_POINTS[a.tier] || 0 : 0) + 2 * topicShare + 0.5 * Math.min((a.convos || []).length, 3) +
      1.5 * Math.min((a.replyBacks || []).length, 2) + 1.5 * sizeFit(a.followers, myFollowers) + (favorite ? 3 : 0);
  }

  /**
   * Accounts worth a custom timeline: authors who mostly post on your topic (your niche
   * keywords, or the AI and research classifier when it is on), anyone who answered your
   * replies and, with `useTiers` (the AI and research topic on), people whose bio places
   * them at an AI lab or in research. Ranked toward those who answer their repliers (or
   * answered you) and whose audience size suits you. Favorites always make the list:
   * they get their slots first (all of them, even past `limit`), the best of the rest
   * fill what is left.
   */
  function replyTargets(authorStats, { myFollowers = 0, myHandle = '', favorites = [], ignored = [], limit = 60, useTiers = true } = {}) {
    const fav = new Set(favorites.map((h) => h.toLowerCase()));
    const ign = new Set(ignored.map((h) => h.toLowerCase()));
    const meL = String(myHandle).toLowerCase();
    const out = [];
    const listed = new Set();
    for (const [key, a] of Object.entries(authorStats || {})) {
      if (!a || key === meL || ign.has(key) || !HANDLE_RE.test(a.handle || key)) continue;
      const n = a.n || 0;
      const convos = (a.convos || []).length;
      const replyBacks = (a.replyBacks || []).length;
      const favorite = fav.has(key);
      const tierPts = useTiers ? TIER_POINTS[a.tier] || 0 : 0;
      const topical = n >= 3 && (a.nTopic || 0) / n >= 0.5;
      if (!favorite && !replyBacks && !tierPts && !topical) continue;
      const score = targetScore(a, favorite, myFollowers, useTiers);
      listed.add(key);
      out.push({
        handle: a.handle || key, name: a.name || null, followers: a.followers ?? null,
        tier: (useTiers && a.tier) || null, tierLabel: (useTiers && a.tierLabel) || null,
        n, topicShare: n ? (a.nTopic || 0) / n : null, convos, replyBacks, favorite, score,
      });
    }
    for (const h of favorites) {
      const key = h.toLowerCase();
      if (listed.has(key) || key === meL || ign.has(key) || !HANDLE_RE.test(h)) continue;
      listed.add(key);
      out.push({ handle: h, name: null, followers: null, tier: null, tierLabel: null, n: 0, topicShare: null, convos: 0, replyBacks: 0, favorite: true, score: targetScore({}, true, myFollowers, useTiers) });
    }
    out.sort((x, y) => y.score - x.score);
    let room = limit - out.filter((t) => t.favorite).length; // slots left after the favorites
    return out.filter((t) => t.favorite || room-- > 0);
  }

  /** X "Latest" searches showing only these accounts' own posts, split to stay under X's query length limit. */
  function timelineSearches(handles, maxLen = 450) {
    const query = (hs) => `(${hs.map((h) => 'from:' + h).join(' OR ')}) -filter:replies`;
    const groups = [];
    let cur = [];
    for (const h of handles.filter((x) => HANDLE_RE.test(x))) {
      if (cur.length && query([...cur, h]).length > maxLen) {
        groups.push(cur);
        cur = [];
      }
      cur.push(h);
    }
    if (cur.length) groups.push(cur);
    return groups.map((hs) => ({ handles: hs, query: query(hs), url: 'https://x.com/search?q=' + encodeURIComponent(query(hs)) + '&f=live' }));
  }

  NS.coach = { styleOf, styleReport, timingReport, authorSchedule, followerAttribution, followerSteps, windowLabel, nnls, replyTargets, timelineSearches };
  if (typeof module === 'object' && module.exports) module.exports = NS.coach;
})(typeof globalThis !== 'undefined' ? globalThis : this);
