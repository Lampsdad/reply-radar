# Privacy policy

_Last updated: December 22, 2026_

Reply Radar is a browser extension that runs entirely on your computer. It has no server, no account and no analytics. The welcome screen says what it reads and keeps, and nothing is stored or used until you answer it, apart from your browser's language and what you type on that screen. (Until then, a few of the responses X sent to the open page wait in that tab's memory, so the posts on screen can be scored once you agree. They go away with the tab if you don't.)

## What it reads

On `x.com` and `twitter.com` it reads the data X already sends your browser to show you posts, profiles and notifications (X's own API responses and the page itself). That includes which account is logged in, with its follower count and Premium status. It does not make extra requests to X to collect data, it does not read your messages or passwords, and it does not read any other website.

Two things load files from X's own servers, as the page itself does: **Copy as image** re-reads the pictures and fonts of that post to draw the image in your tab (if X has cut the post off, it presses X's own **Show more** first, which unfolds text the page already has; the rest of a quoted post comes from what X sent with it, and X's pictures for the emoji in it are loaded), and the panel shows the profile pictures of the posts it lists. The extension's own pages (the popup and the insights page) use fonts that come with the extension and load nothing from the network.

## What it stores

Everything below stays in your browser's local extension storage (`storage.local`) on your computer:

- your settings, and the handle, account number, name, profile picture address, follower count and Premium status of your own account (and the handle and number of others you switched from);
- your follower count over time (at most one reading every 2 hours), to estimate how reply views turn into followers;
- a log of your replies and of your original and quote posts: their text, their view, like, reply and repost counts, and the score each reply had when you made it. With it go the handle and size of the account you replied to or quoted, whether that account answered or liked your reply, and the handles of people who replied to your posts;
- statistics about posts you scrolled past, used to learn view curves and reply visibility: post numbers, ages, view and reply counts and the author's follower count, but not the text;
- statistics about their authors, used for reply targets: handle, name, follower count, how many of their posts you saw and how many were on your topic, the hours they post, whether they answer people who reply, and whether their profile says they work in AI or research;
- your interests: how often words and authors occur in the posts you replied to, rated or scrolled past;
- your *More like this* / *Not for me* ratings, with the author and the words of the rated post;
- a few technical notes: whether setup is done, a one-time key for the import link, and which tab saved last.

If you use more than one account, each entry also notes which of them made it, so their numbers stay apart, and your settings list the accounts you chose not to log.

You can see what it has learned on the insights page, export all of it as a JSON file (**Settings → Data → Export backup**), and delete it: **Settings → Delete or reset** clears parts of it or everything, and removing the extension removes all of it.

## What it shares

Nothing. Reply Radar sends no data to its developers or to anyone else. It contains no analytics, tracking, advertising or remote code. A backup file only goes where you save it.

Its use of what it reads complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements: the data is used only to score posts and show you your own results, is never sold or transferred, is never used for advertising or credit decisions, and is never seen by a person other than you.

## Updates

An extension installed from a browser's store is updated by that store. The signed Firefox add-on from this project's GitHub releases updates itself. About once a day, Firefox downloads `updates.json` from this project's latest GitHub release and, when it lists a newer version, the signed `.xpi` from the same release. GitHub sees these requests the way it sees any download (your IP address and browser); nothing from Reply Radar's data is sent. Chrome, Brave and Edge don't check for updates of an extension installed from a ZIP.

## What it does on X

It never posts, likes, reposts, follows or sends messages. The only thing it does on its own is the optional **Import from X** / **Refresh stats**, which you start and which scrolls your own profile at a reading pace in a tab you can see.

## Permissions

- `storage`, `unlimitedStorage`: to keep the local data described above.
- Access to `x.com` and `twitter.com`: to read posts and draw the badges and panel.

## Contact

Questions or concerns: open an issue at <https://github.com/Lampsdad/reply-radar/issues>.
