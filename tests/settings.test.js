const test = require('node:test');
test('onboarding is pending only on a first run with nothing logged', () => {
  const { settings } = require('./load');
  assert.equal(settings.onboardingPending(null, {}), true);
  assert.equal(settings.onboardingPending({ done: true }, {}), false);
  assert.equal(settings.onboardingPending(null, { replyLog: { 1: {} } }), false);
  assert.equal(settings.onboardingPending(null, { postLog: { 1: {} } }), false);
  assert.match(settings.importUrl(), /^https:\/\/x\.com\/home#rr-import=180$/);
});
const assert = require('node:assert/strict');
const { settings } = require('./load');

const { DEFAULTS, normalize } = settings;

test('a blank, null or non-numeric number setting falls back to its default, not the range minimum', () => {
  for (const bad of ['', '  ', null, undefined, true, false, '24h', 'abc', [], [5], {}]) {
    const s = normalize({ maxAgeHours: bad, replyShare: bad, competitionK: bad, lifespanMin: bad, myFollowersOverride: bad });
    assert.equal(s.maxAgeHours, DEFAULTS.maxAgeHours, `maxAgeHours from ${JSON.stringify(bad)}`);
    assert.equal(s.replyShare, DEFAULTS.replyShare, `replyShare from ${JSON.stringify(bad)}`);
    assert.equal(s.competitionK, DEFAULTS.competitionK, `competitionK from ${JSON.stringify(bad)}`);
    assert.equal(s.lifespanMin, DEFAULTS.lifespanMin, `lifespanMin from ${JSON.stringify(bad)}`);
    assert.equal(s.myFollowersOverride, 0, 'empty follower override means auto-detect');
  }
  // Saving null over stored settings (what an emptied field sends) resets that key only.
  const stored = normalize({ maxAgeHours: 48, dimThreshold: 40 });
  const next = normalize({ ...stored, maxAgeHours: null });
  assert.equal(next.maxAgeHours, 24);
  assert.equal(next.dimThreshold, 40);
});

test('real numbers and numeric strings are still accepted and clamped', () => {
  assert.equal(normalize({ maxAgeHours: 48 }).maxAgeHours, 48);
  assert.equal(normalize({ maxAgeHours: '48' }).maxAgeHours, 48);
  assert.equal(normalize({ maxAgeHours: ' 6 ' }).maxAgeHours, 6);
  assert.equal(normalize({ replyShare: '0.1' }).replyShare, 0.1);
  assert.equal(normalize({ maxAgeHours: 500 }).maxAgeHours, 168);
  assert.equal(normalize({ maxAgeHours: 0 }).maxAgeHours, 1, 'an explicit 0 is a number and clamps');
  assert.equal(normalize({ myFollowersOverride: 0 }).myFollowersOverride, 0);
  assert.equal(normalize({ myFollowersOverride: 1234 }).myFollowersOverride, 1234);
  assert.equal(normalize({ nicheBoost: 3.6 }).nicheBoost, 3.6);
  assert.equal(normalize({ dimThreshold: 100 }).dimThreshold, 100);
  assert.equal(normalize({ competitionK: Infinity }).competitionK, DEFAULTS.competitionK);
});

test('myHandle accepts a pasted profile URL or "@ name"', () => {
  const cases = {
    'https://x.com/DemoUser': 'DemoUser',
    'https://x.com/DemoUser/with_replies': 'DemoUser',
    'http://www.twitter.com/someone?s=20': 'someone',
    'https://mobile.twitter.com/someone/status/1': 'someone',
    'https://x.com/someone#top': 'someone',
    'x.com/someone': 'someone',
    '  @someone  ': 'someone',
    '@ someone': 'someone',
    someone: 'someone',
    '': '',
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(normalize({ myHandle: input }).myHandle, want, input);
  assert.equal(normalize({ myHandle: null }).myHandle, '');
});

test('there is no built-in account: the handle starts empty', () => {
  assert.equal(normalize().myHandle, '');
  assert.equal(normalize({}).myHandle, '');
});

test('handle lists split on spaces and accept URLs; keyword lists keep their spaces', () => {
  assert.deepEqual(normalize({ favoriteAuthors: '@a @b' }).favoriteAuthors, ['a', 'b']);
  assert.deepEqual(normalize({ favoriteAuthors: ['@a @b', 'c'] }).favoriteAuthors, ['a', 'b', 'c']);
  assert.deepEqual(normalize({ ignoredAuthors: '@ spam, https://x.com/bot/with_replies' }).ignoredAuthors, ['spam', 'bot']);
  assert.deepEqual(normalize({ mutedKeywords: 'follow for follow, like and retweet' }).mutedKeywords, ['follow for follow', 'like and retweet']);
  assert.deepEqual(normalize({ nicheKeywords: ['large language models'] }).nicheKeywords, ['large language models']);
});

test('languages may be written as names; what is not a language is reported', () => {
  assert.deepEqual(normalize({ languages: 'English, German' }).languages, ['en', 'de']);
  assert.deepEqual(normalize({ languages: 'en-US, pt_BR, Deutsch, 日本語, Haitian Creole' }).languages, ['en', 'pt', 'de', 'ja', 'ht']);
  assert.deepEqual(normalize({ languages: 'en de' }).languages, ['en', 'de']);
  assert.deepEqual(normalize({ languages: 'Klingonese' }).languages, []);
  assert.deepEqual(settings.badEntries('languages', ['English', 'Klingonese']), ['Klingonese']);
  assert.deepEqual(settings.badEntries('languages', ['en', 'Deutsch']), []);
});

test('handle lists hold only what can be an X handle', () => {
  assert.deepEqual(normalize({ ignoredAuthors: ['ok_name', 'not-a-handle', 'waytoolongforahandle'] }).ignoredAuthors, ['ok_name']);
  assert.deepEqual(settings.badEntries('favoriteAuthors', ['ok_name', 'not-a-handle']), ['not-a-handle']);
  assert.deepEqual(settings.badEntries('nicheKeywords', ['anything goes']), []);
});

test('two saves at once keep both changes', async () => {
  const before = globalThis.browser;
  const stored = {};
  globalThis.browser = { storage: { local: {
    get: async () => { await new Promise((r) => setTimeout(r, 2)); return structuredClone(stored); },
    set: async (o) => { await new Promise((r) => setTimeout(r, 2)); Object.assign(stored, structuredClone(o)); },
  } } };
  try {
    await Promise.all([settings.save({ showBadges: false }), settings.save({ dimThreshold: 40 }), settings.save({ showPanel: false })]);
    assert.deepEqual([stored.settings.showBadges, stored.settings.dimThreshold, stored.settings.showPanel], [false, 40, false]);
  } finally {
    globalThis.browser = before;
  }
});

test('while the first import runs, setup is not over', () => {
  const now = Date.now();
  const running = { done: false, how: 'importing', at: now - 60000 };
  assert.equal(settings.onboardingPending(running, { replyLog: { 1: {} } }, now), true);
  assert.equal(settings.importing(running, now), true);
  // An import whose tab was closed doesn't hide the badges for good.
  const lost = { ...running, at: now - 2 * 3600e3 };
  assert.equal(settings.onboardingPending(lost, { replyLog: { 1: {} } }, now), false);
  assert.equal(settings.onboardingPending(lost, {}, now), true, 'nothing imported: ask again');
  assert.equal(settings.importing({ done: true, how: 'imported', at: now }, now), false);
});

test('the place you dragged the panel to is kept with whether it was beside the posts', () => {
  assert.equal(normalize({}).panelPos, null);
  assert.deepEqual(normalize({ panelPos: { right: 300, bottom: 200, beside: true } }).panelPos, { right: 300, bottom: 200, beside: true });
  assert.deepEqual(normalize({ panelPos: { right: 300, bottom: 200 } }).panelPos, { right: 300, bottom: 200, beside: false }, 'saved by an older version');
  for (const bad of [{ right: 'x', bottom: 2 }, 5, {}]) assert.equal(normalize({ panelPos: bad }).panelPos, null);
});
