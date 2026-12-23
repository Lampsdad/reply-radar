# Changelog

## Unreleased

## 1.7.0

A full review of every feature with simulated users, ahead of the browser stores.

- **Copy as image has all of a long post's text:** it opens X's **Show more** for you, and your place on the page stays put. Very long posts stay sharp, and in Firefox at display scales other than 100% mentions and last lines no longer break. A quoted post that X cuts off is whole in the picture too.
- **Copy as image:** posts no longer come out with heavy white lines around every part. A picture of an opened post ends at its action bar. The message says when a picture is missing, when X shows only part of the post, or when the image was downloaded instead, and a slow picture no longer holds the copy up for more than 10 seconds.
- **Coaching you can trust more:** groups need 5 replies, one runaway reply no longer decides a group, and each table shows median views next to its ratio. How fast you replied is compared by median views, because the model already expects more from an early reply (it used to praise late ones).
- **Better predictions for accounts of every size:** views per follower are learned only from posts Reply Radar saw early and again later, and stay near the defaults. Learning from posts that were already spreading made small accounts look far bigger than they are.
- **More than one X account:** when X is open with another account than the one being logged, a box asks whether to switch. Each account's replies, posts and follower history are kept apart, with room of their own, **Clear replies** and **Clear posts** clear only the one in use, and a changed handle is followed by itself. Until now everything from the second account was silently skipped.
- **Your follower count and Premium status** are known as soon as X opens, without a visit to your profile.
- **Setup says what is read and kept,** links the privacy policy, and nothing is stored or scored until you choose **Import from X** or **Start without importing**. You can also restore a backup right there. The first time badges appear, a note says what their two numbers mean. **Settings → Delete everything** starts over as if just installed.
- **Import from X** names the date it got back to, counts thread parts correctly, can be stopped at any moment (updating the extension or deleting everything stops it too), and the welcome page says so at once when its tab was closed or nobody is logged in to X.
- **Opened posts and photos:** the badge on an opened post sits beside its More button instead of on top of the text, also when you open a photo's link directly, an opened post is never dimmed, and the panel stays clear of X's Grok and Chat buttons and steps aside while a photo, a dialog, Grok or Chat is open, also on their full pages. The panel lists only posts X actually showed you, and none that score below your dimming threshold.
- **Favorite, Ignore, More like this and Not for me** can all be taken back with a second click, and removing a post from the panel offers Undo.
- **Muted keywords** now push a post far down and keep it out of the panel. A tag such as `#ai` no longer matches `#airdrop`.
- **Keywords in every language:** Chinese, Japanese, Korean, Thai and other scripts, accents, phrases and full-width commas now match. The AI and research topic knows common terms in six more languages and is no longer fooled by "Claude Monet" or the Transformers films.
- **Settings:** languages can be typed as names ("English", "日本語", or "Englisch" in a German browser), Filipino and Norwegian browsers get the codes X uses, a wrong entry keeps its text and says what is wrong, text is saved when you close the page or go to another tab, and two open pages no longer overwrite each other's changes.
- **Several X tabs in Firefox** no longer overwrite each other's saves: the lock meant to prevent that never took hold there.
- **Scrolling X no longer freezes when Reply Radar saves**, even with a year of data and several tabs open: only what changed is read and written. Firefox also uses far less memory. Your data is converted to the new layout in the first half minute after the update, a piece at a time.
- **X opens without a hitch** when Reply Radar has a lot of data: reading it and working out the models used to stop the page for up to a second. It now happens in small steps with X carrying on in between, and the first scores are there as soon as before.
- **Votes, favorites and new replies are kept** when you close the tab or leave X right after, also with several X tabs open.
- **Narrow windows:** the panel no longer covers the posts. With less room beside them it gets narrower, and with none it becomes a small button that shows how many posts are worth a reply and opens the list with one click. Below about 740 pixels it is a slim tab between X's menu and the posts, where it covers nothing. In a wide window it comes back as you left it. Messages now use the full width of a narrow window.
- **Right-to-left X** (Arabic, Hebrew): the panel, its button and tab sit on the side X mirrors them to instead of over its menu, and Reply Radar's own text reads in order.
- **Backups** no longer carry internal keys, a damaged file is refused with a reason, and the page says what will be replaced before it does.
- Text in your logs shows readable links instead of t.co addresses, counts read "1 reply" rather than "1 replies", and the panel and tooltip work with the keyboard.
- **Private messages** never reach the extension: those requests are now left out where X's responses are read.
- **Removing the extension** leaves nothing behind on X pages that are still open in Firefox.
- **Packages:** the Chrome and Firefox ZIPs each hold only the manifest entries their browser reads (Chrome 111 or newer), and there is a separate build for Mozilla's store.

## 1.6.1

- **Firefox: install it for good.** Each release now includes `reply-radar-firefox-<version>.xpi`, signed by Mozilla. It stays installed across restarts and updates itself from the latest GitHub release, so Firefox users no longer have to load Reply Radar as a temporary add-on. The release workflow signs it (unlisted on addons.mozilla.org) and attaches the `updates.json` Firefox reads to find new versions.

## 1.6.0

The first public release: a new logo, setup that suits anyone's niche, and a round of fixes from a security and reliability review.

- **New look: Phosphor.** A new logo, a radar scope in phosphor green with a fresh blip on its sweep, replaces the old mark in the toolbar, the popup, the insights page and the on-page panel. Green replaces lime as the one accent colour (the top score chip, the good tint and the reply window), and the name is set in a monospaced wordmark.
- **Copy a post as an image.** A camera button at the end of each post's action bar copies the post to the clipboard as a PNG, to paste into a message to someone who doesn't use X. It is drawn from the post as X shows it (pictures, emoji, the quoted post, counts), without Reply Radar's badge or dimming, at 2× or your screen's resolution. Nothing new is asked of the browser: no added permissions, pictures and fonts are read from X's servers as the page reads them, and if the clipboard is refused the image is downloaded instead. Switch it off in the popup or in Settings → On X.
- **Built for any niche.** The AI and academic classifier, and its boosts for AI-lab and research authors, are now an optional **AI and research topic**, off for new installs. Your niche keywords decide what counts as on-topic, including for the Targets list (authors who mostly post on your topic) and the post report. Existing installs keep the setting they had.
- **Welcome screen:** asks what you post about (niche keywords) before offering the import, with a switch for the AI and research topic.
- **Languages:** a new install starts with your browser's language(s) rather than English only, and an empty list allows every language. `en-US`, `pt_BR` and space-separated codes are understood, and X's old codes (`in`, `iw`) match the new ones.
- **Skipped setup now still logs your replies.** With no handle set, the account logged in to X becomes yours on the next visit (a handle you typed is never replaced). The popup offers **Import from X** whenever nothing is logged yet.
- **Import links can't be triggered by other sites.** Import and Refresh links carry a one-time key the extension saves just before opening them; a link from a web page or a post now asks before it scrolls anything or changes your handle.
- **Safer backups:** **Import backup** checks every entry, so a damaged or hand-edited file can no longer break the popup or the insights page; damaged entries are left out and counted. A score from a backup is never drawn as HTML.
- **Handles:** a typed handle must be a real X handle (a pasted `x.com/home` no longer becomes "home"), and the page says so when it isn't. Posts whose author handle isn't one (forged page data) are ignored instead of breaking the badges and panel.
- **Brand-new accounts:** a profile with 0 followers counts as detected, instead of showing "not detected yet" forever and scoring as if you had 1,000.
- **Non-English X:** counts are read off the page only when X's language is English. Elsewhere "1.234 Follower" used to read as 1 and "12,5 k" as 125,000; now those stay unknown and X's own data supplies them.
- **After an update (Chrome):** an X tab left open from the old version now stops and asks you to reload it, instead of silently dropping everything it collected, and a save lock such a tab never releases is taken back after 10 seconds.
- A reply seen by two X tabs at once counts once in the interest model, and **Copy as image** keeps at most about 24 MB of pictures cached per tab.
- **Project:** MIT license, privacy policy, security policy, contributing guide, issue templates, CI (tests on Node 20 and 22, Mozilla's add-on linter, and a smoke test that installs the built ZIP into a fresh headless Firefox) and a release workflow that publishes the ZIPs. A [release checklist](docs/release-checklist.md) covers the checks on live X. The model write-up moved to [docs/how-it-works.md](docs/how-it-works.md). Test data uses fictional accounts.

## 1.5.0

- **No built-in account.** Reply Radar no longer ships with a default handle: Import from X sets it to the account logged in to X, or you can type it in Settings. Before setup the popup shows no placeholder follower count.
- **Replies from the X app now count fully.** A reply Reply Radar didn't see you post gets a *rebuilt* reply-time score: the post it answers is wound back to the moment you replied along its view curve (or taken from an earlier sighting of it). Rebuilt scores fill views by score, replies ahead, calibration, the reach modifiers and coaching, and are marked ~. Score vs views and predictions within 2× switch to live scores once there are 5, marking rebuilt-based values *est.* until then.
- **First run:** a new install opens the insights page on a welcome screen offering to import your history first. Until you import or skip, X shows only that prompt (no badges or panel) and so does the popup. Importing reads the logged-in account off X's side bar and sets your handle to it, so a friend's install can't import the default account.
- **Import from X:** one button on the insights page opens your Replies tab and then your Posts tab and scrolls back six months in each for you, importing replies and posts in one go, with a status box and a Stop button. The popup's **Refresh stats** does the last two weeks the same way.
- **Firefox: nothing was being saved.** The cross-tab save lock failed in Firefox content scripts ("Permission denied to access property 'then'"), so every replies, posts, curves and follower write was dropped and only the profile survived. Saves now work there, and a lock another tab never releases no longer blocks them.
- **Posts first read after 72 hours** get an estimated 24–72h reading along the view curve, so imported posts can be compared (marked ~).
- A reply or quote of a post your display filters hide (older than the age limit, an ignored author, …) still gets its reply-time snapshot.
- Blank insights now say why. The "When your top authors usually post" table fits its column. Reach-per-follower values held at the 3.00 ceiling show as ≥ 3.00.

## 1.4.2

- **Popup:** the "Reply next" list is gone. The panel on X already shows which posts to reply to, so the popup now holds just your reply stats, the on-page switches and links. What the models have learned is still on the Insights page's Learning view.

## 1.4.1

A cleanup, bug-fix and scoring reliability pass.

- **Data you'd have lost:** a later sighting of one of your replies without a view count no longer erases its stored views (it used to drop out of calibration and insights). New replies and More like this / Not for me votes are saved immediately instead of after a delay, so closing the tab right away no longer loses them.
- **Settings:** clearing a number field now means "use the default" instead of saving the most extreme value (e.g. ignoring posts older than 1 hour). Boost and dim sliders cover the full allowed range, so a suggested boost such as ×3.6 shows correctly. A pasted profile URL or "@ name" now works as a handle.
- **Insights page:** open sections stay open through the live refresh. Import checks each dataset's type, skips bad ones and says which; import, clear and reset take effect on the page at once. Favorites always appear in Reply targets. The "Followers per 1,000 reply views" fit now lets the daily baseline go negative, so unfollows no longer inflate the suggested niche boost.
- **On X:** the tooltip's intended spacing now applies, it scrolls instead of running off short windows, the panel can no longer end up with its header above the screen, and dragging no longer drifts by the scrollbar width. Two X tabs on your profile no longer rewrite each other's follower count in a loop. Localized like labels such as "40 Me gusta" no longer read as 40 million.
- **Classifier:** "democratize" and "cryptography" no longer count as off-topic, "Prof." and "Université" bios are recognized, German "mit" and Dutch "uw" no longer look like universities, singular and plural forms of a term count once, and "AI at Meta" / "@AIatMeta" bios count as lab authors.
- **Scoring:** follower-size curve shapes now blend smoothly rather than jumping at bucket boundaries. Learned reply visibility must improve held-out predictions on your own replies before replacing defaults; sparse evidence retains defaults. Matching niche keywords keep the stronger of the keyword and topic boosts instead of potentially lowering a score.
- **Private exports:** `coaching/` is ignored and untracked; local copies remain.
- **Learning:** the view-curve log keeps a post's first sighting and roughly one reading per 10 minutes (frequent sightings used to overwrite all but the latest), and reach-per-follower uses your post-lifespan setting until the curve shape is learned.
- **Hardening:** post ids must be numeric, so a forged page event can't write to object prototypes; a reused XHR no longer delivers responses twice; the popup no longer errors while an X tab is still loading.

## 1.4.0

Version 1.4.0 is a visual overhaul. The popup, the insights page and the badges, tooltip and panel on X now share one quiet black look with a single lime colour reserved for the score. The insights page splits into views (Replies, Coaching, Posts, Targets, Learning, Settings), and the on-page UI follows X's Light, Dim or Lights out setting. Nothing about scoring or learning changed.

## 1.3.1

Version 1.3.1 adds Firefox support (desktop 140+) with the same source and manifest for all three browsers.

## 1.3.0

Version 1.3.0 fixes follower counts. Around May 2026 X moved them from `legacy.followers_count` to `relationship_counts.followers`, so earlier versions recorded no follower count for you or any author. That also weakened the author-size part of the view projections. Your own count can also be read from your profile header as a fallback. 1.3.0 also adds a built-in AI/academic classifier (see the README). Reload the extension and your X tabs after updating, then open your profile once.

## 1.2.1

Version 1.2.1 corrected the default account handle.
