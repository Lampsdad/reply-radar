// Copy a post as a picture, for sending to someone who doesn't use X.
// The post's elements are copied with the styles the page computed for them, its pictures and
// fonts are inlined as data URLs, and the copy is drawn through an SVG <foreignObject> onto a
// canvas. It all happens in this tab, so the extension needs no new permission: pictures and
// fonts are read from X's own servers, the way the page reads them, and nothing goes anywhere
// else. The PNG goes to the clipboard, or is downloaded if the browser won't allow that.
// A long post that X cuts off in the feed is unfolded first, with X's own "Show more" button. A post it quotes, which X
// cuts off everywhere, is read with the whole text X sent for it.
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});

  const XHTML_NS = 'http://www.w3.org/1999/xhtml';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  // Reply Radar's own pieces stay out of the picture.
  const SKIP_SELECTOR = '.clout-badge, .clout-copy';
  const DROP_TAGS = new Set(['script', 'style', 'link', 'meta', 'noscript', 'template', 'source', 'track']);
  // Elements whose content can't be copied: they keep their box, empty.
  const BLANK_TAGS = new Set(['iframe', 'embed', 'object', 'input', 'textarea', 'select', 'audio']);
  // A still picture needs no motion, interaction or scrolling properties. Custom properties are left
  // out too: the computed values of the real properties already carry them. (d: the path keeps its attribute.)
  const SKIP_PROP = /^(?:--|transition|animation|will-change$|cursor$|pointer-events$|(?:-webkit-|-moz-)?user-select$|-webkit-tap-highlight-color$|touch-action$|scroll|overscroll|caret|content-visibility$|contain-intrinsic|view-transition|view-timeline|timeline-scope$|anchor|position-anchor$|position-try|interactivity$|d$)/;
  // Written out even when they match the browser's default, so the copy keeps the page's layout.
  const ALWAYS = new Set(['display', 'position', 'box-sizing', 'width', 'height']);
  // A line's width goes with its style. X gives every element "border: 0 solid": the 0 matches a plain
  // element's (whose style is none), but left out next to "solid" it would come back as the 3px default.
  const LINE_WIDTH = /^(.+)-width$/;
  const drawsLine = (p, vals) => {
    const m = LINE_WIDTH.exec(p);
    const style = m && vals[`${m[1]}-style`];
    return !!style && style !== 'none';
  };
  // Inherited properties are written only where they differ from the parent's; the rest only where
  // they differ from a plain element's default. (A missing name here costs size, not correctness,
  // unless the value equals the default while the parent's doesn't.)
  const INHERITED = new Set((
    'border-collapse border-spacing caption-side color color-scheme accent-color direction empty-cells ' +
    'font-family font-feature-settings font-kerning font-language-override font-optical-sizing font-palette ' +
    'font-size font-size-adjust font-stretch font-width font-style font-synthesis font-synthesis-position ' +
    'font-synthesis-small-caps font-synthesis-style font-synthesis-weight font-variant font-variant-alternates ' +
    'font-variant-caps font-variant-east-asian font-variant-emoji font-variant-ligatures font-variant-numeric ' +
    'font-variant-position font-variation-settings font-weight forced-color-adjust hyphenate-character ' +
    'hyphenate-limit-chars hyphens image-orientation image-rendering letter-spacing line-break line-height ' +
    'list-style-image list-style-position list-style-type math-depth math-shift math-style orphans ' +
    'overflow-wrap paint-order print-color-adjust quotes ruby-align ruby-position tab-size text-align ' +
    'text-align-last text-autospace text-combine-upright text-decoration-skip-ink text-emphasis-color ' +
    'text-emphasis-position text-emphasis-style text-indent text-justify text-orientation text-rendering ' +
    'text-shadow text-size-adjust text-spacing-trim text-transform text-underline-offset ' +
    'text-underline-position text-wrap-mode text-wrap-style visibility white-space white-space-collapse ' +
    'widows word-break word-spacing word-wrap writing-mode ' +
    'clip-rule color-interpolation color-interpolation-filters color-rendering dominant-baseline fill ' +
    'fill-opacity fill-rule marker marker-end marker-mid marker-start shape-rendering stroke ' +
    'stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity ' +
    'stroke-width text-anchor ' +
    '-webkit-text-fill-color -webkit-text-stroke-color -webkit-text-stroke-width -webkit-font-smoothing ' +
    '-moz-osx-font-smoothing -webkit-text-security -webkit-line-break -webkit-locale -webkit-rtl-ordering ' +
    '-webkit-hyphenate-character -webkit-border-horizontal-spacing -webkit-border-vertical-spacing ' +
    '-webkit-text-combine -webkit-text-emphasis-color -webkit-text-emphasis-position -webkit-text-emphasis-style ' +
    '-webkit-text-orientation -webkit-writing-mode -webkit-print-color-adjust -webkit-user-modify ' +
    '-webkit-text-size-adjust -moz-text-size-adjust -webkit-ruby-position -moz-control-character-visibility'
  ).split(' '));
  // The copy is laid out at the post's size and starts where it sits; fades (a dimmed post) don't carry over.
  const ROOT_CSS = 'margin:0;opacity:1;transform:none;position:relative;inset:auto;';
  const SVG_ATTR_SKIP = /^(?:class|style|tabindex|role|focusable|aria-.*|data-.*|on.*)$/i;
  const CLAMP = '-webkit-line-clamp';
  const URL_RE = /url\((["']?)(.*?)\1\)/g;
  const REF_RE = /url\(\s*["']?#([^"')]+)/g;
  // Characters an SVG document can't hold (control characters, lone surrogates).
  const BAD_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

  // Sharp on a phone screen, within what canvases allow (65535 a side in Firefox and Chrome, as of 2026) and
  // apps take. A post of 25,000 characters, X's limit, is some 10,000 to 15,000 CSS pixels tall: still at 2x.
  const MIN_SCALE = 2;
  const MAX_SCALE = 3;
  const MAX_SIDE = 32000;
  const MAX_PIXELS = 50e6;
  const SMALL_SCALE = 0.75; // below this X's 15px text is hard to read: a post of thousands of short lines
  const FETCH_TIMEOUT_MS = 10000;
  const MAX_CACHED = 120;
  const MAX_CACHED_CHARS = 24e6; // about 24 MB of data URLs: fonts and avatars stay, big photos rotate out
  const FONT_SETTLE_MS = 50;

  const html = (tag) => document.createElementNS(XHTML_NS, tag);
  const unquote = (s) => String(s || '').trim().replace(/^(["'])(.*)\1$/, '$2');
  const isRemote = (u) => /^(?:https?|blob):/i.test(u || '');

  // ---------------------------------------------------------------- styles --

  function propList(cs) {
    const out = [];
    for (let i = 0; i < cs.length; i++) {
      const p = cs.item(i);
      if (!SKIP_PROP.test(p)) out.push(p);
    }
    if (!out.includes(CLAMP)) out.push(CLAMP); // Firefox has it but leaves it out of the list
    return out;
  }

  function readStyle(cs, props) {
    const vals = Object.create(null);
    for (const p of props) vals[p] = cs.getPropertyValue(p);
    return vals;
  }

  /** The style attribute for one copied element: what the parent or the defaults don't already give it. */
  function styleText(vals, parent, defaults, props) {
    let css = '';
    for (const p of props) {
      let v = vals[p];
      if (!v) continue;
      if (!ALWAYS.has(p) && !drawsLine(p, vals) && (INHERITED.has(p) ? parent && parent[p] === v : defaults[p] === v)) continue;
      // A picture can't scroll, and a scrollbar drawn into it would only be in the way.
      if ((p === 'overflow-x' || p === 'overflow-y') && (v === 'auto' || v === 'scroll')) v = 'hidden';
      css += `${p}:${v};`;
    }
    // Text cut to a number of lines ("…") only clamps in a -webkit-box, which browsers report as another display;
    // in Firefox also only while its height is left open.
    const clamp = vals[CLAMP];
    if (clamp && clamp !== 'none') css += 'display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;height:auto;';
    return css;
  }

  /**
   * Browser defaults for each kind of element, read in a blank frame that X's styles don't reach.
   * It sits outside <body>, which main.js (and X) watch for new posts, and goes when the copy is made.
   */
  function defaultStyles(props) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:100px;height:100px;border:0;visibility:hidden;pointer-events:none';
    document.documentElement.appendChild(frame);
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    const cache = new Map();
    let svgRoot = null;
    return {
      get(kind) {
        let vals = cache.get(kind);
        if (vals) return vals;
        vals = Object.create(null);
        if (doc && doc.body) {
          let el;
          if (kind.startsWith('svg:')) {
            el = doc.createElementNS(SVG_NS, kind.slice(4));
            if (kind === 'svg:svg') doc.body.appendChild(el);
            else (svgRoot || (svgRoot = doc.body.appendChild(doc.createElementNS(SVG_NS, 'svg')))).appendChild(el);
          } else {
            el = doc.body.appendChild(doc.createElement(kind));
          }
          vals = readStyle(win.getComputedStyle(el), props);
          el.remove();
        }
        cache.set(kind, vals);
        return vals;
      },
      dispose() {
        frame.remove();
      },
    };
  }

  /** How opaque a computed colour is (0–1). */
  function alphaOf(c) {
    if (!c || c === 'transparent') return 0;
    const slash = /\/\s*([\d.]+)(%?)\s*\)$/.exec(c);
    if (slash) return slash[2] ? Number(slash[1]) / 100 : Number(slash[1]);
    const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\s*\)$/.exec(c);
    return rgba ? Number(rgba[1]) : 1;
  }

  /** The page colour behind the post (its own if it has one), so the picture isn't transparent. */
  function groundBehind(el) {
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const c = getComputedStyle(n).backgroundColor;
      if (alphaOf(c) >= 1) return c;
    }
    return { light: '#ffffff', dim: '#15202b' }[document.documentElement.dataset.cloutTheme] || '#000000';
  }

  // ----------------------------------------------------------------- lines --
  // The picture measures text a hair differently than the page does when the screen isn't at 100% (Firefox). In a
  // long post that moves a word to another line now and then, and a line too many hides the last one behind the
  // photo under it. So the copy gets the page's own lines: text on one line stays on it, and a text of several
  // lines gets a line break wherever the page goes on to the next one, with a little room so a full line still fits.

  const ONE_LINE = { 'pre-wrap': 'pre', 'break-spaces': 'pre', normal: 'nowrap' };
  const LINE_ROOM = 2; // px

  /** The css that keeps an element's lines. Sets vals.one (on one line) and vals.flow (where in its lines the copy is). */
  function lineCss(cs, vals, parentVals) {
    const { one = false, flow = null } = parentVals || {};
    if (/^(?:inline|contents)$/.test(vals.display)) {
      Object.assign(vals, { one, flow });
      return '';
    }
    const space = cs.whiteSpace;
    const lineHeight = parseFloat(vals['line-height']) || parseFloat(vals['font-size']) * 1.2;
    const height = parseFloat(vals.height);
    const clamped = !!vals[CLAMP] && vals[CLAMP] !== 'none'; // cut to a number of lines: it needs to wrap for its "…"
    vals.one = !clamped && height > 0 && height < lineHeight * 1.5;
    vals.flow = null;
    if (vals.one) return `white-space:${ONE_LINE[space] || space};`;
    let css = one ? `white-space:${space};` : ''; // the parent's doesn't go for this one
    if (space === 'pre-wrap' && !clamped && parseFloat(vals.width) > 0) {
      vals.flow = { mid: null, half: lineHeight / 2 };
      css += `width:${parseFloat(vals.width) + LINE_ROOM}px;max-width:none;flex-shrink:0;`;
      if (vals.direction === 'rtl') css += `margin-left:${(parseFloat(vals['margin-left']) || 0) - LINE_ROOM}px;`;
    }
    return css;
  }

  /**
   * Is this rectangle on a later line than what came before it? flow.mid is the height of the current line on the
   * screen, null at the start and after a line break. (Something without a height has no line of its own.)
   */
  const isLater = (r, flow) => r.height > 0 && flow.mid !== null && r.top + r.height / 2 > flow.mid + flow.half;
  const follow = (r, flow) => { if (r.height > 0) flow.mid = r.top + r.height / 2; };

  /** A text with a line break wherever the page goes on to the next line. */
  function pageLines(node, flow) {
    const { data } = node;
    const range = document.createRange();
    const at = (i) => {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      return range.getBoundingClientRect();
    };
    let out = '';
    let done = 0;
    const breakAt = (i) => {
      out += data.slice(done, i).replace(/ $/, '') + '\n';
      done = i;
      follow(at(i), flow);
    };
    for (const { 0: word, index: start } of data.matchAll(/\n|\S+/g)) {
      if (word === '\n') {
        flow.mid = null;
        continue;
      }
      const last = start + word.length - 1;
      if (isLater(at(start), flow)) breakAt(start);
      else if (flow.mid === null) follow(at(start), flow);
      // A long address, or a language without spaces, goes on over several lines.
      while (isLater(at(last), flow)) {
        let lo = Math.max(start, done);
        let hi = last;
        while (hi - lo > 1) {
          const mid = (lo + hi) >> 1;
          if (isLater(at(mid), flow)) hi = mid;
          else lo = mid;
        }
        breakAt(hi);
      }
    }
    return out + data.slice(done);
  }

  /** The same for an element within the text: is it an emoji, a mention or another box that starts the next line? */
  function startsLine(el, cs, flow) {
    if (/absolute|fixed/.test(cs.position)) return false;
    const inline = /^(?:inline|contents)/.test(cs.display);
    if (!inline || el.localName === 'br') flow.mid = null; // a line break by itself
    const box = el.localName === 'img' || el.namespaceURI === SVG_NS || cs.display.startsWith('inline-');
    if (!inline || !box) return false;
    const r = el.getBoundingClientRect();
    const later = isLater(r, flow);
    follow(r, flow);
    return later;
  }

  // ------------------------------------------------------------------ copy --

  function sameDocument(u) {
    const here = (s) => String(s || '').split('#')[0];
    return u === '' || u === here(location.href) || u === here(document.baseURI);
  }

  /**
   * Point references to this page's SVG fragments at the copy, and note remote resources to inline.
   * remote: whether the css names any, so it is rewritten once they are fetched.
   */
  function noteUrls(css, job) {
    let remote = false;
    if (css.includes('url(')) {
      css = css.replace(URL_RE, (m, q, u) => {
        if (u.startsWith('data:')) return m;
        const hash = u.indexOf('#');
        if (hash >= 0 && sameDocument(u.slice(0, hash))) {
          const id = u.slice(hash + 1);
          job.refs.add(id);
          return `url("#${id}")`;
        }
        if (isRemote(u)) {
          job.urls.add(u);
          remote = true;
        }
        return m;
      });
    }
    return { css, remote };
  }

  function setStyle(el, text, job) {
    if (!text) return;
    const { css, remote } = noteUrls(text, job);
    el.setAttribute('style', css);
    if (remote) job.styled.push([el, css]);
  }

  /** The frame on screen, when the page is allowed to read it; otherwise the poster stands in. */
  function videoFrame(video) {
    if (!(video.readyState >= 2 && video.videoWidth)) return null;
    try {
      const c = document.createElement('canvas');
      c.width = video.videoWidth;
      c.height = video.videoHeight;
      c.getContext('2d').drawImage(video, 0, 0);
      return c.toDataURL('image/jpeg', 0.92);
    } catch (_) {
      return null;
    }
  }

  function noteFont(vals, job) {
    for (const f of String(vals['font-family'] || '').split(',')) job.families.add(unquote(f).toLowerCase());
    job.weights.add(Number(vals['font-weight']) || 400);
  }

  /** ::before and ::after, written as rules for a class on the copy. */
  function copyPseudo(el, out, vals, job) {
    let cls = '';
    for (const which of ['::before', '::after']) {
      const ps = getComputedStyle(el, which);
      const content = ps.getPropertyValue('content');
      if (!content || content === 'none' || content === 'normal') continue;
      const pv = readStyle(ps, job.props);
      if (pv.display === 'none') continue;
      if (!cls) {
        cls = `rr${job.pseudoN++}`;
        out.setAttribute('class', cls);
      }
      const rule = `.${cls}${which}{content:${content};${styleText(pv, vals, job.defaults.get('span'), job.props)}}`;
      job.pseudoCss += noteUrls(rule, job).css;
    }
  }

  /**
   * One element and its subtree, copied with inline styles. HTML elements become <div>s (or <img> for
   * pictures, videos and canvases) so no browser default for a button, link or heading creeps back in;
   * their display and every other property that differs comes from the page.
   */
  function cloneTree(el, cs, parentVals, job, isRoot) {
    const vals = readStyle(cs, job.props);
    if (vals.display === 'none') return null;
    const tag = el.localName;
    const svg = el.namespaceURI === SVG_NS;
    let out;
    let kind = 'div';
    let leaf = false;
    if (svg) {
      out = document.createElementNS(SVG_NS, tag);
      kind = 'svg:' + tag;
      for (const a of el.attributes) {
        if (SVG_ATTR_SKIP.test(a.name)) continue;
        out.setAttributeNS(a.namespaceURI, a.name, a.value);
        if (a.name === 'id') job.ids.add(a.value);
        for (const m of a.value.matchAll(REF_RE)) job.refs.add(m[1]);
        if (/^(?:xlink:)?href$/.test(a.name) && a.value.startsWith('#')) job.refs.add(a.value.slice(1));
      }
      const href = tag === 'image' && (el.getAttribute('href') || el.getAttribute('xlink:href'));
      if (href && isRemote(href)) job.images.push({ el: out, src: href, attr: 'href' });
    } else if (tag === 'img' || tag === 'video' || tag === 'canvas') {
      out = html('img');
      out.setAttribute('alt', '');
      kind = 'img';
      leaf = true;
      if (tag === 'img') {
        const src = el.currentSrc || el.getAttribute('src') || '';
        // X often draws a picture as a background and keeps an invisible <img> of it for saving; one copy is enough.
        if (src && vals.opacity !== '0') {
          if (isRemote(src)) job.images.push({ el: out, src, emoji: src.includes('/emoji/') ? el.getAttribute('alt') : null });
          else out.setAttribute('src', src);
        }
      } else if (tag === 'video') {
        const frame = videoFrame(el);
        if (frame) out.setAttribute('src', frame);
        else if (isRemote(el.poster)) job.images.push({ el: out, src: el.poster });
      } else {
        try { out.setAttribute('src', el.toDataURL()); } catch (_) { /* another site's picture: left blank */ }
      }
    } else if (tag === 'br' || tag === 'wbr') {
      out = html(tag);
      kind = tag;
      leaf = true;
    } else {
      out = html('div');
      leaf = BLANK_TAGS.has(tag);
      for (const name of ['dir', 'lang']) if (el.hasAttribute(name)) out.setAttribute(name, el.getAttribute(name));
    }

    // A see-through background on the post itself is the hover tint from the click: the picture shows the page behind it.
    const rootCss = isRoot ? ROOT_CSS + (alphaOf(vals['background-color']) < 1 ? 'background-color:transparent;' : '') : '';
    const lines = svg || leaf ? '' : lineCss(cs, vals, parentVals);
    setStyle(out, styleText(vals, parentVals, job.defaults.get(kind), job.props) + lines + rootCss, job);
    if (!svg) noteFont(vals, job);
    if (leaf) return out;

    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        const text = vals.flow ? pageLines(child, vals.flow) : child.data;
        out.appendChild(document.createTextNode(text.replace(BAD_XML, '')));
      } else if (child.nodeType === 1) {
        if (DROP_TAGS.has(child.localName) || child.matches(SKIP_SELECTOR)) continue;
        const style = getComputedStyle(child);
        if (vals.flow && startsLine(child, style, vals.flow)) out.appendChild(document.createTextNode('\n'));
        const c = cloneTree(child, style, vals, job, false);
        if (c) out.appendChild(c);
      }
    }
    // The root's own ::after is the panel's "jump to post" frame, not X's.
    if (!svg && !isRoot) copyPseudo(el, out, vals, job);
    return out;
  }

  /** SVG pieces referenced from elsewhere on the page (shared gradients, clip shapes), copied alongside. */
  function defsFor(job) {
    const missing = [...job.refs].filter((id) => !job.ids.has(id));
    if (!missing.length) return null;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    svg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
    const defs = svg.appendChild(document.createElementNS(SVG_NS, 'defs'));
    for (const id of missing) {
      const src = document.getElementById(id);
      if (src && src.namespaceURI === SVG_NS) defs.appendChild(src.cloneNode(true));
    }
    return defs.childNodes.length ? svg : null;
  }

  /** The post's action bar (Reply, Repost, Like, …), which ends the picture. */
  function barOf(article) {
    const reply = article.querySelector('[data-testid="reply"]');
    const bar = reply && reply.closest('[role="group"]');
    return bar && article.contains(bar) ? bar : null;
  }

  /** Where the picture ends: X puts "Relevant" and "View quotes" under an opened post's action bar, and those stay out. */
  function bottomOf(article, rect) {
    const bar = barOf(article);
    if (!bar) return rect.bottom;
    const end = bar.getBoundingClientRect().bottom;
    let bottom = rect.bottom;
    for (let el = bar; el !== article; el = el.parentElement) {
      for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
        const r = next.getBoundingClientRect();
        if (r.height && r.top >= end - 1 && !next.matches(SKIP_SELECTOR)) bottom = Math.min(bottom, r.top);
      }
    }
    return bottom;
  }

  /** Everything read from the page, synchronously, as the post looks right now. */
  function capture(article) {
    const rect = article.getBoundingClientRect();
    const cs = getComputedStyle(article);
    const job = {
      width: Math.max(1, Math.ceil(rect.width)),
      height: Math.max(1, Math.ceil(bottomOf(article, rect) - rect.top)),
      ground: groundBehind(article),
      props: propList(cs),
      images: [], // { el, src, attr }: pictures to inline
      styled: [], // [el, css]: style attributes with remote url()s
      urls: new Set(),
      refs: new Set(),
      ids: new Set(),
      families: new Set(),
      weights: new Set(),
      missing: 0,
      pseudoCss: '',
      pseudoN: 0,
      defaults: null,
      root: null,
      defs: null,
      text: '',
    };
    job.defaults = defaultStyles(job.props);
    try {
      job.root = cloneTree(article, cs, null, job, true);
    } finally {
      job.defaults.dispose();
      job.defaults = null;
    }
    if (!job.root) throw new Error('The post is not on screen.');
    job.text = job.root.textContent;
    job.defs = defsFor(job);
    return job;
  }

  // ------------------------------------------------------------- resources --

  const dataUrls = new Map(); // url -> Promise<data URL>, shared by later copies
  const cachedSize = new Map(); // url -> length of its data URL, once loaded
  let cachedChars = 0;

  const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error || new Error('Could not read a picture.'));
    r.readAsDataURL(blob);
  });

  async function askFor(url) {
    try {
      const res = await fetch(url, { credentials: 'omit' });
      if (res.ok) return await res.blob();
    } catch (_) { /* try as the page below */ }
    // Firefox: content.fetch asks as the page does (X's servers answer requests from x.com).
    const page = root.content;
    if (page && typeof page.fetch === 'function') {
      const res = await page.fetch(url, { credentials: 'omit' });
      if (res.ok) return res.blob();
    }
    throw new Error(`Could not load ${url}`);
  }

  /** One file, both ways of asking included, or an error after FETCH_TIMEOUT_MS: a stuck picture can't hold up the copy. */
  function fetchBlob(url) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out loading ${url}`)), FETCH_TIMEOUT_MS);
      askFor(url).then(resolve, reject).finally(() => clearTimeout(timer));
    });
  }

  function evict(url) {
    dataUrls.delete(url);
    cachedChars -= cachedSize.get(url) || 0;
    cachedSize.delete(url);
  }

  // Oldest first, by count and by size; the newest entry always stays.
  function trimCache() {
    while (dataUrls.size > 1 && (dataUrls.size > MAX_CACHED || cachedChars > MAX_CACHED_CHARS)) evict(dataUrls.keys().next().value);
  }

  function dataUrlOf(url) {
    let p = dataUrls.get(url);
    if (!p) {
      p = fetchBlob(url).then(blobToDataUrl);
      dataUrls.set(url, p);
      // Only this request's own entry is touched: it may have been evicted and fetched again meanwhile.
      p.then((d) => {
        if (dataUrls.get(url) !== p) return;
        cachedSize.set(url, d.length);
        cachedChars += d.length;
        trimCache();
      }, () => {
        if (dataUrls.get(url) === p) evict(url);
      });
      trimCache();
    }
    return p;
  }

  function swapUrls(css, data) {
    return css.replace(URL_RE, (m, q, u) => (!isRemote(u) ? m : data.has(u) ? `url("${data.get(u)}")` : 'none'));
  }

  // ----------------------------------------------------------------- fonts --

  /** "U+0-FF, U+131, U+4??" as [[from, to], …]; null when the face covers everything. */
  function parseRanges(s) {
    const out = [];
    for (const part of String(s || '').split(',')) {
      const m = /U\+([0-9A-F?]+)(?:-([0-9A-F]+))?/i.exec(part.trim());
      if (!m) continue;
      if (m[2]) out.push([parseInt(m[1], 16), parseInt(m[2], 16)]);
      else if (m[1].includes('?')) out.push([parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'F'), 16)]);
      else out.push([parseInt(m[1], 16), parseInt(m[1], 16)]);
    }
    return out.length ? out : null;
  }

  const weightNum = (w) => (w === 'bold' ? 700 : w === 'normal' || !w ? 400 : Number(w) || 400);

  /** One @font-face, from a getter for its descriptors. base resolves a relative src. */
  function faceFrom(get, base) {
    const name = unquote(get('font-family'));
    const m = /url\(\s*(["']?)([^"')]+)\1\s*\)/.exec(get('src') || '');
    if (!name || !m) return null;
    let url;
    try { url = new URL(m[2], base).href; } catch (_) { return null; }
    const weight = String(get('font-weight') || '400').trim();
    const [lo, hi = lo] = weight.split(/\s+/).map(weightNum);
    const range = String(get('unicode-range') || '').trim();
    return {
      name, family: name.toLowerCase(), url, weight, lo, hi, range, ranges: parseRanges(range),
      style: String(get('font-style') || '').trim(), stretch: String(get('font-stretch') || '').trim(),
    };
  }

  function parseDescriptors(block) {
    const out = {};
    for (const m of block.matchAll(/([\w-]+)\s*:\s*((?:url\([^)]*\)|[^;])*)/g)) out[m[1].toLowerCase()] = m[2].trim();
    return out;
  }

  let facesCache = null; // { key, promise }

  /** Every @font-face on the page. A style sheet from another site that won't let its rules be read is read as text. */
  function pageFaces() {
    const key = document.styleSheets.length;
    if (facesCache && facesCache.key === key) return facesCache.promise;
    const faces = [];
    const unreadable = [];
    const walk = (rules, base) => {
      for (const rule of rules) {
        if (rule.type === 5) { // CSSRule.FONT_FACE_RULE
          const f = faceFrom((p) => rule.style.getPropertyValue(p), base);
          if (f) faces.push(f);
        } else if (rule.type === 3) { // @import
          if (rule.styleSheet) readSheet(rule.styleSheet);
        } else if (rule.cssRules && rule.cssRules.length) {
          walk(rule.cssRules, base);
        }
      }
    };
    const readSheet = (sheet) => {
      let rules;
      try { rules = sheet.cssRules; } catch (_) { if (sheet.href) unreadable.push(sheet.href); return; }
      if (rules) walk(rules, sheet.href || document.baseURI);
    };
    for (const sheet of document.styleSheets) readSheet(sheet);
    const promise = (async () => {
      await Promise.all(unreadable.map(async (href) => {
        try {
          const text = await (await fetchBlob(href)).text();
          for (const m of text.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
            const d = parseDescriptors(m[1]);
            const f = faceFrom((p) => d[p], href);
            if (f) faces.push(f);
          }
        } catch (_) { /* go without that sheet's fonts */ }
      }));
      return faces;
    })();
    facesCache = { key, promise };
    promise.catch(() => { facesCache = null; });
    return promise;
  }

  /**
   * The faces the copy needs: families it names, at the weights it uses (the nearest when a family
   * has no exact one), and only subsets covering characters in it.
   */
  function pickFaces(faces, { families, weights, text }) {
    const points = [...new Set(Array.from(text || '', (c) => c.codePointAt(0)))];
    const byFamily = new Map();
    for (const f of faces) {
      if (!families.has(f.family)) continue;
      if (!byFamily.has(f.family)) byFamily.set(f.family, []);
      byFamily.get(f.family).push(f);
    }
    const out = [];
    for (const list of byFamily.values()) {
      const chosen = new Set();
      for (const w of weights) {
        const dist = (f) => (w < f.lo ? f.lo - w : w > f.hi ? w - f.hi : 0);
        const best = Math.min(...list.map(dist));
        for (const f of list) if (dist(f) === best) chosen.add(f);
      }
      for (const f of chosen) {
        if (!f.ranges || points.some((p) => f.ranges.some(([a, b]) => p >= a && p <= b))) out.push(f);
      }
    }
    return out;
  }

  const fontFaceCss = (f, data) => '@font-face{' +
    `font-family:"${f.name.replace(/["\\]/g, '')}";src:url("${data}");font-weight:${f.weight};` +
    (f.style ? `font-style:${f.style};` : '') + (f.stretch ? `font-stretch:${f.stretch};` : '') +
    (f.range ? `unicode-range:${f.range};` : '') + '}';

  /**
   * Pictures, backgrounds and fonts as data URLs: an SVG drawn as an image can't load anything itself.
   * Sets job.missing: how many pictures couldn't be loaded, and so are blank.
   */
  async function inline(job) {
    let faces = [];
    try { faces = pickFaces(await pageFaces(), job); } catch (_) { /* the system's fonts stand in */ }
    const urls = new Set([...job.urls, ...job.images.map((i) => i.src), ...faces.map((f) => f.url)]);
    const data = new Map();
    await Promise.all([...urls].map(async (u) => {
      try { data.set(u, await dataUrlOf(u)); } catch (_) { /* left blank */ }
    }));
    job.missing = new Set([...job.urls, ...job.images.filter((i) => !i.emoji).map((i) => i.src)].filter((u) => !data.has(u))).size;
    for (const im of job.images) {
      if (data.has(im.src)) im.el.setAttribute(im.attr || 'src', data.get(im.src));
      else if (im.emoji) im.el.replaceWith(im.emoji); // the system's own drawing of it
    }
    for (const [el, css] of job.styled) el.setAttribute('style', swapUrls(css, data));
    job.pseudoCss = swapUrls(job.pseudoCss, data);
    return faces.filter((f) => data.has(f.url)).map((f) => fontFaceCss(f, data.get(f.url))).join('');
  }

  // ------------------------------------------------------------------ draw --

  const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('The browser could not draw the copied post.'));
      img.src = src;
    });
  }

  function toBlob(canvas) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture was too large to make.'))), 'image/png');
      } catch (err) {
        reject(err);
      }
    });
  }

  /** Picture pixels per CSS pixel for a post of this size: the screen's, 2 to 3, or what still fits. */
  const scaleFor = (w, h, dpr) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, dpr || 1), MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));

  async function draw(job, fontCss) {
    const { width: w, height: h } = job;
    const scale = scaleFor(w, h, root.devicePixelRatio);
    const pw = Math.max(1, Math.round(w * scale));
    const ph = Math.max(1, Math.round(h * scale));
    const box = html('div');
    box.setAttribute('style', `width:${w}px;height:${h}px;overflow:hidden;background-color:${job.ground};`);
    box.appendChild(job.root);
    if (job.defs) box.appendChild(job.defs);
    const markup = new XMLSerializer().serializeToString(box);
    // "none": pw and ph are rounded, and keeping the exact proportions would leave see-through edges.
    const svg = `<svg xmlns="${SVG_NS}" width="${pw}" height="${ph}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">` +
      `<style>${escapeXml(fontCss + job.pseudoCss)}</style>` +
      `<foreignObject x="0" y="0" width="${w}" height="${h}">${markup}</foreignObject></svg>`;
    const img = await loadImage('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg));
    await new Promise((r) => setTimeout(r, FONT_SETTLE_MS)); // let the picture's own fonts finish loading
    const canvas = document.createElement('canvas');
    canvas.width = pw;
    canvas.height = ph;
    canvas.getContext('2d').drawImage(img, 0, 0, pw, ph);
    return toBlob(canvas);
  }

  // ------------------------------------------------------------- show more --
  // In a feed X cuts a long post off after some 280 characters, with a "Show more" button under them. Pressing it
  // puts the whole text into the post, in place: X has it already, so nothing is loaded and no page is opened.

  const MORE = '[data-testid="tweet-text-show-more-link"]';
  const TEXT = '[data-testid="tweetText"]';
  const EXPAND_MS = 1500; // X takes a few milliseconds; after this the post is copied as it was

  /** Is this part of the post that the article's own post quotes? X makes that one a link to itself. */
  function inQuote(el, article) {
    const link = el.parentElement && el.parentElement.closest('a, [role="link"]');
    return !!link && link !== article && article.contains(link);
  }

  /** The "Show more" of the post itself, not of one it quotes. */
  const showMore = (article) => [...article.querySelectorAll(MORE)].find((el) => !inQuote(el, article)) || null;

  const postId = (article) => (NS.dom.tweetIdentity(article) || {}).id || null;

  /** How much of the post's own text is on the page. */
  function textSize(article) {
    const text = [...article.querySelectorAll(TEXT)].find((el) => !inQuote(el, article));
    return text ? { chars: text.textContent.length, height: text.getBoundingClientRect().height } : { chars: 0, height: 0 };
  }

  /** What to scroll to move this element on the screen, or null if scrolling doesn't. */
  function scrollerOf(el) {
    for (let n = el.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (/auto|scroll/.test(cs.overflowY)) return n;
      if (cs.position === 'fixed') return null;
    }
    return document.scrollingElement;
  }

  /**
   * Press X's "Show more" and wait for the whole text. Resolves to true once the article shows more of the same post
   * and no "Show more"; to false if that takes too long, or X took the article away or gave it to another post.
   * The text grows above the camera button, so the page is scrolled along: the button that was pressed, and the
   * posts under it, stay where they are on the screen.
   */
  function expand(article, button) {
    const id = postId(article);
    // Only a real button: older layouts had a link here, which leaves the page. And only a post that can be recognized.
    if (button.localName !== 'button' || !id) return Promise.resolve(false);
    const before = textSize(article);
    const barTop = () => { const bar = barOf(article); return bar ? bar.getBoundingClientRect().top : null; };
    let top = barTop();
    const scrolled = () => { top = barTop(); }; // by the user, before the text came: that stays
    return new Promise((resolve) => {
      let timer = 0;
      const finish = (ok) => {
        clearTimeout(timer);
        seen.disconnect();
        root.removeEventListener('scroll', scrolled, true);
        resolve(ok);
      };
      const check = () => {
        if (!article.isConnected || postId(article) !== id) { finish(false); return; }
        if (showMore(article)) return;
        const now = textSize(article);
        if (now.chars <= before.chars && now.height <= before.height) return; // the button went first
        const moved = top == null ? 0 : (barTop() ?? top) - top;
        const scroller = moved && scrollerOf(article);
        if (scroller) scroller.scrollBy({ top: moved, behavior: 'instant' });
        finish(true);
      };
      const seen = new MutationObserver(check);
      seen.observe(document.body, { childList: true, subtree: true, characterData: true });
      root.addEventListener('scroll', scrolled, { capture: true, passive: true });
      timer = setTimeout(() => finish(false), EXPAND_MS);
      button.click();
    });
  }

  // ----------------------------------------------------------- quoted post --
  // Of a post that another one quotes, X puts the first 280 characters on the page and shows five lines of those, with
  // nothing to unfold them. But it sent the browser all of the text (main.js has it). So that goes into the page for as
  // long as reading it takes. Nothing is drawn meanwhile, and X's own elements are back before a script of X's can run.

  const EMOJI_URL = 'https://abs.twimg.com/emoji/v2/svg/'; // X draws emoji itself, on every system the same
  const EMOJI_CSS = 'display:inline-block;width:1.2em;height:1.2em;margin:0 0.075em;vertical-align:-20%';
  const EMOJI = (() => {
    try { return new RegExp('\\p{RGI_Emoji}', 'gv'); } catch (_) { return null; } // Chrome before 112: the system's
  })();
  const QUOTE_CHARS = 270; // about where X cuts a quoted post

  /** X's picture of an emoji. It leaves out the "drawn as an emoji" mark, except within a sequence. */
  function emojiUrl(emoji) {
    const points = Array.from(emoji, (c) => c.codePointAt(0).toString(16));
    return EMOJI_URL + (points.includes('200d') ? points : points.filter((p) => p !== 'fe0f')).join('-') + '.svg';
  }

  /** The text one sees of an element: with the emoji X has drawn in it, and without what X hides of a long address. */
  const shownText = (el) => [...el.childNodes].map((n) => {
    if (n.nodeType === 3) return n.data;
    if (n.localName === 'img') return n.alt || '';
    return n.getAttribute('aria-hidden') === 'true' ? '' : shownText(n);
  }).join('');

  /**
   * The whole text of a post of which the page shows only the beginning, or null if `full` isn't that post's as shown
   * here: X may show a translation. The texts are compared without spaces and marks, and up to a last link that X
   * may have cut. `full` can start with the handles a reply is to, which X leaves out.
   */
  function wholeText(shown, full) {
    const bare = (s) => s.replace(/[\s\u200d\ufe0f…]+/g, '');
    const a = bare(shown);
    for (const text of [full, full.replace(/^(?:@\w{1,15}\s+)+/, '')]) {
      const b = bare(text);
      let n = 0;
      while (n < a.length && a[n] === b[n]) n++;
      if (n === a.length || (n >= 40 && n >= a.length - 30)) return text;
    }
    return null;
  }

  /**
   * read() with the whole quoted post on the page. full: its text, or null if it isn't known. Sets report.quoteCutOff
   * and, if there was more than the page shows, report.expanded.
   */
  function withWholeQuote(article, full, report, read) {
    const el = [...article.querySelectorAll(TEXT)].find((t) => inQuote(t, article));
    report.quoteCutOff = false;
    if (!el) return read();
    const shown = shownText(el);
    const more = [...article.querySelectorAll(MORE)].filter((b) => inQuote(b, article));
    const text = full && wholeText(shown, full);
    report.quoteCutOff = !text && (more.length > 0 || Array.from(shown).length >= QUOTE_CHARS);
    const longer = !!text && text.length > shown.length;
    const folded = el.scrollHeight > el.clientHeight + 1;
    if (!longer && !folded) return read();

    const kids = [...el.childNodes];
    const styles = [el, ...(longer ? more : [])].map((e) => [e, e.style.cssText]);
    try {
      el.style.setProperty('-webkit-line-clamp', 'none');
      el.style.display = 'block';
      if (longer) {
        for (const b of more) b.style.display = 'none';
        el.replaceChildren(...textNodes(text, el.querySelector('span')));
      }
      if (!report.quoteCutOff) report.expanded = true;
      return read();
    } finally {
      if (longer) el.replaceChildren(...kids);
      for (const [e, css] of styles) e.style.cssText = css;
    }
  }

  /** A text the way X puts it on the page: spans like this one, and pictures of the emoji. */
  function textNodes(text, like) {
    const out = [];
    const add = (s) => {
      if (!s) return;
      const span = document.createElement('span');
      if (like) span.className = like.className;
      span.textContent = s;
      out.push(span);
    };
    let done = 0;
    for (const { 0: emoji, index } of EMOJI ? text.matchAll(EMOJI) : []) {
      add(text.slice(done, index));
      const img = document.createElement('img');
      img.loading = 'lazy'; // only the copy needs it
      img.alt = emoji;
      img.style.cssText = EMOJI_CSS;
      img.src = emojiUrl(emoji);
      out.push(img);
      done = index + emoji.length;
    }
    add(text.slice(done));
    return out;
  }

  /**
   * A PNG of the post as it was clicked, with all of its text. The page is read before the first await, and again only
   * when X has unfolded a cut-off text: until then the first reading stands in, so whatever X does with the article
   * meanwhile, the picture is never of another post.
   * quoted: all of the text of the post it quotes, if there is one and X has sent it.
   * `report` receives what the picture lacks: missing (pictures that didn't load), cutOff (it stops at "Show more"),
   * quoteCutOff (the post it quotes is cut off) and small (the post is too tall for a picture in full size); and
   * expanded: whether it has more text than the page showed.
   */
  async function render(article, report = {}, quoted = null) {
    const more = showMore(article);
    report.cutOff = !!more;
    const read = () => withWholeQuote(article, quoted, report, () => capture(article));
    let job = read();
    if (more && await expand(article, more)) {
      job = read();
      report.cutOff = false;
      report.expanded = true;
    }
    const fontCss = await inline(job);
    report.missing = job.missing;
    report.small = scaleFor(job.width, job.height) < SMALL_SCALE;
    return draw(job, fontCss);
  }

  // ------------------------------------------------------------- clipboard --

  function download(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click(); // never attached, so X's handlers don't see the click
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  let latest = 0; // the newest copy asked for: only that one may reach the clipboard

  /**
   * Copy the post to the clipboard as a PNG. Resolves to { how, missing, cutOff, … } (see render), where how is
   *   'copied', 'downloaded' (the browser refused the clipboard), or
   *   'replaced': another post was copied before this picture was ready. The newer one belongs on the
   *   clipboard, and the browser refusing this one because of it is no reason to download a file.
   * Call it straight from the click: the clipboard needs that click's permission.
   */
  async function copy(article, { fileName = 'x-post.png', quoted = null } = {}) {
    const mine = ++latest;
    const replaced = () => mine !== latest;
    const report = { missing: 0, cutOff: false };
    const done = (how) => ({ how, ...report });
    const png = render(article, report, quoted);
    // What the clipboard waits for: fails if a newer copy came along, so an old picture can't overwrite it.
    const blob = png.then((b) => {
      if (replaced()) throw new Error('Another post was copied since.');
      return b;
    });
    blob.catch(() => {}); // handled below; this only keeps it from being reported as unhandled meanwhile
    const clip = root.navigator && root.navigator.clipboard;
    if (clip && typeof root.ClipboardItem === 'function') {
      try {
        // Handing over the unfinished picture keeps the click's permission while it is made.
        await clip.write([new root.ClipboardItem({ 'image/png': blob })]);
        return done('copied');
      } catch (_) {
        // A browser that won't take a promise there gets the finished picture instead.
        const made = await png; // a picture that couldn't be made throws here
        if (replaced()) return done('replaced');
        try {
          await clip.write([new root.ClipboardItem({ 'image/png': made })]);
          return done('copied');
        } catch (_) {
          if (replaced()) return done('replaced');
          download(made, fileName);
          return done('downloaded');
        }
      }
    }
    const made = await png;
    if (replaced()) return done('replaced');
    download(made, fileName);
    return done('downloaded');
  }

  NS.snapshot = { copy, render, expand, showMore, shownText, wholeText, emojiUrl, withWholeQuote, scaleFor, pageLines, startsLine, lineCss, parseRanges, pickFaces, alphaOf, propList, styleText, INHERITED };
  if (typeof module === 'object' && module.exports) module.exports = NS.snapshot;
})(typeof globalThis !== 'undefined' ? globalThis : this);
