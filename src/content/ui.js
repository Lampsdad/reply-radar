// On-page UI: score badges on posts, the explanation tooltip, the
// floating "top posts" panel and the copy-as-image button. These sit inside X, so they follow X's own
// theme (Light, Dim or Lights out) and X's typeface. Colour is sparing: green
// for the score and the reply window's views still to come, good/bad colours
// on multipliers that clearly help or hurt, and amber for the page-only data
// warning (content.css has the full palette).
(function (root) {
  'use strict';
  const NS = (root.Clout = root.Clout || {});
  const U = NS.util;
  const esc = U.escapeHtml;

  const EXCLUDED_SHORT = { promoted: 'Ad', old: 'Old', ignored: 'Off', limited: 'Closed', dismissed: 'Hidden', 'no-data': '–' };
  // Short words for the panel; the tooltip shows each flag's full sentence.
  const FLAG_WORDS = {
    now: 'Reply now', topic: 'On topic', researcher: 'Researcher', liked: 'Your kind',
    first: 'Few replies', outperforming: 'Outperforming', crowded: 'Crowded',
  };
  const fmtMult = (m) =>
    '×' + (m >= 10 ? m.toFixed(0) : m >= 0.1 ? m.toFixed(2).replace(/\.?0+$/, '') : String(Number(m.toPrecision(2))));
  // Colour a multiplier only when it clearly helps or hurts; near ×1 stays in ink.
  const multClass = (m) => (m >= 1.1 ? 'clout-good' : m <= 0.9 ? 'clout-bad' : '');

  // The logo: a radar scope in phosphor green (scripts/make_icons.py prints this small-size mark).
  // It brings its own dark glass, so it reads the same on Light, Dim and Lights out.
  const MARK = `<svg class="clout-mark" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="11.6" fill="#050f07"/><path d="M12 12L5.07 5.07A9.8 9.8 0 0 1 7.86 3.12Z" fill="#74f56a" fill-opacity="0.15"/><path d="M12 12L7.86 3.12A9.8 9.8 0 0 1 11.15 2.24Z" fill="#74f56a" fill-opacity="0.27"/><path d="M12 12L11.15 2.24A9.8 9.8 0 0 1 14.54 2.53Z" fill="#74f56a" fill-opacity="0.38"/><path d="M12 12L14.54 2.53A9.8 9.8 0 0 1 17.62 3.97Z" fill="#74f56a" fill-opacity="0.47"/><path d="M12 12L17.62 3.97A9.8 9.8 0 0 1 20.03 6.38Z" fill="#74f56a" fill-opacity="0.55"/><circle cx="12" cy="12" r="10.4" fill="none" stroke="#74f56a" stroke-width="1.7"/><path d="M12 12L20.03 6.38" stroke="#74f56a" stroke-width="1.6" stroke-linecap="round"/><circle cx="14.96" cy="6.44" r="2.1" fill="#c8ffbe"/></svg>`;
  const ICON_CLOSE = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3l-6 6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
  const ICON_CHEVRON = '<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  // Drawn at X's action-bar icon size and stroke weight, so it sits with Reply, Like and Share.
  const ICON_CAMERA = `<svg class="clout-copy-cam" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M9.2 4.5h5.6l1.5 2H19a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 18V8A1.5 1.5 0 0 1 5 6.5h2.7z" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round"/>
    <circle cx="12" cy="12.75" r="3.4" fill="none" stroke="currentColor" stroke-width="1.75"/></svg>`;
  const ICON_CHECK = '<svg class="clout-copy-ok" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  // ----------------------------------------------------------------- theme --

  // A ground brighter than mid-grey (Rec. 709 luma, 0-255) is Light. A dark ground
  // clearly bluer than it is red is Dim (#15202b); otherwise it is Lights out.
  const LIGHT_MIN_LUMA = 128;
  const DIM_MIN_BLUE_OVER_RED = 12;

  /**
   * An element of ours to put on the page. It is hidden, and shown by content.css alone: Firefox takes that file away
   * when the extension is removed or switched off, and then nothing of ours stays behind on an open page. (Not with
   * the `hidden` attribute: X's Grok brings a "[hidden] { display: none !important }" that no rule of ours beats.)
   */
  function part(tag) {
    const el = document.createElement(tag);
    el.style.display = 'none';
    return el;
  }

  /** Match X's display setting (Light, Dim, Lights out) from the page ground it paints. */
  function syncTheme() {
    const body = document.body;
    if (!body) return;
    const m = (getComputedStyle(body).backgroundColor || '').match(/[\d.]+/g);
    let theme = 'dark';
    // Read the ground's colour unless it is transparent; then go by the system setting.
    if (m && m.length >= 3 && (m.length < 4 || Number(m[3]) > 0)) {
      const [r, g, b] = m.map(Number);
      if (0.2126 * r + 0.7152 * g + 0.0722 * b > LIGHT_MIN_LUMA) theme = 'light';
      else if (b - r > DIM_MIN_BLUE_OVER_RED) theme = 'dim';
    } else if (root.matchMedia && root.matchMedia('(prefers-color-scheme: light)').matches) {
      theme = 'light';
    }
    const html = document.documentElement;
    if (html.dataset.cloutTheme !== theme) html.dataset.cloutTheme = theme;
  }

  /** Follow X's display setting as soon as it changes: X repaints the body and leaves its elements in place. */
  function watchTheme() {
    if (typeof MutationObserver !== 'function' || !document.body) return;
    const seen = new MutationObserver(() => { if (document.documentElement.dataset.cloutTheme) syncTheme(); });
    for (const el of [document.body, document.documentElement]) seen.observe(el, { attributes: true, attributeFilter: ['style', 'class'] });
  }

  /** With badges, the panel and the copy button all switched off, leave nothing of ours on the page. */
  function dropTheme() {
    toast.remove();
    delete document.documentElement.dataset.cloutTheme;
  }

  // ---------------------------------------------------------------- badges --

  function placeBadge(article, badge) {
    const avatar = article.querySelector('[data-testid="Tweet-User-Avatar"]');
    const column = avatar && avatar.parentElement;
    const bar = actionBar(article);
    const isRow = (el) => !!el && !getComputedStyle(el).flexDirection.startsWith('column');
    // Timeline posts have an avatar column as tall as the post, with free space under the avatar.
    if (column && !isRow(column) && (!bar || (column.parentElement && column.parentElement.contains(bar)))) {
      badge.dataset.place = 'avatar';
      avatar.insertAdjacentElement('afterend', badge);
      return;
    }
    // The opened post has one short row with the avatar, the name and the "More" button, and its text
    // and action bar below: the badge goes into that row, before the buttons.
    const name = article.querySelector('[data-testid="User-Name"]');
    let more = article.querySelector('[data-testid="caret"]');
    while (more && more !== article && more.parentElement && !more.parentElement.contains(name)) more = more.parentElement;
    if (name && more && more !== article && isRow(more.parentElement)) {
      badge.dataset.place = 'row';
      if (article.clientWidth < 440) badge.dataset.narrow = ''; // beside an open photo there is barely room for the name
      more.insertAdjacentElement('beforebegin', badge);
      return;
    }
    badge.dataset.place = 'float';
    if (getComputedStyle(article).position === 'static') article.classList.add('clout-rel');
    if (badge.parentElement !== article) article.appendChild(badge);
  }

  const isOpened = (id) => location.pathname.split('/status/')[1]?.split('/')[0] === id;

  function decorate(article, rec, res, S) {
    // Not the post whose page this is: you opened it to read it.
    const dim = S.dimLowScores && S.dimThreshold > 0 && !res.replied && !isOpened(rec.id) &&
      (res.excluded ? res.excluded !== 'own' : res.score < S.dimThreshold);
    article.classList.toggle('clout-dim', !!dim);

    let badge = article.querySelector('.clout-badge');
    if (!S.showBadges || res.excluded === 'own') {
      if (badge) badge.remove();
      return;
    }
    if (badge && badge.dataset.cloutId !== rec.id) { // X recycled this article for another post
      badge.remove();
      badge = null;
    }
    if (!badge) {
      if (!document.documentElement.dataset.cloutTheme) syncTheme();
      badge = part('div');
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      badge.innerHTML = '<span class="clout-badge-score"></span><span class="clout-badge-est"></span>';
      placeBadge(article, badge);
    } else if (badge.dataset.place === 'float') { // placed while X was still drawing the post
      placeBadge(article, badge);
    }
    badge.cloutData = { rec, res };
    const key = [rec.id, res.excluded, res.score, U.fmtNum(res.est), res.replied, res.feedback, res.favorite, JSON.stringify(res.quoteHistory), res.flags.map((f) => f.id).join(',')].join('|');
    if (badge.dataset.key === key) return;
    badge.dataset.key = key;
    badge.dataset.cloutId = rec.id;

    // "Reply now": a high score on a post under an hour old gets a dot on the badge's corner.
    const now = res.flags.some((f) => f.id === 'now');
    badge.className = 'clout-badge ' + (res.excluded ? 'clout-t-excl' : 'clout-t-' + res.tier) +
      (res.replied ? ' clout-replied' : '') + (now ? ' clout-now' : '');
    const [scoreEl, estEl] = badge.children;
    if (res.excluded) {
      scoreEl.textContent = EXCLUDED_SHORT[res.excluded] || '–';
      estEl.textContent = '';
      badge.setAttribute('aria-label', `Reply Radar: ${res.excludedLabel || 'not scored'}`);
    } else {
      scoreEl.textContent = String(res.score);
      estEl.textContent = res.replied ? 'Replied' : '~' + U.fmtNum(res.est);
      badge.setAttribute('aria-label', `Reply Radar score ${res.score}, ${res.tierLabel}${now ? ', reply now' : ''}. About ${U.countOf(res.est, 'view', 'views')} on a reply.`);
    }
    if ('narrow' in badge.dataset) {
      delete badge.dataset.nofit;
      const cut = (el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX === 'hidden';
      // Who wrote it matters more, and the post behind the photo still has its badge.
      if ([...article.querySelectorAll('[data-testid="User-Name"] *')].some(cut)) badge.dataset.nofit = '';
    }
    if (tooltip.pinned === badge || tooltip.hover === badge) tooltip.show(badge);
  }

  /** An article that no longer shows a post we can name (X recycles them) must not keep the last one's badge. */
  function undecorate(article) {
    const badge = article.querySelector('.clout-badge');
    if (badge) badge.remove();
    article.classList.remove('clout-dim');
  }

  function removeAll() {
    for (const b of document.querySelectorAll('.clout-badge')) b.remove();
    for (const a of document.querySelectorAll('article.clout-dim')) a.classList.remove('clout-dim');
    tooltip.drop();
    if (toast.about === 'badges') toast.remove();
  }

  // --------------------------------------------------------------- tooltip --

  function actionsHtml(rec, res) {
    const fb = res.feedback || 0;
    const who = '@' + esc(rec.handle);
    const btn = (act, label, on) =>
      `<button type="button" data-act="${act}"${on === undefined ? '' : ` aria-pressed="${on}"`}>${label}</button>`;
    // Each of these switches itself off again on a second click.
    const buttons = res.ignored ? [btn('ignore', 'Stop ignoring ' + who)] : [
      btn(fb > 0 ? 'clear' : 'up', 'More like this', fb > 0),
      btn(fb < 0 ? 'clear' : 'down', 'Not for me', fb < 0),
      btn('favorite', 'Favorite ' + who, !!res.favorite),
      btn('ignore', 'Ignore ' + who),
    ];
    return `<div class="clout-tt-actions" data-id="${esc(rec.id)}">${buttons.join('')}</div>`;
  }

  /** The reply window: the post's projected views, the part already gone and the part still to come. */
  function windowHtml(m) {
    if (!(m.total > 0)) return '';
    const left = U.clamp(m.remaining / m.total, 0, 1);
    const premium = m.premium ? ', counted lower with Premium' : '';
    return `<div class="clout-tt-window">
      <div class="clout-tt-row"><span>Still to come</span><b>~${U.fmtNum(m.remaining)} of ~${U.countOf(m.total, 'view', 'views')}</b></div>
      <div class="clout-tt-track" aria-hidden="true">
        <span class="clout-tt-gone" style="width:${((1 - left) * 100).toFixed(1)}%"></span><span class="clout-tt-left" style="width:${(left * 100).toFixed(1)}%"></span>
      </div>
      <div class="clout-tt-row"><span>${U.countOf(m.nEff, 'reply', 'replies')} ahead of yours${premium}</span><b>${fmtMult(m.visibility)} visibility</b></div>
    </div>`;
  }

  function tooltipHtml(rec, res, pinned) {
    const hint = (text) => `<p class="clout-tt-hint">${text}</p>`;
    if (res.excluded) {
      const undo = { dismissed: 'Click “Hidden” to undo.', ignored: `Click “Off” to stop ignoring @${esc(rec.handle)}.` }[res.excluded];
      const footer = !undo ? '' : pinned ? actionsHtml(rec, res) : hint(undo);
      return `<div class="clout-tt-title">${esc(res.excludedLabel)}</div><p class="clout-tt-note">Not scored.</p>${footer}`;
    }
    const m = res.model;
    const L = m.learned;
    const flags = res.flags.map((f) => `<span>${esc(f.label)}</span>`).join('');
    const factors = res.factors.length
      ? res.factors.map((f) => `<li><b class="${multClass(f.mult)}">${fmtMult(f.mult)}</b> ${esc(f.label)}${f.learned ? ' <span class="clout-faint">(learned)</span>' : ''}</li>`).join('')
      : '<li class="clout-faint">No adjustments</li>';
    const author = rec.followers != null ? U.countOf(rec.followers, 'follower', 'followers') : 'followers unknown';
    const views = m.viewsKnown ? U.fmtNum(m.views) : m.views > 0 ? `~${U.fmtNum(m.views)} (estimated)` : rec.views === 0 ? '0' : 'not shown yet';
    const learning = [
      L.curve ? 'view curve learned' : 'default view curve',
      L.field ? 'reply visibility learned' : 'default reply visibility',
      L.weights === 'default'
        ? 'not calibrated on your replies yet'
        : `calibrated on ${L.samples} of your replies (${fmtMult(m.calibration)})`,
    ].join(' · ');
    const source = m.source === 'dom'
      ? '<p class="clout-tt-warn">Page-only data: author size unknown, so this estimate is rough.</p>'
      : '';
    const range = res.range ? `, <span class="clout-nowrap">between ${U.fmtNum(res.range[0])} and ${U.fmtNum(res.range[1])}</span>` : '';
    const q = res.quoteHistory;
    const quote = q ? `<p class="clout-tt-note">Quote history: median ${U.fmtNum(q.median)} views at 24–72h; middle 60% ${U.fmtNum(q.range[0])}–${U.fmtNum(q.range[1])} (${q.n} ${q.matched ? 'quotes of similar-size authors at similar ages' : 'past quote posts'}). Historical comparison, not a prediction for your unwritten quote.</p>` : '';
    return `
      <div class="clout-tt-head">
        <span class="clout-score clout-t-${res.tier}">${res.score}</span>
        <div><div class="clout-tt-title">${esc(res.tierLabel)}</div>
        <div class="clout-tt-sub">~${U.countOf(res.est, 'view', 'views')} likely on your reply${range}</div></div>
      </div>
      ${windowHtml(m)}
      ${flags ? `<div class="clout-tt-tags">${flags}</div>` : ''}
      <dl class="clout-tt-grid">
        <dt>Posted</dt><dd>${U.fmtAgo(res.ageMin)}</dd>
        <dt>Author</dt><dd>@${esc(rec.handle)} · ${author}</dd>
        <dt>Views</dt><dd>${views}</dd>
        <dt>Replies</dt><dd>${U.fmtNum(m.replies)} · ${U.countOf(rec.likes, 'like', 'likes')}</dd>
      </dl>
      <ul class="clout-tt-factors">${factors}</ul>
      ${source}
      ${quote}
      <p class="clout-tt-note">Model: ${esc(learning)}.</p>
      ${pinned ? actionsHtml(rec, res) : hint('Click the score to rate this post, or favorite or ignore its author.')}`;
  }

  let handlers = null;
  function setHandlers(h) {
    handlers = h;
  }

  const tooltip = {
    el: null,
    hover: null,
    pinned: null,
    shown: null, // the badge whose details are showing
    ensure() {
      if (!this.el) {
        // Firefox re-injects content scripts into open tabs after an update; drop the old instance's tooltip.
        document.getElementById('clout-tooltip')?.remove();
        this.el = part('div');
        this.el.id = 'clout-tooltip';
        this.el.setAttribute('role', 'dialog');
        this.el.setAttribute('aria-label', 'Reply Radar score details');
        this.el.tabIndex = -1; // takes the focus when a badge is opened from the keyboard
        document.body.appendChild(this.el);
      }
      return this.el;
    },
    show(badge) {
      const data = badge.cloutData;
      if (!data || !badge.isConnected) return;
      const el = this.ensure();
      const pinned = this.pinned === badge;
      const focused = el.contains(document.activeElement) ? [...el.querySelectorAll('button')].indexOf(document.activeElement) : -2;
      el.innerHTML = tooltipHtml(data.rec, data.res, pinned);
      if (focused > -2) this.focus(Math.max(0, focused)); // pressing a button repaints it: stay there
      el.classList.toggle('pinned', pinned);
      el.classList.add('open');
      // A short window makes it scroll: another post's details start at the top, a re-render keeps the place.
      if (this.shown !== badge) el.scrollTop = 0;
      this.shown = badge;
      const b = badge.getBoundingClientRect();
      const w = el.offsetWidth;
      const h = el.offsetHeight; // content.css caps it at the viewport's height less 16px, so it always fits
      const { clientWidth: vw, clientHeight: vh } = document.documentElement; // the viewport less its scrollbars
      let left = b.right + 10;
      if (left + w > vw - 8) left = Math.max(8, b.left - w - 10);
      const top = U.clamp(b.top - 8, 8, Math.max(8, vh - h - 8));
      el.style.left = left + 'px';
      el.style.top = top + 'px';
    },
    hide(force) {
      if (this.pinned && !force) return;
      this.pinned = null;
      this.shown = null;
      if (this.el) this.el.classList.remove('open');
    },
    focus(i = 0) {
      const buttons = this.el.querySelectorAll('button');
      (buttons[Math.min(i, buttons.length - 1)] || this.el).focus({ preventScroll: true });
    },
    drop() {
      this.hide(true);
      this.hover = null;
      this.el?.remove();
      this.el = null;
    },
  };

  function installTooltipHandlers() {
    document.addEventListener('mouseover', (e) => {
      if (e.target.closest && e.target.closest('#clout-tooltip')) return;
      const badge = e.target.closest && e.target.closest('.clout-badge');
      if (badge === tooltip.hover) return;
      tooltip.hover = badge || null;
      if (badge) tooltip.show(badge);
      else if (!tooltip.pinned) tooltip.hide();
      else tooltip.show(tooltip.pinned);
    }, true);
    // Capture phase so X doesn't treat a badge click as "open this post".
    document.addEventListener('click', (e) => {
      if (!e.target.closest) return;
      if (e.target.closest('#clout-tooltip')) {
        e.preventDefault();
        e.stopPropagation();
        const btn = e.target.closest('button[data-act]');
        const box = btn && btn.closest('[data-id]');
        if (box && handlers) handlers.onFeedback(box.dataset.id, btn.dataset.act);
        return;
      }
      const badge = e.target.closest('.clout-badge');
      if (!badge) {
        if (tooltip.pinned) tooltip.hide(true);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (tooltip.pinned === badge) {
        tooltip.hide(true);
      } else {
        tooltip.pinned = badge;
        tooltip.show(badge);
      }
    }, true);
    // A focused badge opens with Enter or Space, like a button, and the focus moves into the details,
    // which are at the end of the page. Escape closes them and goes back to the badge.
    document.addEventListener('keydown', (e) => {
      if (!e.target.closest) return;
      const inside = e.target.closest('#clout-tooltip');
      if (e.key === 'Escape' && tooltip.pinned) {
        const badge = tooltip.pinned;
        tooltip.hide(true);
        if (inside) {
          e.stopPropagation();
          badge.focus({ preventScroll: true });
        }
        return;
      }
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (inside) { // the button still gets its click; X's own shortcuts don't see the key
        e.stopPropagation();
        return;
      }
      const badge = e.target.closest('.clout-badge');
      if (!badge) return;
      e.preventDefault();
      e.stopPropagation();
      tooltip.pinned = tooltip.pinned === badge ? null : badge;
      if (tooltip.pinned) {
        tooltip.show(badge);
        tooltip.focus();
      } else {
        tooltip.hide(true);
      }
    }, true);
    // Page scrolls only: a scroll inside the tooltip doesn't bubble, so it can't close it here.
    addEventListener('scroll', () => {
      if (tooltip.pinned) tooltip.hide(true);
      else if (tooltip.hover) tooltip.hide();
      tooltip.hover = null;
    }, { passive: true });
  }

  function flash(article) {
    if (getComputedStyle(article).position === 'static') article.classList.add('clout-rel');
    article.classList.remove('clout-flash');
    void article.offsetWidth; // restart the animation
    article.classList.add('clout-flash');
    setTimeout(() => article.classList.remove('clout-flash'), 1700); // just after content.css's 1.6s clout-flash animation
  }

  // ----------------------------------------------------------------- panel --
  // It belongs over X's right column. Where X has too little room beside the posts for it, it is narrower; where it
  // has none, only a small button is left, and the list opens over the page when you ask for it. Where there is no
  // room for that either, the button is a slim tab on the other side of the posts: X leaves a strip empty between its
  // menu and what is in them. (So it does at the window's edge, but a scrollbar that floats over the page is there.)

  const PANEL_WIDTH = 360; // these three as in content.css
  const PANEL_RIGHT = 24;
  const PANEL_BOTTOM = 144;
  const PANEL_MIN_WIDTH = 280; // still room for an author, two lines of text and the views
  const PANEL_GAP = 12; // to the posts and to the window's edge, where it is narrower than it could be
  const BUTTON_WIDTH = 40;
  const BUTTON_EDGE = 16;
  // Measured on x.com, the same at every window size: what is in a post ends 17px before the edges of X's column (an
  // avatar's ring, which takes clicks, 15px), and X's menu ends 8px before the column.
  const POST_MARGIN = 17;
  const TAB_WIDTH = 18; // as in content.css
  const TAB_INSIDE = 14; // how much of it is over the column
  const TAB_BOTTOM = 32; // clear of where browsers show a link's address
  const TAB_CATCH = 40; // a tab dropped this close to its strip goes back into it
  const LIST_BOTTOM = 84; // the opened list stays clear of a message under it
  const WIDE_WINDOW = 1100; // from here on X has room for the panel, whatever it shows
  const RESIZE_SETTLE_MS = [200, 800]; // after a resize X moves its columns a moment later, sometimes in two steps

  /** Does the whole panel, `right` px from the window's edge (or as close as it fits), cover the posts? */
  function coversPosts(right, { vw, posts }) {
    const r = vw - U.clamp(right, 0, Math.max(0, vw - PANEL_WIDTH));
    return r > posts.left && r - PANEL_WIDTH < posts.right;
  }

  /**
   * Which of its sizes the panel takes, and where. The page (dom.js, columns): the window's size, the posts' column if X
   * shows one, the top of X's own things in the bottom corner, and rtl: X is laid out from right to left. Yours: pos, the
   * saved place you dragged the panel to; spots, where you put its other sizes on this visit; open, whether you opened
   * the small one.
   *   size: 'full', 'narrow' or 'small'     width: px, or null for content.css's
   *   at: { right, bottom }, or null for content.css's corner     mine: you put it there
   *   spot: the entry of spots that a drag changes; null when it is saved (what fits a narrow window doesn't fit a wide one)
   *   tab: the small one is the slim tab beside the posts
   */
  function placePanel({ rtl = false, ...page }, { pos = null, spots = {}, open = false } = {}) {
    if (!rtl) return dockPanel(page, { pos, spots, open });
    // Everything the other way round: worked out as if seen in a mirror.
    const { vw, posts } = page;
    const turn = (at, width) => at && { ...at, right: vw - at.right - width };
    const seen = Object.fromEntries(Object.entries(spots).map(([k, at]) => [k, turn(at, SPOT_WIDTH[k] || PANEL_WIDTH)]));
    const place = dockPanel({ ...page, posts: posts && { left: vw - posts.right, right: vw - posts.left } }, { pos: turn(pos, PANEL_WIDTH), spots: seen, open });
    if (place.mine) return { ...place, at: place.spot ? spots[place.spot] || spots.button : pos };
    const width = place.width || (place.tab ? TAB_WIDTH : place.size === 'small' && !open ? BUTTON_WIDTH : Math.min(PANEL_WIDTH, vw - PANEL_RIGHT));
    return { ...place, at: turn(place.at || { right: PANEL_RIGHT, bottom: PANEL_BOTTOM }, width) };
  }

  function dockPanel({ vw, vh, posts, corner = vh }, { pos, spots, open }) {
    // Without a column X is still drawing the page, or this one is unlike the others: go by the window.
    const room = posts ? vw - posts.right : vw >= WIDE_WINDOW ? Infinity : 0;
    if (room >= PANEL_WIDTH + PANEL_RIGHT) {
      // A place that was beside the posts in one window can be on top of them in another.
      const moved = !!(pos && pos.beside && posts && coversPosts(pos.right, { vw, posts }));
      const at = moved ? { right: PANEL_RIGHT, bottom: pos.bottom } : pos;
      return { size: 'full', width: null, at, mine: !!pos && !moved, spot: null };
    }
    if (room >= PANEL_MIN_WIDTH + 2 * PANEL_GAP) {
      const at = spots.narrow || { right: PANEL_GAP, bottom: pos ? pos.bottom : PANEL_BOTTOM };
      return { size: 'narrow', width: Math.min(PANEL_WIDTH, Math.floor(room) - 2 * PANEL_GAP), at, mine: !!spots.narrow, spot: 'narrow' };
    }
    const above = vh - corner; // X's own buttons there
    const { button } = spots;
    // Without room for the button it is a tab, unless you put it somewhere else.
    const tab = !!posts && room + POST_MARGIN < BUTTON_WIDTH + 6 && (!button || button.tab);
    if (open) {
      const from = spots.list || (tab ? null : button);
      return { size: 'small', width: null, at: from || { right: PANEL_GAP, bottom: Math.max(LIST_BOTTOM, above + PANEL_GAP) }, mine: !!from, spot: 'list' };
    }
    if (tab) {
      const right = Math.max(0, vw - (posts.left + TAB_INSIDE));
      return { size: 'small', width: null, tab, at: { right, bottom: button ? button.bottom : TAB_BOTTOM }, mine: false, spot: 'button' };
    }
    // In the middle beside the posts, or else as far over their margin as it takes.
    const beside = (room - BUTTON_WIDTH) / 2;
    const at = button || { right: beside >= 6 ? Math.min(BUTTON_EDGE, Math.floor(beside)) : 4, bottom: above ? above + PANEL_GAP : BUTTON_EDGE };
    return { size: 'small', width: null, at, mine: !!button, spot: 'button' };
  }
  const SPOT_WIDTH = { button: BUTTON_WIDTH };

  const panel = {
    el: null,
    list: null,
    count: null,
    foot: null,
    button: null, // all that is left of it when it is small
    toggle: null, // folds the panel, or closes the opened list
    lastHtml: '',
    dragging: false,
    user: { collapsed: false, pos: null }, // as saved in the settings
    spots: {}, // where you put it in a window too narrow for the panel: for this visit
    size: null, // see placePanel
    at: null,
    spot: null,
    placed: false, // you dragged it there, rather than docked by itself
    open: false, // you opened the small one
    kept: false, // and dragged the list somewhere: it stays until you close it
    folded: false,
    seen: null, // the page as last measured
    laid: '', // what the last layout was worked out from

    mount() {
      if (this.el) return;
      syncTheme();
      document.getElementById('clout-panel')?.remove(); // an old instance's (see tooltip.ensure)
      const el = part('section');
      el.id = 'clout-panel';
      el.setAttribute('aria-label', 'Reply Radar: top posts to reply to');
      el.innerHTML = `
        <button class="clout-p-open" type="button" aria-expanded="false">${MARK}<span class="clout-p-num"></span></button>
        <div class="clout-p-head" title="Drag to move">
          ${MARK}
          <span class="clout-p-title">Reply Radar</span>
          <span class="clout-p-count"></span>
          <button class="clout-p-btn" type="button" data-act="collapse">${ICON_CHEVRON}</button>
        </div>
        <ol class="clout-p-list"></ol>
        <div class="clout-p-foot"></div>`;
      document.body.appendChild(el);
      this.el = el;
      this.list = el.querySelector('.clout-p-list');
      this.count = el.querySelector('.clout-p-count');
      this.foot = el.querySelector('.clout-p-foot');
      this.button = el.querySelector('.clout-p-open');
      this.toggle = el.querySelector('[data-act="collapse"]');

      this.button.addEventListener('click', () => { if (!this.dropped) this.setOpen(true); });
      this.toggle.addEventListener('click', () => {
        if (this.size === 'small') {
          this.setOpen(false);
          return;
        }
        const { top } = el.getBoundingClientRect();
        handlers.onCollapse(!el.classList.contains('collapsed'));
        // It is anchored by its bottom edge, so folding a panel that was dragged high up would drop its
        // header down the page, away from the pointer.
        const vh = document.documentElement.clientHeight;
        if (!this.placed || top > vh / 2) return;
        this.at = { ...this.position(), bottom: Math.round(vh - top - el.offsetHeight) };
        this.clampIntoView();
        this.moved();
      });
      this.list.addEventListener('click', (e) => {
        const li = e.target.closest('li[data-id]');
        if (!li) return;
        e.preventDefault();
        if (e.target.closest('[data-act="dismiss"]')) {
          const { id } = li.dataset;
          handlers.onFeedback(id, 'down');
          toast.show(`Hidden: @${li.dataset.handle}'s post isn't for you.`, { action: { label: 'Undo', onClick: () => handlers.onFeedback(id, 'clear') } });
        } else {
          this.select(li, e);
        }
      });
      // The middle button opens the post in a new tab, as on a link (and doesn't start scrolling the list).
      this.list.addEventListener('mousedown', (e) => { if (e.button === 1 && e.target.closest('li[data-id]')) e.preventDefault(); });
      this.list.addEventListener('auxclick', (e) => {
        const li = e.button === 1 && !e.target.closest('button') && e.target.closest('li[data-id]');
        if (li) handlers.onSelect(li.dataset.id, li.dataset.handle, { ctrlKey: true });
      });
      this.list.addEventListener('keydown', (e) => {
        const li = (e.key === 'Enter' || e.key === ' ') && e.target.matches('li[data-id]') && e.target;
        if (!li) return;
        e.preventDefault();
        e.stopPropagation();
        this.select(li, e);
      });
      this.installDrag(el.querySelector('.clout-p-head'));
      this.installDrag(this.button);
      if (!this.listening) this.listen();
      this.listening = true;
    },

    unmount() {
      this.el?.remove();
      Object.assign(this, { el: null, lastHtml: '', spots: {}, size: null, at: null, spot: null, placed: false, open: false, kept: false, folded: false, laid: '' });
    },

    /** What happens outside the panel: the window changes size, and the opened list is done with. */
    listen() {
      let settle = 0;
      addEventListener('resize', () => {
        this.clampIntoView();
        clearTimeout(settle);
        const [soon, later] = RESIZE_SETTLE_MS;
        settle = setTimeout(() => {
          this.relayout();
          settle = setTimeout(() => this.relayout(), later - soon);
        }, soon);
      });
      // On window, so before the page's own and the tooltip's handlers.
      addEventListener('click', (e) => {
        if (!this.open || this.kept || !e.target.closest) return;
        if (!e.target.closest('#clout-panel, #clout-toast, #clout-catchup')) this.setOpen(false); // Undo is in the toast
      }, true);
      addEventListener('keydown', (e) => {
        if (e.key !== 'Escape' || !this.open || tooltip.pinned || this.el.classList.contains('away')) return;
        const inside = this.el.contains(e.target);
        if (this.kept && !inside) return;
        if (inside) e.stopPropagation();
        this.setOpen(false);
      }, true);
    },

    /** Go to a post in the list. The opened list has done its job then, unless the post went to a tab of its own. */
    select(li, e) {
      const article = handlers.onSelect(li.dataset.id, li.dataset.handle, e);
      if (!article || !this.open || this.kept) return;
      this.setOpen(false);
      if (e.type === 'keydown') article.focus({ preventScroll: true }); // X's articles take the focus
    },

    /** Open the small panel's list over the page, or go back to the button. */
    setOpen(open) {
      this.open = open;
      this.kept = open && !!this.spots.list; // where you put it, it stays
      this.layout();
      if (open) handlers.onShow();
    },

    position() {
      return { right: parseFloat(this.el.style.right) || 0, bottom: parseFloat(this.el.style.bottom) || 0 };
    },

    /** With these settings: is it somewhere you put it, rather than docked? */
    isPlaced(S) {
      return placePanel(this.seen || NS.dom.columns(document), { pos: S.panelPos, spots: this.spots, open: this.open }).mine;
    },

    /** You put it where it is now. */
    moved() {
      this.at = this.position();
      this.placed = true;
      if (this.spot) {
        this.spots[this.spot] = this.at;
        if (this.spot === 'list') this.kept = true;
        if (this.spot === 'button') {
          // Along its strip the tab stays one. Moved away from it, it is a button, which you can put back.
          const strip = placePanel(this.seen);
          this.at.tab = !!strip.tab && Math.abs(strip.at.right - this.at.right) < TAB_CATCH;
          this.layout();
        }
        return;
      }
      const { posts, vw } = this.seen;
      handlers.onMove({ ...this.at, beside: !!posts && !coversPosts(this.at.right, { vw, posts }) });
    },

    installDrag(handle) {
      handle.addEventListener('mousedown', (e) => {
        const button = e.target.closest('button');
        if (e.button !== 0 || (button && button !== handle)) return;
        e.preventDefault();
        const el = this.el;
        const rect = el.getBoundingClientRect();
        const offX = e.clientX - rect.left;
        const offY = e.clientY - rect.top;
        const startX = e.clientX;
        const startY = e.clientY;
        let moved = false;
        this.dragging = true;
        const move = (ev) => {
          // Under 4px of movement the press is still a click, not a drag.
          if (!moved && Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 4) return;
          moved = true;
          // right/bottom on a fixed element measure from the viewport less its scrollbars, as clientWidth does.
          const { clientWidth: vw, clientHeight: vh } = document.documentElement;
          const left = U.clamp(ev.clientX - offX, 0, vw - rect.width);
          const top = U.clamp(ev.clientY - offY, 0, vh - 40); // keep the top 40px (most of the header) on screen
          el.style.right = Math.round(vw - left - rect.width) + 'px';
          el.style.bottom = Math.round(Math.max(0, vh - top - el.offsetHeight)) + 'px';
        };
        const up = () => {
          removeEventListener('mousemove', move, true);
          removeEventListener('mouseup', up, true);
          this.dragging = false;
          if (!moved) return;
          this.moved();
          this.dropped = true; // the click that follows on the button isn't one
          setTimeout(() => { this.dropped = false; });
        };
        addEventListener('mousemove', move, true);
        addEventListener('mouseup', up, true);
      });
    },

    // Keep all of it on screen, in a window narrower than the one it was dragged in too. It is anchored by
    // its bottom, so it grows upward as the list fills or expands and could push the header off screen.
    clampIntoView() {
      if (!this.el || !this.at || this.dragging) return;
      const { clientWidth: vw, clientHeight: vh } = document.documentElement;
      this.el.style.right = U.clamp(this.at.right, 0, Math.max(0, vw - this.el.offsetWidth)) + 'px';
      this.el.style.bottom = U.clamp(this.at.bottom, 0, Math.max(0, vh - this.el.offsetHeight)) + 'px';
    },

    /** Give the panel the size and place that fit the page as it is now. True if its size changed. */
    layout() {
      if (!this.el || this.dragging) return false;
      const page = NS.dom.columns(document);
      // X swaps the column when you go to another page: until the new one is there, count on the old one.
      if (!page.posts && this.seen && this.seen.vw === page.vw) page.posts = this.seen.posts;
      this.seen = page;
      const from = JSON.stringify([page, this.user, this.spots, this.open]);
      if (from === this.laid) return false;
      this.laid = from;

      const { el, button, toggle } = this;
      const { pos, collapsed } = this.user;
      const next = placePanel(page, { pos, spots: this.spots, open: this.open });
      const changed = next.size !== this.size;
      const small = next.size === 'small';
      if (!small) this.open = this.kept = false;
      this.size = next.size;
      this.at = next.at;
      this.spot = next.spot;
      this.placed = next.mine;
      this.folded = !small && collapsed;

      const at = el.contains(document.activeElement) ? document.activeElement : null;
      el.classList.toggle('small', small && !this.open);
      el.classList.toggle('tab', !!next.tab);
      el.classList.toggle('open', this.open);
      el.classList.toggle('collapsed', this.folded);
      const label = small ? 'Close the list' : collapsed ? 'Expand the panel' : 'Collapse the panel';
      toggle.setAttribute('aria-label', label);
      toggle.setAttribute('aria-expanded', String(!this.folded));
      toggle.title = small ? 'Close' : collapsed ? 'Expand' : 'Collapse';
      el.style.width = next.width && !this.folded ? next.width + 'px' : '';
      el.style.setProperty('--clout-p-bottom', this.open ? Math.max(LIST_BOTTOM, page.vh - page.corner + PANEL_GAP) + 'px' : '');
      el.style.right = el.style.bottom = '';
      this.clampIntoView();
      // Whoever was in it with the keyboard stays in it.
      if (at && !at.getClientRects().length && el.getClientRects().length) (small && !this.open ? button : toggle).focus({ preventScroll: true });
      return changed;
    },

    /** The page may have changed around it. */
    relayout() {
      if (this.layout()) handlers.onShow(); // the list isn't kept up to date while it is small
    },

    /** hidden: keep it off the page for now (setup, X's photo viewer, a dialog of X's). */
    apply(S, { hidden = false } = {}) {
      if (!S.showPanel) {
        this.unmount();
        return;
      }
      this.mount();
      syncTheme();
      this.el.classList.toggle('away', hidden);
      this.user = { collapsed: S.panelCollapsed, pos: S.panelPos };
      this.layout();
    },

    update(items, meta) {
      if (!this.el || this.folded) return;
      const good = meta.candidates ? U.countOf(meta.candidates, 'post', 'posts') + ' worth a reply' : 'no posts worth a reply yet';
      this.button.lastChild.textContent = meta.candidates > 99 ? '99+' : meta.candidates || '';
      this.button.setAttribute('aria-label', `Reply Radar: ${good}. Open the list`);
      this.button.title = `Reply Radar: ${good}`;
      if (this.size === 'small' && !this.open) return;
      this.count.textContent = meta.candidates ? `Top ${items.length} of ${meta.candidates}` : '';
      let html;
      if (!items.length) {
        html = `<li class="clout-p-empty">${meta.tracked ? 'Nothing you have seen on this page so far is worth a reply right now. Keep scrolling: better posts show up here.'
          : 'Scroll your timeline, a list or a search to collect posts. The best ones to reply to show up here.'}</li>`;
      } else {
        html = items.map(({ t, r, wildcard }) => {
          // CSS clamps the text to two lines; the 110-character cut just keeps the markup short.
          const text = String(t.text || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 110);
          const avatar = t.avatar ? `<img class="clout-p-av" src="${esc(t.avatar)}" alt="">` : '<span class="clout-p-av"></span>';
          const words = [wildcard ? 'Wildcard' : '', ...r.flags.map((f) => FLAG_WORDS[f.id] || '')].filter(Boolean);
          const title = wildcard ? 'Wildcard: a kind of post you have rarely replied to. Replying here teaches Reply Radar something new.'
            : 'Go to this post, or open it in a new tab if X has unloaded it from this page';
          return `<li data-id="${esc(t.id)}" data-handle="${esc(t.handle)}" tabindex="0" title="${title}">
            <span class="clout-score clout-t-${r.tier}">${r.score}</span>
            <div class="clout-p-body">
              <div class="clout-p-meta">${avatar}<b>@${esc(t.handle)}</b>${t.followers != null ? `<span>${U.countOf(t.followers, 'follower', 'followers')}</span>` : ''}</div>
              <div class="clout-p-text">${esc(text) || '<i>Media only</i>'}</div>
              <div class="clout-p-tags">${[U.fmtAgo(r.ageMin), U.countOf(t.replies, 'reply', 'replies'), ...words].map(esc).join(' · ')}</div>
            </div>
            <span class="clout-p-side">
              <span class="clout-p-est" title="Estimated views on your reply">~${U.fmtNum(r.est)}<small>${U.fmtNum(r.est) === '1' ? 'view' : 'views'}</small></span>
              <button type="button" class="clout-p-dismiss" data-act="dismiss" aria-label="Not for me: hide this post and teach Reply Radar" title="Not for me">${ICON_CLOSE}</button>
            </span>
          </li>`;
        }).join('');
      }
      if (html !== this.lastHtml) {
        // The list is rebuilt every 15 seconds: whoever is in it with the keyboard keeps their place.
        const at = this.list.contains(document.activeElement) ? document.activeElement : null;
        const li = at && at.closest('li[data-id]');
        const index = li ? [...this.list.children].indexOf(li) : -1;
        this.list.innerHTML = html;
        this.lastHtml = html;
        if (li) {
          const rows = [...this.list.querySelectorAll('li[data-id]')];
          const next = rows.find((r) => r.dataset.id === li.dataset.id) || rows[Math.min(index, rows.length - 1)];
          const target = next && at.matches('button') ? next.querySelector('button') : next;
          if (target) target.focus({ preventScroll: true });
        }
      }
      const W = (meta.models && meta.models.weights) || {};
      const notes = [U.countOf(meta.tracked, 'post', 'posts') + ' seen'];
      notes.push(W.n && W.method !== 'default' ? `calibrated on ${W.n} of your replies` : W.n ? 'calibrates as you log more replies' : 'calibrates once your replies are 12h old');
      if (meta.note) notes.push(meta.note);
      this.foot.textContent = notes.join(' · ');
      this.clampIntoView(); // the new content may have made the panel taller
    },
  };

  // -------------------------------------------------------------- catch-up --
  // The status box while Reply Radar scrolls your Replies tab or profile (main.js, catch-up).

  const catchup = {
    el: null,
    text: null,

    show(onStop) {
      syncTheme();
      document.getElementById('clout-catchup')?.remove(); // an old instance's too (see tooltip.ensure)
      const el = part('section');
      el.id = 'clout-catchup';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-label', 'Reply Radar catch-up');
      el.innerHTML = `${MARK}<span class="clout-c-text"></span>
        <button class="clout-c-btn" type="button" data-act="stop">Stop</button>`;
      document.body.appendChild(el);
      this.el = el;
      this.text = el.querySelector('.clout-c-text');
      el.querySelector('[data-act="stop"]').addEventListener('click', () => {
        if (el.classList.contains('done')) this.hide();
        else onStop();
      });
    },

    update(msg) {
      if (this.text) this.text.textContent = msg;
    },

    /** A question in the same box: text, perhaps a link { label, url } after it, and buttons [{ label, primary, onClick }]. */
    ask(msg, buttons, link = null) {
      syncTheme();
      this.hide();
      const el = part('section');
      el.id = 'clout-catchup';
      el.className = 'ask';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', 'Reply Radar');
      el.innerHTML = `${MARK}<span><span class="clout-c-text"></span>${
        link ? ` <a href="${esc(link.url)}" target="_blank" rel="noopener">${esc(link.label)}</a>` : ''}</span>${buttons.map((b, i) =>
        `<button class="clout-c-btn${b.primary ? ' primary' : ''}" type="button" data-i="${i}">${esc(b.label)}</button>`).join('')}`;
      document.body.appendChild(el);
      this.el = el;
      this.text = el.querySelector('.clout-c-text');
      this.update(msg);
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-i]');
        if (b) buttons[Number(b.dataset.i)].onClick();
      });
    },

    finish(msg) {
      if (!this.el) return;
      this.el.classList.add('done');
      this.update(msg);
      this.el.querySelector('[data-act="stop"]').textContent = 'Close';
    },

    hide() {
      document.getElementById('clout-catchup')?.remove();
      this.el = null;
      this.text = null;
    },
  };

  // --------------------------------------------------------- copy as image --
  // A camera button at the end of each post's action bar copies the post as a picture
  // (snapshot.js), to paste into a message to someone who doesn't use X.

  const COPY_DONE_MS = 1600;
  const COPY_SLOW_MS = 700; // a copy still running after this says so
  const TOAST_MS = 2600;
  const HINT_MS = 20000;
  const TOAST_LONG_MS = 6000; // one to act on, or with something the user should know

  /** The post's own action bar (Reply, Repost, Like, …). A quoted post inside it has none. */
  function actionBar(article) {
    const reply = article.querySelector('[data-testid="reply"]');
    return (reply && reply.closest('[role="group"]')) || article.querySelector('[role="group"][aria-label]');
  }

  function addCopyButton(article) {
    const bar = actionBar(article);
    if (!bar) return;
    const old = article.querySelector('.clout-copy');
    if (old && old.parentElement === bar) return;
    if (old) old.remove(); // X re-rendered the bar without it
    if (!document.documentElement.dataset.cloutTheme) syncTheme();
    const wrap = part('div');
    wrap.className = 'clout-copy';
    wrap.innerHTML = `<button type="button" class="clout-copy-btn" aria-label="Copy this post as an image" title="Copy as image">${ICON_CAMERA}${ICON_CHECK}</button>`;
    bar.appendChild(wrap);
  }

  function removeCopyButtons() {
    for (const b of document.querySelectorAll('.clout-copy')) b.remove();
  }

  const toast = {
    el: null,
    about: null, // what it is about, when that can be switched off
    timer: 0,
    /** action: { label, onClick }, a button such as Undo. */
    show(msg, { ms = TOAST_MS, action = null, about = null } = {}) {
      this.about = about;
      syncTheme();
      if (!this.el || !this.el.isConnected) {
        document.getElementById('clout-toast')?.remove(); // an old instance's (see tooltip.ensure)
        this.el = part('div');
        this.el.id = 'clout-toast';
        this.el.setAttribute('role', 'status');
        document.body.appendChild(this.el);
      }
      this.el.textContent = msg;
      this.el.classList.toggle('acts', !!action);
      if (action) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'clout-c-btn';
        btn.textContent = action.label;
        btn.addEventListener('click', () => { this.hide(); action.onClick(); });
        this.el.appendChild(btn);
      }
      this.el.classList.add('show');
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.hide(), action ? Math.max(ms, TOAST_LONG_MS) : ms);
    },
    hide() {
      clearTimeout(this.timer);
      if (this.el) this.el.classList.remove('show');
    },
    remove() {
      this.hide();
      if (this.el) this.el.remove();
      this.el = null;
    },
  };

  /** Once, when the first badges appear: what the two numbers on them are. */
  function explainBadges() {
    toast.show('The number on each post says how worthwhile a reply is, from 0 to 100. Under it: the views your reply can expect. Point at it to see why.', {
      ms: HINT_MS, about: 'badges', action: { label: 'Got it', onClick() {} },
    });
  }

  const say = (msg) => toast.show(msg, { ms: TOAST_LONG_MS });

  let copying = 0; // counts copies, so an older one doesn't announce itself over a newer one

  /** What the toast says about a finished copy, including what the picture lacks, and for how long. */
  function copyMessage({ how, missing, cutOff, quoteCutOff, small, expanded }) {
    const lacks = [];
    if (missing) lacks.push(`${missing === 1 ? "One picture in it couldn't be loaded and is" : `${missing} pictures in it couldn't be loaded and are`} blank.`);
    if (cutOff) lacks.push('It stops at “Show more”: open the post to copy all of its text.');
    else if (quoteCutOff) lacks.push('The post it quotes is cut off: open that one to copy all of its text.');
    if (small) lacks.push('The post is very long, so its text is small in the image.');
    const did = how !== 'copied' ? "The browser didn't allow the clipboard, so the image was downloaded."
      : `Post copied as an image${expanded && !cutOff && !quoteCutOff ? ', with all of its text' : ''}.${lacks.length ? '' : ' Paste it into a message.'}`;
    return { msg: [did, ...lacks].join(' '), ms: lacks.length ? TOAST_LONG_MS : TOAST_MS };
  }

  async function copyPost(btn) {
    const article = btn.closest('article');
    if (!article || btn.getAttribute('aria-busy') === 'true') return;
    const ident = NS.dom.tweetIdentity(article);
    const fileName = ident ? `x-post-${ident.handle}-${ident.id}.png` : 'x-post.png';
    // Started before anything is awaited: the clipboard only accepts it while the click is fresh.
    const quoted = ident && handlers.quotedText ? handlers.quotedText(ident.id) : null;
    const copied = NS.snapshot.copy(article, { fileName, quoted });
    const mine = ++copying;
    btn.setAttribute('aria-busy', 'true');
    // The first copy on a page loads X's fonts and the post's pictures: say it is under way, so nobody clicks again.
    const slow = setTimeout(() => { if (mine === copying) toast.show('Making the picture…', { ms: 30000 }); }, COPY_SLOW_MS);
    try {
      const done = await copied;
      if (done.how === 'replaced') return; // another post was copied meanwhile; that copy reports for itself
      btn.classList.add('done');
      setTimeout(() => btn.classList.remove('done'), COPY_DONE_MS);
      const { msg, ms } = copyMessage(done);
      toast.show(msg, { ms });
    } catch (err) {
      console.debug('[Reply Radar] copy as image failed', err);
      if (mine === copying) toast.show("Couldn't make an image of this post. Try again once it has loaded.", { ms: TOAST_LONG_MS });
    } finally {
      clearTimeout(slow);
      btn.removeAttribute('aria-busy');
    }
  }

  // Capture phase, like the badges', so X doesn't take the click (or Enter) as "open this post".
  function installCopyHandlers() {
    const press = (e) => {
      const btn = e.target.closest && e.target.closest('.clout-copy-btn');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      copyPost(btn);
    };
    document.addEventListener('click', press, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') press(e);
    }, true);
  }

  // tooltip is exported for tests/harness.html, which uses it to pin a badge's details.
  NS.ui = {
    decorate, undecorate, removeAll, flash, panel, placePanel, tooltip, catchup, installTooltipHandlers, setHandlers,
    addCopyButton, removeCopyButtons, installCopyHandlers, watchTheme, dropTheme, explainBadges, say,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
