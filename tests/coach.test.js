const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const C = require('../src/shared/coach.js');

const MIN = 60000;
const H = 60 * MIN;
const D = 24 * H;
const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);

// Deterministic pseudo-random numbers.
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} vs ${b} (±${tol})`);
const byLabel = (groups, label) => groups.find((g) => g.label === label);
const dim = (report, key) => report.find((d) => d.key === key);

test('styleOf extracts style features', () => {
  const s = C.styleOf('@alice @bob_2 Great point! Have you tried this? 🚀 https://t.co/xyz\nSecond line #growth #buildinpublic');
  assert.equal(s.question, 1);
  assert.equal(s.link, 1);
  assert.equal(s.emoji, 1);
  assert.equal(s.media, 0);
  assert.equal(s.lines, 2);
  assert.equal(s.hashtags, 2);
  const body = 'Great point! Have you tried this? 🚀 \nSecond line #growth #buildinpublic';
  assert.equal(s.len, [...body].length, 'mentions and URL excluded, emoji counts once');

  const plain = C.styleOf('Agreed.', { hasMedia: true, urlCount: 1 });
  assert.deepEqual(plain, { len: 7, question: 0, link: 1, emoji: 0, media: 1, lines: 1, hashtags: 0 });
  assert.deepEqual(C.styleOf(''), { len: 0, question: 0, link: 0, emoji: 0, media: 0, lines: 0, hashtags: 0 });
  assert.equal(C.styleOf('Is this good? https://x.com/a?b=1').question, 1);
  assert.equal(C.styleOf('see https://x.com/a?b=1').question, 0, 'a ? inside a URL is not a question');
  assert.equal(C.styleOf('C# and A#b are not hashtags').hashtags, 0);
  assert.equal(C.styleOf('mid @mention stays').len, 'mid @mention stays'.length);
});

// Planted log: replies with images do 2× better, questions do 1.5× better.
function styleEntries(n = 400, seed = 3) {
  const rand = rng(seed);
  const out = [];
  for (let i = 0; i < n; i++) {
    const media = rand() < 0.4 ? 1 : 0;
    const question = rand() < 0.3 ? 1 : 0;
    const len = Math.floor(rand() * 300);
    const r = (media ? Math.log(2) : 0) + (question ? Math.log(1.5) : 0) + (rand() - 0.5) * 0.4 - 1;
    out.push({
      createdAt: NOW - i * H,
      style: { len, question, link: 0, emoji: rand() < 0.5 ? 1 : 0, media, lines: 1, hashtags: 0 },
      parentAgeMin: rand() * 300,
      r,
    });
  }
  return out;
}

test('styleReport recovers planted style effects relative to each other', () => {
  const rep = C.styleReport(styleEntries(), (e) => e.r);
  assert.deepEqual(rep.map((d) => d.key), ['length', 'question', 'media', 'link', 'emoji', 'speed']);
  assert.deepEqual(rep.map((d) => d.label), ['Reply length', 'Asks a question', 'Image or video', 'Contains a link', 'Uses emoji', 'How fast you replied']);
  const media = dim(rep, 'media').groups;
  near(byLabel(media, 'Yes').ratio / byLabel(media, 'No').ratio, 2, 0.15, 'media yes/no');
  assert.ok(byLabel(media, 'Yes').ratio > 1 && byLabel(media, 'No').ratio < 1);
  const q = dim(rep, 'question').groups;
  near(byLabel(q, 'Yes').ratio / byLabel(q, 'No').ratio, 1.5, 0.15, 'question yes/no');
  const emoji = dim(rep, 'emoji').groups;
  near(byLabel(emoji, 'Yes').ratio / byLabel(emoji, 'No').ratio, 1, 0.2, 'emoji has no effect');
  // Every reply has link = 0, so only the 'No' group exists and it is the average.
  assert.deepEqual(dim(rep, 'link').groups.map((g) => g.label), ['No']);
  near(dim(rep, 'link').groups[0].ratio, 1, 1e-9);
  assert.deepEqual(dim(rep, 'length').groups.map((g) => g.label), ['< 60 chars', '60–140', '140–220', '220+']);
  assert.deepEqual(dim(rep, 'speed').groups.map((g) => g.label), ['< 10 min', '10–30 min', '30–120 min', '2 h+']);
  const total = dim(rep, 'length').groups.reduce((s, g) => s + g.n, 0);
  assert.equal(total, 400);
});

test('styleReport: ratios are relative to the mean and pulled to 1; no ratio under 5 replies', () => {
  const mk = (len, r, views, extra = {}) => ({
    createdAt: NOW, style: { len, question: 0, link: 0, emoji: 0, media: 0 }, metrics: { views }, r, ...extra,
  });
  const entries = [
    ...[10, 20, 30, 40, 50].map((len, i) => mk(len, Math.log(2), 100 + i)),
    ...[100, 110, 120, 130, 135].map((len) => mk(len, 0, 50)),
    mk(250, 0, 80), // one reply over 220 characters: no ratio
    mk(15, null, 900), // no residual: ignored everywhere
    { createdAt: NOW, r: 0, parentAgeMin: 5 }, // no style: only counts for speed
  ];
  const rep = C.styleReport(entries, (e) => e.r);
  const len = dim(rep, 'length').groups;
  const m = (5 * Math.log(2)) / 12; // mean over the 12 entries that have a residual
  // Five replies keep half of the measured effect.
  near(byLabel(len, '< 60 chars').ratio, Math.exp((Math.log(2) - m) / 2), 1e-12);
  near(byLabel(len, '60–140').ratio, Math.exp(-m / 2), 1e-12);
  assert.equal(byLabel(len, '< 60 chars').n, 5);
  assert.equal(byLabel(len, '< 60 chars').medianViews, 102);
  assert.deepEqual(byLabel(len, '220+'), { label: '220+', n: 1, medianViews: 80, ratio: null });
  assert.equal(byLabel(len, '140–220'), undefined, 'empty groups omitted');
  const speed = dim(rep, 'speed').groups;
  assert.deepEqual(speed, [{ label: '< 10 min', n: 1, medianViews: null, ratio: null }]);
  assert.deepEqual(C.styleReport([], (e) => e.r).map((d) => d.groups.length), [0, 0, 0, 0, 0, 0]);
});

test('styleReport: one viral reply does not make its group look good', () => {
  const mk = (question, r) => ({ createdAt: NOW, style: { len: 80, question, link: 0, emoji: 0, media: 0 }, r });
  const plain = Array.from({ length: 40 }, () => mk(0, 0));
  const asks = [...Array.from({ length: 9 }, () => mk(1, 0)), mk(1, Math.log(3000))];
  const yes = byLabel(dim(C.styleReport([...plain, ...asks], (e) => e.r), 'question').groups, 'Yes');
  assert.ok(yes.ratio > 1 && yes.ratio < 1.2, `×${yes.ratio}`);
});

test('styleReport compares median views for reply speed, not the model\'s error', () => {
  const entries = [];
  for (let i = 0; i < 20; i++) {
    // Early replies do 4× better, but the model expected even more from them.
    entries.push({ createdAt: NOW, parentAgeMin: 5, metrics: { views: 400 }, r: -1 });
    entries.push({ createdAt: NOW, parentAgeMin: 300, metrics: { views: 100 }, r: 1 });
  }
  const speed = dim(C.styleReport(entries, (e) => e.r), 'speed');
  assert.equal(speed.raw, true);
  assert.ok(byLabel(speed.groups, '< 10 min').ratio > 1.2);
  assert.ok(byLabel(speed.groups, '2 h+').ratio < 0.8);
  assert.equal(byLabel(speed.groups, '< 10 min').medianViews, 400);
});

test('timingReport buckets by local time and recovers planted windows', () => {
  // UTC-5 (Date#getTimezoneOffset() = 300). Replies 9pm–midnight local do 2× better.
  const tz = 300;
  const rand = rng(11);
  const entries = [];
  for (let i = 0; i < 24 * 7 * 4; i++) {
    const t = Date.UTC(2026, 8, 7, 0, 30) + i * H; // Mon 7 Sep 2026, 00:30 UTC onward
    const localHour = new Date(t - tz * MIN).getUTCHours();
    entries.push({ createdAt: t, r: (localHour >= 21 ? Math.log(2) : 0) + (rand() - 0.5) * 0.2 });
  }
  const rep = C.timingReport(entries, (e) => e.r, tz);
  assert.deepEqual(rep.byHour.map((g) => g.label), ['12–3am', '3–6am', '6–9am', '9am–12pm', '12–3pm', '3–6pm', '6–9pm', '9pm–12am']);
  assert.deepEqual(rep.byDay.map((g) => g.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  const late = byLabel(rep.byHour, '9pm–12am');
  const other = byLabel(rep.byHour, '12–3pm');
  near(late.ratio / other.ratio, 2, 0.1, 'late vs afternoon');
  assert.equal(late.n, 3 * 7 * 4);
  for (const d of rep.byDay) near(d.ratio, 1, 0.1, d.label);
  assert.equal(rep.byDay.reduce((s, d) => s + d.n, 0), entries.length);
});

test('timingReport converts UTC to local hour and weekday', () => {
  // Tuesday 02:00 UTC is Monday 9pm in UTC-5 and Tuesday 7:30am in UTC+5:30.
  const t = Date.UTC(2026, 9, 20, 2, 0);
  const five = [0, 1, 2, 3, 4];
  const entries = five.map((i) => ({ createdAt: t + i * MIN, r: 1 }));
  entries.push(...five.map((i) => ({ createdAt: t + 12 * H + i * MIN, r: 0 })));
  const west = C.timingReport(entries, (e) => e.r, 300);
  assert.equal(byLabel(west.byHour, '9pm–12am').n, 5);
  assert.equal(byLabel(west.byDay, 'Mon').n, 5);
  assert.equal(byLabel(west.byDay, 'Tue').n, 5);
  near(byLabel(west.byHour, '9pm–12am').ratio, Math.exp(0.25), 1e-12);
  near(byLabel(west.byHour, '9am–12pm').ratio, Math.exp(-0.25), 1e-12);
  assert.deepEqual(byLabel(west.byHour, '3–6am'), { label: '3–6am', n: 0, medianViews: null, ratio: null });

  const india = C.timingReport(entries, (e) => e.r, -330);
  assert.equal(byLabel(india.byHour, '6–9am').n, 5);
  assert.equal(byLabel(india.byDay, 'Tue').n, 10);
  const utc = C.timingReport(entries, (e) => e.r, 0);
  assert.equal(byLabel(utc.byHour, '12–3am').n, 5);
  assert.equal(byLabel(utc.byHour, '12–3pm').n, 5);
  // Default: the machine's own time zone.
  const local = C.timingReport(entries, (e) => e.r);
  assert.equal(local.byHour.reduce((s, g) => s + g.n, 0), 10);
});

test('windowLabel formats 3-hour windows', () => {
  assert.deepEqual([0, 3, 6, 9, 12, 15, 18, 21].map((h) => C.windowLabel(h)),
    ['12–3am', '3–6am', '6–9am', '9am–12pm', '12–3pm', '3–6pm', '6–9pm', '9pm–12am']);
  assert.equal(C.windowLabel(23), '11pm–2am');
  assert.equal(C.windowLabel(10), '10am–1pm');
  assert.equal(C.windowLabel(1), '1–4am');
});

test('authorSchedule converts to local time and finds the peak window, wrapping midnight', () => {
  // Posts at 04:00–06:59 UTC = 11pm–2am in UTC-5.
  const s = C.authorSchedule({ 4: 6, 5: 5, 6: 4, 15: 3 }, 300);
  assert.equal(s.n, 18);
  assert.equal(s.histogram.length, 24);
  assert.equal(s.histogram[23], 6);
  assert.equal(s.histogram[0], 5);
  assert.equal(s.histogram[1], 4);
  assert.equal(s.histogram[10], 3);
  assert.equal(s.peak, '11pm–2am');
  assert.equal(s.peakStart, 23);

  const utc = C.authorSchedule({ 9: 3, 10: 3, 11: 3, 20: 2 }, 0);
  assert.equal(utc.peak, '9am–12pm');
  const east = C.authorSchedule({ 9: 3, 10: 3, 11: 3, 20: 2 }, -120); // UTC+2
  assert.equal(east.peak, '11am–2pm');

  // Half-hour zones split counts across two local hours.
  const india = C.authorSchedule({ 0: 10 }, -330);
  assert.equal(india.histogram[5], 5);
  assert.equal(india.histogram[6], 5);
  assert.equal(india.histogram.reduce((a, b) => a + b, 0), 10);

  assert.equal(C.authorSchedule({ 3: 2, 4: 2 }, 0).peak, null, 'needs 5+ posts');
  assert.deepEqual(C.authorSchedule({}, 0), { n: 0, peak: null, peakStart: null, histogram: new Array(24).fill(0) });
  assert.equal(C.authorSchedule(null).n, 0);
  assert.equal(C.authorSchedule({ 30: 5, x: 3, 2: -1 }, 0).n, 0, 'ignores junk');
});

// ---------------------------------------------------------------------------
// Follower attribution on synthetic follower logs.

const G = (age) => (age <= 0 ? 0 : 1 - Math.exp(-age / (360 * MIN)));

function synth({ seed = 1, days = 60, nReplies = 400, nOwn = 30, rates = {}, base = 5, noise = 1 } = {}) {
  const rate = { niche: 3, off: 1, unk: 2, own: 0.5, ...rates };
  const rand = rng(seed);
  const now = NOW;
  const start = now - days * D;
  const replies = [];
  const own = [];
  for (let i = 0; i < nReplies; i++) {
    const u = rand();
    replies.push({
      c: start - 2 * D + rand() * days * D,
      V: Math.round(200 * Math.exp(rand() * 3)),
      niche: u < 0.5 ? 1 : u < 0.9 ? 0 : null,
    });
  }
  for (let i = 0; i < nOwn; i++) own.push({ c: start + rand() * days * D, V: Math.round(1000 * Math.exp(rand() * 2)) });
  const rateOf = (p) => (p.niche === 1 ? rate.niche : p.niche === 0 ? rate.off : rate.unk) / 1000;
  // Followers = start + baseline·days + Σ rate·(views accrued so far).
  const f = (t) => 1000 + (base * (t - start)) / D +
    replies.reduce((s, p) => s + rateOf(p) * p.V * G(t - p.c), 0) +
    own.reduce((s, p) => s + (rate.own / 1000) * p.V * G(t - p.c), 0);
  const followerLog = [];
  for (let t = start; t < now - H; t += (4 + rand() * 8) * H) {
    const obs = [t, Math.round(f(t) + (rand() - 0.5) * 2 * noise)];
    followerLog.push(obs);
    if (rand() < 0.2) followerLog.push([...obs]); // exact duplicate
    if (rand() < 0.2) followerLog.push([t + 5 * MIN, Math.round(f(t + 5 * MIN))]); // too close to count
  }
  // The extension sees the views each post has collected by `now`.
  const seen = (p) => Math.round(p.V * G(now - p.c));
  return {
    now,
    followerLog,
    replies: replies.map((p) => ({ c: p.c, v: seen(p), niche: p.niche })),
    ownPosts: own.map((p) => ({ c: p.c, v: seen(p) })),
  };
}

test('followerAttribution recovers planted follower rates', () => {
  const res = C.followerAttribution(synth());
  assert.equal(res.method, 'fitted');
  assert.ok(res.intervals >= 100, `intervals ${res.intervals}`);
  assert.ok(res.replyViews > 100000);
  near(res.perKNiche, 3, 0.3, 'niche per 1k');
  near(res.perKOff, 1, 0.3, 'off-niche per 1k');
  near(res.ownPerK, 0.5, 0.25, 'own posts per 1k');
  near(res.baselinePerDay, 5, 1, 'baseline per day');
  assert.ok(res.perK > res.perKOff && res.perK < res.perKNiche, 'pooled rate sits between');
  near(res.suggestedNicheBoost, 3, 0.8, 'niche boost');
  assert.ok(res.suggestedNicheBoost >= 1 && res.suggestedNicheBoost <= 4);
  assert.ok(Number.isInteger(res.gainedTotal) && res.gainedTotal > 0);
  assert.deepEqual(JSON.parse(JSON.stringify(res)), res, 'JSON-serialisable');
});

test('followerAttribution is robust across seeds', () => {
  for (const seed of [2, 5, 9]) {
    const res = C.followerAttribution(synth({ seed, rates: { niche: 4, off: 0.5 }, base: 2 }));
    assert.equal(res.method, 'fitted');
    near(res.perKNiche, 4, 0.5, `seed ${seed} niche`);
    near(res.perKOff, 0.5, 0.4, `seed ${seed} off`);
    near(res.baselinePerDay, 2, 1, `seed ${seed} base`);
    assert.equal(res.suggestedNicheBoost === null || res.suggestedNicheBoost <= 4, true);
  }
});

test('followerAttribution returns insufficient on tiny data', () => {
  const tiny = C.followerAttribution({
    followerLog: [[NOW - 3 * D, 100], [NOW - 2 * D, 104], [NOW - D, 109]],
    replies: [{ c: NOW - 2.5 * D, v: 5000, niche: 1 }],
    ownPosts: [],
    now: NOW,
  });
  assert.equal(tiny.method, 'insufficient');
  assert.equal(tiny.intervals, 2);
  assert.equal(tiny.gainedTotal, 9);
  for (const k of ['perK', 'perKNiche', 'perKOff', 'ownPerK', 'baselinePerDay', 'suggestedNicheBoost']) assert.equal(tiny[k], null, k);

  // Plenty of intervals but almost no reply views.
  const few = synth({ nReplies: 3 });
  few.replies = few.replies.map((r) => ({ ...r, v: 100 }));
  assert.equal(C.followerAttribution(few).method, 'insufficient');

  const none = C.followerAttribution({ followerLog: [], replies: [], ownPosts: [] });
  assert.equal(none.method, 'insufficient');
  assert.equal(none.intervals, 0);
  assert.equal(C.followerAttribution().method, 'insufficient');
});

test('followerAttribution skips gaps outside 1 h .. 7 days', () => {
  const log = [[0, 10], [30 * MIN, 11], [2 * H, 12], [2 * H + 8 * D, 30], [2 * H + 9 * D, 31], [2 * H + 9 * D, 31]];
  const res = C.followerAttribution({ followerLog: log, replies: [], ownPosts: [], now: 20 * D });
  // 0 -> 2h (30 min point skipped), 8-day gap dropped, then one 1-day interval.
  assert.equal(res.intervals, 2);
  assert.equal(res.gainedTotal, 3);
});

test('followerAttribution view rates are never negative; the baseline can be', () => {
  // Off-niche replies planted to *lose* followers; baseline is net churn.
  const res = C.followerAttribution(synth({ seed: 4, rates: { niche: 2, off: -3, unk: 0, own: -1 }, base: -4 }));
  assert.equal(res.method, 'fitted');
  for (const k of ['perK', 'perKNiche', 'perKOff', 'ownPerK']) {
    assert.ok(res[k] === null || res[k] >= 0, `${k} = ${res[k]}`);
  }
  assert.ok(res.baselinePerDay < 0, `baseline ${res.baselinePerDay}`);
  assert.equal(res.perKOff, 0);
  assert.equal(res.suggestedNicheBoost, null, 'needs both rates > 0');
});

// Regression: the baseline was fitted >= 0, so organic unfollows were absorbed
// into the per-view rates (niche 1.0 / off 0.5 at -6/day came out ~0.5 / ~0).
test('followerAttribution recovers planted rates whatever the sign of the baseline', () => {
  for (const seed of [1, 2, 5]) {
    for (const base of [5, 0, -6]) {
      const res = C.followerAttribution(synth({ seed, rates: { niche: 1, off: 0.5 }, base }));
      const tag = `seed ${seed} base ${base}`;
      assert.equal(res.method, 'fitted');
      near(res.perKNiche, 1, 0.15, `${tag} niche`);
      near(res.perKOff, 0.5, 0.15, `${tag} off`);
      near(res.ownPerK, 0.5, 0.2, `${tag} own`);
      near(res.baselinePerDay, base, 1, `${tag} baseline`);
      assert.ok(res.perK > res.perKOff && res.perK < res.perKNiche, `${tag} pooled rate sits between`);
      near(res.suggestedNicheBoost, 2, 0.6, `${tag} niche boost`);
    }
  }
});

test('suggestedNicheBoost is clamped to [1, 4]', () => {
  const low = C.followerAttribution(synth({ seed: 6, rates: { niche: 1, off: 3 } }));
  assert.equal(low.suggestedNicheBoost, 1);
  const high = C.followerAttribution(synth({ seed: 6, rates: { niche: 9, off: 0.5 } }));
  assert.equal(high.suggestedNicheBoost, 4);
});

// Exact NNLS by enumerating every passive set (fine for a handful of columns).
function bruteNnls(X, y) {
  const k = X[0].length;
  let best = null;
  let bestErr = Infinity;
  for (let mask = 0; mask < 1 << k; mask++) {
    const idx = [];
    for (let j = 0; j < k; j++) if (mask & (1 << j)) idx.push(j);
    const A = idx.map((i) => idx.map((j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
    const b = idx.map((i) => X.reduce((s, r, q) => s + r[i] * y[q], 0));
    // Gaussian elimination.
    const M = A.map((row, i) => [...row, b[i]]);
    let ok = true;
    for (let c = 0; c < idx.length && ok; c++) {
      let p = c;
      for (let r = c + 1; r < idx.length; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      [M[c], M[p]] = [M[p], M[c]];
      if (Math.abs(M[c][c]) < 1e-12) { ok = false; break; }
      for (let r = 0; r < idx.length; r++) {
        if (r === c) continue;
        const f = M[r][c] / M[c][c];
        for (let j = c; j <= idx.length; j++) M[r][j] -= f * M[c][j];
      }
    }
    if (!ok) continue;
    const x = new Array(k).fill(0);
    idx.forEach((j, q) => { x[j] = M[q][idx.length] / M[q][q]; });
    if (x.some((v) => v < 0)) continue;
    const err = X.reduce((s, r, q) => s + (r.reduce((a, v, j) => a + v * x[j], 0) - y[q]) ** 2, 0);
    if (err < bestErr) { bestErr = err; best = x; }
  }
  return { x: best, err: bestErr };
}

test('nnls matches brute-force NNLS on random problems', () => {
  const rand = rng(42);
  const sse = (X, y, x) => X.reduce((s, r, q) => s + (r.reduce((a, v, j) => a + v * x[j], 0) - y[q]) ** 2, 0);
  for (let trial = 0; trial < 200; trial++) {
    const k = 1 + Math.floor(rand() * 5);
    const m = k + 2 + Math.floor(rand() * 20);
    const scale = Array.from({ length: k }, () => 10 ** Math.floor(rand() * 5 - 1));
    const X = Array.from({ length: m }, () => scale.map((s) => rand() * s));
    const y = Array.from({ length: m }, () => (rand() - 0.4) * 50);
    const got = C.nnls(X, y);
    const ref = bruteNnls(X, y);
    assert.ok(got.every((v) => v >= 0), 'non-negative');
    const e = sse(X, y, got);
    assert.ok(e <= ref.err * (1 + 1e-6) + 1e-9, `trial ${trial}: ${e} vs ${ref.err}`);
  }
  assert.deepEqual(C.nnls([[0, 1], [0, 2]], [2, 4]).map((v) => Math.round(v * 1e9) / 1e9), [0, 2], 'zero column');
  assert.deepEqual(C.nnls([], []), []);
});

test('reply targets favour lab/research authors who answer repliers and suit your size', () => {
  const stats = {
    labperson: { handle: 'LabPerson', followers: 20000, tier: 'lab', tierLabel: 'OpenAI', n: 6, nTopic: 5, convos: ['1', '2'] },
    megastar: { handle: 'megastar', followers: 2e8, tier: null, n: 10, nTopic: 1 },
    prof: { handle: 'prof', followers: 9000, tier: 'research', n: 2, nTopic: 1 },
    topical: { handle: 'topical', followers: 5000, tier: null, n: 4, nTopic: 3 },
    answeredme: { handle: 'answeredMe', followers: 300, tier: null, n: 1, nTopic: 0, replyBacks: ['9'] },
    ignoredone: { handle: 'ignoredOne', followers: 20000, tier: 'lab', n: 5, nTopic: 5 },
    demouser: { handle: 'DemoUser', tier: 'research', n: 9, nTopic: 9 },
  };
  const list = C.replyTargets(stats, { myFollowers: 32, myHandle: 'DemoUser', favorites: ['neverSeen'], ignored: ['ignoredone'] });
  const handles = list.map((t) => t.handle);
  assert.equal(handles[0], 'LabPerson');
  assert.ok(!handles.includes('megastar')); // big, but neither researcher nor on-topic
  assert.ok(!handles.includes('ignoredOne') && !handles.includes('DemoUser'));
  for (const h of ['prof', 'topical', 'answeredMe', 'neverSeen']) assert.ok(handles.includes(h), h);
  assert.equal(list.find((t) => t.handle === 'neverSeen').favorite, true);
  assert.equal(list.find((t) => t.handle === 'topical').topicShare, 0.75);
});

test('without the AI and research topic, bio tiers neither list nor rank reply targets', () => {
  const stats = {
    labonly: { handle: 'labOnly', followers: 20000, tier: 'lab', tierLabel: 'OpenAI', n: 1, nTopic: 0 },
    topical: { handle: 'topical', followers: 5000, tier: null, n: 4, nTopic: 3 },
  };
  const list = C.replyTargets(stats, { myFollowers: 500, useTiers: false });
  assert.deepEqual(list.map((t) => t.handle), ['topical']);
  const withTiers = C.replyTargets(stats, { myFollowers: 500 });
  assert.ok(withTiers.some((t) => t.handle === 'labOnly' && t.tier === 'lab'));
});

// Regression: favorites were cut by the limit like anyone else, and a favorite
// with no stats got a literal 3.75 instead of the formula's 4.75.
test('favorites always make the reply-target list and are scored by the same formula', () => {
  const stats = {};
  for (let i = 0; i < 70; i++) stats['lab' + i] = { handle: 'lab' + i, tier: 'lab' }; // 3 + 1 + 0.75 = 4.75 each
  stats.tiny = { handle: 'tiny', followers: 5, n: 10, nTopic: 0 }; // only listed as a favorite, scores ~3.4
  const list = C.replyTargets(stats, { favorites: ['bob', 'alice', 'tiny'], limit: 60 });
  assert.equal(list.length, 60);
  const handles = list.map((t) => t.handle);
  for (const h of ['bob', 'alice', 'tiny']) assert.ok(handles.includes(h), h);
  assert.equal(handles.filter((h) => h.startsWith('lab')).length, 57);
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].score >= list[i].score, 'sorted by score');
  // Nothing known: 2 × topic-share prior 0.5 + 1.5 × sizeFit(unknown) 0.5 + 3 favorite.
  assert.equal(list.find((t) => t.handle === 'bob').score, 4.75);
  // ...the same as a favorite whose stats entry is empty.
  const pair = C.replyTargets({ carol: { handle: 'carol' } }, { myFollowers: 500, favorites: ['carol', 'dave'] });
  assert.equal(pair.find((t) => t.handle === 'dave').score, pair.find((t) => t.handle === 'carol').score);
  // More favorites than the limit: every favorite is still listed.
  assert.deepEqual(C.replyTargets(stats, { favorites: ['x1', 'x2', 'x3'], limit: 2 }).map((t) => t.handle).sort(), ['x1', 'x2', 'x3']);
  // Without favorites the limit still applies.
  assert.equal(C.replyTargets(stats, { limit: 60 }).length, 60);
});

test('timeline searches split handles to keep each query short', () => {
  const handles = Array.from({ length: 40 }, (_, i) => `researcher_${i}`);
  const s = C.timelineSearches([...handles, 'bad handle!']);
  assert.ok(s.length > 1);
  assert.deepEqual(s.flatMap((x) => x.handles), handles);
  for (const x of s) {
    assert.ok(x.query.length <= 450);
    assert.ok(x.query.endsWith('-filter:replies'));
    assert.ok(x.url.startsWith('https://x.com/search?q=') && x.url.endsWith('&f=live'));
  }
  assert.equal(new URL(s[0].url).searchParams.get('q'), s[0].query);
});
