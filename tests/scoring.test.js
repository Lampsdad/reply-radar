const test = require('node:test');
const assert = require('node:assert/strict');
const { scoring, settings, util, weights, relevance } = require('./load');
const F = require('./fixtures');

const NOW = Date.UTC(2026, 9, 24, 12, 0, 0);
const MIN = 60000;

function post(over = {}) {
  const ageMin = over.ageMin ?? 20;
  const createdAt = NOW - ageMin * MIN;
  return {
    id: F.idAt(createdAt),
    source: 'gql',
    authorId: '1',
    handle: 'author',
    followers: 50000,
    verified: false,
    bio: '',
    youFollow: false,
    followsYou: false,
    createdAt,
    capturedAt: NOW,
    text: 'Interesting thought about building products',
    lang: 'en',
    likes: 100,
    retweets: 10,
    replies: 10,
    quotes: 0,
    views: 8000,
    inReplyToId: null,
    inReplyToUserId: null,
    hasMedia: false,
    promoted: false,
    replyLimited: false,
    replyPolicy: null,
    ...over,
  };
}

function ctx(over = {}, settingsOver = {}) {
  const S = settings.normalize({ myHandle: 'DemoUser', ...settingsOver });
  return {
    settings: S,
    me: settings.effectiveMe(S, { handleL: 'demouser', followers: 800, premium: false, ...(over.profile || {}) }),
    now: NOW,
    models: over.models || null,
    authorStats: over.authorStats || {},
    replied: over.replied || new Set(),
    feedback: over.feedback || {},
  };
}

const score = (p, c = ctx()) => scoring.scoreTweet(post(p), c);

test('scores are bounded integers with a finite estimate', () => {
  for (const p of [{}, { views: 0, likes: 0, replies: 0 }, { followers: 5e7, views: 3e7, replies: 20000 }, { followers: null }]) {
    const r = score(p);
    assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100, JSON.stringify(r.score));
    assert.ok(Number.isFinite(r.est) && r.est >= 0);
  }
});

test('fresher posts beat stale ones with the same velocity', () => {
  const fresh = score({ ageMin: 10, views: 4000 });
  const stale = score({ ageMin: 600, views: 4000 * 60 });
  assert.ok(fresh.score > stale.score, `${fresh.score} vs ${stale.score}`);
});

test('fewer replies ahead of you means a higher score', () => {
  const open = score({ replies: 2 });
  const crowded = score({ replies: 400 });
  assert.ok(open.score > crowded.score, `${open.score} vs ${crowded.score}`);
  assert.ok(crowded.flags.some((f) => f.id === 'crowded'));
});

test('a bigger audience means a higher score, all else equal', () => {
  const small = score({ followers: 2000, views: 400 });
  const large = score({ followers: 500000, views: 80000 });
  assert.ok(large.score > small.score, `${large.score} vs ${small.score}`);
});

test('excludes your own posts, ads, ignored authors and old posts', () => {
  assert.equal(score({ handle: 'DemoUser' }).excluded, 'own');
  assert.equal(score({ promoted: true }).excluded, 'promoted');
  assert.equal(scoring.scoreTweet(post({ handle: 'Spammer' }), ctx({}, { ignoredAuthors: ['@spammer'] })).excluded, 'ignored');
  assert.equal(score({ ageMin: 60 * 30 }).excluded, 'old');
});

test('a reply-time snapshot scores posts the display filters hide, but never your own', () => {
  const snap = { ...ctx({ feedback: { [post().id]: { v: -1 } } }, { ignoredAuthors: ['@author'] }), forSnapshot: true };
  for (const p of [{}, { ageMin: 60 * 30 }, { promoted: true }, { replyLimited: true }]) {
    const r = score(p, snap);
    assert.equal(r.excluded, null, JSON.stringify(p));
    assert.ok(r.snapshot && Number.isInteger(r.snapshot.score), JSON.stringify(p));
  }
  assert.equal(score({ handle: 'DemoUser' }, snap).excluded, 'own');
});

test('asOf winds a later sighting back to when you replied', () => {
  const { curves } = require('./load');
  const S = settings.normalize({ myHandle: 'DemoUser' });
  const p = post({ ageMin: 600, views: 10000, replies: 50, likes: 200 }); // seen now, 10h old
  const at = p.createdAt + 60 * MIN; // you replied when it was 1h old
  const frac = curves.F(null, 60, p.followers, S.lifespanMin) / curves.F(null, 600, p.followers, S.lifespanMin);
  const then = scoring.asOf(p, at, {}, S);
  assert.equal(then.rebuilt, 'curve');
  assert.equal(then.views, Math.round(10000 * frac));
  assert.equal(then.replies, Math.round(50 * frac));
  assert.equal(then.capturedAt, at);
  assert.equal(p.views, 10000); // the sighting itself is left alone
  // An earlier sighting of its own (curve track sample [ageMin, views]) beats the curve.
  const track = { s: [[20, 900], [45, 2100], [300, 7000]] };
  const seen = scoring.asOf(p, at, {}, S, track);
  assert.deepEqual([seen.rebuilt, seen.views, seen.capturedAt], ['sighting', 2100, p.createdAt + 45 * MIN]);
  assert.equal(seen.replies, Math.round(50 * frac));
  // Nothing to wind back from: a sighting from before the reply, or one without views.
  assert.equal(scoring.asOf(p, p.capturedAt + MIN, {}, S), null);
  assert.equal(scoring.asOf({ ...p, views: null }, at, {}, S), null);
  // The rebuilt post scores like a live one taken at the moment of the reply.
  const r = scoring.scoreTweet(then, { ...ctx(), now: at, forSnapshot: true });
  assert.ok(Number.isInteger(r.snapshot.score));
  assert.equal(r.snapshot.parentReplies, then.replies);
});

test('niche keywords boost matches; strict mode buries the rest', () => {
  const base = score({ text: 'My favorite startup tools' });
  const c = ctx({}, { nicheKeywords: ['startup', 'saas'] });
  const match = scoring.scoreTweet(post({ text: 'My favorite startup tools' }), c);
  assert.ok(match.score > base.score);
  assert.ok(match.factors.some((f) => f.label.startsWith('On-niche')));

  const bioMatch = scoring.scoreTweet(post({ text: 'gm', bio: 'SaaS founder' }), c);
  assert.ok(bioMatch.factors.some((f) => f.label.startsWith('Niche author')));

  const strict = ctx({}, { nicheKeywords: ['startup'], nicheMode: 'strict' });
  const off = scoring.scoreTweet(post({ text: 'Look at my cat' }), strict);
  assert.ok(off.score < score({ text: 'Look at my cat' }).score);
});

test('muted keywords and foreign languages are penalised', () => {
  const big = { followers: 5e6, views: 4e5, createdAt: NOW - 20 * 60000 };
  const muted = score({ ...big, text: 'Huge GIVEAWAY today' });
  assert.ok(muted.score < score({ ...big, text: 'Huge news today' }).score);
  assert.ok(muted.muted && !muted.flags.some((f) => f.id === 'now'));
  const en = ctx({}, { languages: ['en'] });
  assert.ok(score({ lang: 'ja' }, en).score < score({ lang: 'en' }, en).score);
  assert.equal(score({ lang: 'zxx' }, en).score, score({ lang: 'en' }, en).score);
  // No languages set (the default before install picks the browser's): every language is welcome.
  assert.equal(score({ lang: 'ja' }).score, score({ lang: 'en' }).score);
  // X's old codes match the ones a browser uses.
  const id = ctx({}, { languages: ['id'] });
  assert.equal(score({ lang: 'in' }, id).score, score({ lang: 'id' }, id).score);
});

test('language and handle settings are cleaned up', () => {
  assert.deepEqual(settings.normalize({ languages: 'en es' }).languages, ['en', 'es']);
  assert.deepEqual(settings.normalize({ languages: ['fil', 'nb-NO', 'iw'] }).languages, ['tl', 'no', 'he'], 'the codes X uses');
  assert.deepEqual(settings.normalize({ languages: ['eng', 'ger', 'jp', 'KR', 'hr', 'sw', 'or'] }).languages, ['en', 'de', 'ja', 'ko', 'hr', 'sw', 'or']);
  assert.deepEqual(settings.normalize({ languages: ['English and German or Spanish'] }).languages, ['en', 'de', 'es']);
  assert.deepEqual(settings.badEntries('languages', ['abc', 'and', 'eng', 'Klingon']), ['abc', 'and', 'Klingon']);
  assert.deepEqual(settings.normalize({ languages: ['en-US', 'EN', 'pt_BR', 'english', '!!'] }).languages, ['en', 'pt']);
  assert.equal(settings.normalize({ myHandle: 'https://x.com/home' }).myHandle, '');
  assert.deepEqual(settings.normalize({ myHandle: 'DemoUser', otherAccounts: ['demouser', 'Second'] }).otherAccounts, ['Second']);
  assert.equal(settings.normalize({ myHandle: 'my handle' }).myHandle, '');
  assert.equal(settings.normalize({ myHandle: 'https://x.com/Some_One/status/1' }).myHandle, 'Some_One');
  assert.equal(settings.normalize({ myHandle: '@someone' }).myHandle, 'someone');
});

test("languages are understood by their names in the browser's own language", () => {
  const vm = require('node:vm');
  const { readFileSync } = require('node:fs');
  const page = vm.createContext({ navigator: { languages: ['de-DE', 'fr'] } });
  for (const file of ['util', 'settings']) {
    vm.runInContext(readFileSync(require.resolve(`../src/shared/${file}.js`), 'utf8'), page);
  }
  const languages = (text) => [...page.Clout.settings.normalize({ languages: text }).languages];
  assert.deepEqual(languages('Deutsch und Englisch'), ['de', 'en']);
  assert.deepEqual(languages('Deutsch, Englisch, Spanisch'), ['de', 'en', 'es']);
  assert.deepEqual(languages('anglais et allemand'), ['en', 'de']);
  assert.deepEqual(languages('español, 日本語, French'), ['es', 'ja', 'fr'], 'and still in themselves and in English');
  assert.deepEqual(languages('German et'), ['de', 'et'], 'Estonian, when it joins nothing');
});

test('an account used before is known by its number as soon as its handle is typed', () => {
  const profile = { handleL: 'second', id: '77', followers: 12, premium: true, known: { demouser: '1' } };
  const as = (myHandle) => settings.effectiveMe(settings.normalize({ myHandle }), profile);
  assert.deepEqual([as('Second').id, as('Second').followers], ['77', 12]);
  assert.deepEqual([as('DemoUser').id, as('DemoUser').followersSource, as('DemoUser').premium], ['1', 'default', false]);
  assert.equal(as('toString').id, null);
  assert.deepEqual([as('Second').other, as('DemoUser').other, as('').other], [false, true, false]);
  assert.equal(settings.effectiveMe(settings.normalize({ myHandle: 'x' }), null).id, null);
});

test('a brand-new account with 0 followers counts as detected', () => {
  const S = settings.normalize({ myHandle: 'newbie' });
  const me = settings.effectiveMe(S, { handleL: 'newbie', followers: 0 });
  assert.equal(me.followersSource, 'detected');
  assert.equal(me.followers, 0);
  const r = scoring.scoreTweet(post({}), { ...ctx(), me });
  assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100);
});

test('Premium makes crowded posts more attractive', () => {
  const p = post({ replies: 300 });
  const without = scoring.scoreTweet(p, ctx());
  const withPremium = scoring.scoreTweet(p, ctx({ profile: { premium: true } }));
  assert.ok(withPremium.score > without.score);
});

test('reply limits crush the score unless the policy lets you in', () => {
  assert.equal(score({ replyLimited: true }).excluded, 'limited');
  const blocked = score({ replyPolicy: 'Community', followsYou: false });
  const allowed = score({ replyPolicy: 'Community', followsYou: true });
  assert.ok(allowed.score > blocked.score);
  assert.ok(!allowed.factors.some((f) => f.label.startsWith('Replies limited')));
});

test('authors who follow you or reply to repliers get a boost', () => {
  const base = score({});
  assert.ok(score({ followsYou: true }).score > base.score);
  const c = ctx({ authorStats: { author: { convos: ['1', '2'] } } });
  const engaged = scoring.scoreTweet(post({}), c);
  assert.ok(engaged.score > base.score);
  assert.ok(engaged.factors.some((f) => f.label.startsWith('Replies to repliers')));
});

test('replies are worth less than top-level posts, self-threads are in between', () => {
  const top = score({});
  const thread = score({ inReplyToId: '1', inReplyToUserId: '1' });
  const reply = score({ inReplyToId: '1', inReplyToUserId: '2' });
  assert.ok(top.score > thread.score && thread.score > reply.score);
});

test('calibration scales the estimate', () => {
  const plain = score({});
  const W = { ...weights.defaultModel(), method: 'calibrated', intercept: Math.log(2), n: 10 };
  const calibrated = scoring.scoreTweet(post({}), ctx({ models: { weights: W } }));
  assert.ok(Math.abs(calibrated.est / plain.est - 2) < 1e-9);
  assert.equal(calibrated.model.learned.weights, 'calibrated');
});

test('flags fresh, uncontested and breakout posts', () => {
  const r = score({ ageMin: 8, followers: 10000, views: 20000, replies: 1, likes: 300 });
  const icons = r.flags.map((f) => f.id);
  assert.ok(icons.includes('new'));
  assert.ok(icons.includes('first'));
  assert.ok(icons.includes('outperforming'));
});

test('works with page-only data (no follower count, no views)', () => {
  const r = score({ source: 'dom', followers: null, views: null, likes: 50, replies: 3 });
  assert.equal(r.excluded, null);
  assert.ok(r.est > 0);
  assert.equal(r.model.viewsKnown, false);
});

test('keyword matcher handles plurals, wildcards and symbols', () => {
  const m = util.keywordMatcher(['startup', 'crypto*', '$btc', 'machine learning']);
  assert.deepEqual(m('Startups are hard'), ['startups']);
  assert.deepEqual(m('cryptocurrency news'), ['cryptocurrency']);
  assert.deepEqual(m('buying $BTC'), ['$btc']);
  assert.deepEqual(m('Machine learning rocks'), ['machine learning']);
  assert.deepEqual(m('upstart'), []);
});

test('a big account with 80 replies outscores a small account with 2', () => {
  const big = score({ ageMin: 10, followers: 1e6, views: 50000, replies: 80, likes: 1500 });
  const small = score({ ageMin: 30, followers: 2000, views: 300, replies: 2, likes: 8 });
  assert.ok(big.score > small.score, `${big.score} vs ${small.score}`);
});

test('learned reply visibility replaces the defaults', () => {
  const p = post({ replies: 50 });
  const base = scoring.scoreTweet(p, ctx());
  const field = { method: 'fitted', share: 0.1, exponent: 0.8, premiumFactor: 0.5 };
  const learned = scoring.scoreTweet(p, ctx({ models: { field } }));
  assert.ok(learned.est > base.est);
  assert.equal(learned.model.learned.field, true);
  assert.equal(learned.model.share, 0.1);
});

test('learned weights change a modifier and are tagged as learned', () => {
  const W = { ...weights.defaultModel(), method: 'fitted', n: 40 };
  W.weights = { ...W.weights, followsYou: Math.log(3) };
  const r = scoring.scoreTweet(post({ followsYou: true }), ctx({ models: { weights: W } }));
  const f = r.factors.find((x) => x.label === 'Follows you');
  assert.ok(Math.abs(f.mult - 3) < 1e-9);
  assert.equal(f.learned, true);
});

test('estimates come with a range from the learned error spread', () => {
  const r = score({});
  assert.ok(r.range[0] < r.est && r.est < r.range[1]);
  const W = { ...weights.defaultModel(), sigma: 0.5 };
  const tight = scoring.scoreTweet(post({}), ctx({ models: { weights: W } }));
  assert.ok(Math.abs(tight.range[1] / tight.est - Math.exp(0.5)) < 1e-9);
});

test('learned interests and 👍/👎 feedback adjust the score', () => {
  const m = relevance.empty();
  for (let i = 0; i < 30; i++) relevance.add(m, relevance.tokenize('startup fundraising founders seed round investors'), 'pos', 'vc' + i);
  for (let i = 0; i < 80; i++) relevance.add(m, relevance.tokenize('football match goal league season fans'), 'bg');
  const c = ctx({ models: { relevance: m } });
  const liked = scoring.scoreTweet(post({ text: 'Raising a seed round? Founders, talk to investors early' }), c);
  const other = scoring.scoreTweet(post({ text: 'What a goal in the league match tonight, fans went wild' }), c);
  assert.ok(liked.factors.some((f) => f.label.startsWith('Like posts you engage with')));
  assert.ok(liked.score > other.score);

  const p = post({});
  const down = scoring.scoreTweet(p, ctx({ feedback: { [p.id]: { v: -1 } } }));
  assert.equal(down.excluded, 'dismissed');
  const up = scoring.scoreTweet(p, ctx({ feedback: { [p.id]: { v: 1 } } }));
  assert.ok(up.score >= score({}).score);
  assert.ok(up.flags.some((f) => f.id === 'liked'));
});

// Regression: negative replies made visibility NaN, and tierOf(NaN) returned
// undefined, so `tier.id` threw and aborted the whole render.
test('bad inputs degrade to the lowest tier instead of throwing', () => {
  for (const [s, id] of [[0, 'low'], [24, 'low'], [25, 'ok'], [44, 'ok'], [45, 'good'], [69, 'good'], [70, 'hot'], [100, 'hot']]) {
    assert.equal(scoring.tierOf(s).id, id, `tierOf(${s})`);
  }
  for (const s of [NaN, undefined, null, Infinity, -Infinity, -3]) assert.equal(scoring.tierOf(s).id, 'low', `tierOf(${s})`);

  const fp = { share: 0.05, exponent: 1.4, premiumFactor: 0.5 };
  assert.deepEqual(scoring.visibility(-50, true, fp, 10), scoring.visibility(0, true, fp, 10));
  assert.deepEqual(scoring.visibility(-50, false, fp, 10), { nEff: 0, visibility: 1 });
  assert.equal(scoring.visibility(30, true, fp, 10).visibility, Math.pow(1 + 15 / 10, -1.4), 'valid input unchanged');

  const neg = score({ replies: -50 });
  const zero = score({ replies: 0 });
  assert.ok(Number.isFinite(neg.est) && Number.isInteger(neg.score), `${neg.est} ${neg.score}`);
  assert.equal(neg.est, zero.est);
  assert.equal(neg.tier, zero.tier);
  const broken = scoring.scoreTweet(post({}), ctx({ models: { field: { method: 'fitted', share: NaN, exponent: 1, premiumFactor: 1 } } }));
  assert.equal(broken.tier, 'low');
});

test('snapshot carries the raw inputs and features for learning', () => {
  const r = score({ followsYou: true, inReplyToId: '9', inReplyToUserId: '2' });
  const s = r.snapshot;
  assert.equal(s.v, 2);
  assert.equal(s.x.followsYou, 1);
  assert.equal(s.x.isReply, 1);
  assert.equal(s.replies, 10);
  assert.ok(s.snapAge >= 1 && s.ageMin >= s.snapAge);
});


test('adding a matching niche keyword never weakens an existing topic boost', () => {
  const text = 'Machine learning research: transformers, neural networks and large language models';
  const base = scoring.scoreTweet(post({ text }), ctx({}, { topicBoost: 3 }));
  for (const p of [{ text }, { text, bio: 'startup founder' }]) {
    const keywords = p.bio ? ['startup'] : ['machine learning'];
    const r = scoring.scoreTweet(post(p), ctx({}, { topicBoost: 3, nicheBoost: 1.5, nicheKeywords: keywords }));
    assert.ok(r.model.valueMult >= base.model.valueMult);
    assert.equal(r.est, base.est, 'interest boosts must not change predicted reach');
    assert.equal(r.factors.filter(f => /On-niche|Niche author/.test(f.label)).length, 1);
  }
  const stronger = scoring.scoreTweet(post({ text }), ctx({}, { topicBoost: 1.8, nicheBoost: 4, nicheKeywords: ['machine learning'] }));
  assert.equal(stronger.model.valueMult, 4, 'overlapping boosts use the maximum, not their product');
});

test('"invites replies" needs a question or a prompt, in any script', () => {
  const invites = (text) => scoring.scoreTweet(post({ text }), ctx()).snapshot.x.invites;
  for (const s of ['Which one would you pick', 'これは何ですか？', 'ما رأيك؟', 'What’s your setup', 'Thoughts', 'Tell me your best one', 'Agree or disagree']) assert.equal(invites(s), 1, s);
  for (const s of ['We shipped it today, which is why I am tired', 'A plain statement', 'I agree with this.', 'I highly recommend this book', 'Tell me about it, what a week', 'My thoughts on this are mixed']) assert.equal(invites(s), 0, s);
});

test('a result says whether the author is a favorite or ignored', () => {
  const fav = scoring.scoreTweet(post(), ctx({}, { favoriteAuthors: ['Author'] }));
  assert.deepEqual([fav.favorite, fav.ignored], [true, false]);
  const ign = scoring.scoreTweet(post(), ctx({}, { ignoredAuthors: ['author'] }));
  assert.deepEqual([ign.excluded, ign.favorite, ign.ignored], ['ignored', false, true]);
});
