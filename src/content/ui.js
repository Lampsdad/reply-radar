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

  // ---------------------------------------------------------------- badges --

  function placeBadge(article, badge) {
    const avatar = article.querySelector('[data-testid="Tweet-User-Avatar"]');
    const column = avatar && avatar.parentElement;
    // Timeline posts have a vertical avatar column with free space under the
    // avatar. The focused post on a post page lays avatar + name out in a row.
    if (column && getComputedStyle(column).flexDirection.startsWith('column')) {
      badge.dataset.place = 'avatar';
      avatar.insertAdjacentElement('afterend', badge);
    } else {
      badge.dataset.place = 'float';
      if (getComputedStyle(article).position === 'static') article.classList.add('clout-rel');
      article.appendChild(badge);
    }
  }

  function decorate(article, rec, res, S) {
    const dim = S.dimLowScores && !res.replied &&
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
      badge = document.createElement('div');
      badge.setAttribute('role', 'button');
      badge.tabIndex = 0;
      badge.innerHTML = '<span class="clout-badge-score"></span><span class="clout-badge-est"></span>';
      placeBadge(article, badge);
    }
    badge.cloutData = { rec, res };
    const key = [rec.id, res.excluded, res.score, U.fmtNum(res.est), res.replied, res.feedback, JSON.stringify(res.quoteHistory), res.flags.map((f) => f.id).join(',')].join('|');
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
      badge.setAttribute('aria-label', `Reply Radar score ${res.score}, ${res.tierLabel}${now ? ', reply now' : ''}. About ${U.fmtNum(res.est)} views on a reply.`);
    }
    if (tooltip.pinned === badge || tooltip.hover === badge) tooltip.show(badge);
  }

  function removeAll() {
    for (const b of document.querySelectorAll('.clout-badge')) b.remove();
    for (const a of document.querySelectorAll('article.clout-dim')) a.classList.remove('clout-dim');
    tooltip.hide(true);
  }

  // --------------------------------------------------------------- tooltip --

  function actionsHtml(rec, res) {
    const fb = res.feedback || 0;
    const btn = (act, label, on) =>
      `<button type="button" data-act="${act}"${on === undefined ? '' : ` aria-pressed="${on}"`}>${label}</button>`;
    return `<div class="clout-tt-actions" data-id="${esc(rec.id)}">
      ${btn(fb > 0 ? 'clear' : 'up', 'More like this', fb > 0)}
      ${btn(fb < 0 ? 'clear' : 'down', 'Not for me', fb < 0)}
      ${btn('favorite', 'Favorite @' + esc(rec.handle))}
      ${btn('ignore', 'Ignore @' + esc(rec.handle))}
    </div>`;
  }

  /** The reply window: the post's projected views, the part already gone and the part still to come. */
  function windowHtml(m) {
    if (!(m.total > 0)) return '';
    const left = U.clamp(m.remaining / m.total, 0, 1);
    const premium = m.premium ? ', counted lower with Premium' : '';
    return `<div class="clout-tt-window">
      <div class="clout-tt-row"><span>Still to come</span><b>~${U.fmtNum(m.remaining)} of ~${U.fmtNum(m.total)} views</b></div>
      <div class="clout-tt-track" aria-hidden="true">
        <span class="clout-tt-gone" style="width:${((1 - left) * 100).toFixed(1)}%"></span><span class="clout-tt-left" style="width:${(left * 100).toFixed(1)}%"></span>
      </div>
      <div class="clout-tt-row"><span>${U.fmtNum(m.nEff)} replies ahead of yours${premium}</span><b>${fmtMult(m.visibility)} visibility</b></div>
    </div>`;
  }

  function tooltipHtml(rec, res, pinned) {
    const hint = '<p class="clout-tt-hint">Click the score to rate this post or mute its author.</p>';
    if (res.excluded) {
      const footer = res.excluded === 'dismissed' ? (pinned ? actionsHtml(rec, res) : hint) : '';
      return `<div class="clout-tt-title">${esc(res.excludedLabel)}</div><p class="clout-tt-note">Not scored.</p>${footer}`;
    }
    const m = res.model;
    const L = m.learned;
    const flags = res.flags.map((f) => `<span>${esc(f.label)}</span>`).join('');
    const factors = res.factors.length
      ? res.factors.map((f) => `<li><b class="${multClass(f.mult)}">${fmtMult(f.mult)}</b> ${esc(f.label)}${f.learned ? ' <span class="clout-faint">(learned)</span>' : ''}</li>`).join('')
      : '<li class="clout-faint">No adjustments</li>';
    const author = rec.followers != null ? `${U.fmtNum(rec.followers)} followers` : 'followers unknown';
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
    const range = res.range ? `, <span class="clout-nowrap">likely ${U.fmtNum(res.range[0])}–${U.fmtNum(res.range[1])}</span>` : '';
    const q = res.quoteHistory;
    const quote = q ? `<p class="clout-tt-note">Quote history: median ${U.fmtNum(q.median)} views at 24–72h; middle 60% ${U.fmtNum(q.range[0])}–${U.fmtNum(q.range[1])} (${q.n} ${q.matched ? 'quotes of similar-size authors at similar ages' : 'past quote posts'}). Historical comparison, not a prediction for your unwritten quote.</p>` : '';
    return `
      <div class="clout-tt-head">
        <span class="clout-score clout-t-${res.tier}">${res.score}</span>
        <div><div class="clout-tt-title">${esc(res.tierLabel)}</div>
        <div class="clout-tt-sub">~${U.fmtNum(res.est)} views likely on your reply${range}</div></div>
      </div>
      ${windowHtml(m)}
      ${flags ? `<div class="clout-tt-tags">${flags}</div>` : ''}
      <dl class="clout-tt-grid">
        <dt>Posted</dt><dd>${U.fmtAge(res.ageMin)} ago</dd>
        <dt>Author</dt><dd>@${esc(rec.handle)} · ${author}</dd>
        <dt>Views</dt><dd>${U.fmtNum(m.views)}${m.viewsKnown ? '' : ' (estimated)'}</dd>
        <dt>Replies</dt><dd>${U.fmtNum(m.replies)} · ${U.fmtNum(rec.likes)} likes</dd>
      </dl>
      <ul class="clout-tt-factors">${factors}</ul>
      ${source}
      ${quote}
      <p class="clout-tt-note">Model: ${esc(learning)}.</p>
      ${pinned ? actionsHtml(rec, res) : hint}`;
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
        this.el = document.createElement('div');
        this.el.id = 'clout-tooltip';
        this.el.setAttribute('role', 'dialog');
        this.el.setAttribute('aria-label', 'Reply Radar score details');
        document.body.appendChild(this.el);
      }
      return this.el;
    },
    show(badge) {
      const data = badge.cloutData;
      if (!data || !badge.isConnected) return;
      const el = this.ensure();
      const pinned = this.pinned === badge;
      el.innerHTML = tooltipHtml(data.rec, data.res, pinned);
      el.classList.toggle('pinned', pinned);
      el.style.display = 'block';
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
      if (this.el) this.el.style.display = 'none';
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
    // A focused badge opens with Enter or Space, like a button; Escape closes the details.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && tooltip.pinned) {
        tooltip.hide(true);
        return;
      }
      const badge = (e.key === 'Enter' || e.key === ' ') && e.target.closest && e.target.closest('.clout-badge');
      if (!badge) return;
      e.preventDefault();
      e.stopPropagation();
      tooltip.pinned = tooltip.pinned === badge ? null : badge;
      if (tooltip.pinned) tooltip.show(badge);
      else tooltip.hide(true);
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

  const panel = {
    el: null,
    list: null,
    count: null,
    foot: null,
    lastHtml: '',
    dragging: false,

    mount(handlers) {
      if (this.el) return;
      syncTheme();
      document.getElementById('clout-panel')?.remove(); // an old instance's (see tooltip.ensure)
      const el = document.createElement('section');
      el.id = 'clout-panel';
      el.setAttribute('aria-label', 'Reply Radar: top posts to reply to');
      el.innerHTML = `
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

      el.querySelector('[data-act="collapse"]').addEventListener('click', () => {
        handlers.onCollapse(!el.classList.contains('collapsed'));
      });
      this.list.addEventListener('click', (e) => {
        const li = e.target.closest('li[data-id]');
        if (!li) return;
        e.preventDefault();
        if (e.target.closest('[data-act="dismiss"]')) handlers.onFeedback(li.dataset.id, 'down');
        else handlers.onSelect(li.dataset.id, li.dataset.handle, e);
      });
      this.list.addEventListener('keydown', (e) => {
        const li = (e.key === 'Enter' || e.key === ' ') && e.target.matches('li[data-id]') && e.target;
        if (!li) return;
        e.preventDefault();
        handlers.onSelect(li.dataset.id, li.dataset.handle, e);
      });
      this.installDrag(el.querySelector('.clout-p-head'));
      addEventListener('resize', () => this.clampIntoView());
    },

    installDrag(head) {
      head.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || e.target.closest('button')) return;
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
          if (moved) handlers.onMove({ right: parseFloat(el.style.right) || 0, bottom: parseFloat(el.style.bottom) || 0 });
        };
        addEventListener('mousemove', move, true);
        addEventListener('mouseup', up, true);
      });
    },

    clampIntoView() {
      if (!this.el) return;
      const right = parseFloat(this.el.style.right);
      const bottom = parseFloat(this.el.style.bottom);
      const { clientWidth: vw, clientHeight: vh } = document.documentElement;
      // Keep at least 120px of the panel's width on screen, and its top: it is anchored by its
      // bottom, so it grows upward as the list fills or expands and could push the header off screen.
      if (Number.isFinite(right)) this.el.style.right = U.clamp(right, 0, Math.max(0, vw - 120)) + 'px';
      if (Number.isFinite(bottom)) this.el.style.bottom = U.clamp(bottom, 0, Math.max(0, vh - this.el.offsetHeight)) + 'px';
    },

    apply(S) {
      if (!this.el) return;
      syncTheme();
      this.el.style.display = S.showPanel ? '' : 'none';
      this.el.classList.toggle('collapsed', S.panelCollapsed);
      const btn = this.el.querySelector('[data-act="collapse"]');
      btn.setAttribute('aria-label', S.panelCollapsed ? 'Expand the panel' : 'Collapse the panel');
      btn.setAttribute('aria-expanded', String(!S.panelCollapsed));
      btn.title = S.panelCollapsed ? 'Expand' : 'Collapse';
      if (this.dragging) return;
      if (S.panelPos) {
        this.el.style.right = S.panelPos.right + 'px';
        this.el.style.bottom = S.panelPos.bottom + 'px';
        this.clampIntoView();
      } else {
        this.el.style.right = '';
        this.el.style.bottom = '';
      }
    },

    update(items, meta) {
      if (!this.el) return;
      this.count.textContent = meta.candidates ? `Top ${items.length} of ${meta.candidates}` : '';
      let html;
      if (!items.length) {
        html = '<li class="clout-p-empty">Scroll your timeline, a list or a search to collect posts. The best ones to reply to show up here.</li>';
      } else {
        html = items.map(({ t, r, wildcard }) => {
          // CSS clamps the text to two lines; the 110-character cut just keeps the markup short.
          const text = String(t.text || '').replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 110);
          const avatar = t.avatar ? `<img class="clout-p-av" src="${esc(t.avatar)}" alt="">` : '<span class="clout-p-av"></span>';
          const words = [wildcard ? 'Wildcard' : '', ...r.flags.map((f) => FLAG_WORDS[f.id] || '')].filter(Boolean);
          const title = wildcard ? ' title="Wildcard: a kind of post you have rarely replied to. Replying here teaches Reply Radar something new."' : '';
          return `<li data-id="${esc(t.id)}" data-handle="${esc(t.handle)}" tabindex="0"${title}>
            <span class="clout-score clout-t-${r.tier}">${r.score}</span>
            <div class="clout-p-body">
              <div class="clout-p-meta">${avatar}<b>@${esc(t.handle)}</b>${t.followers != null ? `<span>${U.fmtNum(t.followers)} followers</span>` : ''}</div>
              <div class="clout-p-text">${esc(text) || '<i>Media only</i>'}</div>
              <div class="clout-p-tags">${[`${U.fmtAge(r.ageMin)} ago`, `${U.fmtNum(t.replies)} replies`, ...words].map(esc).join(' · ')}</div>
            </div>
            <span class="clout-p-side">
              <span class="clout-p-est" title="Estimated views on your reply">~${U.fmtNum(r.est)}<small>views</small></span>
              <button type="button" class="clout-p-dismiss" data-act="dismiss" aria-label="Not for me: hide this post and teach Reply Radar" title="Not for me">${ICON_CLOSE}</button>
            </span>
          </li>`;
        }).join('');
      }
      if (html !== this.lastHtml) {
        this.list.innerHTML = html;
        this.lastHtml = html;
      }
      const W = (meta.models && meta.models.weights) || {};
      this.foot.textContent = W.n
        ? `${meta.tracked} posts seen · calibrated on ${W.n} of your replies`
        : `${meta.tracked} posts seen · calibrates once your replies are 12h old`;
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
      document.getElementById('clout-catchup')?.remove();
      const el = document.createElement('section');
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

    /** A question in the same box: text plus buttons [{ label, primary, onClick }]. */
    ask(msg, buttons) {
      syncTheme();
      this.hide();
      const el = document.createElement('section');
      el.id = 'clout-catchup';
      el.className = 'ask';
      el.setAttribute('role', 'dialog');
      el.setAttribute('aria-label', 'Reply Radar');
      el.innerHTML = `${MARK}<span class="clout-c-text"></span>${buttons.map((b, i) =>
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
      this.el?.remove();
      this.el = null;
      this.text = null;
    },
  };

  // --------------------------------------------------------- copy as image --
  // A camera button at the end of each post's action bar copies the post as a picture
  // (snapshot.js), to paste into a message to someone who doesn't use X.

  const COPY_DONE_MS = 1600;
  const TOAST_MS = 2600;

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
    const wrap = document.createElement('div');
    wrap.className = 'clout-copy';
    wrap.innerHTML = `<button type="button" class="clout-copy-btn" aria-label="Copy this post as an image" title="Copy as image">${ICON_CAMERA}${ICON_CHECK}</button>`;
    bar.appendChild(wrap);
  }

  function removeCopyButtons() {
    for (const b of document.querySelectorAll('.clout-copy')) b.remove();
  }

  const toast = {
    el: null,
    timer: 0,
    show(msg) {
      syncTheme();
      if (!this.el || !this.el.isConnected) {
        document.getElementById('clout-toast')?.remove(); // an old instance's (see tooltip.ensure)
        this.el = document.createElement('div');
        this.el.id = 'clout-toast';
        this.el.setAttribute('role', 'status');
        document.body.appendChild(this.el);
      }
      this.el.textContent = msg;
      this.el.classList.add('show');
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.el && this.el.classList.remove('show'), TOAST_MS);
    },
  };

  async function copyPost(btn) {
    const article = btn.closest('article');
    if (!article || btn.getAttribute('aria-busy') === 'true') return;
    const ident = NS.dom.tweetIdentity(article);
    const fileName = ident ? `x-post-${ident.handle}-${ident.id}.png` : 'x-post.png';
    // Started before anything is awaited: the clipboard only accepts it while the click is fresh.
    const copied = NS.snapshot.copy(article, { fileName });
    btn.setAttribute('aria-busy', 'true');
    try {
      const how = await copied;
      btn.classList.add('done');
      setTimeout(() => btn.classList.remove('done'), COPY_DONE_MS);
      toast.show(how === 'copied'
        ? 'Post copied as an image. Paste it into a message.'
        : "The browser didn't allow the clipboard, so the image was downloaded.");
    } catch (err) {
      console.debug('[Reply Radar] copy as image failed', err);
      toast.show("Couldn't make an image of this post. Try again once it has loaded.");
    } finally {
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
    decorate, removeAll, flash, panel, tooltip, catchup, installTooltipHandlers, setHandlers,
    addCopyButton, removeCopyButtons, installCopyHandlers,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
