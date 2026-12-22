const test = require('node:test');
const assert = require('node:assert/strict');
const Snap = require('../src/content/snapshot.js');

test('parses unicode-range lists, including ? wildcards', () => {
  assert.deepEqual(Snap.parseRanges('U+0-FF, U+131, U+152-153'), [[0, 0xff], [0x131, 0x131], [0x152, 0x153]]);
  assert.deepEqual(Snap.parseRanges('U+??,U+4??'), [[0, 0xff], [0x400, 0x4ff]]);
  assert.equal(Snap.parseRanges(''), null, 'no range: the face covers everything');
});

const face = (family, weight, range) => {
  const [lo, hi = lo] = String(weight).split(' ').map(Number);
  return { family, name: family, url: `https://fonts.test/${family}-${weight}-${range || 'all'}.woff2`, weight: String(weight), lo, hi, range, ranges: Snap.parseRanges(range) };
};
const chirp = [
  face('twitterchirp', 400, 'U+0-FF'), face('twitterchirp', 400, 'U+400-45F'),
  face('twitterchirp', 700, 'U+0-FF'), face('twitterchirp', 700, 'U+400-45F'),
  face('twitterchirp', 800, 'U+0-FF'),
];

test('embeds only the fonts the post uses: named families, used weights, covered characters', () => {
  const used = Snap.pickFaces([...chirp, face('unused', 400)], {
    families: new Set(['twitterchirp', '-apple-system']), weights: new Set([400, 700]), text: 'Hello world',
  });
  assert.deepEqual(used.map((f) => f.url).sort(), [
    'https://fonts.test/twitterchirp-400-U+0-FF.woff2', 'https://fonts.test/twitterchirp-700-U+0-FF.woff2',
  ]);
  const cyrillic = Snap.pickFaces(chirp, { families: new Set(['twitterchirp']), weights: new Set([400]), text: 'Привет' });
  assert.deepEqual(cyrillic.map((f) => f.url), ['https://fonts.test/twitterchirp-400-U+400-45F.woff2']);
});

test('a weight the family lacks gets the nearest face; a variable face covers its whole range', () => {
  const near = Snap.pickFaces(chirp, { families: new Set(['twitterchirp']), weights: new Set([600]), text: 'a' });
  assert.deepEqual(near.map((f) => f.weight), ['700']);
  const xvf = Snap.pickFaces([face('xvf', '200 800', 'U+0-FF')], { families: new Set(['xvf']), weights: new Set([500, 700]), text: 'a' });
  assert.equal(xvf.length, 1);
});

test('reads colour opacity in rgb, rgba and slash forms', () => {
  assert.equal(Snap.alphaOf('rgb(0, 0, 0)'), 1);
  assert.equal(Snap.alphaOf('rgba(0, 0, 0, 0)'), 0);
  assert.equal(Snap.alphaOf('rgba(231, 233, 234, 0.03)'), 0.03);
  assert.equal(Snap.alphaOf('oklch(0.2 0.01 250 / 0.5)'), 0.5);
  assert.equal(Snap.alphaOf('color(srgb 0 0 0 / 40%)'), 0.4);
  assert.equal(Snap.alphaOf('transparent'), 0);
  assert.equal(Snap.alphaOf(''), 0);
});

test('writes inherited properties only where they change, others only where they leave the default', () => {
  const props = ['color', 'font-size', 'margin-top', 'display', 'overflow-y', 'width'];
  const defaults = { color: 'rgb(0, 0, 0)', 'font-size': '16px', 'margin-top': '0px', display: 'block', 'overflow-y': 'visible', width: 'auto' };
  const parent = { color: 'rgb(231, 233, 234)', 'font-size': '15px' };
  const css = Snap.styleText(
    { color: 'rgb(231, 233, 234)', 'font-size': '13px', 'margin-top': '0px', display: 'flex', 'overflow-y': 'auto', width: '598px' },
    parent, defaults, props);
  // color matches the parent (inherits), margin matches the default; display and width are always written;
  // a scrolling box can't scroll in a picture, so it is clipped instead of drawing a scrollbar.
  assert.equal(css, 'font-size:13px;display:flex;overflow-y:hidden;width:598px;');
  // The top of the copy inherits nothing from the page, so it writes every inherited value.
  assert.match(Snap.styleText({ color: 'rgb(0, 0, 0)' }, null, defaults, ['color']), /^color:rgb\(0, 0, 0\);$/);
  assert.ok(Snap.INHERITED.has('font-family') && !Snap.INHERITED.has('margin-top'));
});

// Regression: X sets `border: 0 solid` on everything, so a style without a width is a line. Leaving out
// a width of 0 (the default) made the picture draw every border at the browser's 3px "medium".
test('a border style always comes with its width', () => {
  const props = ['border-top-style', 'border-top-width', 'outline-style', 'outline-width'];
  const defaults = { 'border-top-style': 'none', 'border-top-width': '0px', 'outline-style': 'none', 'outline-width': '0px' };
  const css = Snap.styleText({ 'border-top-style': 'solid', 'border-top-width': '0px', 'outline-style': 'none', 'outline-width': '0px' }, null, defaults, props);
  assert.equal(css, 'border-top-style:solid;border-top-width:0px;');
});

test('text X cuts off after some lines stays cut off', () => {
  const css = Snap.styleText({ '-webkit-line-clamp': '5', display: 'flow-root' }, null, { '-webkit-line-clamp': 'none', display: 'block' }, ['-webkit-line-clamp', 'display']);
  assert.match(css, /-webkit-line-clamp:5;/);
  assert.match(css, /display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;height:auto;$/);
  // Firefox doesn't list the property, so it is asked for by name.
  const listed = ['color', 'width'];
  assert.ok(Snap.propList({ length: 2, item: (i) => listed[i] }).includes('-webkit-line-clamp'));
});
