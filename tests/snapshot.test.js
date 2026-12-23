const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
require('../src/content/dom.js');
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

test('pictures are at least 2x, and get smaller only when a canvas could not hold them', () => {
  assert.equal(Snap.scaleFor(598, 400, 1), 2);
  assert.equal(Snap.scaleFor(598, 400, 2.5), 2.5);
  assert.equal(Snap.scaleFor(598, 400, 4), 3);
  assert.equal(Snap.scaleFor(598, 15000, 1), 2, "25,000 characters, X's limit, still at 2x");
  const tall = Snap.scaleFor(598, 100000, 2);
  assert.ok(tall < 0.75 && Math.round(100000 * tall) <= 32000, 'thousands of short lines');
});

// ----------------------------------------------------------- the page's lines
// A page that sets text in lines of `cols` characters, 20px apart, breaking after spaces (or anywhere in a long word).

function layOut(text, cols, { col = 0, top = -300 } = {}) {
  const tops = [];
  let y = top;
  let x = col;
  for (const m of text.matchAll(/\n|[^\S\n]+|\S+/g)) {
    if (m[0] === '\n') { tops[m.index] = y; y += 20; x = 0; continue; }
    if (/\S/.test(m[0]) && x > 0 && x + m[0].length > cols) { y += 20; x = 0; }
    for (let i = 0; i < m[0].length; i++) {
      if (/\S/.test(m[0]) && x >= cols) { y += 20; x = 0; }
      tops[m.index + i] = y;
      x++;
    }
  }
  return tops;
}

function linesOf(text, tops, flow = { mid: null, half: 10 }) {
  global.document = {
    createRange: () => ({
      setStart(_, i) { this.i = i; },
      setEnd() {},
      getBoundingClientRect() { return { top: tops[this.i], height: 18 }; },
    }),
  };
  try { return Snap.pageLines({ data: text }, flow); } finally { delete global.document; }
}

// Regression: in Firefox at 125% or 200% a 25,000-character post came out a line longer in the picture than on the
// page, and its last line vanished behind the photo below.
test("a long text gets the page's own line breaks", () => {
  const text = 'the notebook was right and the sensors were wrong\n\nso we started again';
  assert.equal(linesOf(text, layOut(text, 20)), 'the notebook was\nright and the\nsensors were wrong\n\nso we started again');
  assert.equal(linesOf('one line only', layOut('one line only', 40)), 'one line only');
  const url = 'see example.com/a/very/long/path/that/goes/on/and/on ok';
  const out = linesOf(url, layOut(url, 16));
  assert.equal(out.replace(/\s/g, ''), url.replace(/\s/g, ''), 'nothing is lost');
  assert.ok(out.split('\n').every((l) => l.length <= 16));
  const ja = '毎朝だれかが気温を手で書きました。'.repeat(4);
  assert.equal(linesOf(ja, layOut(ja, 12)), ja.match(/.{1,12}/g).join('\n'), 'a language without spaces');
});

test('a line that starts with the next piece of the text gets its break too', () => {
  const flow = { mid: 9, half: 10 }; // the piece before ended on the line at 0-18
  assert.equal(linesOf(' bold words', layOut(' bold words', 40, { top: 0, col: 5 }), flow), ' bold words');
  assert.equal(linesOf('bold words', layOut('bold words', 40, { top: 20 }), flow), '\nbold words');
  const at = (top, extra = {}) => ({ localName: 'img', getBoundingClientRect: () => ({ top, height: 18 }), ...extra });
  const css = { display: 'inline-block', position: 'static' };
  assert.equal(Snap.startsLine(at(3), css, { mid: 9, half: 10 }), false, 'an emoji on the same line sits a little lower');
  assert.equal(Snap.startsLine(at(22), css, { mid: 9, half: 10 }), true);
  assert.equal(Snap.startsLine(at(22), css, { mid: null, half: 10 }), false, 'after a line break in the text itself');
  const block = { mid: 9, half: 10 };
  assert.equal(Snap.startsLine(at(40, { localName: 'div' }), { display: 'block', position: 'static' }, block), false);
  assert.equal(block.mid, null, 'a block is on lines of its own, and so is what follows it');
});

test('text on one line stays on one line, and longer text gets a little room', () => {
  const vals = (o) => ({ display: 'block', 'line-height': '20px', 'font-size': '15px', width: '534px', height: '20px', direction: 'ltr', ...o });
  const one = vals({ display: 'inline-flex', width: '84.05px' }); // a mention
  assert.equal(Snap.lineCss({ whiteSpace: 'pre-wrap' }, one, null), 'white-space:pre;');
  assert.equal(Snap.lineCss({ whiteSpace: 'normal' }, vals(), null), 'white-space:nowrap;');
  const text = vals({ height: '200px' });
  assert.equal(Snap.lineCss({ whiteSpace: 'pre-wrap' }, text, null), 'width:536px;max-width:none;flex-shrink:0;');
  const inner = vals({ display: 'inline' });
  assert.equal(Snap.lineCss({ whiteSpace: 'pre-wrap' }, inner, text), '');
  assert.equal(inner.flow, text.flow, 'the pieces of a text share its lines');
  assert.match(Snap.lineCss({ whiteSpace: 'pre-wrap' }, vals({ height: '200px', direction: 'rtl' }), null), /margin-left:-2px;$/);
  assert.equal(Snap.lineCss({ whiteSpace: 'pre-wrap' }, vals({ '-webkit-line-clamp': '1' }), null), '', 'cut-off text needs to wrap for its "…"');
});

// ------------------------------------------------------------------ Show more

/** An article like X's, with just what copying asks of it. `quoted` puts a second text into a quoted post. */
function post({ id = '1001', text = 'cut', more = 'button', quoteMore = false } = {}) {
  const article = { isConnected: true, id, top: 500, presses: 0 };
  const quote = { role: 'link' };
  const el = (localName, inside, extra) => ({ localName, parentElement: { closest: () => (inside ? quote : null) }, ...extra });
  article.button = more && el(more, false, { click: () => { article.presses++; article.onPress(); } });
  article.text = el('div', false, { textContent: text, getBoundingClientRect: () => ({ height: 80 }) });
  const quoteButton = el('button', true, { click: () => assert.fail('the quoted post is left alone') });
  const quoteText = el('div', true, { textContent: 'a quoted post, longer than the text of this one', getBoundingClientRect: () => ({ height: 20 }) });
  const bar = { getBoundingClientRect: () => ({ top: article.top }) };
  article.contains = (n) => n === quote || n === bar;
  article.querySelectorAll = (sel) => {
    if (sel.includes('show-more')) return [...(quoteMore ? [quoteButton] : []), ...(article.button ? [article.button] : [])];
    if (sel.includes('tweetText')) return [article.text, quoteText];
    return [{ querySelector: () => ({}), getAttribute: () => `/someone/status/${article.id}` }]; // the permalink
  };
  article.querySelector = () => ({ closest: () => bar });
  article.unfold = (full) => { article.button = null; article.text.textContent = full; article.top += 400; };
  return article;
}

/** Runs `fn` with just enough of a page; tell() reports a change to it, as a MutationObserver would. */
async function onPage(fn) {
  const observers = new Set();
  const listeners = {};
  const page = { scrolled: 0, tell: () => { for (const o of [...observers]) o(); }, scroll: () => listeners.scroll && listeners.scroll() };
  Object.assign(global, {
    document: { body: {}, scrollingElement: { scrollBy: ({ top }) => { page.scrolled += top; } } },
    MutationObserver: class { constructor(f) { this.f = f; } observe() { observers.add(this.f); } disconnect() { observers.delete(this.f); } },
    addEventListener: (type, f) => { listeners[type] = f; },
    removeEventListener: (type) => { delete listeners[type]; },
  });
  try {
    await fn(page);
    assert.equal(observers.size, 0, 'nothing keeps watching');
    assert.deepEqual(listeners, {});
  } finally {
    for (const k of ['document', 'MutationObserver', 'addEventListener', 'removeEventListener']) delete global[k];
  }
}

test('"Show more" is pressed, and the page follows so the camera button stays in its place', () => onPage(async (page) => {
  const a = post();
  a.onPress = () => setTimeout(() => { page.tell(); a.unfold('cut, and all the rest of it'); page.tell(); }, 5);
  assert.equal(await Snap.expand(a, a.button), true);
  assert.equal(a.presses, 1);
  assert.equal(page.scrolled, 400);
  // Someone who scrolls while X is at it keeps what they scrolled to.
  page.scrolled = 0;
  const b = post();
  b.onPress = () => setTimeout(() => { b.top -= 150; page.scroll(); b.unfold('cut, and all the rest of it'); page.tell(); }, 5);
  assert.equal(await Snap.expand(b, b.button), true);
  assert.equal(page.scrolled, 400);
}));

test('a "Show more" that is a link, or belongs to the quoted post, is never pressed', () => onPage(async () => {
  const link = post({ more: 'a' });
  assert.equal(await Snap.expand(link, link.button), false);
  assert.equal(link.presses, 0);
  const quoting = Snap.showMore(post({ more: null, quoteMore: true }));
  assert.deepEqual(quoting, { own: null, quote: true });
  const both = post({ quoteMore: true });
  assert.deepEqual(Snap.showMore(both), { own: both.button, quote: true });
}));

test('the text is not taken when X unloads the post, gives its place to another one or never answers', () => onPage(async (page) => {
  const reused = post();
  reused.onPress = () => setTimeout(() => { reused.id = '2002'; reused.unfold('another post, a much longer one'); page.tell(); }, 5);
  assert.equal(await Snap.expand(reused, reused.button), false);
  const gone = post();
  gone.onPress = () => setTimeout(() => { gone.isConnected = false; page.tell(); }, 5);
  assert.equal(await Snap.expand(gone, gone.button), false);
  const empty = post();
  empty.onPress = () => { empty.button = null; page.tell(); }; // the button goes, the text doesn't come
  assert.equal(await Snap.expand(empty, { localName: 'button', click: () => empty.onPress() }), false);
  assert.equal(page.scrolled, 0);
}));
