// Relevance model: learns what kind of posts you want to reply to.
//
// Bernoulli naive-Bayes style "token lift". For every token we keep document
// frequencies (how many posts contained it) in three classes:
//   pos – posts you replied to or thumbs-upped
//   neg – posts you thumbs-downed
//   bg  – a background sample of posts you scrolled past (weak negatives)
// The "not wanted" reference mixes neg and bg, with bg down-weighted by β
// because scrolling past a post is much weaker evidence than a thumbs-down:
//
//   P(t | pos) = (pos + α) / (nPos + 2α)
//   P(t | ref) = (neg + β·bg + α) / (nNeg + β·nBg + 2α)
//   lift(t)    = ln P(t | pos) − ln P(t | ref)
//
// A post's lift is the mean lift of its known tokens plus a small per-author
// term. It is scaled by a confidence that grows with the amount of data and
// turned into a bounded multiplier for the reply score.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const ALPHA = 0.5; // additive smoothing
  const BETA = 0.25; // weight of a scrolled-past post relative to a thumbs-down
  const MAX_TOKENS = 40;
  const MAX_TOKEN_LEN = 40;
  const MAX_AUTHORS = 5000;
  const EPS = 1e-9;
  const COUNT_KEY = { pos: 'nPos', neg: 'nNeg', bg: 'nBg' };

  const STOPWORDS = new Set((
    'the and this that with you your yours for are was were have has had having just like what when ' +
    'where which while will would could should about they their theirs them themselves from been being ' +
    'more most some than then there these those into onto only also very much many can cant can\'t not ' +
    'but all any our ours out get gets got getting one how who whom whose why its it\'s itself i\'m ' +
    'i\'ve i\'ll i\'d ive dont don\'t doesnt doesn\'t didnt didn\'t isnt isn\'t arent aren\'t ' +
    'wasnt wasn\'t werent weren\'t wont won\'t wouldnt wouldn\'t couldnt couldn\'t shouldnt shouldn\'t ' +
    'havent haven\'t hasnt hasn\'t youre you\'re you\'ve you\'ll theyre they\'re we\'re we\'ve ' +
    'gonna wanna gotta really people today tonight tomorrow yesterday yes yeah yep nope lol lmao omg ' +
    'haha hahaha thing things something anything nothing everything someone anyone everyone nobody ' +
    'every each other others another same such own here over under again still even ever never always ' +
    'now off too did does doing done make makes made know knew think thought see seen say said says ' +
    'going want wants need needs way well good new time times year years day days back first last let ' +
    'lets may might must shall she her hers him his himself herself myself yourself ourselves because ' +
    'since until after before though although both either neither whether via per etc okay sure maybe ' +
    'actually literally basically probably pretty quite rather lot lots bit big little right take come ' +
    'came coming taking giving looking saying seeing thinking trying give look use used using thanks thank please amp http https www com'
  ).split(/\s+/));

  const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/giu;
  const MENTION_RE = /(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_]+/gu;
  // Hashtag | cashtag | word (letters/digits with inner ' - _).
  const TOKEN_RE = /#[\p{L}\p{M}\p{N}_]+|\$[a-z][a-z0-9_]*|[\p{L}\p{M}\p{N}]+(?:['_-][\p{L}\p{M}\p{N}]+)*/gu;

  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const get = (o, k) => (o && own(o, k) ? o[k] : 0);
  const letters = (s) => (s.match(/\p{L}/gu) || []).length;
  const handleKey = (h) => (h ? String(h).replace(/^@/, '').toLowerCase() : '');

  /** Unique lowercase tokens of a post (at most 40). */
  function tokenize(text) {
    if (text == null) return [];
    let s = String(text).normalize('NFKC').replace(/[‘’ʼ′＇]/g, "'").toLowerCase();
    s = s.replace(URL_RE, ' ').replace(MENTION_RE, '$1 ');
    const out = [];
    const seen = new Set();
    for (const m of s.matchAll(TOKEN_RE)) {
      let t = m[0];
      if (t.length > MAX_TOKEN_LEN) continue;
      if (t[0] === '#') {
        if (t.length < 3 || !/\p{L}/u.test(t)) continue;
      } else if (t[0] !== '$') {
        t = t.replace(/'s$/, ''); // possessive: "founder's" -> "founder"
        if (letters(t) < 3 || STOPWORDS.has(t)) continue;
      }
      if (seen.has(t) || t === '__proto__') continue;
      seen.add(t);
      out.push(t);
      if (out.length >= MAX_TOKENS) break;
    }
    return out;
  }

  function empty() {
    return { v: 1, pos: {}, neg: {}, bg: {}, nPos: 0, nNeg: 0, nBg: 0, authors: {} };
  }

  // Repair missing fields in place (old or hand-edited storage).
  function ensure(model) {
    for (const k of ['pos', 'neg', 'bg', 'authors']) {
      if (!model[k] || typeof model[k] !== 'object' || Array.isArray(model[k])) model[k] = {};
    }
    for (const k of ['nPos', 'nNeg', 'nBg']) if (!Number.isFinite(model[k])) model[k] = 0;
    if (!model.v) model.v = 1;
    return model;
  }

  /** Count one post (document frequency) into class `kind`. Mutates and returns model. */
  function add(model, tokens, kind, handle, weight = 1) {
    model = model || empty();
    if (!own(COUNT_KEY, kind) || !(weight > 0)) return model;
    ensure(model);
    const map = model[kind];
    for (const t of new Set(tokens || [])) {
      if (t && t !== '__proto__') map[t] = get(map, t) + weight;
    }
    model[COUNT_KEY[kind]] += weight;
    const h = handleKey(handle);
    if (h && kind !== 'bg' && h !== '__proto__') {
      const a = own(model.authors, h) && Array.isArray(model.authors[h]) ? model.authors[h] : [0, 0];
      a[kind === 'pos' ? 0 : 1] += weight;
      model.authors[h] = a;
    }
    return model;
  }

  /** Undo add(): subtracts, floors at 0 and deletes empty entries. Mutates and returns model. */
  function remove(model, tokens, kind, handle, weight = 1) {
    if (!model || !own(COUNT_KEY, kind) || !(weight > 0)) return model;
    ensure(model);
    const map = model[kind];
    for (const t of new Set(tokens || [])) {
      if (!own(map, t)) continue;
      const v = map[t] - weight;
      if (v > EPS) map[t] = v;
      else delete map[t];
    }
    const nk = COUNT_KEY[kind];
    model[nk] = model[nk] - weight > EPS ? model[nk] - weight : 0;
    const h = handleKey(handle);
    if (h && kind !== 'bg' && own(model.authors, h) && Array.isArray(model.authors[h])) {
      const a = model.authors[h];
      const i = kind === 'pos' ? 0 : 1;
      a[i] = a[i] - weight > EPS ? a[i] - weight : 0;
      if (!(a[0] > EPS) && !(a[1] > EPS)) delete model.authors[h];
    }
    return model;
  }

  /** The words and authors over the limits, { words, handles }: they are kept bounded. */
  function excess(model, maxVocab = 15000) {
    const out = { words: [], handles: [] };
    ensure(model);
    const vocab = new Set([...Object.keys(model.pos), ...Object.keys(model.neg), ...Object.keys(model.bg)]);
    if (vocab.size > maxVocab) {
      // Drop rare tokens first; tokens seen in 2+ positives only once all others are gone.
      const rows = [...vocab].map((t) => {
        const p = get(model.pos, t);
        return [t, p >= 2 ? 1 : 0, p + get(model.neg, t) + get(model.bg, t)];
      });
      rows.sort((a, b) => a[1] - b[1] || a[2] - b[2] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      out.words = rows.slice(0, vocab.size - Math.max(0, maxVocab)).map((r) => r[0]);
    }
    const handles = Object.keys(model.authors);
    if (handles.length > MAX_AUTHORS) {
      const total = (h) => {
        const a = model.authors[h];
        return Array.isArray(a) ? (a[0] || 0) + (a[1] || 0) : 0;
      };
      handles.sort((x, y) => total(x) - total(y) || (x < y ? -1 : x > y ? 1 : 0));
      out.handles = handles.slice(0, handles.length - MAX_AUTHORS);
    }
    return out;
  }

  /** Drop words and authors from the model. Mutates and returns it. */
  function drop(model, { words, handles }) {
    ensure(model);
    for (const t of words) for (const cls of ['pos', 'neg', 'bg']) delete model[cls][t];
    for (const h of handles) delete model.authors[h];
    return model;
  }

  /** Keep the vocabulary and author table bounded. Mutates and returns model. */
  const prune = (model, maxVocab) => (model ? drop(model, excess(model, maxVocab)) : model);

  // Lift of one token, or null when it has been seen fewer than 2 times overall.
  function tokenLift(model, t, nPos, nRef) {
    const p = get(model.pos, t);
    const n = get(model.neg, t);
    const b = get(model.bg, t);
    if (p + n + b < 2) return null;
    return Math.log((p + ALPHA) / (nPos + 2 * ALPHA)) - Math.log((n + BETA * b + ALPHA) / (nRef + 2 * ALPHA));
  }

  const refCount = (model) => (model.nNeg || 0) + BETA * (model.nBg || 0);

  /** Public single-token lift (null if the token is too rare). */
  function lift(model, token) {
    if (!model || !model.pos) return null;
    return tokenLift(model, token, model.nPos || 0, refCount(model));
  }

  /** How much this post looks like the ones you reply to. mult is a score multiplier in [e^-1, e^0.5]. */
  function score(model, tokens, handle) {
    const none = { logLift: 0, confidence: 0, mult: 1, top: [] };
    if (!model || typeof model !== 'object' || !model.pos) return none;
    const nPos = model.nPos || 0;
    const nRef = refCount(model);

    let sum = 0;
    let k = 0;
    const lifts = [];
    for (const t of new Set(tokens || [])) {
      const l = tokenLift(model, t, nPos, nRef);
      if (l == null) continue;
      sum += l;
      k++;
      if (l > 0) lifts.push({ token: t, lift: l });
    }
    const tokenPart = k ? sum / k : 0;

    // Author term: half the log odds of replied vs thumbs-downed, +1 smoothed.
    const h = handleKey(handle);
    const a = h && model.authors && own(model.authors, h) && Array.isArray(model.authors[h]) ? model.authors[h] : null;
    const authorPart = a ? U.clamp(0.5 * Math.log(((a[0] || 0) + 1) / ((a[1] || 0) + 1)), -1, 1) : 0;

    // Full confidence once there are ~15 positives and ~15 reference posts.
    const confidence = Math.min(1, nPos / 15) * Math.min(1, nRef / 15);
    const logLift = tokenPart + authorPart;
    // 0.6 damps the lift, so at full confidence the boost caps out at a lift of
    // ~0.83 and the cut at ~-1.67. Asymmetric bounds: a strong mismatch can cut
    // the score more (x0.37) than a match boosts it (x1.65).
    const mult = Math.exp(U.clamp(0.6 * logLift * confidence, -1.0, 0.5));
    lifts.sort((x, y) => y.lift - x.lift);
    return { logLift, confidence, mult, top: lifts.slice(0, 3) };
  }

  // Crude plural folding so 'startup' and 'startups' collapse into one suggestion.
  function stem(w) {
    if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
    if (/(?:s|x|z|ch|sh)es$/.test(w) && w.length > 4) return w.slice(0, -2);
    if (w.length > 3 && /[^s]s$/.test(w)) return w.slice(0, -1);
    return w;
  }

  /** Tokens that are clearly over-represented in your positives and not yet keywords. */
  function suggestKeywords(model, existing = [], limit = 12) {
    if (!model || !model.pos) return [];
    const norm = (s) => String(s).trim().toLowerCase().replace(/^#+/, '');
    // Covered means a post containing the token already matches a keyword, so
    // use the scorer's own matcher ("study" doesn't match "studies"; "bias" does match "biases").
    const covered = U.keywordMatcher(existing || []);

    const nPos = model.nPos || 0;
    const nRef = refCount(model);
    const best = new Map(); // stem -> best candidate, so '#startup'/'startups' collapse into one
    for (const t of Object.keys(model.pos)) {
      // In 3+ positive posts (weighted: a thumbs-up counts 2) and a lift of at
      // least ln 2, i.e. at least twice as common in positives as in the reference.
      const count = get(model.pos, t);
      if (!(count >= 3)) continue;
      const l = tokenLift(model, t, nPos, nRef);
      if (l == null || l < Math.LN2) continue;
      const w = norm(t);
      if (!w || covered(t).length) continue;
      const key = stem(w);
      const cand = { token: t, count, lift: l };
      const prev = best.get(key);
      if (!prev || cand.count * cand.lift > prev.count * prev.lift) best.set(key, cand);
    }
    return [...best.values()]
      .sort((x, y) => y.count * y.lift - x.count * x.lift || (x.token < y.token ? -1 : 1))
      .slice(0, Math.max(0, limit));
  }

  function stats(model) {
    if (!model || !model.pos) return { nPos: 0, nNeg: 0, nBg: 0, vocab: 0 };
    const vocab = new Set([...Object.keys(model.pos || {}), ...Object.keys(model.neg || {}), ...Object.keys(model.bg || {})]);
    return { nPos: model.nPos || 0, nNeg: model.nNeg || 0, nBg: model.nBg || 0, vocab: vocab.size };
  }

  NS.relevance = { tokenize, empty, handleKey, add, remove, excess, drop, prune, score, suggestKeywords, stats, lift };
  if (typeof module === 'object' && module.exports) module.exports = NS.relevance;
})(typeof globalThis !== 'undefined' ? globalThis : this);
