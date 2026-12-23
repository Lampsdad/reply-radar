const test = require('node:test');
const assert = require('node:assert/strict');
require('../src/shared/util.js');
const Dom = require('../src/content/dom.js');
require('../src/content/ui.js');
const { placePanel } = globalThis.Clout.ui;

// The left and right edge of X's posts at these window widths, as measured on x.com.
const X = {
  1920: [603, 1203], 1400: [343, 943], 1280: [283, 883], 1200: [149, 749], 1100: [99, 699], 1050: [109, 709], 1020: [94, 694], 1000: [74, 674],
  960: [179, 779], 900: [159, 759], 800: [125, 725], 720: [99, 699], 690: [89, 689], 650: [88, 650], 500: [68, 500], 400: [68, 400],
};
const page = (vw, vh = 900, more = {}) => ({ vw, vh, posts: { left: X[vw][0], right: X[vw][1] }, corner: vw >= 1100 ? vh - 134 : vh, ...more });
const WIDTH = { full: 360, small: 40 };
// How many px of the posts' width it covers.
const covers = (p, place, width = place.width || WIDTH[place.size]) => {
  const at = place.at || { right: 24, bottom: 144 };
  const right = p.vw - at.right;
  return Math.max(0, Math.min(right, p.posts.right) - Math.max(right - width, p.posts.left));
};

test('by default the panel is whole, narrower or a button, and off the posts wherever X leaves any room', () => {
  const sizes = Object.keys(X).map((vw) => [Number(vw), placePanel(page(Number(vw)))]);
  assert.deepEqual(sizes.filter(([, p]) => p.size === 'full').map(([w]) => w), [1100, 1200, 1280, 1400, 1920]);
  assert.deepEqual(sizes.filter(([, p]) => p.size === 'narrow').map(([w, p]) => [w, p.width]), [[1000, 302], [1020, 302], [1050, 317]]);
  for (const [vw, place] of sizes) {
    if (place.size === 'full') assert.equal(place.at, null, `${vw}: in content.css's own corner`);
    if (vw >= 800) assert.equal(covers(page(vw), place), 0, vw);
    else assert.ok(covers(page(vw), place) <= 40, vw);
    assert.equal(place.mine, false);
  }
});

test('a classic scrollbar takes 15px without tipping the panel over', () => {
  for (const [vw, size] of [[1100, 'full'], [1050, 'narrow'], [1000, 'narrow'], [960, 'small']]) {
    const p = { ...page(vw), vw: vw - 15, posts: { left: X[vw][0] - 7, right: X[vw][1] - 7 } };
    const place = placePanel(p);
    assert.equal(place.size, size, vw);
    assert.equal(covers(p, place), 0, vw);
  }
});

test('the measurements decide, not the window: a page of X with a wide column leaves the button only, above X\'s own', () => {
  const place = placePanel(page(1400, 900, { posts: { left: 343, right: 1323 } }));
  assert.equal(place.size, 'small');
  assert.equal(place.at.bottom, 146, '12px above the top of Grok\'s button');
  assert.ok(place.at.right + 40 <= 1400 - 1323);
  assert.equal(placePanel(page(1400, 900, { posts: { left: 343, right: 1323 } }), { open: true }).at.bottom, 146);
});

test('without a column to measure it goes by the window', () => {
  assert.equal(placePanel(page(1400, 900, { posts: null })).size, 'full');
  assert.equal(placePanel(page(720, 900, { posts: null })).size, 'small');
});

test('a place you dragged it to is kept in a wide window, and left alone by the sizes of a narrow one', () => {
  const pos = { right: 600, bottom: 200, beside: false };
  const wide = placePanel(page(1400), { pos });
  assert.deepEqual([wide.at, wide.mine, wide.spot], [pos, true, null]);
  const narrow = placePanel(page(1050), { pos });
  assert.deepEqual([narrow.at, narrow.mine, narrow.spot], [{ right: 12, bottom: 200 }, false, 'narrow']);
  assert.deepEqual(placePanel(page(720), { pos }), placePanel(page(720)));
});

test('a place beside the posts in one window isn\'t used where it would be on top of them', () => {
  const pos = { right: 300, bottom: 200, beside: true }; // from a 1920px window
  assert.deepEqual(placePanel(page(1920), { pos }).at, pos);
  const place = placePanel(page(1280), { pos });
  assert.deepEqual([place.size, place.at, place.mine], ['full', { right: 24, bottom: 200 }, false]);
  assert.equal(covers(page(1280), place), 0);
  // Put over the posts on purpose, or saved before Reply Radar noted which: it stays.
  for (const beside of [false, undefined]) assert.deepEqual(placePanel(page(1280), { pos: { ...pos, beside } }).at, { ...pos, beside });
  // On the left, over X's menu.
  assert.equal(placePanel(page(1920), { pos: { right: 1540, bottom: 200, beside: true } }).mine, true);
  assert.equal(placePanel(page(1280), { pos: { right: 1540, bottom: 200, beside: true } }).mine, false);
});

test('where you put it in a narrow window holds for its own size only', () => {
  const spots = { narrow: { right: 400, bottom: 90 }, button: { right: 300, bottom: 500 } };
  assert.deepEqual([placePanel(page(1050), { spots }).at, placePanel(page(1050), { spots }).mine], [spots.narrow, true]);
  assert.deepEqual([placePanel(page(720), { spots }).at, placePanel(page(720), { spots }).mine], [spots.button, true]);
  assert.deepEqual(placePanel(page(1400), { spots }).at, null);
  // The list opens where the button is, unless you put the list somewhere itself.
  assert.deepEqual(placePanel(page(720), { spots, open: true }).at, spots.button);
  const list = { right: 200, bottom: 84 };
  assert.deepEqual(placePanel(page(720), { spots: { ...spots, list }, open: true }).at, list);
  assert.equal(placePanel(page(1400), { spots, open: true }).size, 'full', 'there is nothing to open in a wide window');
});

test('measures X\'s column, and its closed buttons in the corner', () => {
  const el = (left, top, width, height) => ({ offsetHeight: height, getBoundingClientRect: () => ({ left, top, right: left + width, bottom: top + height, width, height }) });
  const doc = (column, ...drawers) => ({
    documentElement: { clientWidth: 1265, clientHeight: 900 }, querySelector: () => column, querySelectorAll: () => drawers,
  });
  assert.deepEqual(Dom.columns(doc(el(283.4, 0, 600, 4000), el(1190, 766, 55, 55), el(1190, 833, 55, 55))), { vw: 1265, vh: 900, posts: { left: 283, right: 883 }, corner: 766 });
  assert.deepEqual(Dom.columns(doc(null)), { vw: 1265, vh: 900, posts: null, corner: 900 });
  // An open drawer isn't a button (the panel steps aside for it), and one X doesn't show has no height.
  assert.equal(Dom.columns(doc(el(0, 0, 0, 0), el(850, 280, 400, 600), el(0, 0, 0, 0))).corner, 900);
  assert.equal(Dom.columns(doc(el(0, 0, 0, 0))).posts, null);
});
