// The reply-opportunity model.
//
// For each post we estimate how many people will see YOUR reply if you post it
// now, then weight that by how valuable those eyeballs are for your account:
//
//   remaining  = projected total views of the post - views it already has
//   visibility = 1 / (1 + repliesAheadOfYou / K) ^ exponent
//   estViews   = remaining * replyShare * visibility * exp(reach weights · features + calibration)
//   value      = estViews * valueModifiers           (niche fit, learned interests, ...)
//   score      = value on a log scale anchored to your follower count (0-100)
//
// Every piece is learned when there is enough data, and falls back to the
// defaults in settings otherwise:
//   - the view curve and follower-based prior: curves.js (posts you scroll past)
//   - replyShare / exponent / Premium factor: field.js (other people's replies)
//   - reach weights + calibration + error spread: weights.js (your own replies)
//   - learned interests: relevance.js (your replies and 👍/👎)
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;

  const VIEWS_PER_ENGAGEMENT = 40; // fallback when X hides the view count
  const NEUTRAL_LANGS = new Set(['zxx', 'und', 'qme', 'qht', 'qam', 'qct', 'qst', 'art']);
  // X still tags some languages with their old codes; a browser or a user writes the new ones.
  const LANG_ALIAS = { in: 'id', iw: 'he', ji: 'yi', nb: 'no', fil: 'tl' };
  // A question mark, or words that ask for an answer without one ("I agree with this" and "tell me about it" don't).
  const INVITE_RE = /[?？؟]|\b(any thoughts|your thoughts|thoughts\W*$|agree or disagree|who else|what do you|what['’]s your|what is your|how do you|which one|would you|unpopular opinion|hot take|change my mind|recommend me|tell me (?:your|what|which|who|how|why|when|where|one)|reply with|drop your)(?!\w)/i;
  const URL_RE = /https?:\/\/\S+/g;
  const TOPIC_LABELS = { ai: 'AI/ML', academic: 'Academic', 'ai+academic': 'AI research' };
  // Who you reply to matters for an academic/AI career, even on an off-topic post.
  const AUTHOR_MODS = {
    lab: (a) => [`Works at an AI lab (${a.label})`, 1.4],
    research: () => ['Researcher / academic author', 1.25],
    ai: () => ['AI-focused author', 1.1],
  };

  const TIERS = [
    { min: 70, id: 'hot', label: 'Reply-worthy' },
    { min: 45, id: 'good', label: 'Good opportunity' },
    { min: 25, id: 'ok', label: 'Marginal' },
    { min: 0, id: 'low', label: 'Skip' },
  ];
  // A non-finite score (bad input upstream) falls to the lowest tier instead of undefined.
  const tierOf = (score) => (Number.isFinite(score) && TIERS.find((t) => score >= t.min)) || TIERS[TIERS.length - 1];

  const matcherCache = new WeakMap();
  function matchers(S) {
    let m = matcherCache.get(S);
    if (!m) {
      const lower = (list) => new Set(list.map((h) => h.toLowerCase()));
      m = {
        niche: U.keywordMatcher(S.nicheKeywords),
        muted: U.keywordMatcher(S.mutedKeywords),
        fav: lower(S.favoriteAuthors),
        ignored: lower(S.ignoredAuthors),
        langs: new Set(S.languages),
      };
      matcherCache.set(S, m);
    }
    return m;
  }

  // Score scale: log10 of value, 3 decades wide, so 0 = top / 1000 and 100 = top.
  // top is 10× your follower count for 300–30k followers, clamped to 3k–300k
  // views outside that range (1,000 followers assumed when unknown).
  function scoreScale(myFollowers) {
    const top = U.clamp((Number.isFinite(myFollowers) ? myFollowers : 1000) * 10, 3000, 300000);
    return { lo: Math.log10(top) - 3, hi: Math.log10(top), top };
  }

  function toScore(value, myFollowers) {
    const { lo, hi } = scoreScale(myFollowers);
    return Math.round(U.clamp((Math.log10(Math.max(0, value) + 1) - lo) / (hi - lo), 0, 1) * 100);
  }

  /** Reply-visibility parameters: learned from other people's replies, else settings. */
  function fieldParams(field, S) {
    if (field && field.method === 'fitted') {
      return { share: field.share, exponent: field.exponent, premiumFactor: field.premiumFactor, learned: true };
    }
    return { share: S.replyShare, exponent: S.competitionExp, premiumFactor: S.premiumCompetitionFactor, learned: false };
  }

  function visibility(replies, premium, fp, K) {
    // A negative count (bad data) would push the base below 0 and the power to NaN.
    const nEff = (replies > 0 ? replies : 0) * (premium ? fp.premiumFactor : 1);
    return { nEff, visibility: Math.pow(1 + nEff / K, -fp.exponent) };
  }

  function policyAllows(t, me, text) {
    switch (t.replyPolicy) {
      case 'Community': return !!t.followsYou;
      case 'Verified': return !!me.premium;
      case 'ByInvitation': return !!me.handleL && text.toLowerCase().includes('@' + me.handleL);
      default: return false;
    }
  }

  /** Reach features (weights.js FEATURES); values in [0, 1]. */
  function reachFeatures(t, c, plain, me) {
    const key = (t.handle || '').toLowerCase();
    const stats = (c.authorStats && Object.prototype.hasOwnProperty.call(c.authorStats, key) && c.authorStats[key]) || {};
    const selfThread = !!(t.inReplyToId && t.inReplyToUserId && t.inReplyToUserId === t.authorId);
    return {
      followsYou: t.followsYou ? 1 : 0,
      authorEngages: Math.min((stats.convos || []).length, 3) / 3,
      replyBack: Math.min((stats.replyBacks || []).length, 2) / 2,
      invites: INVITE_RE.test(plain) ? 1 : 0,
      isReply: t.inReplyToId && !selfThread ? 1 : 0,
      selfThread: selfThread ? 1 : 0,
      restricted: t.replyPolicy && !policyAllows(t, me, plain) ? 1 : 0,
      hasMedia: t.hasMedia ? 1 : 0,
      isQuote: t.isQuote ? 1 : 0,
      verifiedAuthor: t.verified ? 1 : 0,
    };
  }

  function tokensOf(t) {
    if (!t._tokens) {
      Object.defineProperty(t, '_tokens', { value: NS.relevance.tokenize(t.text || ''), enumerable: false, writable: true });
    }
    return t._tokens;
  }

  function excluded(r, code, label) {
    r.excluded = code;
    r.excludedLabel = label;
    return r;
  }

  /**
   * @param t  post record (from parser.js or dom.js)
   * @param c  { settings, me, now, models: {curve, field, weights, relevance}, authorStats, replied, feedback, forSnapshot? }
   */
  function scoreTweet(t, c) {
    const S = c.settings;
    const me = c.me;
    const now = c.now || Date.now();
    const models = c.models || {};
    const M = matchers(S);
    const handleL = (t.handle || '').toLowerCase();
    const ageMin = Math.max(0.5, (now - t.createdAt) / 60000);
    const fb = c.feedback && Object.prototype.hasOwnProperty.call(c.feedback, t.id) ? c.feedback[t.id] : null;
    const r = {
      id: t.id, score: null, tier: null, est: 0, range: null, ageMin,
      excluded: null, excludedLabel: null,
      factors: [], flags: [], model: null, snapshot: null,
      replied: !!(c.replied && c.replied.has(t.id)),
      feedback: fb ? fb.v : 0,
      favorite: M.fav.has(handleL), ignored: M.ignored.has(handleL),
    };

    if (!t.createdAt) return excluded(r, 'no-data', 'Not enough data');
    if (me.handleL && handleL === me.handleL) return excluded(r, 'own', 'Your post');
    // The rest only hide a post from what you browse. A post you already replied
    // to (c.forSnapshot) is still scored, so the reply-time snapshot exists.
    if (!c.forSnapshot) {
      if (t.promoted) return excluded(r, 'promoted', 'Ad');
      if (r.ignored) return excluded(r, 'ignored', 'Ignored author');
      if (ageMin > S.maxAgeHours * 60) return excluded(r, 'old', `Older than ${S.maxAgeHours}h`);
      if (t.replyLimited) return excluded(r, 'limited', "You can't reply: the author limited replies");
      if (r.feedback < 0) return excluded(r, 'dismissed', 'You marked this “not for me”');
    }

    // --- 1. How many more views will this post get? ---------------------------
    const snapAge = Math.max(1, ((t.capturedAt || now) - t.createdAt) / 60000);
    const engagement = (t.likes || 0) + 2 * (t.retweets || 0) + (t.replies || 0) + (t.quotes || 0);
    const viewsKnown = t.views != null && t.views > 0;
    const V = viewsKnown ? t.views : engagement * VIEWS_PER_ENGAGEMENT;
    const proj = NS.curves.project(models.curve, { views: V, snapAge, ageNow: ageMin, followers: t.followers }, S.lifespanMin);

    // --- 2. How visible will your reply be among the replies already there? ---
    const fp = fieldParams(models.field, S);
    const replies = t.replies || 0;
    const { nEff, visibility: vis } = visibility(replies, me.premium, fp, S.competitionK);

    // --- 3. Reach modifiers (learned weights) ---------------------------------
    const plain = String(t.text || '').replace(URL_RE, ' ');
    const x = reachFeatures(t, c, plain, me);
    const W = models.weights || NS.weights.defaultModel();
    const contribs = NS.weights.contributions(W, x);
    const featureLog = contribs.reduce((s, f) => s + f.value, 0);
    const calibration = Math.exp(W.intercept || 0);

    // --- 4. Value modifiers ---------------------------------------------------
    const valueMods = [];
    let nicheHit = M.niche.size ? 0 : null;
    // Built-in AI/academic classifier. When niche keywords also match,
    // use the stronger interest boost without double-counting it.
    const topic = S.topicFocus !== 'off' && NS.topic ? NS.topic.classify(t) : null;
    const onTopic = !!topic && topic.p >= 0.5;
    const author = topic ? topic.author : null;
    if (M.niche.size) {
      const hits = M.niche(plain);
      const bioHits = hits.length ? [] : M.niche(t.bio || '');
      if (hits.length) {
        nicheHit = 1;
        valueMods.push([`On-niche: ${hits.slice(0, 3).join(', ')}`, S.nicheBoost]);
      } else if (bioHits.length) {
        nicheHit = 1;
        valueMods.push([`Niche author (bio: ${bioHits.slice(0, 2).join(', ')})`, 1 + (S.nicheBoost - 1) * 0.6]);
      } else if (S.nicheMode === 'strict' && !onTopic) {
        valueMods.push(['Off-niche', 0.3]);
      }
    }
    if (topic) {
      // Strict niche keywords already applied their own "Off-niche" penalty above.
      const strictNiche = S.nicheMode === 'strict' && M.niche.size;
      const researchAuthor = author.tier === 'lab' || author.tier === 'research';
      // Penalize only when the classifier is fairly sure (p < 0.25) the post is off-topic.
      const offTopicStrict = !onTopic && nicheHit !== 1 && S.topicFocus === 'strict' && !strictNiche &&
        topic.p < 0.25 && !researchAuthor;
      if (onTopic) {
        const why = topic.hits.length ? ` (${topic.hits.slice(0, 3).join(', ')})` : '';
        // Scales linearly from a fifth of topicBoost at p = 0.5 to all of it at p = 0.9.
        const topicMult = 1 + (S.topicBoost - 1) * U.clamp((topic.p - 0.4) / 0.5, 0, 1);
        // These describe the same interest: use the stronger boost rather than
        // stacking them or letting a new keyword reduce an existing topic boost.
        if (nicheHit === 1) {
          const nicheMod = valueMods[0];
          if (topicMult > nicheMod[1]) {
            nicheMod[0] += ` (${TOPIC_LABELS[topic.kind] || 'AI/academic'} boost)`;
            nicheMod[1] = topicMult;
          }
        } else {
          valueMods.push([`${TOPIC_LABELS[topic.kind] || 'AI/academic'} post${why}`, topicMult]);
        }
      } else if (offTopicStrict) {
        valueMods.push(['Off-topic for AI/academia', 0.3]);
      }
      if (author.tier) valueMods.push(AUTHOR_MODS[author.tier](author));
      if (nicheHit !== 1) nicheHit = onTopic ? 1 : 0;
    }
    if (r.favorite) valueMods.push(['Favorite author', 1.4]);
    const muted = M.muted.size ? M.muted(plain) : [];
    r.muted = !!muted.length; // the panel leaves these out
    if (muted.length) valueMods.push([`Muted keyword: ${muted[0]}`, 0.05]);
    if (t.lang && M.langs.size && !M.langs.has(t.lang) && !M.langs.has(LANG_ALIAS[t.lang]) && !NEUTRAL_LANGS.has(t.lang)) {
      valueMods.push([`Written in ${U.langName(t.lang)}`, 0.3]);
    }
    if (t.youFollow) valueMods.push(['You follow them', 1.1]);
    if (t.likes >= 20 && replies > 1.5 * t.likes) valueMods.push(["Heated or ratio'd thread", 0.75]);
    if (t.hasMedia && plain.replace(/[@#][\w]+/g, '').trim().length < 12) valueMods.push(['Little text to riff on', 0.9]);
    if (S.useRelevance && models.relevance) {
      const rel = NS.relevance.score(models.relevance, tokensOf(t), t.handle);
      if (Math.abs(Math.log(rel.mult)) >= 0.05) {
        const why = rel.top && rel.top.length ? ` (${rel.top.map((x) => x.token).join(', ')})` : '';
        valueMods.push([rel.mult > 1 ? `Like posts you engage with${why}` : 'Unlike posts you engage with', rel.mult, true]);
      }
    }
    if (r.feedback > 0) valueMods.push(['You marked this “more like this”', 1.25]);

    const valueMult = valueMods.reduce((p, [, m]) => p * m, 1);

    // --- 5. Combine -----------------------------------------------------------
    const est = proj.remaining * fp.share * vis * Math.exp(featureLog) * calibration;
    const score = toScore(est * valueMult, me.followers);
    const tier = tierOf(score);
    const sigma = W.sigma || 1;

    r.score = score;
    r.tier = tier.id;
    r.tierLabel = tier.label;
    r.est = est;
    r.range = [est * Math.exp(-sigma), est * Math.exp(sigma)];
    r.factors = [
      ...contribs
        .filter((f) => Math.abs(f.value) >= 0.01) // features whose weight is still ~×1 add noise, not information
        .map((f) => ({ label: f.label, mult: f.mult, kind: 'reach', learned: f.learned })),
      ...valueMods.map(([label, mult, learned]) => ({ label, mult, kind: 'value', learned: !!learned })),
    ];
    r.model = {
      views: V, viewsKnown, snapAge,
      total: proj.total, prior: proj.prior, remaining: proj.remaining,
      replies, nEff, visibility: vis, exponent: fp.exponent, share: fp.share,
      calibration, sigma, viewMult: Math.exp(featureLog), valueMult,
      learned: {
        curve: !!(models.curve && models.curve.shape && models.curve.shape.method === 'fitted'),
        field: fp.learned,
        weights: W.method || 'default',
        samples: W.n || 0,
      },
      premium: me.premium, source: t.source,
    };
    // Raw inputs at reply time, so learn.js can re-evaluate this prediction later
    // with whatever models exist then. It is stored in the reply log, so keep
    // every key even if nothing reads it today. Short keys: x = reach features,
    // R = remaining views, share = reply share, nEff = effective replies ahead,
    // K = competition K, a = competition exponent, viewMult = combined reach
    // multiplier (baseLog reads R, nEff and viewMult from snapshots without v: 2).
    r.snapshot = {
      v: 2,
      views: V, viewsKnown, snapAge, ageMin, followers: t.followers, replies, premium: !!me.premium,
      x, niche: nicheHit,
      topic: topic ? Math.round(topic.p * 100) / 100 : null, authorTier: author ? author.tier : null,
      predicted: est, score,
      parentAgeMin: ageMin, parentReplies: replies, parentViews: V, authorFollowers: t.followers,
      R: proj.remaining, share: fp.share, nEff, K: S.competitionK, a: fp.exponent, viewMult: Math.exp(featureLog),
    };

    if (r.replied) r.flags.push({ id: 'replied', label: 'You already replied' });
    if (topic && topic.p >= 0.6) r.flags.push({ id: 'topic', label: `${TOPIC_LABELS[topic.kind] || 'AI/academic'} topic` });
    if (author && (author.tier === 'lab' || author.tier === 'research')) {
      r.flags.push({ id: 'researcher', label: author.tier === 'lab' ? `Author is at ${author.label}` : 'Author is a researcher / academic' });
    }
    if (r.feedback > 0) r.flags.push({ id: 'liked', label: 'You marked this as your kind of post' });
    if (tier.id === 'hot' && ageMin < 60 && !r.replied && !r.muted) r.flags.push({ id: 'now', label: 'Reply now while it is fresh' });
    if (ageMin < 15) r.flags.push({ id: 'new', label: 'Posted under 15 minutes ago' });
    if (replies <= 2 && ageMin < 90 && V > 0) r.flags.push({ id: 'first', label: 'Almost no replies yet' });
    if (proj.prior && snapAge <= 240 && V >= 1000 && proj.velocityTotal > 3 * proj.prior) {
      r.flags.push({ id: 'outperforming', label: "Outperforming the author's usual reach" });
    }
    if (replies > 300) r.flags.push({ id: 'crowded', label: 'Crowded: hundreds of replies ahead of you' });
    return r;
  }

  const MIN_MS = 60000;
  const SIGHTING_WINDOW_MIN = 24 * 60; // an earlier sighting further back than this before the reply is too stale

  /**
   * The post as it most likely looked at an earlier moment `at` (when you replied),
   * rebuilt from a later sighting `t`. Views and counts are wound back along the
   * post's view curve, the same way field.js rebuilds other people's replies:
   * a post seen with V views at age `seen` had about V * F(d) / F(seen) at age d.
   * A real sighting from before `at` (the post's curve track, `track`) supplies
   * the views when there is one. `rebuilt` says which: 'sighting' or 'curve'.
   * Null without a later sighting that has a view count.
   */
  function asOf(t, at, models, S, track) {
    if (!t || !t.createdAt || !(t.views > 0) || !t.capturedAt || !Number.isFinite(at)) return null;
    const d = (at - t.createdAt) / MIN_MS;
    const seen = (t.capturedAt - t.createdAt) / MIN_MS;
    if (!(d > 0) || !(seen > d)) return null;
    const curve = models && models.curve;
    const F = (age) => NS.curves.F(curve, age, t.followers, S.lifespanMin);
    const frac = Math.min(1, F(d) / F(seen));
    const back = (n) => (Number.isFinite(n) ? Math.round(n * frac) : n);
    const out = {
      ...t,
      views: Math.max(1, Math.round(t.views * frac)),
      likes: back(t.likes), retweets: back(t.retweets), replies: back(t.replies || 0), quotes: back(t.quotes),
      capturedAt: at,
      rebuilt: 'curve',
    };
    // Samples are [ageMin, views], oldest first: take the newest one before the reply.
    const before = (track && Array.isArray(track.s) ? track.s : [])
      .filter((s) => Array.isArray(s) && s[0] <= d && s[0] >= d - SIGHTING_WINDOW_MIN && s[1] > 0).pop();
    if (before) {
      out.views = before[1];
      out.capturedAt = t.createdAt + before[0] * MIN_MS;
      out.rebuilt = 'sighting';
    }
    return out;
  }

  NS.scoring = { scoreTweet, fieldParams, visibility, tierOf, asOf };
  if (typeof module === 'object' && module.exports) module.exports = NS.scoring;
})(typeof globalThis !== 'undefined' ? globalThis : this);
