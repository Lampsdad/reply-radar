(async function () {
  'use strict';

  // ------------------------------------------------------- setup and state --

  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const {
    util: U, settings: Settings, learn: Learn, scoring: Scoring,
    curves: Curves, field: Field, weights: Weights, relevance: Relevance, coach: Coach, reach: Reach,
  } = window.Clout;
  const $ = (sel) => document.querySelector(sel);
  const esc = U.escapeHtml;

  const DATA_KEYS = ['replyLog', 'postLog', 'authorStats', 'curveTracks', 'threadObs', 'followerLog', 'myPosts', 'relevance'];
  const IMPORT_KEYS = ['settings', 'profile', ...DATA_KEYS];

  let S; // the current settings, normalized; every view reads from it
  let profile;
  let onboarding; // { done, how, at } once the first-run import was made or skipped
  let data;
  let models;

  async function loadAll() {
    const d = await ext.storage.local.get(['settings', 'profile', 'onboarding', ...DATA_KEYS]);
    S = Settings.normalize(d.settings);
    profile = d.profile || {};
    onboarding = d.onboarding || null;
    data = {};
    for (const k of DATA_KEYS) data[k] = d[k];
    data.replyLog = data.replyLog || {};
    models = Learn.fitAll(data, S);
  }

  // --------------------------------------------------------------- helpers --

  const DASH = '<span class="dash">–</span>';
  const fmtX = (m) => (m == null || !Number.isFinite(m) ? '–' : '×' + (m >= 10 ? m.toFixed(0) : m.toFixed(2)));
  // Colour marks a ratio only when it is clearly better or worse; near ×1 stays in ink.
  const GOOD_RATIO = 1.25;
  const BAD_RATIO = 0.8;
  const fmtRatio = (r) => (r == null ? DASH : `<span class="${r >= GOOD_RATIO ? 'good' : r <= BAD_RATIO ? 'bad' : ''}">${fmtX(r)}</span>`);
  const num = (v) => (v == null || !Number.isFinite(v) ? DASH : U.fmtNum(v));
  // A small ⓘ that explains a label on hover (or keyboard focus, or a screen reader).
  const info = (tip) => ` <span class="info" tabindex="0" role="img" aria-label="${esc(tip)}" title="${esc(tip)}">i</span>`;
  const ANSWERED_TIP = 'How many of your replies this author replied to or liked. ' +
    'Reply Radar only counts what it sees on X: their reply when you open the thread or it shows up in your timeline or notifications, ' +
    'and their like on your Notifications page. Replies brought in by Import from X miss most answers, so low numbers are expected.';
  const kpis = (cells) => cells.map(([value, label, note, lead]) => `
    <div class="kpi${lead ? ' lead' : ''}">
      <div class="kpi-label">${esc(label)}</div>
      <div class="kpi-value">${value}</div>
      ${note ? `<div class="kpi-note">${esc(note)}</div>` : ''}
    </div>`).join('');

  // Long tables show their first rows and a "Show all" action; the choice survives the 5s refresh.
  const CAP = 10;
  const expanded = new Set();
  const capRows = (id, rows) => rows.map((html, i) => (i >= CAP && !expanded.has(id) ? html.replace('<tr', '<tr class="more" hidden') : html)).join('');
  const showAll = (id, n, noun) => (n > CAP && !expanded.has(id)
    ? `<button type="button" class="btn small show-all" data-show-all="${id}">Show all ${n} ${noun}</button>` : '');

  // ---------------------------------------------------------- view routing --
  // Each area is its own view with its own h1. Old section anchors still land in the right view.

  const VIEWS = { replies: 'Replies', coaching: 'Coaching', posts: 'Posts and quotes', targets: 'Reply targets', learning: 'Learning', settings: 'Settings' };
  const ALIAS = { insights: 'replies', account: 'settings', niche: 'settings', display: 'settings', model: 'settings', data: 'settings', danger: 'settings' };

  function route() {
    let id;
    try {
      id = decodeURIComponent((location.hash || '').slice(1)) || 'replies';
    } catch (_) {
      id = 'replies'; // a malformed fragment such as #%
    }
    const view = VIEWS[id] ? id : ALIAS[id] || 'replies';
    for (const v of document.querySelectorAll('main > .view')) v.hidden = v.id !== view;
    // The open view leads the source order too, so its h1 is the document's first heading.
    const main = document.querySelector('main');
    main.prepend(document.getElementById(view));
    for (const a of document.querySelectorAll('[data-nav]')) {
      if (a.dataset.nav === view) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
    document.title = `${VIEWS[view]} · Reply Radar`;
    const anchor = id !== view && document.getElementById(id);
    if (anchor) anchor.scrollIntoView();
    else scrollTo(0, 0);
  }
  addEventListener('hashchange', route);
  route();

  const topbar = $('#topbar');
  addEventListener('scroll', () => topbar.classList.toggle('scrolled', scrollY > 0), { passive: true });

  // --------------------------------------------------------- settings form --

  function showValue(el) {
    const out = document.querySelector(`output[data-for="${el.dataset.key}"]`);
    if (out) out.textContent = el.dataset.key === 'nicheBoost' || el.dataset.key === 'topicBoost' ? '×' + Number(el.value).toFixed(1) : el.value;
  }

  function fillForm() {
    for (const el of document.querySelectorAll('[data-key]')) {
      const v = S[el.dataset.key];
      if (document.activeElement !== el) {
        switch (el.dataset.type) {
          case 'bool': el.checked = !!v; break;
          case 'list': el.value = (v || []).join(', '); break;
          case 'handles': el.value = (v || []).map((h) => '@' + h).join(', '); break;
          default: el.value = v ?? '';
        }
      }
      showValue(el);
    }
    const me = Settings.effectiveMe(S, profile);
    $('#subtitle').textContent = S.myHandle ? '@' + S.myHandle : 'No account set yet';
    $('#followers-detected').textContent = me.detectedFollowers != null
      ? `Detected: ${me.detectedFollowers.toLocaleString()} followers. 0 uses the detected count.`
      : 'Not detected yet. Open your profile on X once, or type the number here. 0 means detect automatically.';
    $('#premium-detected').textContent = me.premiumDetected == null
      ? 'Not detected yet. Premium replies rank higher, so crowded posts score better.'
      : `Detected: ${me.premiumDetected ? 'Premium' : 'no Premium'}. Premium replies rank higher, so crowded posts score better.`;
    // One import for everything: X finds the account logged in, then scrolls its Replies tab
    // and then its Posts tab (content/main.js, import).
    $('#import-x').href = Settings.importUrl();
    $('#welcome-import').href = Settings.importUrl();
    $('#welcome-topic').checked = S.topicFocus !== 'off';
  }

  function readField(el) {
    switch (el.dataset.type) {
      case 'bool': return el.checked;
      case 'num': return el.value === '' ? null : Number(el.value); // empty: use the default
      case 'list': return U.parseList(el.value);
      case 'handles': return U.parseList(el.value, { handles: true });
      default: return el.value;
    }
  }

  let toastTimer = 0;
  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 1600);
  }

  async function saveSettings(patch, msg = 'Saved') {
    S = await Settings.save(patch);
    models = Learn.fitAll(data, S);
    renderAll();
    toast(msg);
  }

  for (const el of document.querySelectorAll('[data-key]')) {
    if (el.type === 'range') el.addEventListener('input', () => showValue(el));
    el.addEventListener('change', () => {
      // Text a number field can't parse ("24h") reads as ''; keep the stored value instead.
      if (el.validity.badInput) {
        el.value = S[el.dataset.key];
        return;
      }
      const value = readField(el);
      // A handle is only kept if it can be one; say so rather than silently clearing it.
      const badHandle = el.dataset.key === 'myHandle' && String(value).trim() && !Settings.normalize({ myHandle: value }).myHandle;
      saveSettings({ [el.dataset.key]: value }, badHandle ? "That isn't an X handle: use the name after x.com/" : 'Saved');
    });
  }

  // The welcome screen's switch for the optional AI and research topic (Settings has the full choice).
  $('#welcome-topic').addEventListener('change', (e) => {
    saveSettings({ topicFocus: e.target.checked ? 'boost' : 'off' }, e.target.checked ? 'AI and research topic on' : 'AI and research topic off');
  });

  // --------------------------------------------------------------- replies --

  /** A bucket table: label, count, median views and a bar at the true ratio to the largest median. */
  function barTable(head, rows, main) {
    const max = Math.max(1, ...rows.map((r) => r.median || 0));
    const top = Math.max(...rows.map((r) => (r.n ? r.median || 0 : -1)));
    const body = rows.map((r) => `
      <tr>
        <td>${esc(r.label)}</td>
        <td class="num">${r.n}</td>
        <td class="num">${r.n ? U.fmtNum(r.median) : DASH}</td>
        <td class="bar-cell">${r.n ? `<span class="bar${!main && r.median === top ? ' top' : ''}" style="width:${((r.median || 0) / max) * 100}%"></span>` : ''}</td>
      </tr>`).join('');
    return `<table class="bars${main ? ' main' : ''}">
      <thead><tr><th>${esc(head)}</th><th class="num">Replies</th><th class="num">Median views</th><th><span class="visually-hidden">Share of the largest median</span></th></tr></thead>
      <tbody>${body}</tbody></table>`;
  }

  /** The finding under the title: how the best score band compares with the worst. */
  function repliesFinding(ins) {
    if (!ins.total) return 'No replies logged yet. Use <b>Import from X</b> (top right) to read the ones you have already made, including from the X app.';
    if (!ins.settled) return `${ins.total} ${ins.total === 1 ? 'reply' : 'replies'} logged. Each one settles once it is 12h old.`;
    const bands = ins.byScore.filter((b) => b.n >= 2 && b.median != null);
    if (bands.length >= 2) {
      const lo = bands[0];
      const hi = bands[bands.length - 1];
      return `Replies to posts scored <b>${esc(hi.label)}</b> got a median <b>${U.fmtNum(hi.median)}</b> views, against ` +
        `${U.fmtNum(lo.median)} for posts scored ${esc(lo.label)}.`;
    }
    return `${ins.settled} settled replies, with a median of ${U.fmtNum(ins.medianViews)} views each.`;
  }

  function renderInsights() {
    const ins = Learn.insights(data.replyLog, S);
    const W = models.weights;
    const pct = (x) => (x == null ? DASH : Math.round(x * 100) + '%');

    // Score-based figures need settled replies with a reply-time score. Accuracy is judged on live
    // scores once there are 5; until then rebuilt ones stand in, marked "est.", and flatter the score.
    const needScored = ins.scored < 5 ? `Needs 5 settled replies with a reply-time score; ${ins.scored} so far` : null;
    const estNote = ins.accuracyRebuilt ? `From ${ins.rebuilt} rebuilt scores, which partly know how each post did; live ones will read lower` : null;
    const estMark = ins.accuracyRebuilt ? '<small>est.</small>' : '';
    $('#replies-finding').innerHTML = repliesFinding(ins);
    $('#kpis').innerHTML = kpis([
      [ins.settled ? U.fmtNum(ins.medianViews) : DASH, 'Median views per reply', 'Settled replies, 12h and older', true],
      [U.fmtNum(ins.totalViews || 0), 'Total reply views', 'Latest reading of every reply'],
      [`${ins.settled}<small>of ${ins.total}</small>`, 'Replies settled', 'A reply settles at 12h'],
      [ins.correlation == null ? DASH : ins.correlation.toFixed(2) + estMark, 'Score vs views', needScored || estNote || 'Rank correlation; above 0.3 works'],
      [ins.within2x == null ? DASH : pct(ins.within2x) + estMark, 'Predictions within 2×', needScored || estNote || 'Of settled replies with a score'],
      [String(ins.replyBacks), 'Authors answered', 'Replied to you or liked your reply'],
    ]);

    $('#by-score').innerHTML = !ins.settled
      ? '<p class="empty">No settled replies yet. Keep replying as usual; each reply counts here once it is 12h old.</p>'
      : !ins.scored
        ? `<p class="empty">None of your ${ins.settled} settled replies has a reply-time score yet. ` +
          'Use <b>Import from X</b> (top right): Reply Radar scrolls your Replies tab and rebuilds each reply’s score from the post it answers, including replies made in the X app.</p>'
        : barTable('Score', ins.byScore, true);

    const methodText = {
      default: 'Using defaults until 3 settled replies carry a prediction.',
      calibrated: 'Calibrated the overall scale on your replies.',
      fitted: 'Fitted the overall scale and every reach modifier on your replies.',
    }[W.method] || '';
    const rebuiltText = ins.rebuilt ? ` ${ins.rebuilt} of ${ins.scored} scores were rebuilt after the fact (replies Reply Radar didn't see you post, e.g. from the X app); they are marked ~.` : '';
    $('#learned').innerHTML = `Calibration ${fmtX(Math.exp(W.intercept || 0))} (actual ÷ predicted) · typical miss ${fmtX(Math.exp(W.sigma || 1))} · ` +
      `${W.n || 0} replies used. ${esc(methodText)}${esc(rebuiltText)} <a href="#learning">Learning</a> has the details.`;

    // The reply count on the post is part of the reply-time score, so without one there is nothing to bucket.
    $('#buckets').innerHTML = ins.settled
      ? [
          ['By post age when you replied', 'Post age', ins.byAge],
          ['By author size', 'Followers', ins.bySize],
          ['By replies already on the post', 'Replies ahead', ins.byCompetition,
            '<p class="empty">Needs replies with a reply-time score, which records the post’s reply count. <b>Import from X</b> rebuilds them.</p>'],
        ].map(([title, head, rows, empty]) => `<article class="panel span-4"><h2>${esc(title)}</h2>${
          empty && !rows.some((r) => r.n) ? empty : barTable(head, rows, false)}</article>`).join('')
      : '';

    const authors = ins.topAuthors.slice(0, 6);
    $('#top-authors').innerHTML = authors.length
      ? `<table><thead><tr><th>Author</th><th class="num">Followers</th><th class="num">Replies</th><th class="num">Median views</th><th class="num">Answered${info(ANSWERED_TIP)}</th></tr></thead><tbody>${
          authors.map((a) => `<tr>
            <td><a href="https://x.com/${esc(a.handle)}" target="_blank" rel="noopener">@${esc(a.handle)}</a></td>
            <td class="num">${num(a.followers)}</td><td class="num">${a.n}</td><td class="num">${num(a.median)}</td>
            <td class="num">${a.replyBacks}</td></tr>`).join('')
        }</tbody></table>`
      : '<p class="empty">Shows up once you have 2 or more settled replies to the same author.</p>';

    const meHandle = S.myHandle ? encodeURIComponent(S.myHandle) : 'i';
    $('#recent').innerHTML = ins.recent.length
      ? `<table><thead><tr><th>When</th><th>Replying to</th><th class="num">Score</th><th class="num">Predicted</th><th class="num">Views</th><th>Your reply</th></tr></thead><tbody>${
          capRows('recent', ins.recent.map((e) => {
            const s = e.snapshot;
            // A rebuilt score (the reply was seen after the fact) reads "~62".
            const est = s && s.est ? `<span title="Rebuilt after the fact: Reply Radar didn't see you post this reply (e.g. it came from the X app), so the post is wound back to when you replied">~</span>` : '';
            const settled = Learn.isSettled(e);
            const views = e.metrics && e.metrics.views;
            const age = (Date.now() - e.createdAt) / 60000;
            const back = e.replyBack ? 'Answered you' : e.authorLiked ? 'Liked your reply' : '';
            return `<tr>
              <td class="num">${U.fmtAge(age)} ago</td>
              <td><a href="https://x.com/${esc(e.parentHandle || 'i')}/status/${esc(e.parentId)}" target="_blank" rel="noopener">@${esc(e.parentHandle || '?')}</a>${back ? `<span class="sub">${back}</span>` : ''}</td>
              <td class="num">${s && Number.isFinite(s.score) ? `${est}<span class="score t-${Scoring.tierOf(s.score).id}">${esc(s.score)}</span>` : DASH}</td>
              <td class="num">${s ? est + U.fmtNum(s.predicted) : DASH}</td>
              <td class="num">${views == null ? DASH : U.fmtNum(views)}${views != null && !settled ? '<span class="sub">so far</span>' : ''}</td>
              <td class="text-cell"><a href="https://x.com/${meHandle}/status/${esc(e.id)}" target="_blank" rel="noopener">${esc((e.text || '').slice(0, 120)) || 'Open reply'}</a></td>
            </tr>`;
          }))
        }</tbody></table>${showAll('recent', ins.recent.length, 'recent replies')}`
      : '<p class="empty">No replies logged yet. Reply to a post on X with the extension installed and it shows up here.</p>';
  }

  // ------------------------------------------------------- posts and draft --

  function comparisonTable(rows) {
    return rows.length ? `<table><thead><tr><th>Feature or topic</th><th class="num">With / without</th><th class="num">Reach ratio</th></tr></thead><tbody>${rows.map((r) =>
      `<tr><td>${esc(r.label)}</td><td class="num">${r.n} / ${r.otherN}</td><td class="num">${fmtRatio(r.ratio)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="empty">Needs 5 posts with a feature and 5 without.</p>';
  }

  function postTiming(rows, head) {
    const used = rows.filter((r) => r.n > 0);
    return `<table><thead><tr><th>${esc(head)}</th><th class="num">Posts</th><th class="num">vs. average</th></tr></thead><tbody>${used.map((r) =>
      `<tr><td>${esc(r.label)}</td><td class="num">${r.n}</td><td class="num">${fmtRatio(r.ratio)}</td></tr>`).join('')}</tbody></table>`;
  }

  function renderPosts() {
    const p = models.posts;
    const s = p.summary;
    const { post, quote } = p.kinds;
    // Views keep growing for days, so every post is compared at the same age.
    const sameAge = 'Each post is measured at the same age, 24–72 hours after posting, so new and old posts compare fairly. Covers your posts from the last 90 days.';
    $('#posts-finding').innerHTML = post.n || quote.n
      ? `Median <b>${num(post.medianViews)}</b> views for original posts and <b>${num(quote.medianViews)}</b> for quotes. ${sameAge}`
      : `${sameAge} Views are counts, not unique people.`;
    const measured = (k) => k.estimated ? `Measured at 24–72h old; ${k.estimated} estimated (~)` : 'Measured at 24–72h old';
    $('#post-kpis').innerHTML = kpis([
      [String(s.total), 'Posts and quotes logged', s.pending ? `${s.pending} under a day old, not compared yet` : 'Any age'],
      [String(post.n), 'Comparable originals', measured(post)],
      [String(quote.n), 'Comparable quotes', measured(quote)],
      [U.fmtNum(s.totalViews || 0), 'Latest views, all posts', 'Counts, not unique people'],
    ]);
    $('#reach-summary').innerHTML = p.notes.map((n) => `<p>${esc(n)}</p>`).join('');
    // What was left out of the comparison and why, one short sentence per reason.
    const posts = (n) => `${n} ${n === 1 ? 'post' : 'posts'}`;
    const older = s.total - s.recent;
    $('#reach-basis').textContent = [
      s.pending && `${posts(s.pending)} under a day old will be compared once ${s.pending === 1 ? 'it reaches' : 'they reach'} 24 hours.`,
      s.missing && `${posts(s.missing)} couldn't be measured, usually because Reply Radar hasn't seen ${s.missing === 1 ? 'it' : 'them'} since ${s.missing === 1 ? 'it was' : 'they were'} a day old.`,
      older > 0 && `${posts(older)} older than 90 days ${older === 1 ? 'is' : 'are'} not compared.`,
      s.estimated && `${posts(s.estimated)} first seen after 72 hours ${s.estimated === 1 ? 'has its' : 'have their'} 24–72h views estimated from the view curve (marked ~ below).`,
      s.normalized ? 'Style and timing comparisons adjust for your follower count when each post went out.'
        : 'Style and timing comparisons use raw views, because follower counts at posting time are incomplete.',
      'Originals and quotes are compared separately. These are patterns, not proof: topic and audience can also explain differences.',
    ].filter(Boolean).join(' ');
    $('#post-formats').innerHTML = ['post', 'quote'].map((kind) => {
      const k = p.kinds[kind];
      const model = k.model;
      // The model learns only from comparable posts (a 24–72h reading) that also have captured text.
      const method = !S.useLearning ? 'Learning off' : model.method === 'insufficient' ? `Needs 5 comparable posts, has ${model.n}` : model.method === 'fitted' ? 'Style model learned' : 'Historical baseline';
      const validation = model.cv && model.cv[model.method];
      const rates = k.rates.map((r) => `<tr><td>${esc(r.key)}</td><td class="num">${r.perK == null ? DASH : r.perK.toFixed(1)}</td><td class="num">${r.n}</td></tr>`).join('');
      return `<article class="panel span-6 post-format">
        <div class="panel-head"><h2>${kind === 'quote' ? 'Quote posts' : 'Original posts'}</h2><span class="pill status${model.method === 'fitted' ? ' pos' : ''}">${esc(method)}</span></div>
        <p class="lead-figure"><b>${num(k.medianViews)}</b> median views across ${k.n} comparable posts</p>
        <h3>Style patterns</h3>${comparisonTable(k.comparisons)}
        <details><summary>Early engagement and later reach</summary>${comparisonTable(k.signals)}<p class="note">First available reading at 30–120 minutes, compared with the later 24–72h reading. Groups split above vs. at/below the median early rate, with at least 5 on each side. Early timing, audience and topic still differ.</p></details>
        <details><summary>Topics in your text</summary>${comparisonTable(k.topics)}<p class="note">Exploratory word matches; related topics and styles overlap.</p></details>
        <details><summary>Posting times</summary>${postTiming(k.timing.byHour, 'Local time')}${postTiming(k.timing.byDay, 'Day')}<p class="note">Ratios need 5 posts in the time group and 5 outside it. Browser local time.</p></details>
        <details><summary>Engagement per 1,000 views</summary><table><thead><tr><th>Action</th><th class="num">Median rate</th><th class="num">Posts</th></tr></thead><tbody>${rates}</tbody></table><p class="note">Observed counts at the comparison reading. Actions can overlap; these are not unique viewers or X's scoring weights.</p></details>
        <p class="note">${model.n} comparable ${model.n === 1 ? 'post' : 'posts'} with text available for learning${k.estimated ? `, ${k.estimated} with an estimated 24–72h reading` : ''}.${validation != null ? ` Held-out typical error: ${fmtX(Math.exp(validation))}.` : ''} Style adjustments require 30+ examples and must improve held-out prediction error. Future results can differ.</p>
      </article>`;
    }).join('');
    $('#recent-posts').innerHTML = p.recent.length ? `<table><thead><tr><th>Post</th><th>Format</th><th class="num">Latest views</th><th class="num">Age when read</th><th class="num">Views at 24–72h</th></tr></thead><tbody>${capRows('recent-posts', p.recent.map((e) => {
      const m = e.metrics || {};
      const obs = Reach.observation(e, Date.now(), { curveF: (age, f) => Curves.F(models.curve, age, f, S.lifespanMin), followers: e.followersAtPost || null });
      return `<tr><td class="text-cell"><a href="https://x.com/i/status/${encodeURIComponent(e.id)}" target="_blank" rel="noopener">${esc((e.text || '').slice(0, 100)) || 'Open post'}</a></td>
        <td>${e.kind === 'quote' ? 'Quote' : e.kind === 'post' ? 'Original' : 'Legacy or unknown'}</td><td class="num">${num(m.views)}</td>
        <td class="num">${Number.isFinite(m.observedAt) ? U.fmtAge((m.observedAt - e.createdAt) / 60000) : DASH}</td><td class="num">${obs ? `${obs.est ? '<span title="Estimated: first read after 72 hours, wound back to 48 hours along the view curve">~</span>' : ''}${U.fmtNum(obs.views)}` : DASH}</td></tr>`;
    }))}</tbody></table>${showAll('recent-posts', p.recent.length, 'posts')}` : '<p class="empty">Use <b>Import from X</b> (top right) to read your original and quote posts.</p>';
    renderDraft();
  }

  function renderDraft() {
    if (!models || !models.posts) return;
    const kind = $('#draft-kind').value;
    const text = $('#draft-text').value;
    const media = $('#draft-media').value;
    const style = Coach.styleOf(text);
    const e = { text, len: style.len, question: style.question, emoji: style.emoji, urlCount: style.link, mediaTypes: media ? [media] : [] };
    const me = Settings.effectiveMe(S, profile);
    const estimate = S.useLearning && Reach.predict(models.posts.kinds[kind].model, e, {
      followers: me.followersSource === 'default' ? null : me.followers, nicheKeywords: S.nicheKeywords,
    });
    $('#draft-estimate').textContent = estimate
      ? `About ${U.fmtNum(estimate.est)} views at 24–72 hours; rough range ${U.fmtNum(estimate.range[0])}–${U.fmtNum(estimate.range[1])}. Based on ${estimate.n} ${kind === 'quote' ? 'quote' : 'original'} posts. ${estimate.method === 'fitted' ? 'Adjusted for the draft’s style.' : 'Using your historical baseline until style differences predict held-out posts better.'} Topic quality and the quoted author’s audience are not predicted.`
      : !S.useLearning ? 'Turn on learning under Settings, Model to get estimates.' : 'Needs 5 comparable posts of this format with captured text. Follower-adjusted models also need your current follower count.';
  }
  for (const id of ['draft-kind', 'draft-media', 'draft-text']) $('#' + id).addEventListener('input', renderDraft);

  // -------------------------------------------------------------- learning --

  function card(title, on, status, rows, note) {
    return `<article class="panel">
      <div class="panel-head"><h2>${esc(title)}</h2><span class="pill status${on ? ' pos' : ''}">${esc(status)}</span></div>
      <div class="kv">${rows.map(([k, v]) => `<span>${esc(k)}</span><b>${v}</b>`).join('')}</div>
      ${note ? `<p class="note">${note}</p>` : ''}
    </article>`;
  }

  function renderLearning() {
    const cs = Curves.summary(models.curve);
    const curveOn = cs.method === 'fitted';
    const T = curveOn ? cs.T : S.lifespanMin;
    const k = curveOn ? cs.k : 1;
    const halfLife = T * Math.pow(Math.LN2, 1 / k);
    const reach = (cs.buckets || []).filter((b) => b.n > 0)
      .map((b) => [`Views per follower, ${b.label}`, `${b.capped ? '≥ ' : ''}${b.reachPerFollower.toFixed(2)} <small>(${b.n})</small>`]);
    const reachCapped = (cs.buckets || []).some((b) => b.n > 0 && b.capped);

    const fs = Field.summary(models.field);
    const fieldOn = fs.method === 'fitted';
    const fp = Scoring.fieldParams(models.field, S);

    const W = models.weights;
    const wLabel = { default: 'Defaults', calibrated: 'Calibrated', fitted: 'Fully learned' }[W.method] || 'Off';
    const cv = W.cv || {};
    const cvChosen = cv[W.method];
    const weightsOn = W.method === 'fitted' || W.method === 'calibrated';
    const rebuiltUsed = Object.values(data.replyLog).filter((e) => e && e.snapshot && e.snapshot.est && Learn.isSettled(e)).length;

    const rs = Relevance.stats(data.relevance || Relevance.empty());
    const relOn = S.useRelevance && rs.nPos >= 15 && rs.nNeg + 0.25 * rs.nBg >= 15;

    const on = [curveOn, fieldOn, weightsOn, relOn].filter(Boolean).length;
    $('#learning-sub').innerHTML = `<b>${on} of 4</b> parts have learned from your data; the rest use defaults until there is enough. ` +
      'Browsing X teaches view curves. Reply visibility also needs settled replies from your account to validate it.';

    const cards = [
      card('How posts gain views', curveOn, curveOn ? 'Learned' : 'Defaults', [
        ['Posts tracked', U.fmtNum(Object.keys(data.curveTracks || {}).length)],
        ['Before and after pairs', U.fmtNum(cs.pairs || 0)],
        ['Half of a post\'s views arrive by', U.fmtAge(halfLife)],
        ['Curve shape (T, k)', `${Math.round(T)} min, ${k.toFixed(2)}`],
        ...reach,
      ], 'Learned from posts you see at two different ages. Needs 30 or more before and after pairs.' +
        (reachCapped ? ` ≥ marks the ${Curves.REACH_RATE_MAX.toFixed(2)} ceiling: the learned rate is higher. Your feed favours posts that are spreading, and posts last seen young are projected far ahead, so these rates can run high.` : '')),
      card('How visible replies are', fieldOn, fieldOn ? 'Learned' : 'Defaults', [
        ['Replies observed', U.fmtNum(Object.keys(data.threadObs || {}).length)],
        ['Used in the fit', U.fmtNum(fs.n || 0)],
        ['Top-reply share of viewers', (fp.share * 100).toFixed(1) + '%'],
        ['Competition exponent', fp.exponent.toFixed(2)],
        ['Premium counts replies ahead as', fmtX(fp.premiumFactor)],
      ], "Needs 200 observed replies and validation on at least 20 of your settled replies across 5 threads. Learned visibility replaces defaults only when prediction error improves by at least 5%."),
      card('Your reply model', weightsOn, wLabel, [
        ['Settled replies used', W.n || 0],
        ['Of them rebuilt after the fact', rebuiltUsed],
        ['Calibration', fmtX(Math.exp(W.intercept || 0))],
        ['Typical miss', fmtX(Math.exp(W.sigma || 1))],
        ['Average error, defaults', cv.default == null ? '–' : fmtX(Math.exp(cv.default))],
        ['Average error, in use', cvChosen == null ? '–' : fmtX(Math.exp(cvChosen))],
      ], 'Learns from settled replies with a reply-time score: live when Reply Radar saw you post the reply, rebuilt from the post it answers when it didn’t (replies from the X app; Import from X). ' +
        'Switches to learned values only when they predict held-out replies better than the defaults. Recent replies count more.'),
      card('Your interests', relOn, !S.useRelevance ? 'Off' : relOn ? 'Active' : 'Warming up', [
        ['Posts you replied to or rated up', U.fmtNum(rs.nPos)],
        ['Posts you rated down', U.fmtNum(rs.nNeg)],
        ['Background posts sampled', U.fmtNum(rs.nBg)],
        ['Words learned', U.fmtNum(rs.vocab)],
      ]),
    ];
    // Two columns of two cards: the long view-curve card with interests, the two reply cards together.
    $('#learn-cards').innerHTML = `<div class="span-6 stack">${cards[0]}${cards[3]}</div><div class="span-6 stack">${cards[1]}${cards[2]}</div>`;

    const learnedW = W.method === 'fitted';
    $('#learn-weights').innerHTML = `<table><thead><tr><th>Modifier</th><th class="num">Default</th><th class="num">Learned</th></tr></thead><tbody>${
      Weights.FEATURES.map((f) => {
        const w = W.weights ? W.weights[f.name] : f.prior;
        const changed = learnedW && Math.abs(w - f.prior) > 0.01;
        return `<tr><td>${esc(f.label)}</td><td class="num muted">${fmtX(Math.exp(f.prior))}</td>
          <td class="num">${changed ? fmtX(Math.exp(w)) : '<span class="faint">Same</span>'}</td></tr>`;
      }).join('')
    }</tbody></table>${learnedW ? '' : `<p class="note">Each modifier is re-estimated from your own results once 15 or more settled replies carry a reply-time score (${W.n || 0} so far).</p>`}`;

    const suggestions = Relevance.suggestKeywords(data.relevance || Relevance.empty(), S.nicheKeywords);
    $('#suggest').innerHTML = suggestions.length
      ? `<div class="chips">${suggestions.map((s) => `<span class="chip">${esc(s.token)} <span class="faint">${Math.round(s.count)}</span>
          <button type="button" data-add-kw="${esc(s.token)}" aria-label="Add ${esc(s.token)} to niche keywords">Add</button></span>`).join('')}</div>
         <p class="note">Words that keep showing up in posts you reply to or rate up, but rarely elsewhere.</p>`
      : '<p class="empty">Reply to, or rate up, posts in your niche. Words that keep coming up show here.</p>';

    const F = models.followers || {};
    if (F.method === 'fitted') {
      const boost = F.suggestedNicheBoost;
      // Without niche keywords, "on-niche" means the optional AI and research classifier matched.
      const boostKey = !S.nicheKeywords.length && S.topicFocus !== 'off' ? 'topicBoost' : 'nicheBoost';
      const f2 = (v) => (v == null ? '–' : v.toFixed(2));
      $('#followers').innerHTML = `<div class="kv">
          <span>All replies</span><b>${f2(F.perK)}</b>
          <span>On-niche replies</span><b>${f2(F.perKNiche)}</b>
          <span>Off-niche replies</span><b>${f2(F.perKOff)}</b>
          <span>Your own posts</span><b>${f2(F.ownPerK)}</b>
          <span>Baseline growth</span><b>${F.baselinePerDay == null ? '–' : F.baselinePerDay.toFixed(1) + ' a day'}</b>
        </div>
        ${boost ? `<div class="buttons"><button type="button" class="btn small" id="apply-boost" data-boost="${boost.toFixed(1)}">Set ${boostKey === 'topicBoost' ? 'AI and research' : 'niche'} boost to ${fmtX(boost)}</button></div>
          <p class="note">On-niche views convert ${fmtX(boost)} better.</p>` : ''}
        <p class="note">Estimated from ${F.intervals} stretches of your follower history. It's noisy, so read it as a direction rather than an exact rate.</p>`;
    } else {
      $('#followers').innerHTML = `<p class="empty">Collecting data: ${F.intervals || 0} of 8 follower readings (2h or more apart) and ${U.fmtNum(F.replyViews || 0)} of 2,000 reply views so far.
        Readings are taken whenever your profile loads on X.</p>`;
    }
  }

  // -------------------------------------------------------------- coaching --

  function ratioTable(groups, head = '') {
    return `<table><thead><tr><th>${esc(head)}</th><th class="num">Replies</th><th class="num">vs. average</th></tr></thead><tbody>${
      groups.map((g) => `<tr><td>${esc(g.label)}</td><td class="num">${g.n}</td><td class="num">${fmtRatio(g.ratio)}</td></tr>`).join('')
    }</tbody></table>`;
  }

  function renderCoaching() {
    const c = Learn.coaching(data.replyLog, models, S);
    $('#coach-basis').textContent = c.n
      ? `Based on ${c.n} settled replies, each compared with ${c.basis === 'model'
        ? 'what the model expected for that post, so post quality is factored out.'
        : 'your typical reply. Once 10 or more replies carry a prediction, post quality gets factored out too.'} Ratios need 3 or more replies per group.`
      : 'Coaching appears once you have replies that are 12h or older. Visit your Replies tab now and then so their views get read.';
    const dims = c.n ? c.style.filter((d) => d.groups.length) : [];
    $('#coach-style').innerHTML = dims.length
      ? dims.map((d) => `<div class="dim"><h3>${esc(d.label)}</h3>${ratioTable(d.groups)}</div>`).join('')
      : '<p class="empty">Needs settled replies.</p>';
    $('#coach-time').innerHTML = c.n
      ? `<div class="pair"><div><h3>Your replies by time of day</h3>${ratioTable(c.timing.byHour.filter((g) => g.n), 'Local time')}</div>` +
        `<div><h3>By day of the week</h3>${ratioTable(c.timing.byDay.filter((g) => g.n), 'Day')}</div></div>`
      : '<p class="empty">Needs settled replies.</p>';

    // Favorites plus the authors you reply to most.
    const counts = new Map();
    for (const e of Object.values(data.replyLog)) {
      if (!e || typeof e.parentHandle !== 'string' || !e.parentHandle) continue;
      const h = e.parentHandle.toLowerCase();
      counts.set(h, (counts.get(h) || 0) + 1);
    }
    const handles = [...new Set([...S.favoriteAuthors.map((h) => h.toLowerCase()),
      ...[...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([h]) => h)])];
    const stats = data.authorStats || {};
    const rows = handles.map((h) => {
      const own = Object.prototype.hasOwnProperty.call(stats, h) ? stats[h] : null;
      const sched = Coach.authorSchedule((own && own.hours) || {});
      return { h, handle: (own && own.handle) || h, sched, replies: counts.get(h) || 0 };
    }).filter((r) => r.sched.n > 0);
    // This table shares a third of the panel's width: short headers keep all four columns in view.
    $('#coach-authors').innerHTML = rows.length
      ? `<table><thead><tr><th>Author</th><th class="num">Posts</th><th>Usually posts</th><th class="num">Replies</th></tr></thead><tbody>${
          rows.map((r) => `<tr><td><a href="https://x.com/${esc(r.handle)}" target="_blank" rel="noopener">@${esc(r.handle)}</a></td>
            <td class="num">${r.sched.n}</td><td>${r.sched.peak ? esc(r.sched.peak) : '<span class="faint">Needs 5</span>'}</td><td class="num">${r.replies}</td></tr>`).join('')
        }</tbody></table><p class="note">Posts: how many of their posts you've seen. Replies: yours to them. Times are your local time; an author needs 5 posts seen. Add favorite authors under <a href="#niche">Settings</a> to track them here.</p>`
      : '<p class="empty">Add favorite authors or reply to a few accounts; their posting times show up as you see their posts.</p>';
  }

  // --------------------------------------------------------------- targets --

  let targetHandles = [];
  function renderTargets() {
    const me = Settings.effectiveMe(S, profile);
    const aiTopic = S.topicFocus !== 'off';
    const hasTopic = aiTopic || S.nicheKeywords.length > 0;
    const list = Coach.replyTargets(data.authorStats, {
      myFollowers: me.followers, myHandle: S.myHandle, favorites: S.favoriteAuthors, ignored: S.ignoredAuthors, limit: 60, useTiers: aiTopic,
    });
    targetHandles = list.map((t) => t.handle);
    // Who gets listed depends on what Reply Radar knows of your topic: niche keywords and the optional AI and research topic.
    const who = [
      hasTopic ? 'authors who mostly post on your topic' : '',
      aiTopic ? 'people at AI labs and researchers' : '',
      'anyone who has answered your replies', 'your favorites',
    ].filter(Boolean);
    const whoText = who.slice(0, -1).join(', ') + ' and ' + who[who.length - 1];
    const noTopic = hasTopic ? '' : ' Add <a href="#niche">niche keywords</a> so authors who post about your topic show up too.';
    $('#targets-sub').innerHTML = `${list.length ? `<b>${list.length} accounts</b> found as you browse: ` : 'Accounts found as you browse: '}` +
      `${esc(whoText)}. Ranked toward accounts that answer their repliers and whose audience suits your size.${noTopic}`;
    if (!list.length) {
      $('#target-timelines').innerHTML = '';
      $('#target-list').innerHTML = `<p class="empty">Browse X for a while (home feed, lists, searches). ${hasTopic
        ? 'Authors who post on your topic show up here as their posts load.'
        : 'Add <a href="#niche">niche keywords</a> in Settings, and authors who post about them show up here as their posts load.'} Favorites always appear.</p>`;
      return;
    }
    const searches = Coach.timelineSearches(targetHandles);
    $('#target-timelines').innerHTML = `<article class="panel">
      <h2>Custom timelines</h2>
      <div class="timelines">${searches.map((s, i) =>
        `<a class="btn" href="${esc(s.url)}" target="_blank" rel="noopener">Timeline ${i + 1} <span class="faint">${s.handles.length} accounts</span></a>`).join('')}
        <button type="button" class="btn" id="copy-targets">Copy handles</button></div>
      <p class="note">Each timeline opens an X search of only these accounts' own posts, newest first. Bookmark it or keep it open; Reply Radar scores it like any other feed.
        Prefer a native X List? Create one at x.com/i/lists, add these accounts from their profiles (⋯, then Add/remove from Lists) and pin it to your Home tabs.</p>
    </article>`;
    const why = (t) => [
      t.favorite ? 'Favorite' : '',
      t.tier === 'lab' ? `At ${t.tierLabel}` : t.tier === 'research' ? 'Researcher or academic' : t.tier === 'ai' ? 'AI-focused bio' : '',
      t.topicShare != null && t.n >= 3 && t.topicShare > 0 ? `${Math.round(t.topicShare * 100)}% of ${t.n} posts on your topic` : '',
      t.replyBacks ? `Answered you ${t.replyBacks}×` : t.convos ? 'Answers repliers' : '',
    ].filter(Boolean).join(' · ');
    $('#target-list').innerHTML = `<table><thead><tr><th>Account</th><th class="num">Followers</th><th>Why</th><th><span class="visually-hidden">Action</span></th></tr></thead><tbody>${
      list.map((t) => `<tr><td><a href="https://x.com/${esc(t.handle)}" target="_blank" rel="noopener">@${esc(t.handle)}</a>${t.name ? `<span class="sub">${esc(t.name)}</span>` : ''}</td>
        <td class="num">${num(t.followers)}</td><td>${esc(why(t))}</td>
        <td class="num">${t.favorite ? '<span class="faint">Favorite</span>' : `<button type="button" class="text-btn" data-fav="${esc(t.handle)}">Add to favorites</button>`}</td></tr>`).join('')
    }</tbody></table>`;
  }

  // ------------------------------------------------------------ render all --

  /** The storage line under Settings, Data. */
  async function renderUsage() {
    const MIB = 1024 * 1024;
    try {
      const bytes = await ext.storage.local.getBytesInUse(null);
      $('#usage').textContent = `Using ${(bytes / MIB).toFixed(1)} MB right now.`;
    } catch (_) { /* not supported */ }
  }

  // Redraws replace the markup, so reopen any <details> the user had open, by view, panel and summary.
  const detailsKey = (d) => [d.closest('.view')?.id, d.closest('.panel')?.querySelector('h2')?.textContent, d.querySelector('summary')?.textContent].join('|');

  // First run: the welcome screen until the import is made or skipped. Opening the import
  // keeps it up with a note, until the X tab reports in (an onboarding or data change).
  let importOpened = false;
  function renderWelcome() {
    const show = Settings.onboardingPending(onboarding, data);
    $('#welcome').hidden = !show;
    if (show && importOpened) {
      $('#welcome-text').textContent = 'Importing in the X tab. Keep it in front until its box says Done; this page fills in as your replies and posts arrive.';
    }
  }
  $('#welcome-import').addEventListener('click', () => { importOpened = true; renderWelcome(); });
  // Import links scroll X for you, so they carry a one-time key saved first (Settings.authorizeLink);
  // X asks before following one without it. The plain href stays as the fallback.
  for (const a of document.querySelectorAll('a[data-keyed="import"]')) {
    a.addEventListener('click', async (e) => {
      e.preventDefault();
      const k = await Settings.authorizeLink();
      await ext.tabs.create({ url: Settings.importUrl(undefined, k) });
    });
  }
  $('#welcome-skip').addEventListener('click', async () => {
    onboarding = { done: true, how: 'skipped', at: Date.now() };
    await ext.storage.local.set({ onboarding });
    renderWelcome();
  });

  function renderAll() {
    renderWelcome();
    const open = new Set([...document.querySelectorAll('details[open]')].map(detailsKey));
    fillForm();
    renderInsights();
    renderPosts();
    renderLearning();
    renderCoaching();
    renderTargets();
    renderUsage();
    for (const d of document.querySelectorAll('details:not([open])')) if (open.has(detailsKey(d))) d.open = true;
  }

  async function reloadAll() {
    await loadAll();
    renderAll();
  }

  // --------------------------------------------------------------- actions --
  // One delegated listener for the buttons drawn inside the views.

  document.addEventListener('click', (e) => {
    const more = e.target.closest('[data-show-all]');
    if (more) {
      expanded.add(more.dataset.showAll);
      for (const tr of document.querySelectorAll(`#${more.dataset.showAll} tr.more`)) tr.hidden = false;
      more.remove();
      return;
    }
    const add = e.target.closest('[data-add-kw]');
    if (add) {
      saveSettings({ nicheKeywords: [...S.nicheKeywords, add.dataset.addKw] }, `Added “${add.dataset.addKw}”`);
      return;
    }
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      saveSettings({ favoriteAuthors: [...S.favoriteAuthors, fav.dataset.fav] }, `Added @${fav.dataset.fav} to favorites`);
      return;
    }
    if (e.target.closest('#copy-targets')) {
      navigator.clipboard.writeText(targetHandles.map((h) => '@' + h).join(' ')).then(() => toast('Copied'), () => toast('Copy failed'));
      return;
    }
    const boost = e.target.closest('#apply-boost');
    if (boost) {
      const key = !S.nicheKeywords.length && S.topicFocus !== 'off' ? 'topicBoost' : 'nicheBoost';
      saveSettings({ [key]: Number(boost.dataset.boost) }, key === 'topicBoost' ? 'AI and research boost updated' : 'Niche boost updated');
    }
  });

  // ---------------------------------------------------------- data buttons --
  // Backup, import and the delete or reset buttons under Settings. Each write reloads the page state at once,
  // so later buttons don't build on the old settings.

  $('#export').addEventListener('click', async () => {
    const all = await ext.storage.local.get(null);
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), app: 'reply-radar', ...all })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `reply-radar-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $('#import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let parsed;
    try {
      parsed = JSON.parse(await file.text());
    } catch (_) {
      alert('That file is not valid JSON.');
      return;
    }
    const found = IMPORT_KEYS.filter((k) => parsed && parsed[k] != null);
    // Each dataset is checked entry by entry (Learn.cleanBackup): a wrong type would break the models.
    const cleaned = {};
    for (const k of found) {
      const c = Learn.cleanBackup(k, parsed[k]);
      if (c) cleaned[k] = c;
    }
    const keys = found.filter((k) => cleaned[k]);
    const skipped = found.filter((k) => !keys.includes(k));
    const dropped = keys.reduce((n, k) => n + cleaned[k].dropped, 0);
    if (!keys.length) {
      alert(skipped.length ? `None of the data in that file is in the expected format (${skipped.join(', ')}).` : 'No Reply Radar data found in that file.');
      return;
    }
    const notes = [
      skipped.length ? `Skipping ${skipped.join(', ')}: not in the expected format.` : '',
      dropped ? `${dropped} damaged ${dropped === 1 ? 'entry is' : 'entries are'} left out.` : '',
      parsed.app !== 'reply-radar' ? 'This file was not exported by Reply Radar.' : '',
    ].filter(Boolean).join(' ');
    if (!confirm(`Replace your current ${keys.join(', ')} with the data in this file?${notes ? '\n\n' + notes : ''}`)) return;
    const out = {};
    for (const k of keys) out[k] = cleaned[k].value;
    await ext.storage.local.set(out);
    await reloadAll();
    toast('Backup imported');
  });

  $('#reset-learning').addEventListener('click', async () => {
    if (!confirm('Forget the learned view curves, reply visibility, interests, ratings and author stats? Your reply log and settings are kept.')) return;
    await ext.storage.local.set({ curveTracks: {}, threadObs: {}, relevance: Relevance.empty(), authorStats: {} });
    await reloadAll();
    toast('Learned models reset');
  });

  $('#clear-log').addEventListener('click', async () => {
    if (!confirm('Delete every logged reply and the calibration learned from them? This cannot be undone.')) return;
    await ext.storage.local.set({ replyLog: {} });
    await reloadAll();
    toast('Reply log cleared');
  });

  $('#clear-posts').addEventListener('click', async () => {
    if (!confirm('Delete every logged original and quote post, including legacy post counts? This cannot be undone.')) return;
    await ext.storage.local.set({ postLog: {}, myPosts: {} });
    await reloadAll();
    toast('Post and quote log cleared');
  });

  $('#reset').addEventListener('click', async () => {
    if (!confirm('Reset all settings to defaults? Your data is kept.')) return;
    await ext.storage.local.set({ settings: Settings.normalize({ myHandle: S.myHandle }) });
    await reloadAll();
    toast('Settings reset');
  });

  // ---------------------------------------------- live refresh and startup --

  // Browsing X in another tab writes data every few seconds; refresh at most every 5s.
  let reloadTimer = 0;
  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || reloadTimer) return;
    if (!Object.keys(changes).some((k) => k === 'settings' || k === 'profile' || k === 'onboarding' || DATA_KEYS.includes(k))) return;
    reloadTimer = setTimeout(async () => {
      reloadTimer = 0;
      await reloadAll();
    }, 5000);
  });

  await loadAll();
  renderAll();
})();
