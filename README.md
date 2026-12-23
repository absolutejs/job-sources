# @absolutejs/job-sources

Read published employer boards from Greenhouse, Lever (global/EU), and Ashby.
This is a board-feed adapter, not a global jobs index, ranking engine, or application sender.

```ts
import { createJobSource } from "@absolutejs/job-sources";
const source = createJobSource({ fetch: authorizedEgressFetch, maxJobs: 500 });
const result = await source.list({ provider: "ashby", board: "Ashby" });
// result.status: complete | partial | failed
```

The host supplies fetch (for example @absolutejs/egress) and owns authorization,
scheduling, storage, retries, and accounting. The client sends unauthenticated
GETs to fixed provider hosts, requests no redirects, and bounds response bytes,
jobs, pages and elapsed time. The supplied transport must honor AbortSignal and
redirect policy. No automatic retry, hidden polling, or candidate data transmission.

Stable keys include provider, region, board, and source identity. Ashby uses its
published job URL because its documented contract does not guarantee a separate
ID. Missing metadata remains null. Greenhouse's update timestamp is not treated
as a publication date; Ashby's timestamp means last publication. Compensation
stays provider-native: salary, equity, currencies, intervals and tiers must not be
summed or compared blindly. Greenhouse list responses do not supply structured
pay ranges; those may appear in description content.

Descriptions are **untrusted provider content**, sometimes HTML or encoded HTML.
Render as text or sanitize at the host boundary; never execute it or treat it as
AI instructions. Listing links are validated HTTPS URLs without credentials.
Unlisted Ashby entries and Greenhouse prospect pools are omitted. Invalid entries,
duplicate IDs, HTTP failures, cancellation and bounds prevent a complete result.
A successful empty board differs from an inaccessible board. Even complete
absence is an observation, not proof that an employer closed a role.

No API credentials required for public reads. The caller chooses specific boards;
these APIs do not enumerate all employers. The package is BSL-1.1 licensed with
an Apache-2.0 change license; see LICENSE.

## Provider contracts

- [Greenhouse Job Board API](https://docs.greenhouse.io/job-board)
- [Lever Postings API](https://github.com/lever/postings-api)
- [Ashby Job Postings API](https://developers.ashbyhq.com/docs/public-job-posting-api)

Verified November 5, 2026. Live provider payloads can change; malformed results
remain explicit failures rather than an empty feed.

## Recognize a hosted careers URL

```ts
import { parseJobBoardUrl } from "@absolutejs/job-sources";
const board = parseJobBoardUrl("https://jobs.eu.lever.co/example/job-id");
// { provider: "lever", board: "example", region: "eu" }
```

The parser recognizes HTTPS Greenhouse, Lever and Ashby hosted board/job URLs,
including Greenhouse `embed/job_board?for=...` links. It makes no network request,
retains board case and Lever region, and returns `null` for custom domains,
credentials, non-default ports or invalid identifiers. Recognition does not verify
that a board exists or that a particular job is still open; use the bounded feed
adapter to check its published listings.

## Health

`@absolutejs/job-sources/health` gives `@absolutejs/health` one check,
`job_sources_boards`, and there is nothing to wire: every `list` records its
outcome, judged per provider (`greenhouse`, `lever`, `ashby`).

```ts
import { createHealthChecker } from "@absolutejs/health";
import { createJobSourcesHealthChecks } from "@absolutejs/job-sources/health";

const checker = createHealthChecker({ checks: createJobSourcesHealthChecks() });
```

A provider that times out, can't be reached, answers 5xx or something
unreadable, or rate limits fails after repeated failures; a 401/403 (refused)
fails at once. A 404 (a board that no longer exists) counts as a refused
request. The app's own limits (`maxJobs`, `maxPages`) and bad listings say
nothing about the provider and aren't counted, and neither is the caller's
cancel. The check keeps provider names and outcome kinds only: never a board,
listing or response body.

Since 0.3.0 an issue's `code` is `timeout` when the source's own deadline
(`timeoutMs`) ran out, and `cancelled` only when the caller's signal did.

`@absolutejs/health` 0.6 or 0.7 is an optional peer, used for types only.
