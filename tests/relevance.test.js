const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const R = require('../src/shared/relevance.js');

// Deterministic pseudo-random numbers.
function rng(seed) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}
const pick = (rand, arr, k) => Array.from({ length: k }, () => arr[Math.floor(rand() * arr.length)]);

const STARTUP = ['startup', 'fundraising', 'founders', 'seed', 'investors', 'saas', 'revenue', 'pitch', 'valuation', 'runway'];
const SPORTS = ['football', 'goal', 'striker', 'league', 'match', 'referee', 'playoffs', 'coach', 'season', 'stadium'];
const FILLER = ['great', 'news', 'week', 'thread', 'honestly', 'crazy', 'world', 'story', 'post', 'watch'];

// Positives are mostly about startups, the background sample mostly about sports.
function plantedModel(seed = 1) {
  const rand = rng(seed);
  const m = R.empty();
  for (let i = 0; i < 40; i++) {
    const text = [...pick(rand, STARTUP, 4), ...pick(rand, FILLER, 3)].join(' ');
    R.add(m, R.tokenize(text), 'pos', `founder${i % 5}`);
  }
  for (let i = 0; i < 300; i++) {
    const text = [...pick(rand, SPORTS, 4), ...pick(rand, FILLER, 3)].join(' ');
    R.add(m, R.tokenize(text), 'bg', `fan${i % 20}`);
  }
  for (let i = 0; i < 6; i++) R.add(m, R.tokenize('referee league drama ' + pick(rand, SPORTS, 3).join(' ')), 'neg', 'sportsdesk');
  return m;
}

test('tokenize strips urls, mentions and stopwords; keeps hashtags and cashtags', () => {
  const t = R.tokenize('@megastar Check this out https://t.co/AbC123 and www.example.com/x — the #AI $BTC rally is WILD 2024 ok');
  assert.ok(!t.some((x) => x.includes('t.co') || x.includes('example') || x.includes('http')), t.join(','));
  assert.ok(!t.includes('megastar') && !t.includes('@megastar'));
  assert.ok(t.includes('#ai') && t.includes('$btc'), t.join(','));
  assert.ok(t.includes('rally') && t.includes('wild') && t.includes('check'));
  for (const sw of ['the', 'and', 'this', 'out', 'ok']) assert.ok(!t.includes(sw), sw);
  assert.ok(!t.includes('2024'), 'pure numbers dropped');
});

test('tokenize normalises apostrophes, keeps inner punctuation and needs 3+ letters', () => {
  const t = R.tokenize('I’m sure it’s the founder’s co-founder; don’t say AI web3 rock’n’roll snake_case $100 #1 x y z');
  assert.ok(!t.includes("i'm") && !t.includes("it's") && !t.includes("don't") && !t.includes('don’t'), t.join(','));
  assert.ok(t.includes('founder'), 'possessive folded');
  assert.ok(t.includes('co-founder'));
  assert.ok(t.includes("rock'n'roll"));
  assert.ok(t.includes('snake_case'));
  assert.ok(t.includes('web3'));
  assert.ok(!t.includes('ai'), 'two-letter words dropped');
  assert.ok(!t.includes('$100') && !t.includes('#1'), t.join(','));
});

test('tokenize returns unique lowercase tokens, at most 40', () => {
  const t = R.tokenize('Startup STARTUP startup Fundraising');
  assert.deepEqual(t, ['startup', 'fundraising']);
  const many = Array.from({ length: 80 }, (_, i) => 'word' + String.fromCharCode(97 + (i % 26)) + String.fromCharCode(97 + Math.floor(i / 26))).join(' ');
  assert.equal(R.tokenize(many).length, 40);
  assert.deepEqual(R.tokenize(null), []);
  assert.deepEqual(R.tokenize(''), []);
});

test('empty model shape is JSON-serialisable', () => {
  const m = R.empty();
  assert.deepEqual(m, { v: 1, pos: {}, neg: {}, bg: {}, nPos: 0, nNeg: 0, nBg: 0, authors: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(m)), m);
});

test('add counts document frequency and author tallies', () => {
  const m = R.empty();
  R.add(m, ['startup', 'startup', 'seed'], 'pos', '@Founder');
  R.add(m, ['startup'], 'neg', 'founder', 2);
  R.add(m, ['startup', 'goal'], 'bg', 'founder');
  assert.equal(m.pos.startup, 1, 'duplicates within one post count once');
  assert.equal(m.neg.startup, 2);
  assert.equal(m.bg.goal, 1);
  assert.equal(m.nPos, 1);
  assert.equal(m.nNeg, 2);
  assert.equal(m.nBg, 1);
  assert.deepEqual(m.authors, { founder: [1, 2] }, 'bg does not touch authors');
});

test('planted preference: startup posts boosted, sports posts penalised', () => {
  const m = plantedModel();
  const up = R.score(m, R.tokenize('Our startup closed a seed round, investors loved the pitch'), 'someone');
  const down = R.score(m, R.tokenize('What a goal by the striker, league title race is on'), 'someone');
  assert.equal(up.confidence, 1);
  assert.ok(up.mult > 1.2, `startup mult ${up.mult}`);
  assert.ok(up.mult <= Math.exp(0.5) + 1e-12);
  assert.ok(down.mult < 0.8, `sports mult ${down.mult}`);
  assert.ok(down.mult >= Math.exp(-1) - 1e-12);
  assert.ok(up.logLift > 0 && down.logLift < 0);
  assert.ok(up.top.length > 0 && up.top.length <= 3);
  assert.ok(up.top.every((x) => STARTUP.includes(x.token) && x.lift > 0), JSON.stringify(up.top));
  assert.ok(up.top[0].lift >= up.top[up.top.length - 1].lift, 'top sorted by lift');
  assert.deepEqual(down.top, []);

  // Generic words shared by both classes stay near neutral.
  const neutral = R.score(m, R.tokenize('great news this week'), null);
  assert.ok(Math.abs(Math.log(neutral.mult)) < 0.15, `neutral mult ${neutral.mult}`);
});

test('author history shifts the score', () => {
  const m = plantedModel();
  const toks = R.tokenize('great news this week');
  const base = R.score(m, toks, 'nobody');
  const liked = R.score(m, toks, 'founder1'); // replied to 8 times
  const disliked = R.score(m, toks, 'SportsDesk'); // thumbs-downed 6 times
  assert.ok(liked.logLift > base.logLift && liked.mult > base.mult);
  assert.ok(disliked.logLift < base.logLift && disliked.mult < base.mult);
  // authorLift = clamp(0.5·ln((p+1)/(n+1)), -1, 1)
  assert.ok(Math.abs(liked.logLift - base.logLift - 1) < 1e-9, 'clamped at +1 for [8, 0]');
  assert.ok(Math.abs(disliked.logLift - base.logLift - 0.5 * Math.log(1 / 7)) < 1e-9);
});

test('confidence is 0 and mult 1 without data', () => {
  for (const m of [R.empty(), null, undefined, {}]) {
    const s = R.score(m, ['startup', 'seed'], 'x');
    assert.equal(s.confidence, 0);
    assert.equal(s.mult, 1);
    assert.deepEqual(s.top, []);
  }
  // A handful of positives and no reference posts: still no confidence.
  const m = R.empty();
  for (let i = 0; i < 10; i++) R.add(m, ['startup', 'seed'], 'pos', 'a');
  const s = R.score(m, ['startup'], 'a');
  assert.equal(s.confidence, 0);
  assert.equal(s.mult, 1);
});

test('confidence grows with data', () => {
  // 'mixed' is in half the positives and 10% of the background: lift ≈ ln 5.
  const m = R.empty();
  for (let i = 0; i < 6; i++) R.add(m, i % 2 ? ['mixed', 'seed'] : ['seed'], 'pos');
  for (let i = 0; i < 60; i++) R.add(m, i % 10 ? ['goal'] : ['goal', 'mixed'], 'bg');
  const a = R.score(m, ['mixed'], null);
  assert.ok(Math.abs(a.confidence - 6 / 15) < 1e-12);
  assert.ok(a.mult > 1 && a.mult < Math.exp(0.5), `a.mult ${a.mult}`);
  for (let i = 0; i < 20; i++) R.add(m, i % 2 ? ['mixed', 'seed'] : ['seed'], 'pos');
  const b = R.score(m, ['mixed'], null);
  assert.equal(b.confidence, 1);
  assert.ok(b.mult > a.mult, `${b.mult} > ${a.mult}`);
});

test('rare tokens (seen < 2 times) are ignored', () => {
  const m = plantedModel();
  R.add(m, ['onlyonce'], 'pos');
  const s = R.score(m, ['onlyonce', 'neverseen'], null);
  assert.equal(s.logLift, 0);
  assert.equal(s.mult, 1);
  assert.equal(R.lift(m, 'onlyonce'), null);
});

test('remove undoes add exactly', () => {
  const m = plantedModel();
  const before = JSON.parse(JSON.stringify(m));
  const toks = R.tokenize('Brand new startup idea about pickleball courts');
  R.add(m, toks, 'pos', 'NewAuthor');
  R.add(m, toks, 'neg', 'founder2', 0.5);
  R.remove(m, toks, 'neg', 'founder2', 0.5);
  R.remove(m, toks, 'pos', '@newauthor');
  assert.deepEqual(m, before);
  // Removing more than was added floors at zero and deletes entries.
  const e = R.empty();
  R.add(e, ['abc'], 'neg', 'h');
  R.remove(e, ['abc', 'missing'], 'neg', 'h', 3);
  assert.deepEqual(e, R.empty());
});

test('prune bounds the vocabulary, keeping repeated positives', () => {
  const m = R.empty();
  for (let i = 0; i < 300; i++) R.add(m, ['bgword' + i], 'bg');
  for (let i = 0; i < 300; i++) R.add(m, ['bgword' + (i % 20)], 'bg'); // 20 frequent bg tokens
  for (let i = 0; i < 30; i++) {
    R.add(m, ['keep' + i], 'pos');
    R.add(m, ['keep' + i], 'pos');
  }
  for (let i = 0; i < 30; i++) R.add(m, ['onepos' + i], 'pos');
  R.prune(m, 50);
  const st = R.stats(m);
  assert.equal(st.vocab, 50);
  for (let i = 0; i < 30; i++) assert.equal(m.pos['keep' + i], 2, 'pos >= 2 survive');
  for (let i = 0; i < 20; i++) assert.equal(m.bg['bgword' + i], 16, 'frequent bg survive over singletons');
  // Never drop pos >= 2 before others, even when the bound is tighter than they are.
  R.prune(m, 10);
  assert.equal(R.stats(m).vocab, 10);
  assert.ok(Object.keys(m.pos).every((t) => t.startsWith('keep')));
  // Under the bound nothing changes.
  const snap = JSON.stringify(m);
  R.prune(m, 100);
  assert.equal(JSON.stringify(m), snap);
});

test('prune caps the author table at 5000', () => {
  const m = R.empty();
  for (let i = 0; i < 5100; i++) m.authors['a' + i] = [i < 100 ? 5 : 1, 0];
  R.prune(m);
  assert.equal(Object.keys(m.authors).length, 5000);
  for (let i = 0; i < 100; i++) assert.ok(m.authors['a' + i], 'busiest authors kept');
});

test('suggestKeywords finds planted terms and skips existing ones', () => {
  const m = plantedModel();
  const all = R.suggestKeywords(m, [], 50);
  const tokens = all.map((s) => s.token);
  for (const t of STARTUP) assert.ok(tokens.includes(t), `${t} in ${tokens}`);
  for (const t of [...SPORTS, ...FILLER]) assert.ok(!tokens.includes(t), `${t} should not be suggested`);
  for (const s of all) {
    assert.ok(s.count >= 3 && s.lift >= Math.LN2);
    assert.ok(Math.abs(s.lift - R.lift(m, s.token)) < 1e-12);
  }
  for (let i = 1; i < all.length; i++) {
    assert.ok(all[i - 1].count * all[i - 1].lift >= all[i].count * all[i].lift, 'sorted by count·lift');
  }
  assert.ok(R.suggestKeywords(m).length <= 12);
  assert.equal(R.suggestKeywords(m, [], 3).length, 3);

  // Tokens the existing keywords already match are skipped: case-insensitively, plurals and wildcards included.
  const filtered = R.suggestKeywords(m, ['Startups', '#fundraising', 'FOUNDER', 'invest*', 'Saas'], 50).map((s) => s.token);
  for (const t of ['founders', 'investors', 'saas']) assert.ok(!filtered.includes(t), t);
  // Not matched, so still suggested: "Startups" doesn't match "startup", and "#fundraising" only the hashtag.
  for (const t of ['startup', 'fundraising']) assert.ok(filtered.includes(t), t);
  assert.ok(filtered.includes('seed') && filtered.includes('runway'));
  assert.deepEqual(R.suggestKeywords(R.empty()), []);
  assert.deepEqual(R.suggestKeywords(null), []);
});

test('suggestKeywords collapses hashtag and plural variants into one suggestion', () => {
  const m = R.empty();
  for (let i = 0; i < 20; i++) R.add(m, ['startup', '#startups', 'seed'], 'pos');
  for (let i = 0; i < 100; i++) R.add(m, ['goal'], 'bg');
  const out = R.suggestKeywords(m, [], 10).map((s) => s.token);
  assert.equal(out.filter((t) => /startup/.test(t)).length, 1, out.join(','));
  assert.ok(out.includes('seed'));
  assert.ok(!R.suggestKeywords(m, ['startup'], 10).some((s) => /startup/.test(s.token)));
});

test('works on a model that went through storage, including Object.prototype names', () => {
  const m = JSON.parse(JSON.stringify(plantedModel()));
  R.add(m, ['constructor', 'tostring', 'startup'], 'pos', 'constructor');
  R.add(m, ['constructor'], 'pos', 'constructor');
  assert.equal(m.pos.constructor, 2);
  assert.deepEqual(m.authors.constructor, [2, 0]);
  const s = R.score(m, ['constructor', 'valueOf', 'hasOwnProperty'], 'toString');
  assert.ok(Number.isFinite(s.logLift) && Number.isFinite(s.mult));
  R.remove(m, ['constructor'], 'pos', 'constructor', 2);
  assert.ok(!Object.prototype.hasOwnProperty.call(m.pos, 'constructor'));
  assert.ok(Number.isFinite(R.stats(m).vocab));
});

test('stats reports counts and vocabulary', () => {
  const m = R.empty();
  R.add(m, ['aaa', 'bbb'], 'pos');
  R.add(m, ['bbb', 'ccc'], 'neg');
  R.add(m, ['ddd'], 'bg', null, 2);
  assert.deepEqual(R.stats(m), { nPos: 1, nNeg: 1, nBg: 2, vocab: 4 });
  assert.deepEqual(R.stats(null), { nPos: 0, nNeg: 0, nBg: 0, vocab: 0 });
});

test('suggestKeywords treats a token as covered exactly when the keyword matcher matches it', () => {
  const U = globalThis.Clout.util;
  const m = R.empty();
  for (let i = 0; i < 20; i++) R.add(m, ['studies', 'biases', 'movies', '#movies', 'seed'], 'pos');
  for (let i = 0; i < 100; i++) R.add(m, ['goal'], 'bg');
  const out = (kw) => R.suggestKeywords(m, kw, 10).map((s) => s.token);
  // "study" doesn't match "studies" in a post, so "studies" is still worth suggesting...
  assert.ok(out(['study']).includes('studies'));
  // ...while "bias" and "movie" already match "biases" and "movies" (and "#movies").
  assert.ok(!out(['bias']).includes('biases'));
  assert.ok(!out(['movie']).some((t) => /movies/.test(t)));
  for (const kw of ['study', 'bias', 'movie', 'movi*', '#movies', 'Studies']) {
    const match = U.keywordMatcher([kw]);
    const suggested = out([kw]);
    for (const t of ['studies', 'biases']) assert.equal(suggested.includes(t), match(t).length === 0, `${kw} / ${t}`);
  }
});
