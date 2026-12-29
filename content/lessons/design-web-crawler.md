---
title: "Design a Web Crawler"
summary: "Crawl the web politely: a shared frontier, per-domain pacing, dedup at two levels, and raw pages in object storage."
data:
  original: true
---

## Define the contract

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. Website (in focus): Serves HTML. Crawl storage undecided.. Flow: Crawler to Website: Fetch page. Website to Crawler: HTML response."
  caption: A crawler fetches pages; what it stores and how it decides is not chosen yet.
  src: diagrams/design-web-crawler/1.svg
```

A crawler fetches pages, extracts links, and stores what it found.

- **Polite**: one request at a time per domain, honor `robots.txt`.
- **No page twice**: the same URL is fetched at most once per crawl.
- **Resumable**: a crash restarts from the frontier, not from zero.

**Priority:** Politeness and dedup first. Raw speed comes later.

> **Assumption.** JavaScript-rendered pages are out of scope; we fetch plain HTML.

### Example state

| Item | State |
| --- | --- |
| Traffic | Estimate next |
| Frontier | Undecided |
| Dedup | Undecided |
| Storage | Undecided |

## Estimate the load

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. Website (in focus): Serves HTML. 1 billion pages at 1 KB each.. Flow: Crawler to Website: Estimate traffic."
  caption: The estimate sets fetch rate, frontier size, and how much HTML is kept.
  src: diagrams/design-web-crawler/2.svg
```

Assume **1 billion pages** at **1 KB each**.

| Quantity | Estimate |
| --- | --- |
| Raw HTML | 1B × 1 KB = **1 TB** |
| With metadata + indexes | About **3–5 TB** |
| Links per page | ~50 → **50 billion link extractions** |
| Polite rate | 1 request/s per domain → many domains in parallel |

One domain at a time is slow only if we crawl **one domain**. We crawl thousands.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | Undecided |
| Dedup | Undecided |
| Storage | Undecided |

## Hold URLs in a frontier

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. Website (in focus): Serves HTML. URL frontier (added) (in focus): URLs waiting to fetch. One queue per domain. Flow: URL frontier to Crawler: Next URL. Crawler to URL frontier: Done with it."
  caption: A frontier queue holds every URL waiting to be fetched.
  src: diagrams/design-web-crawler/3.svg
```

Every known URL waits in the **URL frontier** before it is fetched.

- The frontier is a **queue of URLs**, not a list in memory: it survives restarts.
- Split it **per domain** so one site never starves another.
- Priority: fresh or important URLs first; marketing pages last.

| Choice | Effect |
| --- | --- |
| Fetch links immediately | A popular page floods the crawler; polite limits ignored |
| Frontier first | Pacing, priority, and resume all become possible |

> **Note.** "Enqueued" does not mean "fetched": the frontier is the plan.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Durable, per-domain** |
| Dedup | Undecided |
| Storage | Undecided |

## Fetch, then parse links

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. Website (in focus): Serves HTML. URL frontier (in focus): URLs waiting to fetch. One queue per domain. Parser (added) (in focus): Extracts links. Skips non-HTML. One page yields tens of links.. Flow: Crawler to Parser: HTML page. Parser to URL frontier: New links."
  caption: A parser pulls new links out of each page and feeds them back to the frontier.
  src: diagrams/design-web-crawler/4.svg
```

A fetcher pulls one URL from the frontier, downloads it, and hands the HTML to the parser.

1. Dequeue one URL for a free domain.
2. Fetch with a timeout (10 s) and a size cap (1 MB).
3. The parser extracts `<a href>` links, normalizes them, and returns them.
4. New links go back to the **frontier** (after dedup).

| Quantity | Estimate |
| --- | --- |
| Links per page | About 50 |
| Frontier growth | 1B pages × 50 = **50B candidate links** |
| Parser cost | Cheap: string work, milliseconds per page |

> **Assumption.** Redirects are followed up to 5 hops, then the page is dropped.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Durable, per-domain** |
| Dedup | Undecided |
| Storage | Undecided |

## Remember what you have seen

```step
diagram:
  type: svg
  alt: "Crawler (context): Fetches pages. Website (context): Serves HTML. URL frontier (in focus): URLs waiting to fetch. One queue per domain. Parser (in focus): Extracts links. Skips non-HTML. URL set (added) (in focus): Remembers seen URLs. Bloom filter + store. Both the URL and the content hash are checked.. Flow: Parser to URL set: Seen this?. URL set to URL frontier: Only new URLs."
  caption: A URL set remembers what was already seen so pages are not fetched twice.
  src: diagrams/design-web-crawler/5.svg
```

50 billion links, most already known. Dedup happens **before enqueue**.

- **Level 1:** a Bloom filter in memory: "probably seen" → skip without a disk hit.
- **Level 2:** a URL store (SQL or KV) confirms "definitely seen" before enqueue.
- Normalize first: strip fragments, sort query params, resolve relative links.

| Check | Action |
| --- | --- |
| Bloom says no | Enqueue immediately (it is new) |
| Bloom says maybe, store says no | Enqueue, update the store |
| Store says yes | **Drop**: already crawled or queued |

> **Note.** A Bloom filter has false positives: a few new URLs are skipped. Acceptable at 1B scale.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Durable, per-domain** |
| Dedup | **Bloom filter + URL store** |
| Storage | Undecided |

## Be polite: robots and pacing

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. One request at a time per domain. Website (context): Serves HTML. URL frontier (in focus): URLs waiting to fetch. Per-domain pacing. Parser (context): Extracts links. Skips non-HTML. URL set (in focus): Remembers seen URLs. Bloom filter + store. A domain that asks to wait, waits.. Flow: URL frontier to Crawler: Next URL for domain. Crawler to Website: Fetch, respect robots."
  caption: robots.txt and per-domain limits decide what may be fetched and how fast.
  src: diagrams/design-web-crawler/6.svg
```

A crawler that ignores `robots.txt` gets blocked — or worse, sued.

- Fetch `/robots.txt` **once per domain**, cache it (24 h).
- Honor `Disallow` rules and `Crawl-delay` if present.
- **One in-flight request per domain**; the frontier enforces the pacing.

| Rule | Enforcement |
| --- | --- |
| Disallowed path | Drop the URL at dequeue time |
| Crawl-delay: 2 s | Domain queue waits 2 s between fetches |
| 429 / 503 with Retry-After | Back off, do not retry immediately |

> **Assumption.** We identify ourselves with a real `User-Agent` and contact URL.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Durable, per-domain, polite** |
| Dedup | **Bloom filter + URL store** |
| Storage | Undecided |

## Store raw pages apart from metadata

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. One request at a time per domain. Website (context): Serves HTML. URL frontier (context): URLs waiting to fetch. Per-domain pacing. Parser (in focus): Extracts links. Skips non-HTML. URL set (context): Remembers seen URLs. Bloom filter + store. Page store (added) (in focus): Raw HTML and metadata. Object store + SQL. Raw HTML in object storage, metadata in SQL.. Flow: Crawler to Page store: Save raw page. Parser to Page store: Write metadata."
  caption: Fetched pages go to storage; only metadata stays in the database.
  src: diagrams/design-web-crawler/7.svg
```

HTML is bulky and write-once; metadata is small and queried.

| What | Where | Why |
| --- | --- | --- |
| Raw HTML | **Object storage** (S3-like), keyed by content hash | Cheap, immutable, 1 TB fits easily |
| Metadata (URL, fetch time, status, hash) | **SQL** | Indexed queries: "when did we last fetch X?" |
| Link graph | **Edge table** or separate store | 50B edges: too big for one hot table |

- Store the raw page **before** parsing: a parser crash must not lose the fetch.
- Content hash doubles as **content dedup**: same bytes, same object.

> **Assumption.** Object storage costs stay low; we keep pages for 90 days, metadata forever.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Durable, per-domain, polite** |
| Dedup | **Bloom filter + URL store** |
| Storage | **Object store + SQL metadata** |

## Scale fetchers, not the frontier

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. Many fetchers, one frontier. Website (in focus): Serves HTML. URL frontier (in focus): URLs waiting to fetch. Shared across fetchers. Parser (in focus): Extracts links. Runs with each fetcher. URL set (in focus): Remembers seen URLs. Bloom filter + store. Page store (in focus): Raw HTML and metadata. Object store + SQL. Scale fetchers without changing the queues.. Flow: URL frontier to Crawler: Any free fetcher. Crawler to Website: Fetch page. Crawler to Page store: Save raw page."
  caption: When the crawl outgrows one machine, fetchers share one frontier.
  src: diagrams/design-web-crawler/8.svg
```

One machine cannot fetch 1B pages in reasonable time. Add **fetchers**.

- Many fetchers **compete** on the same frontier: each pulls the next ready URL.
- The frontier stays the single source of pacing: adding fetchers does not add politeness violations (per-domain locks live there).
- Parsers and storage writers scale the same way: stateless workers behind shared queues.

| Quantity | Estimate |
| --- | --- |
| Fetch rate target | 500 pages/s across all domains |
| Fetchers needed | 500 × 0.5 s avg = **250 concurrent** → ~300 workers |
| Frontier size | Up to **tens of billions** of URLs → partitioned store |

> **Assumption.** The frontier itself is partitioned by domain hash; no single queue holds everything.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Partitioned, per-domain, polite** |
| Dedup | **Bloom filter + URL store** |
| Storage | **Object store + SQL, shared by workers** |

## Close the design

```step
diagram:
  type: svg
  alt: "Crawler (in focus): Fetches pages. Many fetchers, one frontier. Website (in focus): Serves HTML. URL frontier (in focus): URLs waiting to fetch. Shared across fetchers. Parser (in focus): Extracts links. Runs with each fetcher. URL set (in focus): Remembers seen URLs. Bloom filter + store. Page store (in focus): Raw HTML and metadata. Object store + SQL. Flow: URL frontier to Crawler: Next URL. Crawler to Website: Fetch page. Crawler to Parser: HTML page. Parser to URL set: Seen this?. URL set to URL frontier: Only new URLs. Crawler to Page store: Save raw page."
  caption: "The finished design: frontier, fetch, parse, dedup, and store."
  src: diagrams/design-web-crawler/9.svg
```

The finished path:

1. URLs wait in a **durable, per-domain frontier**.
2. A fetcher dequeues, respects robots and pacing, and downloads the page.
3. The raw HTML goes to **object storage**; the parser extracts links.
4. Links are normalized and deduped through a **Bloom filter + URL store**.
5. New links re-enter the frontier; fetchers scale horizontally.

**Tradeoffs this design accepts:**

| Choice | Cost |
| --- | --- |
| Bloom filter dedup | A few new URLs are falsely skipped |
| One request per domain | Total speed depends on domain count, not fetcher count |
| Raw HTML kept 90 days | Old pages must be re-fetched if needed again |
| Front-crawl only | JavaScript-rendered content is missed |

**Extend it:** content-change detection via hashes, a priority scheduler by page rank, or a replay API that re-crawls a domain on demand.

### Example state

| Item | State |
| --- | --- |
| Traffic | **1 billion pages, 1 TB raw** |
| Frontier | **Partitioned, per-domain, polite** |
| Dedup | **Bloom filter + URL store** |
| Storage | **Object store + SQL, shared by workers** |
