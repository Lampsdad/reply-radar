# Privacy policy

_Last updated: December 21, 2026_

Reply Radar is a browser extension that runs entirely on your computer. It has no server, no account and no analytics.

## What it reads

On `x.com` and `twitter.com` it reads the data X already sends your browser to show you posts, profiles and notifications (X's own API responses and the page itself). It does not make extra requests to X to collect data, and it does not read any other website.

When you use **Copy as image**, it re-reads the pictures and fonts of that post from X's servers, as the page already does, to draw the image in your tab.

## What it stores

Everything below stays in your browser's local extension storage (`storage.local`) on your computer:

- your settings, and the handle, follower count and Premium status of your own account;
- a log of your replies and of your original and quote posts, with their view counts and the score each reply had when you made it;
- statistics about posts and authors you scrolled past, used to learn view curves, reply visibility, your interests and reply targets;
- your *More like this* / *Not for me* ratings.

You can see what it has learned on the insights page, export all of it as a JSON file (**Settings → Data → Export backup**), and delete it (**Settings → Delete or reset**, or by removing the extension).

## What it shares

Nothing. Reply Radar sends no data to its developers or to anyone else. It contains no analytics, tracking, advertising or remote code. A backup file only goes where you save it.

## Updates (Firefox)

The signed Firefox add-on updates itself. About once a day, Firefox downloads `updates.json` from this project's latest GitHub release and, when it lists a newer version, the signed `.xpi` from the same release. GitHub sees these requests the way it sees any download (your IP address and browser); nothing from Reply Radar's data is sent. Chrome, Brave and Edge don't check for updates of an extension installed from a ZIP.

## What it does on X

It never posts, likes, reposts, follows or sends messages. The only thing it does on its own is the optional **Import from X** / **Refresh stats**, which you start and which scrolls your own profile at a reading pace in a tab you can see.

## Permissions

- `storage`, `unlimitedStorage`: to keep the local data described above.
- Access to `x.com` and `twitter.com`: to read posts and draw the badges and panel.

## Contact

Questions or concerns: open an issue at <https://github.com/Lampsdad/reply-radar/issues>.
