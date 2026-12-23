const test = require('node:test');
const assert = require('node:assert/strict');
const { util: U } = require('./load');

test('fmtNum moves to the next unit when rounding reaches 1000', () => {
  const cases = [
    [999.5, '1k'], [999.9, '1k'], [-999.6, '-1k'],
    [999500, '1M'], [999999, '1M'],
    [999.5e6, '1B'], [999.6e6, '1B'],
  ];
  for (const [n, want] of cases) assert.equal(U.fmtNum(n), want, String(n));
});

test('fmtNum keeps its usual output elsewhere', () => {
  const cases = [
    [null, '–'], [undefined, '–'], [NaN, '–'], [Infinity, '–'],
    [0, '0'], [0.4, '0'], [7, '7'], [42.5, '43'], [999, '999'], [999.4, '999'], [-5, '-5'], [-999.5, '-999'],
    [1000, '1k'], [1049, '1k'], [1050, '1.1k'], [1234, '1.2k'], [9940, '9.9k'], [9999, '10k'],
    [10000, '10k'], [12345, '12k'], [500000, '500k'], [999499, '999k'],
    [1e6, '1M'], [1.24e6, '1.2M'], [9.99e6, '10M'], [12e6, '12M'], [123456789, '123M'], [999.4e6, '999M'],
    [1e9, '1B'], [2.4e9, '2.4B'], [12e9, '12B'], [-1234, '-1.2k'],
  ];
  for (const [n, want] of cases) assert.equal(U.fmtNum(n), want, String(n));
});

test('fmtAge moves to the next unit when rounding reaches it', () => {
  assert.equal(U.fmtAge(59.5), '1h');
  assert.equal(U.fmtAge(59.9), '1h');
  assert.equal(U.fmtAge(1410), '1d'); // 23.5h
  assert.equal(U.fmtAge(1439), '1d');
});

test('fmtAge keeps its usual output elsewhere', () => {
  const cases = [
    [null, '–'], [NaN, '–'], [-3, 'now'], [0, 'now'], [0.9, 'now'],
    [1, '1m'], [1.4, '1m'], [30, '30m'], [59.4, '59m'],
    [60, '1h'], [63, '1.1h'], [90, '1.5h'], [597, '9.9h'], [599, '10h'], [600, '10h'], [754, '13h'], [1409, '23h'],
    [1440, '1d'], [2159, '1d'], [2160, '2d'], [10080, '7d'],
  ];
  for (const [n, want] of cases) assert.equal(U.fmtAge(n), want, String(n));
});

test('parseList in handles mode strips "@", spaces and profile URLs, and splits on spaces', () => {
  const h = (s) => U.parseList(s, { handles: true });
  assert.deepEqual(h('@ nora_ml'), ['nora_ml']);
  assert.deepEqual(h('@a @b'), ['a', 'b']);
  assert.deepEqual(h('@a, @b\n@c'), ['a', 'b', 'c']);
  assert.deepEqual(h('@A @a a'), ['A']);
  assert.deepEqual(h('https://x.com/nora_ml, https://twitter.com/lab_lead/with_replies'), ['nora_ml', 'lab_lead']);
  assert.deepEqual(h(''), []);
  assert.deepEqual(h('@'), []);
});

test('parseList without handles mode is unchanged', () => {
  assert.deepEqual(U.parseList('follow for follow, like and retweet'), ['follow for follow', 'like and retweet']);
  assert.deepEqual(U.parseList('@ nora_ml'), ['@ nora_ml']);
  assert.deepEqual(U.parseList('a\nb,,  a , c'), ['a', 'b', 'c']);
  assert.deepEqual(U.parseList(null), []);
});

test('normHandle', () => {
  assert.equal(U.normHandle('https://x.com/DemoUser'), 'DemoUser');
  assert.equal(U.normHandle('https://www.x.com/DemoUser/'), 'DemoUser');
  assert.equal(U.normHandle('HTTPS://Twitter.com/DemoUser'), 'DemoUser');
  assert.equal(U.normHandle(' @ DemoUser '), 'DemoUser');
  assert.equal(U.normHandle(null), '');
  assert.equal(U.normHandle('https://example.com/DemoUser'), 'https://example.com/DemoUser', 'other sites are left alone');
});

test('isPlainObject tells backup objects from arrays, null and primitives', () => {
  assert.equal(U.isPlainObject({}), true);
  assert.equal(U.isPlainObject({ a: 1 }), true);
  for (const v of [null, undefined, [], [1], 'x', 1, true]) assert.equal(U.isPlainObject(v), false, JSON.stringify(v));
});

test('parseList takes the commas of Chinese, Japanese and Arabic keyboards, and semicolons', () => {
  assert.deepEqual(U.parseList('面包，咖啡、茶；milk; سكر، شاي'), ['面包', '咖啡', '茶', 'milk', 'سكر', 'شاي']);
  assert.deepEqual(U.parseList('@a，@b、@c', { handles: true }), ['a', 'b', 'c']);
});

test('countOf picks the singular for what is shown, not for the exact number', () => {
  assert.equal(U.countOf(1, 'view', 'views'), '1 view');
  assert.equal(U.countOf(0, 'view', 'views'), '0 views');
  assert.equal(U.countOf(2, 'reply', 'replies'), '2 replies');
  assert.equal(U.countOf(1200, 'view', 'views'), '1.2k views');
});

test('normHandle ignores what a hand-edited backup can hold', () => {
  for (const v of [{}, [], true, undefined]) assert.equal(U.normHandle(v), '');
});

const finds = (keyword, text) => U.keywordMatcher([keyword])(text).length > 0;

test('keywords match the usual spellings of the same words', () => {
  const same = [
    ["don't", 'I don’t know'], ["baker's", 'the baker’s dozen'], ['café', 'my cafe\u0301 is open'], ['home baking', 'home  baking'],
    ['home baking', 'home\nbaking'], ['home baking', 'home-baking'], ['home baking', '#HomeBaking'], ['home-baking', 'home baking'],
    ['bread', 'BREAD!'], ['bread', 'two breads'], ['bread', 'ＢＲＥＡＤ'], ['crypto*', 'cryptography'], ['$btc', 'buy $BTC now'],
    ['#ai', 'all about #AI!'], ['#ai*', '#airdrop'], ['c++', 'I write C++, mostly'], ['1. FC Köln', 'heute spielt der 1. FC Köln'], ['node.js', 'use Node.js'],
  ];
  for (const [k, text] of same) assert.ok(finds(k, text), `${k} in ${JSON.stringify(text)}`);
  for (const [k, text] of [['bread', 'breadth'], ['ai', 'said'], ['home baking', 'home is baking'], ['cat', 'concatenate'],
    ['#ai', '#airdrop now'], ['$eth', '$ethos'], ['c++', 'abc++'], ['*', 'anything']]) {
    assert.ok(!finds(k, text), `${k} not in ${text}`);
  }
});

test('keywords in scripts without spaces match inside a sentence', () => {
  for (const [k, text] of [['面包', '我喜欢面包和咖啡'], ['パン', '毎朝パンを焼く'], ['빵', '빵을 구웠다'], ['ขนมปัง', 'ฉันชอบขนมปังมาก'], ['claude', '我用Claude写代码']]) {
    assert.ok(finds(k, text), `${k} in ${text}`);
  }
  assert.ok(!finds('面包', '我喜欢咖啡'));
});

test('long work can be done in slices, with the page having its turn in between', async (t) => {
  t.after(() => delete globalThis.document);
  const work = function* (n) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const until = performance.now() + 2;
      while (performance.now() < until);
      sum += i;
      yield;
    }
    return sum;
  };
  for (const [pause, hidden] of [[0, false], [3, false], [3, true]]) {
    globalThis.document = { hidden };
    let turns = 0;
    const timer = setInterval(() => turns++, 1);
    t.after(() => clearInterval(timer));
    assert.equal(await U.paced(work(40), pause), 780);
    assert.ok(turns >= 3, `${turns} turns`);
  }
  assert.equal(await U.paced(work(0)), 0);
  await assert.rejects(U.paced((function* () { yield; throw new Error('broken'); })()), /broken/);
});
