---
title: "Design a Video Streaming Service"
summary: "Upload, transcode, and deliver video: async pipelines, object storage, and a CDN at the edge."
data:
  original: true
---

## Define the contract

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Web app (in focus): Serves pages and playback. Delivery path undecided.. Flow: Viewer to Web app: Request video. Web app to Viewer: Stream video."
  caption: A viewer asks for a video; how it is stored and delivered is not chosen yet.
  src: diagrams/design-video-streaming/1.svg
```

A viewer plays a video smoothly; a creator uploads one.

- Playback starts in **under 2 seconds**.
- Playback **adapts** to the connection without restarting.
- An upload can be **hours long** and must not time out.

**Priority:** Playback reliability first, upload speed second.

> **Assumption.** Recommendations and comments are out of scope.

### Example state

| Item | State |
| --- | --- |
| Traffic | Estimate next |
| Upload path | Undecided |
| Delivery | Undecided |
| Counts | Undecided |

## Estimate the load

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Web app (in focus): Serves pages and playback. 50 TB of new video per day.. Flow: Viewer to Web app: Estimate traffic."
  caption: The estimate sets upload volume, storage growth, and delivery bandwidth.
  src: diagrams/design-video-streaming/2.svg
```

Assume **500,000 hours watched/day** and **50,000 hours uploaded/day**.

| Quantity | Estimate |
| --- | --- |
| Playback | 500,000 h ÷ 86,400 ≈ **6 h/s**, ×5 peak ≈ **30 h/s** |
| Bitrate | 5 Mbps average → **30 h/s × 5 Mbps ≈ 19 GB/s** delivered |
| Upload | 50,000 h/day ≈ **2.5 h/min** arriving |
| New storage | 50,000 h × 1 GB/h ≈ **50 TB/day** raw |

Delivery bandwidth dominates. **A CDN is not optional** at this size.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | Undecided |
| Delivery | Undecided |
| Counts | Undecided |

## Upload without blocking

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Web app (in focus): Serves pages and playback. Creator (added) (in focus): Uploads raw video. Upload service (added) (in focus): Accepts and validates. Never buffers the file. Flow: Creator to Upload service: Upload file. Upload service to Web app: Register video."
  caption: Uploads go straight to storage through a thin service; the API never holds the file.
  src: diagrams/design-video-streaming/3.svg
```

Never stream an upload through the web app.

- The upload service hands the creator a **short-lived URL** for object storage.
- The creator's bytes go **straight to storage**.
- The service registers the video only after storage confirms the receive.

| Choice | Effect |
| --- | --- |
| Through the API | Long requests hold servers; restarts lose the file |
| Direct to storage | Uploads survive; the API stays fast |

> **Note.** A 2-hour raw file can be 20 GB. Only storage is built for that.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | Undecided |
| Counts | Undecided |

## Transcode in the background

```step
diagram:
  type: svg
  alt: "Viewer (context): Plays videos. Web app (in focus): Serves pages and playback. Creator (context): Uploads raw video. Upload service (in focus): Accepts and validates. Never buffers the file. Transcode queue (added) (in focus): Jobs per quality level. At-least-once. Workers (added) (in focus): Encode quality levels. Scale with backlog. One raw file becomes several quality levels.. Flow: Upload service to Transcode queue: Enqueue jobs. Transcode queue to Workers: Pull job. Workers to Web app: Ready to play."
  caption: A queue turns every upload into transcode jobs processed by workers.
  src: diagrams/design-video-streaming/4.svg
```

A raw file must become playable **quality levels**. This is slow work, so it goes on a **queue**.

1. Upload finishes → the service enqueues one job per quality level.
2. Workers pull jobs, encode, and write the results to storage.
3. The web app marks the video **ready** when the levels exist.

| Quantity | Estimate |
| --- | --- |
| Jobs | 50,000 h × 4 levels = **200,000 jobs/day** ≈ **2.3 jobs/s** |
| Worker time | About 0.5× real time → **about 60 workers** at average load |
| Queue | At-least-once delivery; a worker crash re-runs the job |

> **Assumption.** Encoding is idempotent: the same output path is overwritten safely.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | **Queue + workers** |
| Counts | Undecided |

## Serve from a CDN

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Web app (in focus): Serves pages and playback. Creator (context): Uploads raw video. Upload service (context): Accepts and validates. Never buffers the file. Transcode queue (context): Jobs per quality level. At-least-once. Workers (in focus): Encode quality levels. Scale with backlog. CDN (added) (in focus): Caches segments. Edge points of presence. Object store (added) (in focus): Origin for all files. Raw and encoded. Flow: Workers to Object store: Write encoded. Viewer to CDN: Play segment. CDN to Object store: Cache miss fetch."
  caption: Object storage holds every file; a CDN serves viewers from a nearby cache.
  src: diagrams/design-video-streaming/5.svg
```

Object storage is one place. Viewers are everywhere. A **CDN** puts copies near them.

- Encoded segments are pushed or pulled to **edge points of presence**.
- A viewer fetches from the nearest edge: **milliseconds, not a continent**.
- On a cache miss, the edge fetches from the **origin** (object store) and keeps it.

| Path | Typical latency |
| --- | --- |
| Edge hit | **10–50 ms** |
| Origin fetch | **100–300 ms** |

> **Note.** 95%+ of requests should be edge hits. That ratio is the metric that matters.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | **CDN + origin** |
| Counts | Undecided |

## Cut video into segments

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Player picks quality. Web app (context): Serves pages and playback. Creator (context): Uploads raw video. Upload service (context): Accepts and validates. Never buffers the file. Transcode queue (context): Jobs per quality level. At-least-once. Workers (in focus): Encode quality levels. 240p to 4K. CDN (in focus): Caches segments. 4 to 10 second segments. Object store (in focus): Origin for all files. Raw and encoded. The player switches quality without restarting.. Flow: Viewer to CDN: Fetch next segment. CDN to Object store: Cache miss fetch."
  caption: Each video is cut into short segments offered at several quality levels.
  src: diagrams/design-video-streaming/6.svg
```

The player does not download one giant file. The video is cut into **short segments** at **several quality levels**.

- Segment length: **4 to 10 seconds**.
- Levels: 240p, 480p, 720p, 1080p, 4K.
- The player downloads a segment, then **chooses the next level** from the measured bandwidth.

| Choice | Effect |
| --- | --- |
| One long file | One quality for the whole video; stalls end playback |
| Segments + levels | Quality follows the connection; a stall only skips one segment |

> **Assumption.** A manifest file lists the segments and levels for each video.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | **CDN, segmented, adaptive** |
| Counts | Undecided |

## Count views off the hot path

```step
diagram:
  type: svg
  alt: "Viewer (context): Plays videos. Player picks quality. Web app (in focus): Serves pages and playback. Creator (context): Uploads raw video. Upload service (context): Accepts and validates. Never buffers the file. Transcode queue (context): Jobs per quality level. At-least-once. Workers (context): Encode quality levels. 240p to 4K. CDN (in focus): Caches segments. 4 to 10 second segments. Object store (context): Origin for all files. Raw and encoded. View counter (added) (in focus): Batched totals. Flush every few seconds. A live counter per video would hotspot.. Flow: CDN to View counter: Batch events. View counter to Web app: Updated total."
  caption: "View counts leave the hot path: batch them and write totals later."
  src: diagrams/design-video-streaming/7.svg
```

A viral video gets **millions of views per minute**. Incrementing one row per view would **hotspot**.

- The edge emits a **view event**; nothing is written synchronously.
- Events **batch** for a few seconds, then flush as one update.
- The stored total is **slightly stale** — fine for a view count.

| Quantity | Estimate |
| --- | --- |
| Peak events | 100,000 views/s on one video |
| Write path | Batch of 10,000 → **10 updates/s** instead of 100,000 |

> **Note.** Exact counts are for billing; approximate counts are for everyone else.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | **CDN, segmented, adaptive** |
| Counts | **Batched off the hot path** |

## Absorb failures with the queue

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Player picks quality. Web app (in focus): Serves pages and playback. Creator (in focus): Uploads raw video. Upload service (in focus): Accepts and validates. Never buffers the file. Transcode queue (in focus): Jobs per quality level. Backlog is safe. Workers (in focus): Encode quality levels. Replace dead workers. CDN (in focus): Caches segments. 4 to 10 second segments. Object store (in focus): Origin for all files. Raw and encoded. View counter (context): Batched totals. Flush every few seconds. Workers pull again; no job is lost.. Flow: Transcode queue to Workers: Pull again. Creator to Upload service: Upload still accepted."
  caption: When a worker dies or the origin slows, the queue absorbs the backlog.
  src: diagrams/design-video-streaming/8.svg
```

Failures are normal at this volume. The design absorbs them:

| Failure | Response |
| --- | --- |
| Worker dies mid-job | The job returns to the queue; another worker runs it |
| Origin slow | The CDN keeps serving **cached** segments; misses queue up |
| Queue backs up | New uploads still register; "processing" lasts longer |
| One edge down | The viewer's DNS or anycast routes to the **next edge** |

- **Backlog is safe**: queued work waits, it does not fail.
- Alert on queue age: if jobs wait over 30 minutes, add workers.

> **Assumption.** Creators see "processing" rather than an error during a backlog.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | **CDN, segmented, adaptive** |
| Counts | **Batched, backlog-safe** |

## Close the design

```step
diagram:
  type: svg
  alt: "Viewer (in focus): Plays videos. Player picks quality. Web app (in focus): Serves pages and playback. Creator (in focus): Uploads raw video. Upload service (in focus): Accepts and validates. Never buffers the file. Transcode queue (in focus): Jobs per quality level. Backlog is safe. Workers (in focus): Encode quality levels. 240p to 4K. CDN (in focus): Caches segments. 4 to 10 second segments. Object store (in focus): Origin for all files. Raw and encoded. View counter (in focus): Batched totals. Flush every few seconds. Flow: Creator to Upload service: Upload file. Upload service to Transcode queue: Enqueue jobs. Transcode queue to Workers: Pull job. Workers to Object store: Write encoded. Viewer to CDN: Play segment. CDN to Object store: Cache miss fetch."
  caption: "The finished design: upload async, transcode in the background, serve from the edge."
  src: diagrams/design-video-streaming/9.svg
```

The finished paths:

**Upload:** creator → upload service → object storage → transcode queue → workers → encoded files in storage.

**Playback:** viewer → CDN edge → (miss) origin store. The player picks quality per segment.

**Counts:** edge events → batch → periodic totals.

**Tradeoffs this design accepts:**

| Choice | Cost |
| --- | --- |
| Transcode on a queue | Videos take minutes to appear after upload |
| CDN in front of storage | Egress cost, but the only way to hit latency targets |
| Approximate view counts | Slightly stale totals |

**Extend it:** live streaming (a real-time ingest path), DRM, or per-region storage replication.

### Example state

| Item | State |
| --- | --- |
| Traffic | **19 GB/s delivered** |
| Upload path | **Direct to storage** |
| Delivery | **CDN, segmented, adaptive** |
| Counts | **Batched, backlog-safe** |
