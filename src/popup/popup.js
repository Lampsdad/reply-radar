(async function () {
  'use strict';
  // Firefox's browser namespace provides promises; older Chromium uses chrome.
  const ext = globalThis.browser ?? globalThis.chrome;
  const { util: U, settings: Settings, learn: Learn } = window.Clout;
  const $ = (sel) => document.querySelector(sel);
  const esc = U.escapeHtml;

  const stored = await ext.storage.local.get(['settings', 'profile', 'replyLog', 'postLog', 'onboarding']);
  const S = Settings.normalize(stored.settings);
  const me = Settings.effectiveMe(S, stored.profile);
  const data = Learn.forAccount(stored, me.id); // without what your other accounts posted

  // The scope line: who this is for. A note appears only when the follower count needs attention.
  const followersNote = {
    manual: ' <span class="faint">(set by you)</span>',
    detected: '',
    default: ' <span class="bad">(assumed: open X once to detect it)</span>',
  }[me.followersSource] || '';
  // Before setup (or with no handle yet) the follower count is only a placeholder, so it stays out.
  const onboarding = Settings.onboardingPending(stored.onboarding, stored); // whichever account is in use
  const importing = onboarding && Settings.importing(data.onboarding);
  $('#who').innerHTML = !S.myHandle ? (onboarding ? '' : 'No account set yet')
    : onboarding ? `@${esc(S.myHandle)}`
      : `@${esc(S.myHandle)} · ${U.countOf(me.followers, 'follower', 'followers')}${followersNote}` + (me.premium ? ' · Premium' : '');

  for (const cb of document.querySelectorAll('input[data-key]')) {
    cb.checked = !!S[cb.dataset.key];
    cb.addEventListener('change', () => Settings.save({ [cb.dataset.key]: cb.checked }));
  }

  // Wired before anything that reads stored data, so the buttons work whatever that data holds.
  $('#open-options').addEventListener('click', () => ext.runtime.openOptionsPage());
  $('#open-targets').addEventListener('click', (e) => {
    e.preventDefault();
    ext.tabs.create({ url: ext.runtime.getURL('src/options/options.html#targets') });
  });

  // Reply performance: median views lead; a missing value is a dash, a real zero prints as 0.
  const ins = Learn.insights(data.replyLog, S);
  const dash = '<span class="dash">–</span>';
  // Until 5 live scores exist, the correlation comes from rebuilt ones and is marked est.
  const corr = ins.correlation == null ? dash : ins.correlation.toFixed(2) + (ins.accuracyRebuilt ? '<small>est.</small>' : '');
  const kpi = (label, value, extra = '', title = '') =>
    `<div class="kpi${extra}"${title ? ` title="${esc(title)}"` : ''}><div class="kpi-label">${label}</div><div class="kpi-value">${value}</div></div>`;
  // With no replies yet the block keeps its header and says one sentence instead of a strip of dashes.
  $('#perf').innerHTML = ins.total ? `
    <div class="kpis">
      ${kpi('Median views', ins.settled ? U.fmtNum(ins.medianViews) : dash, ' lead', 'Median views per settled reply. A reply settles once it is 12h old.')}
      ${kpi('Settled', `${ins.settled}<small>of ${ins.total}</small>`, '', `${ins.pending} logged ${ins.pending === 1 ? 'reply is' : 'replies are'} still under 12h old.`)}
      ${kpi('Score vs views', corr, '', 'Rank correlation between the score at reply time and the views you got. Above 0.3 means the score is working for you.' +
        (ins.correlation == null ? ` Needs 5 settled replies with a reply-time score; ${ins.scored} so far. ${S.myHandle ? 'Refresh stats' : 'Import from X'} rebuilds them for replies made in the X app.`
          : ins.accuracyRebuilt ? ' Estimated from rebuilt scores, which partly know how each post did; live ones will read lower.' : ''))}
    </div>`
    : `<p class="empty">Reply to posts as usual. Reply Radar logs each reply and learns what works for you.
      Replied a lot already? <a href="${esc(Settings.importUrl())}" data-keyed="import" target="_blank" rel="noopener">Import from X</a>.</p>`;

  // First run: one prompt, import your history or skip, before everything else.
  if (onboarding) {
    for (const el of document.querySelectorAll('body > section, body > footer')) el.hidden = true;
    const welcome = document.createElement('section');
    welcome.className = 'block welcome';
    const n = [U.countOf(ins.total, 'reply', 'replies'), U.countOf(Object.keys(data.postLog || {}).length, 'post', 'posts')];
    welcome.innerHTML = importing ? `<h2 class="block-title">Importing your history</h2>
      <p class="muted">${n.join(' and ')} so far. Keep the X tab that is scrolling in front until its box says Done.</p>`
      : `<h2 class="block-title">Welcome to Reply Radar</h2>
      <p class="muted">Reply Radar reads the posts, profiles and notifications X shows you, and logs your replies, your posts, your follower count and what it learns from the posts you scroll past. All of that stays in this browser. <a href="${esc(Settings.PRIVACY_URL)}" target="_blank" rel="noopener">Privacy policy</a></p>
      <p class="muted">Start by importing the last 6 months: it opens X and scrolls your Replies and Posts tabs for you, which takes a few minutes. Either choice turns Reply Radar on.</p>
      <div class="welcome-actions"><a class="btn small primary" href="${esc(Settings.importUrl())}" data-keyed="import" target="_blank" rel="noopener">Import from X</a>
        <button type="button" class="btn small" id="welcome-skip">Start without importing</button></div>`;
    document.querySelector('header').after(welcome);
    $('#welcome-skip')?.addEventListener('click', async () => {
      await ext.storage.local.set({ onboarding: { done: true, how: 'skipped', at: Date.now() } });
      location.reload();
    });
  }

  // An open X tab finds the handle just after setup, and an import may finish while this is open.
  ext.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    const handle = changes.settings && Settings.normalize(changes.settings.newValue).myHandle;
    const step = (o) => (o ? `${o.done} ${o.how}` : '');
    const moved = changes.onboarding && step(changes.onboarding.oldValue) !== step(changes.onboarding.newValue);
    if (moved || (changes.settings && handle !== S.myHandle)) location.reload();
  });

  // "#rr-catchup=14": the X tab scrolls back two weeks for you (content/main.js, catch-up). It reads
  // your Replies tab, then your Posts tab, so this refreshes both. Without a handle there is no
  // profile to open, so it imports instead: that finds the account logged in to X.
  const REFRESH_DAYS = 14;
  const refresh = $('#refresh');
  refresh.dataset.keyed = S.myHandle ? 'catchup' : 'import';
  refresh.href = S.myHandle ? Settings.catchupUrl(S.myHandle, REFRESH_DAYS) : Settings.importUrl();
  if (!S.myHandle) {
    refresh.textContent = 'Import from X';
    refresh.title = 'Opens X, finds the account you are logged in to and reads its replies and posts from the last 6 months';
  }

  // These links scroll X for you, so they carry a one-time key saved first (Settings.authorizeLink);
  // X asks before following one without it.
  document.addEventListener('click', async (e) => {
    const a = e.target.closest && e.target.closest('a[data-keyed]');
    if (!a) return;
    e.preventDefault();
    const k = await Settings.authorizeLink();
    await ext.tabs.create({ url: a.dataset.keyed === 'catchup' ? Settings.catchupUrl(S.myHandle, REFRESH_DAYS, k) : Settings.importUrl(undefined, k) });
    window.close();
  });
})();
