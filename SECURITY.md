# Security policy

## Reporting a vulnerability

Please report security problems **privately**, not in a public issue: use GitHub's [private vulnerability reporting](https://github.com/Lampsdad/reply-radar/security/advisories/new) for this repository.

Helpful details: the version, the browser, what an attacker could do, and steps or a proof of concept. You'll get an acknowledgement within a week, and a fix or a plan as soon as the problem is understood. Credit is given in the release notes unless you'd rather stay anonymous.

## Scope

Reply Radar runs on x.com and keeps its data in the browser, so the most relevant problems are:

- a web page, a link or a post on X that makes the extension run script, change settings or data, or start an import without the user's consent;
- X data (or data a page script forges) that ends up in the extension's pages as HTML, or breaks the stored data;
- anything that sends the user's data off their computer.

One limit is by design: Reply Radar believes what X's page shows it, so a script already running on x.com (or another extension there) can make up posts and counts for it to log, as it could for you to read, and enough of them would push older entries out of the logs (export a backup now and then). It can't reach the stored data directly.

Only the latest release is supported.
