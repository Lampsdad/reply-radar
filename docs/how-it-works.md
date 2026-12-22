# How Reply Radar works

This is the detailed write-up of the model behind the score, what it learns from and how the insights page reads your results. The [README](../README.md) covers installing and using it.

- [The score](#the-score)
- [How it learns](#how-it-learns)
- [The insights page](#the-insights-page)
- [Original posts, quote posts and reach](#original-posts-quote-posts-and-reach)
- [Known limits](#known-limits)

## The score

```
remaining views  = projected total post views − views so far
visibility       = 1 / (1 + replies ahead of you / K) ^ exponent
est. reply views = remaining × reply share × visibility × reach modifiers × calibration
score            = log scale of (est. reply views × value modifiers), where 100 ≈ 10× your followers (3,000 to 300,000 views)
```

- **Projected views** blend the post's current velocity on a decaying view curve with a prior based on the author's follower count. Fresh posts lean on the prior; after ~15 minutes, real velocity takes over. Old posts have little audience left, so they score low.
- **Competition:** every reply already posted pushes yours down. With Premium, replies ahead count for half (X ranks Premium replies higher).
- **Reach modifiers:**
  - Author follows you ×1.3
  - Author replies to repliers ×1.1–1.3 (learned by watching threads you open)
  - Post invites responses (questions, "thoughts?") ×1.15
  - Post is itself a reply ×0.5
  - Replies are restricted ×0.3
- **Value modifiers:**
  - Niche keyword in the post ×1.5 (or in the author's bio ×1.3)
  - With the optional AI and research topic on: AI/academic post up to ×1.8, scaled by the classifier's confidence; author works at an AI lab ×1.4, is a researcher/academic ×1.25, or is AI-focused ×1.1 (from their bio). A niche keyword match and the topic boost don't stack: the stronger one applies
  - Favorite author ×1.4
  - You follow them ×1.1
  - Off-niche or off-topic ×0.3 (strict modes only; with the AI and research topic, researcher and lab authors are exempt)
  - Muted keyword ×0.05 (and the post stays out of the panel)
  - A language you don't reply in ×0.3 (a new install starts with your browser's languages; empty allows all)
  - Heated or ratio'd thread ×0.75

All numbers are adjustable on the settings page. The estimate is a middle value: one reply often lands several times above or below it, so the tooltip gives a likely range too.

### Niche and muted keywords

Keywords match whole words, whatever their case or accents, with regular plurals: `founder` also finds "Founders", and `art` doesn't find "start". `bread*` finds every word that starts with "bread", and a phrase such as `home baking` matches with any spacing. In languages written without spaces (Chinese, Japanese, Thai and others) a keyword matches anywhere in the text. Lists take commas (also ，、；) and new lines.

### The optional AI and research topic

Off by default. Turn it on in **Settings → Niche and relevance** (or on the welcome screen) if you post about AI or academia. `src/shared/topic.js` is a small linear model you can read and edit. Weighted terms are summed and squashed into a probability that the post is about AI/ML or research. They cover technical AI terms, lab and model names, academic vocabulary, and paper or model-hub links such as arXiv, OpenReview, Hugging Face and GitHub. Crypto, sports and electoral politics count against. Acronyms that are also ordinary words (RAG, CoT, MoE) only count in capitals. It runs locally with no model download. **Settings → Niche and relevance** sets the mode (off / boost / strict) and the boost. While it is on and you have no niche keywords, the follower-conversion report treats classifier matches as "on-niche", and the **Posts** view compares your AI/academic posts with the rest.

It is a prior, not a judge of quality: the interest model still learns from what you actually reply to.

### Reply targets & custom timelines

The **Targets** view (also linked from the popup) lists accounts worth replying to, collected as you browse:
- authors whose posts mostly match your niche keywords (or, with the AI and research topic on, are mostly AI/academic);
- with the AI and research topic on, people whose bio places them at an AI lab or in research;
- anyone who answered your replies;
- your favorites.

It ranks them toward authors who answer their repliers and whose follower count suits your size. It also turns the list into X searches (`(from:a OR from:b …) -filter:replies`, Latest), which work as custom timelines without building an X List. **Copy handles** helps if you'd rather build a List by hand.

## How it learns

Every part of the model starts from the defaults above and switches to learned values once there's enough data. The **Learning** view shows what each part has learned so far.

| What | Learned from | Kicks in after |
| --- | --- | --- |
| **How posts gain views** (view curve per account size, views per follower) | Posts you scroll past, seen at two different ages (views per follower: first within 30 minutes, then after an hour) | 30+ before/after pairs |
| **How visible replies are** (top-reply share, competition curve, Premium boost) | Other people's replies in posts you open | 200+ replies observed, plus validation on 20+ of your settled replies across at least 5 threads |
| **Calibration + every reach modifier**, with an error range | Your own replies, once they're 12h+ old | 3 replies (scale), 15+ (all modifiers) |
| **Your interests** | Posts you reply to, More like this / Not for me clicks, and a background sample of what you scroll past | ~15 positives |
| **Authors who engage back** | Authors replying to their repliers, or answering/liking *your* reply | Immediately |

Safeguards:
- Reply visibility must beat the defaults on held-out replies from your account by at least 5%, after fitting reach modifiers separately for each candidate. Replies to the same parent stay in the same validation fold. Calibration and reach modifiers also use cross-validation. These checks reduce overfitting; they do not guarantee future accuracy.
- Views per follower stay between a quarter and twice the default. Feeds favour posts that are already spreading, so what you scroll past overstates how far a typical post goes.
- View-curve shapes blend smoothly across account sizes, avoiding abrupt score changes at follower-count boundaries. View curves are fitted to observed growth, not selected by the reply-validation check.
- When niche keywords and the topic classifier both match, the stronger interest boost applies once.
- Recent replies count more (60-day half-life), so it follows changes in X's algorithm.
- With little data, everything leans on the defaults.

Your replies' real view counts are read whenever they load on X. The easiest way is **your Replies tab** (use **Refresh stats** in the popup). Your follower count is recorded whenever your profile loads.

**First run:** installing Reply Radar opens the insights page on a welcome screen that says what it reads and keeps, asks for your niche keywords (optional) and offers to import your history before anything else; X and the popup show the same prompt (and no badges or panel) until you import or skip. Nothing is read or logged before that. Importing finds the account you are logged in to on X and sets your handle to it. If you skip, the handle is set from the account logged in to X the next time you open it.

**Import from X** (top right of the insights page) opens your Replies tab and scrolls back six months for you, then does the same on your Posts tab. (X's Replies tab lists only replies, plus posts you continued in a thread, so both are needed.) Together they import views for every reply and post, and a rebuilt reply-time score for each reply. **Refresh stats** in the popup does the same for the last two weeks. A box at the bottom of the page shows what has been read and has a **Stop** button. Keep the tab in front while it runs: X loads nothing in a background tab. It only scrolls; X makes the same requests as when you scroll yourself. Import and refresh links carry a one-time key that the extension saves just before opening them, so a link from anywhere else (a web page, a post) asks before it scrolls anything or changes your handle.

**Several accounts:** Reply Radar logs one account at a time, the one under **Settings → Your account**. Each entry notes which account made it, so reports, calibration and coaching never mix two of them, and switching back finds everything again. When X is open with another account, a box asks once whether to switch or keep the first one (which adds the other to **Your other accounts**). An account that changes its handle is followed by itself.

Each reply gets a **reply-time score**: its score, predicted views and the post's reply count at the moment you replied.

- **Live:** Reply Radar saw you post the reply on x.com (or within 10 minutes) and had loaded the post before.
- **Rebuilt (shown as ~):** the reply was seen later, e.g. it was made in the X app. The post is wound back to when you replied along its view curve (`views × F(age at reply) / F(age when seen)`, replies likewise), the same way the reply-visibility model treats other people's replies. If Reply Radar had seen the post before you replied, that earlier sighting supplies the views. A rebuilt score partly knows how the post turned out, so **score vs views** and **predictions within 2×** use live scores once there are 5 and mark rebuilt-based values *est.* until then. Rebuilt scores do count toward calibration, the reach modifiers and coaching.

Posts are compared on a 24–72h reading. A post first read later (an imported one, say) gets that reading estimated from its first later one along the view curve, marked ~ on the Posts view.

## The insights page

The popup's **Insights** button opens the insights page. Each area is its own view: **Replies**, **Coaching**, **Posts**, **Targets**, **Learning** and **Settings**.

- **Replies:**
  - median views by score at reply time (the green bars), post age, author size and competition;
  - best authors to reply to;
  - **score vs views correlation**: above ~0.3 means the score is working for you.
- **Coaching:**
  - how your reply style (length, questions, images, links, emoji) and timing (hour, weekday) perform, compared with what the model expected for each post. A group needs 5 replies, small groups are pulled toward ×1, and one runaway reply counts only so much;
  - how fast you replied, which compares median views instead: the model already expects more from an early reply;
  - when your top authors usually post.
- **Followers per 1,000 reply views:** on-niche vs. off-niche, estimated from your follower history. When on-niche views convert better, it offers to set your niche boost to match.
- **Suggested niche keywords:** words that keep showing up in posts you engage with. One click adds them.

## Original posts, quote posts and reach

Open the **Posts** view of the insights page. It includes:

- Separate original/quote reports: median views, style comparisons (photos, video, length, questions, links, emoji, hashtags, niche), text topics and posting times.
- A written summary of the strongest observed style patterns, with group sizes. When early readings exist, it also compares early engagement rates with later reach.
- Median likes, replies, reposts, quotes and bookmarks per 1,000 views. Missing counts stay unknown.
- **Try a draft:** choose original or quote, enter text and select media for a rough estimate and error range. Drafts stay on this page and are neither saved nor posted.
- Recent posts with latest observed views and the age when they were read.
- Badge tooltips show your quote-history median and middle 60% range after 5 comparable quotes. With enough source snapshots, these can match author size and quote timing. These are historical results, not a prediction for an unwritten quote or access to the source author's audience.

To build useful data, run **Import from X** first: it reads your past posts as well as your replies. Reply Radar only logs posts it sees, so a post you never open in the browser (or never import) isn't counted. Each post is compared on its first reading **24–72 hours** after posting, because views keep growing for days; a post last read at one hour old does not count as mature. Revisit new posts on your profile when they are a day or two old. Readings outside that window still appear in the latest-view totals. For early engagement patterns, also visit at **30–120 minutes**. No extra X requests are made, so nothing updates unless X loads the post again.

Comparisons use posts published in the past 90 days and keep originals and quotes separate. Each style/topic comparison needs 5 examples with and 5 without the feature; small groups are pulled toward a neutral ratio. Historical follower counts adjust for audience growth only when available for all comparison posts; otherwise the report clearly uses raw views. Topics, timing, audience mix and age within the window remain confounders. Ratios are exploratory associations, not proven effects.

Draft estimates start with 5 comparable posts of the chosen format with captured text. With 30+, a regularized style model is considered and only selected if it improves cross-validated prediction error. Recent examples carry more weight. Error ranges describe model uncertainty, not guarantees. Turning off learning also disables post estimates and quote-history tooltips; descriptive reports remain available.

**Algorithm grounding:** [X's public For You pipeline](https://github.com/xai-org/x-algorithm), [parameter documentation](https://github.com/xai-org/x-algorithm/blob/main/home-mixer/params/param.rs) and [scoring inputs](https://github.com/xai-org/x-algorithm/blob/main/home-mixer/scorers/value_model.rs), checked October 24, 2026. Ranking weights multiply predicted viewer actions, not public engagement counts. The extension cannot observe dwell time, private shares, negative feedback or recommendation impressions, and does not reconstruct X's score, claim universal format boosts, or assign a causal percentage of reach to each signal. Published defaults can differ from production experiments.

The local post log holds up to 1,500 original/quote posts per account, with up to 12 readings each. It also records observed thread parts, commenters and your conversation replies; those are incomplete observations and aren't treated as known absences in the model. Previous versions' bare post counts are preserved as unknown format until X shows the post again. Export/import includes the post log. **Clear posts** (Settings → Delete or reset) clears it and legacy counts together.

## Known limits
- "Author liked your reply" detection reads X's notifications feed and is best-effort. "Author replied to you" is reliable.
- Data learned from other people's replies leans toward the top-ranked replies X chooses to show. That mostly shifts the overall scale, which your own-reply calibration then corrects.
- X changes its markup and API shapes from time to time. The parser searches for post-shaped objects anywhere in a response instead of relying on fixed paths, to survive most of that.
- Posts with no captured API data fall back to reading the page. Those estimates are rougher (no author follower count). Counts are only read off the page when X's display language is English; in other languages they stay unknown rather than misread, and X's own data supplies them.
